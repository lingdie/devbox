#!/usr/bin/env bash
set -euo pipefail

load_cloud_tools_or_exit() {
  local tools_file="${TOOLS_FILE:-/root/.sealos/cloud/scripts/tools.sh}"
  local required_functions=(
    ensure_global_values_ready_for_component
    global_http_disable_https
    global_http_external_url
    info
    warn
    fetch_configmap_data_key
    read_jwt_internal
    read_yaml_file_path
  )
  local missing_functions=()
  local function_name

  if [ ! -f "$tools_file" ]; then
    cat >&2 <<'EOF'
错误：未找到 /root/.sealos/cloud/scripts/tools.sh，当前组件镜像无法继续执行。

请先回到当前安装包目录，执行对应命令同步 values + tools：
  Pro 安装包：./sealos-pro.sh sync-config
  OSS 安装包：./sealos-oss.sh sync-config
EOF
    exit 1
  fi

  # shellcheck source=/dev/null
  source "$tools_file"
  for function_name in "${required_functions[@]}"; do
    if ! declare -f "$function_name" >/dev/null 2>&1; then
      missing_functions+=("$function_name")
    fi
  done

  if [ "${#missing_functions[@]}" -gt 0 ]; then
    cat >&2 <<EOF
错误：/root/.sealos/cloud/scripts/tools.sh 版本过旧，缺少配置检测函数，当前组件镜像无法继续执行。

缺少函数：${missing_functions[*]}

请先回到当前安装包目录，执行对应命令同步 values + tools：
  Pro 安装包：./sealos-pro.sh sync-config
  OSS 安装包：./sealos-oss.sh sync-config
EOF
    exit 1
  fi

  ensure_global_values_ready_for_component
}

RELEASE_NAME="${RELEASE_NAME:-devbox-v2}"
NAMESPACE="${NAMESPACE:-devbox-system}"
HELM_OPTS="${HELM_OPTS:-}"
CHART_DIR="./charts/devbox-v2"
DEFAULT_VALUES_FILE="${CHART_DIR}/devbox-v2-values.yaml"
APP_VALUES_NAME="${APP_VALUES_NAME:-devbox}"
USER_VALUES_DIR="/root/.sealos/cloud/values/apps/${APP_VALUES_NAME}"
USER_VALUES_FILE="${USER_VALUES_DIR}/devbox-v2-values.yaml"
LEGACY_FRONTEND_VALUES_FILE="${USER_VALUES_DIR}/devbox-v2-frontend-values.yaml"
GLOBAL_VALUES_FILE="/root/.sealos/cloud/values/global.yaml"
TOOLS_FILE="${TOOLS_FILE:-/root/.sealos/cloud/scripts/tools.sh}"

load_cloud_tools_or_exit

get_configmap_data() {
  local namespace=$1
  local name=$2
  local key=$3

  fetch_configmap_data_key "${name}" "${key}" "${namespace}" 1 0 2>/dev/null || true
}

get_secret_data() {
  local namespace=$1
  local name=$2
  local key=$3
  local raw=""

  raw="$(kubectl get secret "${name}" -n "${namespace}" -o "jsonpath={.data.${key}}" 2>/dev/null || true)"
  if [ -n "${raw}" ]; then
    printf '%s' "${raw}" | base64 -d 2>/dev/null || true
  fi
}

read_node_tls_reject_unauthorized() {
  local cert_mode=""

  cert_mode="$(fetch_configmap_data_key cert-config CERT_MODE sealos-system 1 0 2>/dev/null || true)"
  case "${cert_mode}" in
    https|acme)
      printf '0'
      ;;
    *)
      printf '1'
      ;;
  esac
}

random_secret() {
  local secret

  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return
  fi

  set +o pipefail
  secret="$(tr -dc 'a-z0-9' </dev/urandom | head -c64)"
  set -o pipefail
  printf '%s' "${secret}"
}

value_or_default() {
  local value=$1
  local fallback=$2

  if [ -n "${value}" ]; then
    printf '%s' "${value}"
  else
    printf '%s' "${fallback}"
  fi
}

