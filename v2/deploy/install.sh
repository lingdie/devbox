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
FIXED_APP_NAMESPACE="app-system"
app_values_files=()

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

resolve_value() {
  local explicit_value=$1
  local app_path=$2
  local fallback=$3
  local app_value=""

  if [ -n "${app_path}" ]; then
    app_value="$(read_app_value_path "${app_path}")"
    if is_generated_default_app_value "${app_path}" "${app_value}"; then
      app_value=""
    fi
  fi
  value_or_default "${explicit_value}" "$(value_or_default "${app_value}" "${fallback}")"
}

is_generated_default_app_value() {
  local app_path=$1
  local app_value=$2

  case "${app_path}=${app_value}" in
    cloudDomain=127.0.0.1.nip.io | \
    disableHttps=false | \
    certSecretName=wildcard-cert | \
    platform.tlsRejectUnauthorized=1 | \
    frontend.env.storageLimit=20Gi | \
    frontend.env.storageDefault=20 | \
    frontend.env.enableAdvancedConfig=true | \
    frontend.env.gpuSchedulerMode=native | \
    frontend.env.gpuEnable=false | \
    server.config.ssh.port=2233 | \
    server.config.gateway.pathPrefix=/codex | \
    server.config.devbox.createDefaults.storageLimit=20Gi | \
    server.config.devbox.createDefaults.runtimeClassName=devbox-runtime | \
    app.name=devbox)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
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

collect_user_values_files() {
  if [ ! -d "${USER_VALUES_DIR}" ]; then
    return 0
  fi

  find "${USER_VALUES_DIR}" -maxdepth 1 -type f \( -name 'devbox-v2-values.yaml' -o -name 'devbox-v2-*-values.yaml' \) | sort
}

read_app_value_path() {
  local path=$1

  if [ "${#app_values_files[@]}" -eq 0 ] || ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi

  APP_VALUE_PATH="${path}" APP_VALUES_FILES="$(printf '%s\n' "${app_values_files[@]}")" python3 - <<'PY'
import os
import re

target = os.environ.get("APP_VALUE_PATH", "").split(".")
files = [line for line in os.environ.get("APP_VALUES_FILES", "").splitlines() if line]
result = None

def strip_comment(value):
    quote = None
    escaped = False
    for i, char in enumerate(value):
        if escaped:
            escaped = False
            continue
        if char == "\\":
            escaped = True
            continue
        if quote:
            if char == quote:
                quote = None
            continue
        if char in ("'", '"'):
            quote = char
            continue
        if char == "#":
            return value[:i].rstrip()
    return value.rstrip()

def clean_scalar(value):
    value = strip_comment(value).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        value = value[1:-1]
    return value

for file_name in files:
    try:
        lines = open(file_name, encoding="utf-8").read().splitlines()
    except OSError:
        continue
    stack = []
    for raw in lines:
        if not raw.strip() or raw.lstrip().startswith("#") or raw.lstrip().startswith("- "):
            continue
        match = re.match(r"^(\s*)([A-Za-z0-9_.-]+):(?:\s*(.*))?$", raw)
        if not match:
            continue
        indent = len(match.group(1).replace("\t", "  "))
        key = match.group(2)
        value = match.group(3) if match.group(3) is not None else ""
        while stack and stack[-1][0] >= indent:
            stack.pop()
        current_path = [item[1] for item in stack] + [key]
        if value == "":
            stack.append((indent, key))
            continue
        if current_path == target:
            result = clean_scalar(value)

if result is not None:
    print(result)
PY
}

yaml_quote() {
  local value=$1

  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "${value}"
}

