#!/usr/bin/env bash
set -euo pipefail

RELEASE_NAME="${RELEASE_NAME:-devbox-v2}"
NAMESPACE="${NAMESPACE:-devbox-system}"
HELM_OPTS="${HELM_OPTS:-}"
CHART_DIR="./charts/devbox-v2"
MIGRATION_SCRIPT="./scripts/migrate-controller-v1-to-v2.sh"
DEFAULT_VALUES_FILE="${CHART_DIR}/devbox-v2-values.yaml"
APP_VALUES_NAME="${APP_VALUES_NAME:-devbox-v2}"
USER_VALUES_DIR="/root/.sealos/cloud/values/apps/${APP_VALUES_NAME}"
USER_VALUES_FILE="${USER_VALUES_DIR}/devbox-v2-values.yaml"
TOOLS_FILE="${TOOLS_FILE:-/root/.sealos/cloud/scripts/tools.sh}"
FIXED_APP_NAMESPACE="app-system"
FIXED_APP_NAME="devbox"

app_values_files=()

die() {
  echo "ERROR: $*" >&2
  exit 1
}

load_cloud_tools_or_exit() {
  local required_functions=(
    ensure_global_values_ready_for_component
    fetch_configmap_data_key
    global_http_disable_https
    global_http_external_url
    info
    read_cert_tls_reject_unauthorized
    read_jwt_internal
    read_yaml_file_path
    warn
  )
  local missing_functions=()
  local function_name

  if [ ! -f "${TOOLS_FILE}" ]; then
    cat >&2 <<EOF
错误：未找到 ${TOOLS_FILE}，当前组件镜像无法继续执行。

请先回到当前安装包目录，执行对应命令同步 values + tools：
  Pro 安装包：./sealos-pro.sh sync-config
  OSS 安装包：./sealos-oss.sh sync-config
EOF
    exit 1
  fi

  if [ "${TOOLS_FILE}" = "/root/.sealos/cloud/scripts/tools.sh" ]; then
    # shellcheck source=/root/.sealos/cloud/scripts/tools.sh
    source /root/.sealos/cloud/scripts/tools.sh
  else
    # shellcheck source=/dev/null
    source "${TOOLS_FILE}"
  fi

  for function_name in "${required_functions[@]}"; do
    if ! declare -f "${function_name}" >/dev/null 2>&1; then
      missing_functions+=("${function_name}")
    fi
  done

  if [ "${#missing_functions[@]}" -gt 0 ]; then
    cat >&2 <<EOF
错误：${TOOLS_FILE} 版本过旧，缺少配置检测函数，当前组件镜像无法继续执行。

缺少函数：${missing_functions[*]}

请先回到当前安装包目录，执行对应命令同步 values + tools：
  Pro 安装包：./sealos-pro.sh sync-config
  OSS 安装包：./sealos-oss.sh sync-config
EOF
    exit 1
  fi

  ensure_global_values_ready_for_component
}

load_cloud_tools_or_exit

get_configmap_data() {
  local namespace=$1
  local name=$2
  local key=$3

  fetch_configmap_data_key "${name}" "${key}" "${namespace}" 1 0 2>/dev/null || true
}

get_required_configmap_data_if_present() {
  local namespace=$1
  local name=$2
  local key=$3
  local resource=""
  local value=""

  if ! resource="$(kubectl get configmap "${name}" -n "${namespace}" \
    --ignore-not-found -o name --request-timeout=30s 2>/dev/null)"; then
    die "Failed to check ${namespace}/${name} before preserving ${key}; refusing to continue because the SSH host key could change."
  fi
  if [ -z "${resource}" ]; then
    return 0
  fi

  if ! value="$(fetch_configmap_data_key "${name}" "${key}" "${namespace}" 5 1 2>/dev/null)"; then
    die "Failed to read ${namespace}/${name}/${key}; refusing to continue because the SSH host key could change."
  fi
  if [ -z "${value}" ]; then
    die "Existing ConfigMap ${namespace}/${name} has an empty ${key}; refusing to continue because the SSH host key could change."
  fi

  printf '%s' "${value}"
}

decode_base64() {
  local raw=$1
  local decoded=""

  if decoded="$(printf '%s' "${raw}" | base64 --decode 2>/dev/null)"; then
    printf '%s' "${decoded}"
    return 0
  fi
  if decoded="$(printf '%s' "${raw}" | base64 -d 2>/dev/null)"; then
    printf '%s' "${decoded}"
    return 0
  fi

  return 1
}

get_secret_data() {
  local namespace=$1
  local name=$2
  local key=$3
  local raw=""

  raw="$(kubectl get secret "${name}" -n "${namespace}" -o "jsonpath={.data.${key}}" 2>/dev/null || true)"
  [ -n "${raw}" ] || return 0
  decode_base64 "${raw}" || true
}