adopt_helm_resource() {
  local kind=$1
  local name=$2
  local namespace=${3:-}
  local resource=("${kind}" "${name}")

  if [ -n "${namespace}" ]; then
    resource=(-n "${namespace}" "${kind}" "${name}")
  fi

  if ! kubectl get "${resource[@]}" >/dev/null 2>&1; then
    return 0
  fi

  kubectl annotate "${resource[@]}" \
    meta.helm.sh/release-name="${RELEASE_NAME}" \
    meta.helm.sh/release-namespace="${NAMESPACE}" \
    --overwrite >/dev/null
  kubectl label "${resource[@]}" app.kubernetes.io/managed-by=Helm --overwrite >/dev/null
}

adopt_existing_controller_resources() {
  local cluster_resources=(
    "clusterrole/devbox-devbox-admin-role"
    "clusterrole/devbox-devbox-editor-role"
    "clusterrole/devbox-devbox-viewer-role"
    "clusterrole/devbox-devboxrelease-admin-role"
    "clusterrole/devbox-devboxrelease-editor-role"
    "clusterrole/devbox-devboxrelease-viewer-role"
    "clusterrole/devbox-manager-role"
    "clusterrole/devbox-metrics-auth-role"
    "clusterrole/devbox-metrics-reader"
    "clusterrolebinding/devbox-manager-rolebinding"
    "clusterrolebinding/devbox-metrics-auth-rolebinding"
    "runtimeclass/devbox-runtime"
    "runtimeclass/devbox-stargz-runtime"
  )
  local namespaced_resources=(
    "serviceaccount/devbox-controller-manager"
    "role/devbox-leader-election-role"
    "rolebinding/devbox-leader-election-rolebinding"
    "rolebinding/devbox-default-user-rolebinding"
    "service/devbox-controller-manager-metrics-service"
    "service/devbox-commit-worker-metrics-service"
    "deployment/devbox-controller-manager"
    "daemonset/devbox-commit-worker"
    "vmservicescrape/devbox-controller-manager-metrics-monitor"
    "vmservicescrape/devbox-commit-worker-metrics-monitor"
  )
  local resource

  info "Adopting existing controller resources into Helm release ${RELEASE_NAME}"
  for resource in "${cluster_resources[@]}"; do
    adopt_helm_resource "${resource%/*}" "${resource#*/}"
  done
  for resource in "${namespaced_resources[@]}"; do
    adopt_helm_resource "${resource%/*}" "${resource#*/}" "${NAMESPACE}"
  done
  adopt_helm_resource app "${app_name}" "${app_namespace}"
}

delete_redeployable_release_resources() {
  local component=$1

  kubectl delete daemonset "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete deployment "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete service "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete service "${component}-grpc" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete ingress "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete ingress "${component}-grpc" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete configmap "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete secret "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete serviceaccount "${component}" -n "${NAMESPACE}" --ignore-not-found=true
  kubectl delete clusterrolebinding "${component}" --ignore-not-found=true
  kubectl delete clusterrole "${component}" --ignore-not-found=true
}

delete_legacy_namespace_if_safe() {
  local namespace=$1

  if [ "${namespace}" = "${NAMESPACE}" ] || [ "${namespace}" = "${app_namespace}" ]; then
    warn "Skipping deletion of legacy namespace ${namespace} because it is still configured for the v2 release."
    return 0
  fi

  kubectl delete namespace "${namespace}" --ignore-not-found=true
}

delete_legacy_app_if_moved() {
  if [ "${app_namespace}" = "app-system" ] && [ "${app_name}" = "devbox" ]; then
    return 0
  fi

  kubectl delete apps.app.sealos.io devbox -n app-system --ignore-not-found=true
}

ensure_user_values_file() {
  mkdir -p "${USER_VALUES_DIR}"

  if [ ! -f "${USER_VALUES_FILE}" ]; then
    cp "${DEFAULT_VALUES_FILE}" "${USER_VALUES_FILE}"
    info "Generated default user values at ${USER_VALUES_FILE}"
    return 0
  fi

  info "Using user values from ${USER_VALUES_FILE}"
}