write_runtime_values_file() {
  local values_file=$1

  cat >"${values_file}" <<EOF
cloudDomain: $(yaml_quote "${cloud_domain}")
cloudPort: $(yaml_quote "${cloud_port}")
httpPort: $(yaml_quote "${http_port}")
disableHttps: $(yaml_quote "${disable_https}")
certSecretName: $(yaml_quote "${cert_secret_name}")

registry:
  addr: $(yaml_quote "${registry_addr}")
  user: $(yaml_quote "${registry_user}")
  password: $(yaml_quote "${registry_password}")

platform:
  databaseUrl: $(yaml_quote "${database_url}")
  jwtSecret: $(yaml_quote "${jwt_secret}")
  regionUid: $(yaml_quote "${region_uid}")
  tlsRejectUnauthorized: $(yaml_quote "${tls_reject_unauthorized}")

frontend:
  env:
    currencySymbol: $(yaml_quote "${billing_currency}")
    metricsUrl: $(yaml_quote "${metrics_url}")
    appLaunchpadUrl: $(yaml_quote "${app_launchpad_url}")
    storageLimit: $(yaml_quote "${storage_limit}")
    storageDefault: $(yaml_quote "${storage_default}")
    enableAdvancedConfig: $(yaml_quote "${enable_advanced_config}")
    gpuSchedulerMode: $(yaml_quote "${gpu_scheduler_mode}")
    gpuEnable: $(yaml_quote "${gpu_enable}")
    domainChallengeSecret: $(yaml_quote "${domain_challenge_secret}")

server:
  auth:
    jwtSigningKey: $(yaml_quote "${server_jwt_secret}")
  config:
    ssh:
      host: $(yaml_quote "${server_ssh_host}")
      port: $(yaml_quote "${server_ssh_port}")
    gateway:
      domain: $(yaml_quote "${server_gateway_domain}")
      pathPrefix: $(yaml_quote "${server_gateway_path_prefix}")
    devbox:
      createDefaults:
        image: $(yaml_quote "${server_default_image}")
        storageLimit: $(yaml_quote "${server_storage_limit}")
        runtimeClassName: $(yaml_quote "${server_runtime_class}")

app:
  name: $(yaml_quote "${app_name}")

httpgate:
  ingress:
    disableHttps: $(yaml_quote "${disable_https}")
    hosts:
      - host: $(yaml_quote "*.${cloud_domain}")
        paths:
          - path: /
            pathType: Prefix
    tls:
      - hosts:
          - $(yaml_quote "*.${cloud_domain}")
        secretName: $(yaml_quote "${cert_secret_name}")

sshgate:
  sshHostKeySeed: $(yaml_quote "${ssh_host_key_seed}")
EOF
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

ensure_user_values_file
while IFS= read -r values_file; do
  app_values_files+=("${values_file}")
done < <(collect_user_values_files)

legacy_server_config="$(kubectl get configmap devbox-server-config -n devbox-server -o "jsonpath={.data.config\\.yaml}" 2>/dev/null || true)"
legacy_frontend_domain_secret="$(get_secret_data devbox-frontend devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)"
legacy_ssh_host_key_seed="$(get_configmap_data devbox-system sshgate SSH_HOST_KEY_SEED)"
legacy_server_jwt_secret="$(get_secret_data devbox-server devbox-server-jwt-key jwt-signing.key)"

cloud_domain="$(resolve_value "${cloudDomain:-${CLOUD_DOMAIN:-}}" "cloudDomain" "$(get_configmap_data sealos-system sealos-config cloudDomain)")"
cloud_domain="$(value_or_default "${cloud_domain}" "127.0.0.1.nip.io")"
cloud_port="$(resolve_value "${cloudPort:-${CLOUD_PORT:-}}" "cloudPort" "$(read_yaml_file_path '.global.http.httpsPort')")"
http_port="$(resolve_value "${httpPort:-${HTTP_PORT:-}}" "httpPort" "$(read_yaml_file_path '.global.http.httpPort')")"
cert_secret_name="$(resolve_value "${certSecretName:-${CERT_SECRET_NAME:-}}" "certSecretName" "$(read_yaml_file_path '.global.http.certSecretName')")"
cert_secret_name="$(value_or_default "${cert_secret_name}" "wildcard-cert")"
external_url="$(global_http_external_url "${cloud_domain}")"
disable_https="$(resolve_value "${disableHttps:-${DISABLE_HTTPS:-}}" "disableHttps" "")"
if [ -z "${disable_https}" ]; then
  if global_http_disable_https; then
    disable_https="true"
  else
    disable_https="false"
  fi
fi
tls_reject_unauthorized="$(read_node_tls_reject_unauthorized)"

registry_addr="$(resolve_value "${registryAddr:-${REGISTRY_ADDR:-}}" "registry.addr" "$(get_configmap_data sealos-system registry-config REGISTRY_ADDR)")"
registry_addr="$(value_or_default "${registry_addr}" "$(get_configmap_data sealos-system devbox-config registryAddress)")"
registry_addr="$(value_or_default "${registry_addr}" "sealos.hub:5000")"
registry_user="$(resolve_value "${registryUser:-${REGISTRY_USER:-}}" "registry.user" "$(get_configmap_data sealos-system registry-config ADMIN_USER)")"
registry_user="$(value_or_default "${registry_user}" "$(get_configmap_data sealos-system devbox-config registryUsername)")"
registry_password="$(resolve_value "${registryPassword:-${REGISTRY_PASSWORD:-}}" "registry.password" "$(get_configmap_data sealos-system registry-config ADMIN_PASSWORD)")"
registry_password="$(value_or_default "${registry_password}" "$(get_configmap_data sealos-system devbox-config registryPassword)")"
if [ -z "${registry_user}" ] || [ -z "${registry_password}" ]; then
  warn "registry user or password was not detected. Set registry.user and registry.password in ${USER_VALUES_FILE}, export REGISTRY_USER/REGISTRY_PASSWORD, or ensure sealos-system/registry-config contains ADMIN_USER and ADMIN_PASSWORD."
  exit 1
fi

database_url="$(resolve_value "${databaseUrl:-${DATABASE_URL:-}}" "platform.databaseUrl" "")"
if [ -z "${database_url}" ]; then
  global_database_url="$(get_configmap_data sealos-system sealos-config databaseGlobalCockroachdbURI)"
  if [ -n "${global_database_url}" ]; then
    database_url="$(printf '%s' "${global_database_url}" | sed 's/global/devboxdb/')"
  fi
fi
if [ -z "${database_url}" ]; then
  warn "databaseUrl was not detected. Set platform.databaseUrl in ${USER_VALUES_FILE} before relying on the frontend."
fi

region_uid="$(resolve_value "${regionUid:-${REGION_UID:-}}" "platform.regionUid" "$(get_configmap_data sealos-system sealos-config regionUID)")"
if [ -z "${region_uid}" ]; then
  warn "regionUID was not detected; set platform.regionUid in ${USER_VALUES_FILE} or the regionUID key in sealos-system/sealos-config."
  exit 1
fi

jwt_secret="$(resolve_value "${jwtSecret:-${JWT_SECRET:-}}" "platform.jwtSecret" "$(read_jwt_internal)")"
if [ -z "${jwt_secret}" ]; then
  warn "jwtSecret was not detected; set platform.jwtSecret in ${USER_VALUES_FILE} or ensure it can be read from the cluster configuration."
  exit 1
fi

server_jwt_secret="$(resolve_value "${serverJwtSigningKey:-${SERVER_JWT_SIGNING_KEY:-}}" "server.auth.jwtSigningKey" "${legacy_server_jwt_secret}")"
server_jwt_secret="$(value_or_default "${server_jwt_secret}" "${jwt_secret}")"

domain_challenge_secret="$(resolve_value "${devboxDomainChallengeSecret:-${DEVBOX_DOMAIN_CHALLENGE_SECRET:-}}" "frontend.env.domainChallengeSecret" "${legacy_frontend_domain_secret}")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(get_configmap_data sealos-system devbox-config domainChallengeSecret)")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(get_secret_data "${NAMESPACE}" devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)")"
domain_challenge_secret="$(value_or_default "${domain_challenge_secret}" "$(random_secret)")"

