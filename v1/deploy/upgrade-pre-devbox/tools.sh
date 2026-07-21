
#!/bin/bash

timestamp() {
  date +"%Y-%m-%d %T"
}

error() {
  flag=$(timestamp)
  echo -e "\033[31m ERROR [$flag] >> $* \033[0m"
  exit 1
}

info() {
  flag=$(timestamp)
  echo -e "\033[36m INFO [$flag] >> $* \033[0m"
}

warn() {
  flag=$(timestamp)
  echo -e "\033[33m WARN [$flag] >> $* \033[0m"
}

debug() {
  flag=$(timestamp)
  echo -e "\033[35m DEBUG [$flag] >> $* \033[0m"
}

print() {
  flag=$(timestamp)
  echo -e "\033[1;32m\033[1m INFO [$flag] >> $* \033[0m"
}

print_duration() {
  local start_time=$1
  # shellcheck disable=SC2155
  local end_time=$(date +%s)
  local duration=$((end_time - start_time))
  echo -e "\033[1;34m\033[1m INFO [$(timestamp)] >> Duration: $duration seconds \033[0m"
}

wait_cluster_ready() {
    while true; do
        if kubectl get nodes | grep "NotReady" &> /dev/null; then
           warn "Waiting for all nodes to be Ready..."
           sleep 3
        else
           break
        fi
    done
}

# Print supported environment variables and usage (triggered by -h or --help)
print_env_help() {
  cat <<'HELP'
Supported configuration:

Cluster / runtime / network
  Cluster topology, CIDRs, SSH, runtime storage, and Cilium are read from /root/.sealos/cloud/values/global.yaml at global.cluster, global.runtime, and global.network.cilium.

Cloud / TLS
  Install dry-run is read from /root/.sealos/cloud/values/global.yaml at global.install.dryRun.
  Cloud domain and ports are read from /root/.sealos/cloud/values/global.yaml at global.http.
  TLS certificate mode is read from /root/.sealos/cloud/values/global.yaml at global.cert.
  Supported global.cert.mode values: acme, https, self-signed, offline.
  For https mode, set global.cert.certFile and global.cert.keyFile to absolute paths.

Object storage / billing / feature
  MinIO storage size is read from /root/.sealos/cloud/values/global.yaml at global.objectStorage.minio.storageSize.
  Registry storage is read from global.objectStorage.registry. Supported storageType values: filesystem, s3.
  Backup repository storage is read from global.objectStorage.backuprepo. Set native=true to skip Sealos management; storageType supports minio, s3.
  Database backup storage is read from global.objectStorage.databaseBackup. Set native=true to skip Sealos management; storageType supports minio, s3.
  For registry S3, set global.objectStorage.registry.s3.bucket/accessKey/secretKey/region/endpoint.
  For backup repository S3, set global.objectStorage.backuprepo.provider/bucket/accessKey/secretKey/region/endpoint/volumeCapacity.
  For database backup S3, set global.objectStorage.databaseBackup.bucket/prefix/accessKey/secretKey/region/endpoint.
  Billing currency is read from /root/.sealos/cloud/values/global.yaml at global.billing.currency.
  Database version is read from /root/.sealos/cloud/values/global.yaml at global.featureConfigs.database.version (default: v23.1.11)
  Feature list is read from /root/.sealos/cloud/values/global.yaml at global.featureConfigs.enabledFeatures.

Usage examples
  Edit /root/.sealos/cloud/values/global.yaml and install:
     ./sealos-pro.sh install

  Re-render dynamic defaults (auto domain from hostname -I):
     ./sealos-pro.sh install --default

  Non-interactive install:
     ./sealos-pro.sh install --default --yes

Configuration file rules
  - /root/.sealos/cloud/values/global.yaml must exist for normal install.
  - Installation settings are read from /root/.sealos/cloud/values/global.yaml.
  - Component Helm overrides are read from /root/.sealos/cloud/values/default/<component>/<file>.yaml when present.
  - install --default refreshes local values/global.yaml global.http.domain and syncs it to /root/.sealos/cloud/values/global.yaml.
  - install --yes or install -y skips the interactive confirmation prompt.
  - OpenEBS storage and LVM volume groups are read from /root/.sealos/cloud/values/global.yaml at global.storage.openebs.
  - OpenEBS NFS StorageClass settings are not read from global.yaml.
  - External NFS CSI driver defaults are read from values/default/openebs/nfs-csi-values.yaml, but storageClass.create is forced to false during install.
  - OpenEBS built-in NFS provisioner settings are read from values/default/openebs/openebs-values.yaml.

Image handling
  Missing images are detected with a pre-flight inspect when an optional image reference is provided; unavailable components are skipped with warnings and summarized after installation.


Security note
  Do not run random scripts from the internet. Prefer reviewing the script and using exported env vars or secret managers for sensitive values.
HELP
}