read_legacy_config_yaml_value() {
  local yaml=$1
  local path=$2

  if [ -z "${yaml}" ] || ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi

  YAML_CONTENT="${yaml}" YAML_PATH="${path}" python3 - <<'PY'
import os
try:
    import yaml
except Exception:
    raise SystemExit(0)

data = yaml.safe_load(os.environ.get("YAML_CONTENT", "")) or {}
current = data
for part in os.environ.get("YAML_PATH", "").split("."):
    if isinstance(current, dict) and part in current:
        current = current[part]
    else:
        raise SystemExit(0)
if current is not None:
    print(current)
PY
}

legacy_server_config="$(kubectl get configmap devbox-server-config -n devbox-server -o "jsonpath={.data.config\\.yaml}" 2>/dev/null || true)"
legacy_frontend_domain_secret="$(get_secret_data devbox-frontend devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)"
legacy_ssh_host_key_seed="$(get_configmap_data devbox-system sshgate SSH_HOST_KEY_SEED)"
legacy_server_jwt_secret="$(get_secret_data devbox-server devbox-server-jwt-key jwt-signing.key)"

cloud_domain="$(value_or_default "${cloudDomain:-${CLOUD_DOMAIN:-}}" "$(get_configmap_data sealos-system sealos-config cloudDomain)")"
cloud_domain="$(value_or_default "${cloud_domain}" "127.0.0.1.nip.io")"
cloud_port="$(value_or_default "${cloudPort:-${CLOUD_PORT:-}}" "$(read_yaml_file_path '.global.http.httpsPort')")"
http_port="$(value_or_default "${httpPort:-${HTTP_PORT:-}}" "$(read_yaml_file_path '.global.http.httpPort')")"
cert_secret_name="$(value_or_default "${certSecretName:-${CERT_SECRET_NAME:-}}" "$(read_yaml_file_path '.global.http.certSecretName')")"
cert_secret_name="$(value_or_default "${cert_secret_name}" "wildcard-cert")"
external_url="$(global_http_external_url "${cloud_domain}")"
if global_http_disable_https; then
  disable_https="true"
else
  disable_https="false"
fi
tls_reject_unauthorized="$(read_node_tls_reject_unauthorized)"

registry_addr="$(value_or_default "${registryAddr:-${REGISTRY_ADDR:-}}" "$(get_configmap_data sealos-system registry-config REGISTRY_ADDR)")"
registry_addr="$(value_or_default "${registry_addr}" "$(get_configmap_data sealos-system devbox-config registryAddress)")"
registry_addr="$(value_or_default "${registry_addr}" "sealos.hub:5000")"
registry_user="$(value_or_default "${registryUser:-${REGISTRY_USER:-}}" "$(get_configmap_data sealos-system registry-config ADMIN_USER)")"
registry_user="$(value_or_default "${registry_user}" "$(get_configmap_data sealos-system devbox-config registryUsername)")"
registry_password="$(value_or_default "${registryPassword:-${REGISTRY_PASSWORD:-}}" "$(get_configmap_data sealos-system registry-config ADMIN_PASSWORD)")"
registry_password="$(value_or_default "${registry_password}" "$(get_configmap_data sealos-system devbox-config registryPassword)")"
if [ -z "${registry_user}" ] || [ -z "${registry_password}" ]; then
  warn "registry user or password was not detected. Set registry.user and registry.password in ${USER_VALUES_FILE}, export REGISTRY_USER/REGISTRY_PASSWORD, or ensure sealos-system/registry-config contains ADMIN_USER and ADMIN_PASSWORD."
  exit 1
fi

database_url="$(value_or_default "${databaseUrl:-${DATABASE_URL:-}}" "")"
if [ -z "${database_url}" ]; then
  global_database_url="$(get_configmap_data sealos-system sealos-config databaseGlobalCockroachdbURI)"
  if [ -n "${global_database_url}" ]; then
    database_url="$(printf '%s' "${global_database_url}" | sed 's/global/devboxdb/')"
  fi
fi
if [ -z "${database_url}" ]; then
  warn "databaseUrl was not detected. Set platform.databaseUrl in ${USER_VALUES_FILE} before relying on the frontend."
fi