ssh_host_key_seed="$(resolve_value "${sshHostKeySeed:-${SSH_HOST_KEY_SEED:-}}" "sshgate.sshHostKeySeed" "${legacy_ssh_host_key_seed}")"
ssh_host_key_seed="$(value_or_default "${ssh_host_key_seed}" "$(get_configmap_data "${NAMESPACE}" sshgate SSH_HOST_KEY_SEED)")"

metrics_url="$(resolve_value "${metricsUrl:-${METRICS_URL:-}}" "frontend.env.metricsUrl" "$(get_configmap_data vm vmselect-vm-stack-victoria-metrics-k8s-stack prometheusURL)")"
metrics_url="$(value_or_default "${metrics_url}" "http://vmselect-vm-stack-victoria-metrics-k8s-stack.vm.svc.cluster.local:8481/select/0/prometheus")"
app_launchpad_url="$(resolve_value "${appLaunchpadUrl:-${APP_LAUNCHPAD_URL:-}}" "frontend.env.appLaunchpadUrl" "http://applaunchpad-frontend.applaunchpad-frontend.svc.cluster.local:3000/api/v1alpha")"
storage_limit="$(resolve_value "${storageLimit:-${STORAGE_LIMIT:-}}" "frontend.env.storageLimit" "20Gi")"
storage_default="$(resolve_value "${storageDefault:-${STORAGE_DEFAULT:-}}" "frontend.env.storageDefault" "20")"
enable_advanced_config="$(resolve_value "${enableAdvancedConfig:-${ENABLE_ADVANCED_CONFIG:-}}" "frontend.env.enableAdvancedConfig" "true")"
gpu_scheduler_mode="$(resolve_value "${gpuSchedulerMode:-${GPU_SCHEDULER_MODE:-}}" "frontend.env.gpuSchedulerMode" "native")"
gpu_enable="$(resolve_value "${gpuEnable:-${GPU_ENABLE:-}}" "frontend.env.gpuEnable" "false")"
billing_currency="$(read_yaml_file_path '.global.billing.currency')"
billing_currency="$(value_or_default "${billing_currency}" "cny")"