: "${DEPLOYED_COUNT:=0}"
: "${SKIPPED_COUNT:=0}"
if ! declare -p DEPLOYED_IMAGES >/dev/null 2>&1; then
  declare -a DEPLOYED_IMAGES=()
fi
if ! declare -p SKIPPED_IMAGES >/dev/null 2>&1; then
  declare -a SKIPPED_IMAGES=()
fi
if ! declare -p SKIPPED_REASONS >/dev/null 2>&1; then
  declare -a SKIPPED_REASONS=()
fi
if ! declare -p IMAGE_PULL_CACHE >/dev/null 2>&1; then
  declare -A IMAGE_PULL_CACHE=()
fi

sealos_cloud_config_dir="/root/.sealos/cloud"

render_default_domain() {
  local default_ip
  default_ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
  if [[ -z "${default_ip}" ]]; then
    default_ip="127.0.0.1"
  fi
  echo "${default_ip}.nip.io"
}

update_global_http_domain() {
  local default_domain="$1"
  local global_file="${2:-./values/global.yaml}"
  local yq_bin="${YQ_BIN:-}"

  if [[ ! -f "${global_file}" ]]; then
    error "${global_file} not found. Cannot update global.http.domain."
  fi
  if [[ ! -x "${yq_bin}" ]]; then
    yq_bin="$(command -v yq || true)"
  fi
  if [[ -z "${yq_bin}" ]]; then
    error "yq not found. Cannot update global.http.domain."
  fi

  "${yq_bin}" e -i ".global.http.domain = \"${default_domain}\"" "${global_file}"
}

sync_local_values_to_cloud() {
  local values_dir="${1:-./values}"
  local target_dir="${2:-/root/.sealos/cloud/values}"

  if [[ ! -d "${values_dir}" ]]; then
    error "${values_dir} not found. Cannot sync global values."
  fi
  mkdir -p "${target_dir}"
  cp -rvf "${values_dir}/." "${target_dir}/"
}

helm_default_values() {
  local component="${1:-}"
  local values_file="${2:-values.yaml}"
  local source_file="${3:-}"
  local file="/root/.sealos/cloud/values/default/${component}/${values_file}"

  if [[ -z "${component}" || -z "${values_file}" ]]; then
    return 0
  fi
  if [[ ! -f "${file}" && -n "${source_file}" ]]; then
    warn "未找到组件 Helm values: ${file}，请先在安装包目录执行 sync-config 或重新运行 sync-images.sh 同步 ${source_file}。" >&2
  fi
  if [[ -f "${file}" ]]; then
    printf ' -f %s' "${file}"
  fi
}

sync_default_global_values() {
  local default_domain
  default_domain="$(render_default_domain)"
  update_global_http_domain "${default_domain}"
  sync_local_values_to_cloud
  info "values/global.yaml updated and synced with rendered default: global.http.domain=${default_domain}"
}

print_component_config_sync_required() {
  local global_values_file="${SEALOS_GLOBAL_VALUES_FILE:-/root/.sealos/cloud/values/global.yaml}"

  cat >&2 <<EOF
错误：未找到 ${global_values_file}，当前组件镜像无法继续执行。

当前版本已经不再使用镜像内置 sealos.env。
如果这是旧版本升级环境，请先回到当前安装包目录，完成一次配置迁移和同步：

  1. 将旧 sealos.env 转换为 values/global.yaml

     Pro 安装包：
       ./sealos-pro.sh convert <旧sealos.env路径> --output ${global_values_file}

     OSS 安装包：
       ./sealos-oss.sh convert <旧sealos.env路径> --output ${global_values_file}

  2. 同步 values + tools，并通过 start-registry.sh 修复本地运行环境

     Pro 安装包：
       ./sealos-pro.sh sync-config

     OSS 安装包：
       ./sealos-oss.sh sync-config

  3. 重新执行当前组件镜像
       sealos run <当前组件镜像>

如果没有旧 sealos.env，请先手动创建 ${global_values_file}，再执行对应安装包的 sync-config。
EOF
}