region_uid="$(value_or_default "${regionUid:-${REGION_UID:-}}" "$(get_configmap_data sealos-system sealos-config regionUID)")"
if [ -z "${region_uid}" ]; then
  warn "regionUID was not detected; set platform.regionUid in ${USER_VALUES_FILE} or the regionUID key in sealos-system/sealos-config."
  exit 1
fi

jwt_secret="$(value_or_default "${jwtSecret:-${JWT_SECRET:-}}" "$(read_jwt_internal)")"
if [ -z "${jwt_secret}" ]; then
  warn "jwtSecret was not detected; set platform.jwtSecret in ${USER_VALUES_FILE} or ensure it can be read from the cluster configuration."
  exit 1
fi

server_jwt_secret="$(value_or_default "${serverJwtSigningKey:-${SERVER_JWT_SIGNING_KEY:-}}" "${legacy_server_jwt_secret}")"
server_jwt_secret="$(value_or_default "${server_jwt_secret}" "${jwt_secret}")"

domain_challenge_secret="$(value_or_default "${devboxDomainChallengeSecret:-${DEVBOX_DOMAIN_CHALLENGE_SECRET:-}}" "${legacy_frontend_domain_secret}")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(get_configmap_data sealos-system devbox-config domainChallengeSecret)")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(get_secret_data "${NAMESPACE}" devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(random_secret)")"

ssh_host_key_seed="$(value_or_default "${sshHostKeySeed:-${SSH_HOST_KEY_SEED:-}}" "${legacy_ssh_host_key_seed}")"
ssh_host_key_seed="$(value_or_default "${ssh_host_key_seed}" "$(get_configmap_data "${NAMESPACE}" sshgate SSH_HOST_KEY_SEED)")"

metrics_url="$(value_or_default "${metricsUrl:-${METRICS_URL:-}}" "$(get_configmap_data vm vmselect-vm-stack-victoria-metrics-k8s-stack prometheusURL)")"
metrics_url="$(value_or_default "${metrics_url}" "http://vmselect-vm-stack-victoria-metrics-k8s-stack.vm.svc.cluster.local:8481/select/0/prometheus")"
app_launchpad_url="$(value_or_default "${appLaunchpadUrl:-${APP_LAUNCHPAD_URL:-}}" "http://applaunchpad-frontend.applaunchpad-frontend.svc.cluster.local:3000/api/v1alpha")"
storage_limit="$(value_or_default "${storageLimit:-${STORAGE_LIMIT:-}}" "20Gi")"
storage_default="$(value_or_default "${storageDefault:-${STORAGE_DEFAULT:-}}" "20")"
enable_advanced_config="$(value_or_default "${enableAdvancedConfig:-${ENABLE_ADVANCED_CONFIG:-}}" "true")"
gpu_scheduler_mode="$(value_or_default "${gpuSchedulerMode:-${GPU_SCHEDULER_MODE:-}}" "native")"
gpu_enable="$(value_or_default "${gpuEnable:-${GPU_ENABLE:-}}" "false")"
billing_currency="$(read_yaml_file_path '.global.billing.currency')"
billing_currency="$(value_or_default "${billing_currency}" "cny")"

legacy_server_ssh_host="$(read_legacy_config_yaml_value "${legacy_server_config}" "ssh.host")"
legacy_server_ssh_port="$(read_legacy_config_yaml_value "${legacy_server_config}" "ssh.port")"
legacy_server_gateway_domain="$(read_legacy_config_yaml_value "${legacy_server_config}" "gateway.domain")"
legacy_server_gateway_path_prefix="$(read_legacy_config_yaml_value "${legacy_server_config}" "gateway.pathPrefix")"
legacy_server_default_image="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.image")"
legacy_server_storage_limit="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.storageLimit")"
legacy_server_runtime_class="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.runtimeClassName")"