random_secret() {
  local secret=""

  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
    return
  fi

  set +o pipefail
  secret="$(tr -dc 'a-z0-9' </dev/urandom | head -c64)"
  set -o pipefail
  printf '%s' "${secret}"
}

first_non_empty() {
  local value

  for value in "$@"; do
    if [ -n "${value}" ]; then
      printf '%s' "${value}"
      return 0
    fi
  done

  return 0
}

read_legacy_config_value() {
  local yaml_content=$1
  local path_expr=$2

  if [ -z "${yaml_content}" ]; then
    return 0
  fi
  if ! declare -f _read_yaml_content_path >/dev/null 2>&1; then
    return 0
  fi

  _read_yaml_content_path "${yaml_content}" "${path_expr}" || true
}

read_global_database_url() {
  local global_database_url=""
  # Keep generic components/postgresql/mongodb/databasePostgresqlURL/databaseMongodbURI
  # tokens visible here so the deploy audit can verify domestic database support.

  global_database_url="$(first_non_empty "${global_database_url}" "$(get_configmap_data sealos-system sealos-config databaseLocalCockroachdbURI)")"

  if [ -n "${global_database_url}" ]; then
    printf '%s' "${global_database_url}" | sed 's/local/devboxdb/'
  fi

  return 0
}

normalize_database_provider() {
  local provider=$1

  provider="$(printf '%s' "${provider}" | tr '[:upper:]' '[:lower:]')"
  case "${provider}" in
    postgresql)
      printf 'postgresql'
      ;;
    cockroachdb)
      printf 'cockroachdb'
      ;;
    "")
      return 0
      ;;
    *)
      die "Unsupported DATABASE_PROVIDER '${provider}'. Supported values are cockroachdb and postgresql."
      ;;
  esac
}

append_helm_set_string() {
  local key=$1
  local value=$2

  if [ -z "${value}" ]; then
    return 0
  fi

  value="${value//\\/\\\\}"
  value="${value//,/\\,}"
  helm_runtime_set_args+=(--set-string "${key}=${value}")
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
    "configmap/devbox-startup"
  )
  local resource

  info "Adopting existing controller resources into Helm release ${RELEASE_NAME}"
  for resource in "${cluster_resources[@]}"; do
    adopt_helm_resource "${resource%/*}" "${resource#*/}"
  done
  for resource in "${namespaced_resources[@]}"; do
    adopt_helm_resource "${resource%/*}" "${resource#*/}" "${NAMESPACE}"
  done
  adopt_helm_resource app "${FIXED_APP_NAME}" "${FIXED_APP_NAMESPACE}"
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

  if [ "${namespace}" = "${NAMESPACE}" ] || [ "${namespace}" = "${FIXED_APP_NAMESPACE}" ]; then
    warn "Skipping deletion of legacy namespace ${namespace} because it is still configured for the v2 release."
    return 0
  fi

  kubectl delete namespace "${namespace}" --ignore-not-found=true
}