legacy_server_ssh_host="$(read_legacy_config_yaml_value "${legacy_server_config}" "ssh.host")"
legacy_server_ssh_port="$(read_legacy_config_yaml_value "${legacy_server_config}" "ssh.port")"
legacy_server_gateway_domain="$(read_legacy_config_yaml_value "${legacy_server_config}" "gateway.domain")"
legacy_server_gateway_path_prefix="$(read_legacy_config_yaml_value "${legacy_server_config}" "gateway.pathPrefix")"
legacy_server_default_image="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.image")"
legacy_server_storage_limit="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.storageLimit")"
legacy_server_runtime_class="$(read_legacy_config_yaml_value "${legacy_server_config}" "devbox.createDefaults.runtimeClassName")"

server_ssh_host="$(resolve_value "${serverSshHost:-${SERVER_SSH_HOST:-}}" "server.config.ssh.host" "${legacy_server_ssh_host}")"
server_ssh_host="$(value_or_default "${server_ssh_host}" "${cloud_domain}")"
server_ssh_port="$(resolve_value "${serverSshPort:-${SERVER_SSH_PORT:-}}" "server.config.ssh.port" "${legacy_server_ssh_port}")"
server_ssh_port="$(value_or_default "${server_ssh_port}" "2233")"
server_gateway_domain="$(resolve_value "${serverGatewayDomain:-${SERVER_GATEWAY_DOMAIN:-}}" "server.config.gateway.domain" "${legacy_server_gateway_domain}")"
server_gateway_domain="$(value_or_default "${server_gateway_domain}" "devbox-gateway.${cloud_domain}")"
server_gateway_path_prefix="$(resolve_value "${serverGatewayPathPrefix:-${SERVER_GATEWAY_PATH_PREFIX:-}}" "server.config.gateway.pathPrefix" "${legacy_server_gateway_path_prefix}")"
server_gateway_path_prefix="$(value_or_default "${server_gateway_path_prefix}" "/codex")"
server_default_image="$(resolve_value "${serverDefaultImage:-${SERVER_DEFAULT_IMAGE:-}}" "server.config.devbox.createDefaults.image" "${legacy_server_default_image}")"
server_default_image="$(value_or_default "${server_default_image}" "ghcr.io/labring-actions/devbox-runtime-expt/python-3.12:v2.5.0-zh-cn")"
server_storage_limit="$(resolve_value "${serverStorageLimit:-${SERVER_STORAGE_LIMIT:-}}" "server.config.devbox.createDefaults.storageLimit" "${legacy_server_storage_limit}")"
server_storage_limit="$(value_or_default "${server_storage_limit}" "${storage_limit}")"
server_runtime_class="$(resolve_value "${serverRuntimeClassName:-${SERVER_RUNTIME_CLASS_NAME:-}}" "server.config.devbox.createDefaults.runtimeClassName" "${legacy_server_runtime_class}")"
app_namespace="${FIXED_APP_NAMESPACE}"
app_name="$(resolve_value "${appName:-${APP_NAME:-}}" "app.name" "devbox")"
server_runtime_class="$(value_or_default "${server_runtime_class}" "devbox-runtime")"
runtime_values_file="$(mktemp)"
trap 'rm -f "${runtime_values_file}"' EXIT
write_runtime_values_file "${runtime_values_file}"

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

helm_values_args=(-f "${DEFAULT_VALUES_FILE}")
if [ -f "${GLOBAL_VALUES_FILE}" ]; then
  helm_values_args+=(-f "${GLOBAL_VALUES_FILE}")
fi
if [ -d "${USER_VALUES_DIR}" ]; then
  for values_file in "${app_values_files[@]}"; do
    helm_values_args+=(-f "${values_file}")
  done
fi
helm_values_args+=(-f "${runtime_values_file}")

helm_set_args=(
  --set-string "app.namespace=${FIXED_APP_NAMESPACE}"
  --set-string "platform.tlsRejectUnauthorized=${tls_reject_unauthorized}"
  --set-string "frontend.env.rootRuntimeNamespace=${NAMESPACE}"
)

helm_opts_arr=()
if [ -n "${HELM_OPTS}" ]; then
  # shellcheck disable=SC2206
  helm_opts_arr=(${HELM_OPTS})
fi

info "Installing chart ${CHART_DIR} into namespace ${NAMESPACE}; external root is ${external_url}"
helm upgrade -i "${RELEASE_NAME}" -n "${NAMESPACE}" --create-namespace "${CHART_DIR}" \
  "${helm_values_args[@]}" \
  "${helm_opts_arr[@]}" \
  "${helm_set_args[@]}" \
  --wait