server_ssh_host="$(value_or_default "${serverSshHost:-${SERVER_SSH_HOST:-}}" "${legacy_server_ssh_host}")"
server_ssh_host="$(value_or_default "${server_ssh_host}" "${cloud_domain}")"
server_ssh_port="$(value_or_default "${serverSshPort:-${SERVER_SSH_PORT:-}}" "${legacy_server_ssh_port}")"
server_ssh_port="$(value_or_default "${server_ssh_port}" "2233")"
server_gateway_domain="$(value_or_default "${serverGatewayDomain:-${SERVER_GATEWAY_DOMAIN:-}}" "${legacy_server_gateway_domain}")"
server_gateway_domain="$(value_or_default "${server_gateway_domain}" "devbox-gateway.${cloud_domain}")"
server_gateway_path_prefix="$(value_or_default "${serverGatewayPathPrefix:-${SERVER_GATEWAY_PATH_PREFIX:-}}" "${legacy_server_gateway_path_prefix}")"
server_gateway_path_prefix="$(value_or_default "${server_gateway_path_prefix}" "/codex")"
server_default_image="$(value_or_default "${serverDefaultImage:-${SERVER_DEFAULT_IMAGE:-}}" "${legacy_server_default_image}")"
server_default_image="$(value_or_default "${server_default_image}" "ghcr.io/labring-actions/devbox-runtime-expt/python-3.12:v2.5.0-zh-cn")"
server_storage_limit="$(value_or_default "${serverStorageLimit:-${SERVER_STORAGE_LIMIT:-}}" "${legacy_server_storage_limit}")"
server_storage_limit="$(value_or_default "${server_storage_limit}" "${storage_limit}")"
server_runtime_class="$(value_or_default "${serverRuntimeClassName:-${SERVER_RUNTIME_CLASS_NAME:-}}" "${legacy_server_runtime_class}")"
app_namespace="$(value_or_default "${appNamespace:-${APP_NAMESPACE:-}}" "${NAMESPACE}")"
app_name="$(value_or_default "${appName:-${APP_NAME:-}}" "devbox")"
server_runtime_class="$(value_or_default "${server_runtime_class}" "devbox-runtime")"

ensure_user_values_file

if [ -d "${CHART_DIR}/crds" ] && compgen -G "${CHART_DIR}/crds/*.yaml" >/dev/null; then
  info "Applying DevBox v2 CRDs"
  kubectl apply -f "${CHART_DIR}/crds"
else
  warn "No CRDs found in ${CHART_DIR}/crds; skipping CRD apply"
fi

if helm status devbox-v2-frontend -n devbox-frontend >/dev/null 2>&1; then
  info "Uninstalling legacy devbox-v2-frontend release"
  helm uninstall devbox-v2-frontend -n devbox-frontend
fi
if helm status httpgate -n devbox-system >/dev/null 2>&1; then
  info "Uninstalling legacy httpgate release"
  helm uninstall httpgate -n devbox-system
fi
if helm status sshgate -n devbox-system >/dev/null 2>&1; then
  info "Uninstalling legacy sshgate release"
  helm uninstall sshgate -n devbox-system
fi
delete_redeployable_release_resources httpgate
delete_redeployable_release_resources sshgate

kubectl delete deployment devbox-server -n devbox-server --ignore-not-found=true
kubectl delete service devbox-server -n devbox-server --ignore-not-found=true
kubectl delete configmap devbox-server-config -n devbox-server --ignore-not-found=true
kubectl delete secret devbox-server-jwt-key -n devbox-server --ignore-not-found=true
kubectl delete role devbox-server-leader-election -n devbox-server --ignore-not-found=true
kubectl delete rolebinding devbox-server-leader-election -n devbox-server --ignore-not-found=true
kubectl delete serviceaccount devbox-server -n devbox-server --ignore-not-found=true
kubectl delete clusterrolebinding devbox-server --ignore-not-found=true
kubectl delete clusterrole devbox-server --ignore-not-found=true
delete_legacy_namespace_if_safe devbox-server
delete_legacy_namespace_if_safe devbox-frontend
delete_legacy_app_if_moved

if ! kubectl get namespace "${app_namespace}" >/dev/null 2>&1; then
  info "Creating shared app namespace ${app_namespace}"
  kubectl create namespace "${app_namespace}"
fi

adopt_existing_controller_resources