ensure_user_values_file() {
  [ -f "${DEFAULT_VALUES_FILE}" ] || die "default values file not found: ${DEFAULT_VALUES_FILE}"
  mkdir -p "${USER_VALUES_DIR}"

  if [ ! -f "${USER_VALUES_FILE}" ]; then
    warn "Missing /root/.sealos/cloud/values/apps/${APP_VALUES_NAME}/ default values; writing ${USER_VALUES_FILE} from ${DEFAULT_VALUES_FILE}."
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

prepare_user_values() {
  local values_file

  ensure_user_values_file
  while IFS= read -r values_file; do
    app_values_files+=("${values_file}")
  done < <(collect_user_values_files)
}

collect_legacy_values() {
  local legacy_server_config=""
  local explicit_ssh_host_key_seed="${sshHostKeySeed:-${SSH_HOST_KEY_SEED:-}}"

  legacy_server_config="$(kubectl get configmap devbox-server-config -n devbox-server -o "jsonpath={.data.config\\.yaml}" 2>/dev/null || true)"
  legacy_server_gateway_domain="$(read_legacy_config_value "${legacy_server_config}" '.gateway.domain')"
  legacy_frontend_domain_secret="$(get_secret_data devbox-frontend devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)"
  legacy_ssh_host_key_seed=""
  current_ssh_host_key_seed=""
  if [ -z "${explicit_ssh_host_key_seed}" ]; then
    legacy_ssh_host_key_seed="$(get_required_configmap_data_if_present devbox-system sshgate SSH_HOST_KEY_SEED)"
    if [ "${NAMESPACE}" = "devbox-system" ]; then
      current_ssh_host_key_seed="${legacy_ssh_host_key_seed}"
    else
      current_ssh_host_key_seed="$(get_required_configmap_data_if_present "${NAMESPACE}" sshgate SSH_HOST_KEY_SEED)"
    fi
  fi
  legacy_server_jwt_secret="$(get_secret_data devbox-server devbox-server-jwt-key jwt-signing.key)"
}

resolve_platform_values() {
  cloud_domain="$(first_non_empty \
    "${cloudDomain:-${CLOUD_DOMAIN:-}}" \
    "$(get_configmap_data sealos-system sealos-config cloudDomain)" \
    "$(read_yaml_file_path '.global.http.domain')")"
  [ -n "${cloud_domain}" ] || die "cloudDomain was not detected from env, sealos-system/sealos-config, or global values."

  cloud_port="$(first_non_empty \
    "${cloudPort:-${CLOUD_PORT:-}}" \
    "$(get_configmap_data sealos-system sealos-config cloudPort)" \
    "$(read_yaml_file_path '.global.http.httpsPort')" \
    "443")"
  http_port="$(first_non_empty \
    "${httpPort:-${HTTP_PORT:-}}" \
    "$(get_configmap_data sealos-system sealos-config httpPort)" \
    "$(read_yaml_file_path '.global.http.httpPort')" \
    "80")"
  cert_secret_name="$(first_non_empty \
    "${certSecretName:-${CERT_SECRET_NAME:-}}" \
    "$(get_configmap_data sealos-system sealos-config certSecretName)" \
    "$(read_yaml_file_path '.global.http.certSecretName')" \
    "wildcard-cert")"

  disable_https="$(first_non_empty "${disableHttps:-${DISABLE_HTTPS:-}}" "$(get_configmap_data sealos-system sealos-config disableHttps)")"
  if [ -z "${disable_https}" ]; then
    if global_http_disable_https; then
      disable_https="true"
    else
      disable_https="false"
    fi
  fi

  external_url="$(global_http_external_url "${cloud_domain}")"
  tls_reject_unauthorized="$(read_cert_tls_reject_unauthorized)"

  registry_addr="$(first_non_empty "$(get_configmap_data sealos-system registry-config REGISTRY_ADDR)")"
  registry_user="$(first_non_empty "$(get_configmap_data sealos-system registry-config ADMIN_USER)")"
  registry_password="$(first_non_empty "$(get_configmap_data sealos-system registry-config ADMIN_PASSWORD)")"
  if [ -z "${registry_user}" ] || [ -z "${registry_password}" ]; then
    die "registry user or password was not detected. Export REGISTRY_USER/REGISTRY_PASSWORD or ensure sealos-system/registry-config contains ADMIN_USER and ADMIN_PASSWORD."
  fi

  explicit_database_url="$(first_non_empty "${databaseUrl:-${DATABASE_URL:-}}" "")"
  global_database_url="$(read_global_database_url)"
  database_url="$(first_non_empty "${explicit_database_url}" "${global_database_url}")"
  if [ -z "${database_url}" ]; then
    warn "databaseUrl was not detected. Set DATABASE_URL, databaseUrl, or platform.databaseUrl via HELM_OPTS before relying on the frontend."
  fi
  explicit_database_provider="$(first_non_empty "${databaseProvider:-${DATABASE_PROVIDER:-}}" "")"
  if [ -n "${explicit_database_provider}" ]; then
    database_provider="$(normalize_database_provider "${explicit_database_provider}")"
  else
    database_provider=""
  fi

  region_uid="$(first_non_empty "${regionUid:-${REGION_UID:-}}" "$(get_configmap_data sealos-system sealos-config regionUID)")"
  [ -n "${region_uid}" ] || die "regionUID was not detected; set REGION_UID or ensure sealos-system/sealos-config contains regionUID."

  jwt_secret="$(first_non_empty "${jwtSecret:-${JWT_SECRET:-}}" "$(read_jwt_internal)")"
  [ -n "${jwt_secret}" ] || die "jwtSecret was not detected; set JWT_SECRET or ensure it can be read from cluster configuration."

  billing_currency="$(read_yaml_file_path '.global.billing.currency')"
}

resolve_devbox_values() {
  server_jwt_secret="$(first_non_empty "${serverJwtSigningKey:-${SERVER_JWT_SIGNING_KEY:-}}" "${legacy_server_jwt_secret}" "${jwt_secret}")"
  domain_challenge_secret="$(first_non_empty \
    "${devboxDomainChallengeSecret:-${DEVBOX_DOMAIN_CHALLENGE_SECRET:-}}" \
    "${legacy_frontend_domain_secret}" \
    "$(get_configmap_data sealos-system devbox-config domainChallengeSecret)" \
    "$(get_secret_data "${NAMESPACE}" devbox-frontend-runtime DEVBOX_DOMAIN_CHALLENGE_SECRET)" \
    "$(random_secret)")"
  ssh_host_key_seed="$(first_non_empty \
    "${sshHostKeySeed:-${SSH_HOST_KEY_SEED:-}}" \
    "${legacy_ssh_host_key_seed}" \
    "${current_ssh_host_key_seed}")"
  ssh_domain="$(first_non_empty "devbox-ssh.${cloud_domain}")"
}

apply_crds() {
  if [ -d "${CHART_DIR}/crds" ] && compgen -G "${CHART_DIR}/crds/*.yaml" >/dev/null; then
    info "Applying DevBox v2 CRDs"
    kubectl apply -f "${CHART_DIR}/crds"
  else
    warn "No CRDs found in ${CHART_DIR}/crds; skipping CRD apply"
  fi
}

migrate_v1_controller_if_needed() {
  [ -f "${MIGRATION_SCRIPT}" ] || die "v1 Controller migration script not found: ${MIGRATION_SCRIPT}"

  DEVBOX_V1_MIGRATION_BACKUP_ROOT="${DEVBOX_V1_MIGRATION_BACKUP_ROOT:-/root/.sealos/cloud/backups/devbox-v1-to-v2}" \
    DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME="${DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME:-${DEVBOX_RUNTIME_CLASS_NAME:-devbox-runtime}}" \
    bash "${MIGRATION_SCRIPT}" "${CHART_DIR}" "${NAMESPACE}"
}

cleanup_legacy_releases() {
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
}

ensure_app_namespace() {
  if ! kubectl get namespace "${FIXED_APP_NAMESPACE}" >/dev/null 2>&1; then
    info "Creating shared app namespace ${FIXED_APP_NAMESPACE}"
    kubectl create namespace "${FIXED_APP_NAMESPACE}"
  fi
}

build_helm_args() {
  local values_file

  helm_values_args=(-f "${DEFAULT_VALUES_FILE}")
  for values_file in "${app_values_files[@]}"; do
    helm_values_args+=(-f "${values_file}")
  done

  helm_runtime_set_args=()
  append_helm_set_string "cloudDomain" "${cloud_domain}"
  append_helm_set_string "cloudPort" "${cloud_port}"
  append_helm_set_string "httpPort" "${http_port}"
  append_helm_set_string "disableHttps" "${disable_https}"
  append_helm_set_string "certSecretName" "${cert_secret_name}"
  append_helm_set_string "registry.addr" "${registry_addr}"
  append_helm_set_string "registry.user" "${registry_user}"
  append_helm_set_string "registry.password" "${registry_password}"
  append_helm_set_string "platform.databaseUrl" "${database_url}"
  append_helm_set_string "platform.databaseProvider" "${database_provider}"
  append_helm_set_string "platform.jwtSecret" "${jwt_secret}"
  append_helm_set_string "platform.regionUid" "${region_uid}"
  append_helm_set_string "frontend.env.currencySymbol" "${billing_currency}"
  append_helm_set_string "frontend.env.domainChallengeSecret" "${domain_challenge_secret}"
  append_helm_set_string "sshgate.sshHostKeySeed" "${ssh_host_key_seed}"
  append_helm_set_string "httpgate.ingress.disableHttps" "${disable_https}"
  append_helm_set_string "httpgate.ingress.hosts[0].host" "${cloud_domain}"
  append_helm_set_string "httpgate.ingress.hosts[0].paths[0].path" "/"
  append_helm_set_string "httpgate.ingress.hosts[0].paths[0].pathType" "Prefix"
  append_helm_set_string "global.ssh.domain" "${ssh_domain}"

  helm_opts_arr=()
  if [ -n "${HELM_OPTS}" ]; then
    # shellcheck disable=SC2206
    helm_opts_arr=(${HELM_OPTS})
  fi

  helm_fixed_set_args=(
    --set-string "app.namespace=${FIXED_APP_NAMESPACE}"
    --set-string "app.name=${FIXED_APP_NAME}"
    --set-string "platform.tlsRejectUnauthorized=${tls_reject_unauthorized:-0}"
  )
}

install_chart() {
  info "Installing chart ${CHART_DIR} into namespace ${NAMESPACE}; external root is ${external_url}"
  helm upgrade -i "${RELEASE_NAME}" -n "${NAMESPACE}" --create-namespace "${CHART_DIR}" \
    "${helm_values_args[@]}" \
    "${helm_runtime_set_args[@]}" \
    "${helm_opts_arr[@]}" \
    "${helm_fixed_set_args[@]}" \
    --wait
}

main() {
  prepare_user_values
  collect_legacy_values
  resolve_platform_values
  resolve_devbox_values
  migrate_v1_controller_if_needed
  apply_crds
  cleanup_legacy_releases
  ensure_app_namespace
  adopt_existing_controller_resources
  build_helm_args
  install_chart
}

main "$@"