ensure_global_values_ready_for_component() {
  local global_values_file="${SEALOS_GLOBAL_VALUES_FILE:-/root/.sealos/cloud/values/global.yaml}"

  if [[ -f "${global_values_file}" ]]; then
    return 0
  fi

  print_component_config_sync_required
  exit 1
}

sync_runtime_config_files() {
  local root_dir="${1:-$(pwd)}"
  local target_dir="${2:-/root/.sealos/cloud}"
  local values_source="${root_dir}/values"
  local values_target="${target_dir}/values"
  local entry
  local base

  mkdir -p "${target_dir}/etc" "${target_dir}/scripts" "${target_dir}/bin" "${values_target}"

  if [[ ! -d "${root_dir}/scripts" ]]; then
    error "scripts directory not found: ${root_dir}/scripts"
  fi
  if [[ ! -f "${root_dir}/scripts/tools.sh" ]]; then
    error "tools.sh not found: ${root_dir}/scripts/tools.sh"
  fi
  cp -a "${root_dir}/scripts/." "${target_dir}/scripts/"
  find "${target_dir}/scripts" -type f -name "*.sh" -exec chmod +x {} \;

  rm -f "${target_dir}/sealos.env"

  if [[ -d "${root_dir}/etc" ]]; then
    cp -a "${root_dir}/etc/." "${target_dir}/etc/"
  fi
  if [[ -d "${root_dir}/bin" ]]; then
    cp -a "${root_dir}/bin/." "${target_dir}/bin/"
  fi
  if [[ -f "${target_dir}/bin/yq" ]]; then
    chmod a+x "${target_dir}/bin/yq"
  fi

  if [[ -d "${values_source}" ]]; then
    for entry in "${values_source}"/* "${values_source}"/.[!.]* "${values_source}"/..?*; do
      [[ -e "${entry}" ]] || continue
      base="$(basename "${entry}")"
      if [[ "${base}" == "global.yaml" ]]; then
        continue
      fi
      cp -a "${entry}" "${values_target}/"
    done
  fi

  info "Sealos cloud runtime files synchronized to ${target_dir}."
}

sync_sealos_config_configmap() {
  local target_dir="${1:-/root/.sealos/cloud}"
  local global_values_file="${target_dir}/values/global.yaml"
  local namespace="sealos-system"
  local sealos_configmap_name="sealos-config"
  local sealos_cloud_domain
  local sealos_cloud_port
  local sealos_http_port
  local sealos_disable_https

  ensure_global_values_file "${global_values_file}"
  if ! command -v kubectl >/dev/null 2>&1; then
    error "kubectl not found. Cannot sync sealos-config ConfigMap."
  fi

  kubectl create namespace "${namespace}" --dry-run=client -o yaml | kubectl apply -f -
  ensure_configmap_exists "${namespace}" "${sealos_configmap_name}"

  sealos_cloud_domain="$(read_yaml_file_path '.global.http.domain')"
  sealos_cloud_port="$(read_yaml_file_path '.global.http.httpsPort')"
  sealos_http_port="$(read_yaml_file_path '.global.http.httpPort')"
  sealos_disable_https="$(read_yaml_file_path '.global.http.disableHttps')"

  set_cm_value "${namespace}" "${sealos_configmap_name}" "cloudDomain" "${sealos_cloud_domain}"
  set_cm_value "${namespace}" "${sealos_configmap_name}" "cloudPort" "${sealos_cloud_port}"
  set_cm_value "${namespace}" "${sealos_configmap_name}" "httpPort" "${sealos_http_port}"
  set_cm_value "${namespace}" "${sealos_configmap_name}" "disableHttps" "${sealos_disable_https}"
  info "Synced global.http settings to ConfigMap ${namespace}/${sealos_configmap_name}."
}

sync_network_config_configmap() {
  local target_dir="${1:-/root/.sealos/cloud}"
  local global_values_file="${target_dir}/values/global.yaml"
  local namespace="sealos-system"
  local network_configmap_name="network-config"
  local dnsmasq_ip

  ensure_global_values_file "${global_values_file}"
  if ! command -v kubectl >/dev/null 2>&1; then
    error "kubectl not found. Cannot sync network-config ConfigMap."
  fi

  kubectl create namespace "${namespace}" --dry-run=client -o yaml | kubectl apply -f -
  dnsmasq_ip="$(read_yaml_file_path '.global.dnsmasqIP // ""' | xargs)"

  if [[ -n "${dnsmasq_ip}" ]]; then
    set_cm_value "${namespace}" "${network_configmap_name}" "DNSMASQ_IP" "${dnsmasq_ip}"
    info "Synced global.dnsmasqIP to ConfigMap ${namespace}/${network_configmap_name}.DNSMASQ_IP."
  else
    kubectl -n "${namespace}" patch configmap "${network_configmap_name}" --type json \
      -p '[{"op":"remove","path":"/data/DNSMASQ_IP"}]' >/dev/null 2>&1 || true
    info "global.dnsmasqIP is empty; skip syncing ConfigMap ${namespace}/${network_configmap_name}.DNSMASQ_IP."
  fi
}

sync_global_derived_configmaps() {
  local target_dir="${1:-/root/.sealos/cloud}"

  sync_sealos_config_configmap "${target_dir}"
  sync_network_config_configmap "${target_dir}"
}

sync_runtime_config_to_cluster() {
  local root_dir="${1:-$(pwd)}"
  local target_dir="${2:-/root/.sealos/cloud}"

  ensure_global_values_file "${target_dir}/values/global.yaml"
  sync_runtime_config_files "${root_dir}" "${target_dir}"
  sync_sealos_config_configmap "${target_dir}"
  sync_network_config_configmap "${target_dir}"
}

ensure_global_values_file() {
  local yaml_file="${1:-/root/.sealos/cloud/values/global.yaml}"

  if [[ ! -f "${yaml_file}" ]]; then
    error "${yaml_file} not found. Please create it first or run install --default to sync the local values/global.yaml template."
  fi
}

get_install_dry_run() {
  local dry_run="${INSTALL_DRY_RUN:-}"
  if [[ -z "$dry_run" ]]; then
    dry_run="$(read_yaml_file_path '.global.install.dryRun')"
  fi
  echo "${dry_run:-false}"
}

run_and_log() {
  local cmd="$1"
  local sealos_cloud_config_dir="${sealos_cloud_config_dir}"
  local dry_run
  dry_run="$(get_install_dry_run)"
  if bool_is_true "${dry_run}"; then
    info "[Dry Run] Command skipped: $cmd"
    return 0
  fi
  echo "$(date '+%Y-%m-%d %H:%M:%S') $cmd" >> "$sealos_cloud_config_dir/install.log"
  eval "$cmd"
  debug "[Step] Command completed: $cmd"
}

run_and_log_graceful() {
  local d="$1"
  local cmd="$2"
  local image_ref="${3:-}"
  local dry_run
  dry_run="$(get_install_dry_run)"
  if [[ -n "$image_ref" ]]; then
    if bool_is_true "${dry_run}"; then
      info "[Dry Run] Image availability check skipped for - $image_ref"
      run_and_log "$cmd"
      return 0
    fi
    set +e
    sealos inspect "docker://$image_ref" >/dev/null
    # shellcheck disable=SC2116
    code=$(echo $?)
    # shellcheck disable=SC2181
    warn "Checking image availability - $image_ref; exit code: $code"
    if [[ $code -ne 0 ]]; then
      warn "Image not found, skipping deployment - $image_ref"
      return
    fi
    set -e
    info "Image found, proceeding with deployment - $image_ref"
    run_and_log "$cmd"
    return
  fi
  run_and_log "$cmd"
  return
}

cloud_commit_env_key() {
  local component="$1"
  printf 'SEALOS_CLOUD_COMMIT_%s\n' "$(echo "$component" | tr '[:lower:]-' '[:upper:]_')"
}

cloud_image_ref() {
  local registry_prefix="$1"
  local component="$2"
  local commit_key
  local commit_value

  commit_key="$(cloud_commit_env_key "$component")"
  commit_value="${!commit_key:-}"
  if [[ -n "$commit_value" ]]; then
    printf '%s/%s:%s' "$registry_prefix" "$component" "$commit_value"
    return
  fi

  if [[ "${SEALOS_CLOUD_VERSION:-}" == "latest" || "${SEALOS_CLOUD_VERSION:-}" == "latest-commit" || "${SEALOS_CLOUD_VERSION:-}" == *-latest ]]; then
    error "Missing ${commit_key} in etc/version.conf for cloud component ${component}."
  fi

  printf '%s/%s:%s' "$registry_prefix" "$component" "${SEALOS_CLOUD_VERSION}"
}

run_cloud_component() {
  local registry_prefix="$1"
  local component="$2"
  shift 2

  local image_ref
  image_ref="$(cloud_image_ref "$registry_prefix" "$component")"
  run_and_log_graceful "sealos run -f ${image_ref}$*" "$image_ref"
}

is_absolute_path() {
    [[ "$1" = /* ]]
}


fetch_configmap_field() {
    local name=$1
    local jsonpath=$2
    local namespace=${3:-sealos-system}
    local retries=${4:-5}
    local delay=${5:-3}
    local value=""
    for ((attempt=1; attempt<=retries; attempt++)); do
        value=$(kubectl get configmap "${name}" -n "${namespace}" -o "jsonpath=${jsonpath}" --request-timeout=30s 2>/dev/null)
        if [[ -n "${value}" ]]; then
            printf '%s' "${value}"
            return 0
        fi
        sleep "${delay}"
    done
    return 1
}

fetch_configmap_data_key() {
    local name=$1
    local data_key=$2
    local namespace=${3:-sealos-system}
    local retries=${4:-5}
    local delay=${5:-3}
    local escaped_key="${data_key//./\\.}"
    fetch_configmap_field "${name}" "{.data.${escaped_key}}" "${namespace}" "${retries}" "${delay}"
}

read_prometheus_url() {
    local prometheus_url="${PROMETHEUS_URL:-${PROM_URL:-${PROMETHEUS_SERVICE_HOST:-${VM_SERVICE_HOST:-}}}}"
    printf '%s' "${prometheus_url:-http://vmselect-vm-stack-victoria-metrics-k8s-stack.vm.svc:8481/select/0/prometheus/}"
}

read_jwt_internal() {
    local jwt_internal="${JWT_INTERNAL:-}"

    if [[ -z "${jwt_internal}" ]]; then
        jwt_internal="$(fetch_configmap_data_key sealos-config jwtInternal sealos-system 1 0 2>/dev/null || true)"
    fi
    if [[ -z "${jwt_internal}" ]]; then
        jwt_internal="$(fetch_configmap_data_key account-manager-env ACCOUNT_API_JWT_SECRET account-system 1 0 2>/dev/null || true)"
    fi

    printf '%s' "${jwt_internal}"
}

read_account_service_name() {
    local service_name="${ACCOUNT_SVC_NAME:-}"

    if [[ -z "${service_name}" ]]; then
        service_name="$(kubectl get svc -n account-system \
            -l app.kubernetes.io/instance=account-controller \
            -o jsonpath='{.items[0].metadata.name}' \
            --request-timeout=30s 2>/dev/null || true)"
    fi

    printf '%s' "${service_name:-account-service}"
}

read_cert_tls_reject_unauthorized() {
    local cert_mode

    cert_mode="$(kubectl get configmap cert-config -n sealos-system -o jsonpath='{.data.CERT_MODE}' 2>/dev/null || true)"
    cert_mode="${CERT_MODE:-${cert_mode:-self-signed}}"
    cert_mode="$(printf '%s' "${cert_mode}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

    case "${cert_mode}" in
        https|acme|acmedns) printf '1' ;;
        *) printf '0' ;;
    esac
}

_read_yaml_content_path() {
    local yaml_content=$1
    local path_expr=$2
    local yq_bin="${YQ_BIN:-${HOME}/.sealos/cloud/bin/yq}"

    if [[ -z "${yaml_content}" ]]; then
        return 0
    fi

    local value

    if [[ -x "${yq_bin}" ]]; then
        value="$(printf '%s\n' "${yaml_content}" | "${yq_bin}" e -r "${path_expr}" - 2>/dev/null || true)"
        [[ "${value}" == "null" || "${value}" == "~" ]] && value=""
        printf '%s\n' "${value}"
        return 0
    fi

    if command -v yq >/dev/null 2>&1; then
        value="$(printf '%s\n' "${yaml_content}" | yq e -r "${path_expr}" - 2>/dev/null || true)"
        [[ "${value}" == "null" || "${value}" == "~" ]] && value=""
        printf '%s\n' "${value}"
        return 0
    fi

    warn "No yq binary available. Tried YQ_BIN=${yq_bin} and PATH lookup; cannot read yaml path: ${path_expr}"
    return 1
}

read_yaml_file_path() {
    local path_expr=$1
    local yaml_file="/root/.sealos/cloud/values/global.yaml"

    if [[ ! -f "${yaml_file}" ]]; then
        return 0
    fi

    _read_yaml_content_path "$(cat "${yaml_file}")" "${path_expr}"
}

bool_is_true() {
    local value="${1:-}"
    value="$(printf '%s' "${value}" | tr '[:upper:]' '[:lower:]')"
    case "${value}" in
        true|yes|y|1|on) return 0 ;;
        *) return 1 ;;
    esac
}

global_http_disable_https() {
    local disable_https="${SEALOS_DISABLE_HTTPS:-}"
    if [[ -z "${disable_https}" ]]; then
        disable_https="$(read_yaml_file_path '.global.http.disableHttps')"
    fi
    bool_is_true "${disable_https:-false}"
}

global_http_scheme() {
    if global_http_disable_https; then
        printf 'http'
    else
        printf 'https'
    fi
}

global_http_effective_port() {
    local port=""
    if global_http_disable_https; then
        port="${SEALOS_HTTP_PORT:-}"
        if [[ -z "${port}" ]]; then
            port="$(read_yaml_file_path '.global.http.httpPort')"
        fi
        printf '%s' "${port:-80}"
    else
        port="${SEALOS_CLOUD_PORT:-}"
        if [[ -z "${port}" ]]; then
            port="$(read_yaml_file_path '.global.http.httpsPort')"
        fi
        printf '%s' "${port:-443}"
    fi
}

global_http_port_suffix() {
    local scheme="${1:-$(global_http_scheme)}"
    local port="${2:-$(global_http_effective_port)}"
    if [[ "${scheme}" == "http" && "${port}" == "80" ]]; then
        return 0
    fi
    if [[ "${scheme}" == "https" && "${port}" == "443" ]]; then
        return 0
    fi
    printf ':%s' "${port}"
}

global_http_external_url() {
    local host="$1"
    local path="${2:-}"
    local scheme port suffix
    scheme="$(global_http_scheme)"
    port="$(global_http_effective_port)"
    suffix="$(global_http_port_suffix "${scheme}" "${port}")"
    printf '%s://%s%s%s' "${scheme}" "${host}" "${suffix}" "${path}"
}

json_escape() {
    local value="${1-}"
    value=${value//\\/\\\\}
    value=${value//\"/\\\"}
    value=${value//$'\n'/\\n}
    value=${value//$'\r'/\\r}
    value=${value//$'\t'/\\t}
    printf '%s' "${value}"
}

ensure_configmap_exists() {
    local namespace=$1
    local name=$2

    kubectl create namespace "${namespace}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
    kubectl -n "${namespace}" create configmap "${name}" --dry-run=client -o yaml | kubectl apply -f - >/dev/null
}

get_cm_value() {
    local namespace=$1
    local name=$2
    local key=$3
    local retries=${4:-5}
    local delay=${5:-3}

    fetch_configmap_data_key "${name}" "${key}" "${namespace}" "${retries}" "${delay}" || true
}

set_cm_value() {
    local namespace=$1
    local name=$2
    local key=$3
    local value=${4-}
    local escaped_key
    local escaped_value

    if [[ -z "${value}" ]]; then
        return 0
    fi

    ensure_configmap_exists "${namespace}" "${name}"
    escaped_key="$(json_escape "${key}")"
    escaped_value="$(json_escape "${value}")"
    kubectl patch configmap "${name}" -n "${namespace}" --type merge \
        -p "{\"data\":{\"${escaped_key}\":\"${escaped_value}\"}}" >/dev/null
}

ensure_cm_value() {
    local namespace=$1
    local name=$2
    local key=$3
    local default_value=${4-}
    local current_value

    current_value="$(get_cm_value "${namespace}" "${name}" "${key}" 1 0)"
    if [[ -z "${current_value}" ]]; then
        set_cm_value "${namespace}" "${name}" "${key}" "${default_value}"
    fi
}

# ============================================================================
# Feature Flag Utilities - Dynamic feature management for global.featureConfigs.enabledFeatures
# ============================================================================

# Runtime cache for feature flags loaded from global.featureConfigs.enabledFeatures.
if ! declare -p ENABLED_FEATURES >/dev/null 2>&1; then
    declare -A ENABLED_FEATURES=()
fi
: "${FEATURES_INITIALIZED:=false}"

# Initialize feature flags by parsing values/global.yaml global.featureConfigs.enabledFeatures
# This function caches results to avoid repeated parsing
init_feature_flags() {
    if [[ "$FEATURES_INITIALIZED" == "true" ]]; then
        return 0
    fi

    ENABLED_FEATURES=()

    local feature_var
    feature_var="$(read_yaml_file_path '.global.featureConfigs.enabledFeatures // [] | join(",")')"

    if [[ -z "$feature_var" ]]; then
        debug "global.featureConfigs.enabledFeatures is empty or not set"
        FEATURES_INITIALIZED=true
        return 0
    fi

    local feature raw_feature
    local -a features
    while IFS= read -r raw_feature; do
        IFS=',' read -ra features <<< "$raw_feature"
        for feature in "${features[@]}"; do
            feature="$(printf '%s' "${feature}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

            if [[ -n "$feature" && "$feature" != "null" && "$feature" != "~" ]]; then
                ENABLED_FEATURES["$feature"]="true"
                debug "Feature enabled: $feature"
            fi
        done
    done <<< "$feature_var"

    FEATURES_INITIALIZED=true
    debug "Feature initialization completed. Enabled features: ${!ENABLED_FEATURES[*]}"
}

# Check if a specific feature is enabled
# Usage: if is_feature_enabled "gpu"; then ... fi
# Returns: 0 if feature is enabled, 1 if not enabled
is_feature_enabled() {
    local feature="$1"

    # Ensure features are initialized
    init_feature_flags

    # Convert to lowercase for case-insensitive matching.
    feature="$(printf '%s' "${feature}" | tr '[:upper:]' '[:lower:]')"

    if [[ "${ENABLED_FEATURES[$feature]:-false}" == "true" ]]; then
        return 0
    else
        return 1
    fi
}

list_unready_pods() {
  kubectl get pods -A --no-headers 2>/dev/null | awk '
    $4 == "Succeeded" || $4 == "Completed" {
      next
    }
    $4 != "Running" {
      print $1 "/" $2 " status=" $4 " ready=" $3 " restarts=" $5 " age=" $6
      next
    }
    $3 !~ /^[0-9]+\/[0-9]+$/ {
      print $1 "/" $2 " status=" $4 " ready=" $3 " restarts=" $5 " age=" $6
      next
    }
    {
      split($3, ready, "/")
      if (ready[1] != ready[2]) {
        print $1 "/" $2 " status=" $4 " ready=" $3 " restarts=" $5 " age=" $6
      }
    }
  '
}

wait_for_pods_ready() {
  local timeout_sec interval_sec deadline unready
  timeout_sec="${SEALOS_POD_READY_TIMEOUT:-1800}"
  interval_sec="${SEALOS_POD_READY_INTERVAL:-10}"
  deadline=$((SECONDS + timeout_sec))

  if ! command -v kubectl >/dev/null 2>&1; then
    error "kubectl is not installed, cannot check pod status"
  fi

  info "Waiting for all pods to be ready (timeout: ${timeout_sec}s, interval: ${interval_sec}s)"
  while true; do
    unready="$(list_unready_pods || true)"
    if [[ -z "${unready}" ]]; then
      info "All pods are ready"
      break
    fi

    if (( SECONDS >= deadline )); then
      error "timeout waiting for pods to be ready. Unready pods:\n${unready}"
    fi

    info "Pods are not ready yet, retrying in ${interval_sec}s"
    sleep "${interval_sec}"
  done
}