helm_set_args=(
  --set-string "cloudDomain=${cloud_domain}"
  --set-string "cloudPort=${cloud_port}"
  --set-string "httpPort=${http_port}"
  --set-string "disableHttps=${disable_https}"
  --set-string "certSecretName=${cert_secret_name}"
  --set-string "global.cloudDomain=${cloud_domain}"
  --set-string "global.cloudPort=${cloud_port}"
  --set-string "global.httpPort=${http_port}"
  --set-string "global.disableHttps=${disable_https}"
  --set-string "global.certSecretName=${cert_secret_name}"
  --set-string "registry.addr=${registry_addr}"
  --set-string "registry.user=${registry_user}"
  --set-string "registry.password=${registry_password}"
  --set-string "platform.databaseUrl=${database_url}"
  --set-string "platform.jwtSecret=${jwt_secret}"
  --set-string "platform.regionUid=${region_uid}"
  --set-string "platform.tlsRejectUnauthorized=${tls_reject_unauthorized}"
  --set-string "frontend.env.currencySymbol=${billing_currency}"
  --set-string "frontend.env.metricsUrl=${metrics_url}"
  --set-string "frontend.env.appLaunchpadUrl=${app_launchpad_url}"
  --set-string "frontend.env.storageLimit=${storage_limit}"
  --set-string "frontend.env.storageDefault=${storage_default}"
  --set-string "frontend.env.enableAdvancedConfig=${enable_advanced_config}"
  --set-string "frontend.env.gpuSchedulerMode=${gpu_scheduler_mode}"
  --set-string "frontend.env.gpuEnable=${gpu_enable}"
  --set-string "frontend.env.domainChallengeSecret=${domain_challenge_secret}"
  --set-string "frontend.env.rootRuntimeNamespace=${NAMESPACE}"
  --set-string "server.auth.jwtSigningKey=${server_jwt_secret}"
  --set-string "server.config.ssh.host=${server_ssh_host}"
  --set-string "server.config.ssh.port=${server_ssh_port}"
  --set-string "server.config.gateway.domain=${server_gateway_domain}"
  --set-string "server.config.gateway.pathPrefix=${server_gateway_path_prefix}"
  --set-string "server.config.devbox.createDefaults.image=${server_default_image}"
  --set-string "server.config.devbox.createDefaults.storageLimit=${server_storage_limit}"
  --set-string "server.config.devbox.createDefaults.runtimeClassName=${server_runtime_class}"
  --set-string "app.namespace=${app_namespace}"
  --set-string "app.name=${app_name}"
  --set-string "httpgate.ingress.disableHttps=${disable_https}"
  --set-string "httpgate.ingress.hosts[0].host=*.${cloud_domain}"
  --set-string "sshgate.sshHostKeySeed=${ssh_host_key_seed}"
)

if [ "${disable_https}" != "true" ]; then
  helm_set_args+=(
    --set-string "httpgate.ingress.tls[0].hosts[0]=*.${cloud_domain}"
    --set-string "httpgate.ingress.tls[0].secretName=${cert_secret_name}"
  )
fi

helm_values_args=(-f "${DEFAULT_VALUES_FILE}")
if [ -d "${USER_VALUES_DIR}" ]; then
  while IFS= read -r values_file; do
    helm_values_args+=(-f "${values_file}")
  done < <(find "${USER_VALUES_DIR}" -maxdepth 1 -type f \( -name 'devbox-v2-values.yaml' -o -name 'devbox-v2-*-values.yaml' \) | sort)
fi
if [ -f "${GLOBAL_VALUES_FILE}" ]; then
  helm_values_args+=(-f "${GLOBAL_VALUES_FILE}")
fi

helm_opts_arr=()
if [ -n "${HELM_OPTS}" ]; then
  # shellcheck disable=SC2206
  helm_opts_arr=(${HELM_OPTS})
fi

info "Installing chart ${CHART_DIR} into namespace ${NAMESPACE}; external root is ${external_url}"
helm upgrade -i "${RELEASE_NAME}" -n "${NAMESPACE}" --create-namespace "${CHART_DIR}" \
  "${helm_values_args[@]}" \
  "${helm_set_args[@]}" \
  "${helm_opts_arr[@]}" \
  --wait
