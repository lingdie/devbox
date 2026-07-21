#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

edition="pro"
case "${ROOT_DIR}" in
  */install/oss/*|*/oss/*)
    edition="oss"
    ;;
esac
output_file=""
template_file=""
env_file=""

usage() {
  cat <<'USAGE'
Convert legacy sealos.env assignments to values/global.yaml.

Usage:
  convert-env-to-global.sh [--edition pro|oss] [--template values/global.yaml] [--output global.yaml] <old-sealos.env>

Examples:
  ./scripts/convert-env-to-global.sh --edition pro ./old-sealos.env --output /root/.sealos/cloud/values/global.yaml
  ./scripts/convert-env-to-global.sh --edition oss ./old-sealos.env --output /tmp/global.yaml

Notes:
  - The input file is parsed as KEY=value text and is never sourced.
  - Unknown keys are reported as warnings and skipped.
  - Commented assignments are ignored.
USAGE
}

fail() {
  echo "Error: $*" >&2
  exit 1
}

warn() {
  echo "Warn: $*" >&2
}

info() {
  echo "Info: $*"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --edition)
      [[ $# -ge 2 ]] || fail "--edition requires a value."
      edition="${2:-}"
      shift 2
      ;;
    --template)
      [[ $# -ge 2 ]] || fail "--template requires a value."
      template_file="${2:-}"
      shift 2
      ;;
    --output|-o)
      [[ $# -ge 2 ]] || fail "$1 requires a value."
      output_file="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      fail "Unknown option: $1"
      ;;
    *)
      if [[ -n "${env_file}" ]]; then
        fail "Only one input env file is supported."
      fi
      env_file="$1"
      shift
      ;;
  esac
done

if [[ -z "${env_file}" ]]; then
  fail "Missing input env file."
fi
if [[ "${edition}" != "pro" && "${edition}" != "oss" ]]; then
  fail "--edition must be pro or oss."
fi

template_file="${template_file:-${ROOT_DIR}/values/global.yaml}"
output_file="${output_file:-/root/.sealos/cloud/values/global.yaml}"

[[ -f "${env_file}" ]] || fail "Input env file not found: ${env_file}"
[[ -f "${template_file}" ]] || fail "Template global.yaml not found: ${template_file}"

resolve_yq() {
  if [[ -n "${YQ_BIN:-}" && -x "${YQ_BIN}" ]]; then
    printf '%s\n' "${YQ_BIN}"
    return 0
  fi
  if [[ -x "${ROOT_DIR}/bin/yq" ]]; then
    printf '%s\n' "${ROOT_DIR}/bin/yq"
    return 0
  fi
  if command -v yq >/dev/null 2>&1; then
    command -v yq
    return 0
  fi
  return 1
}

YQ_BIN="$(resolve_yq)" || fail "yq not found. Tried YQ_BIN, ${ROOT_DIR}/bin/yq, and PATH lookup."

tmp_file="$(mktemp "${TMPDIR:-/tmp}/global.XXXXXX.yaml")"
trap 'rm -f "${tmp_file}"' EXIT
mkdir -p "$(dirname "${output_file}")"
cp "${template_file}" "${tmp_file}"

env_keys=()
env_values=()
seen_keys=()

trim() {
  local value="$1"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "${value}"
}

strip_inline_comment() {
  local value="$1"
  local out="" ch prev="" quote="" i
  for ((i = 0; i < ${#value}; i++)); do
    ch="${value:i:1}"
    if [[ -z "${quote}" && ( "${ch}" == "'" || "${ch}" == '"' ) ]]; then
      quote="${ch}"
    elif [[ -n "${quote}" && "${ch}" == "${quote}" && "${prev}" != "\\" ]]; then
      quote=""
    elif [[ -z "${quote}" && "${ch}" == "#" ]]; then
      break
    fi
    out+="${ch}"
    prev="${ch}"
  done
  trim "${out}"
}

unquote_value() {
  local value
  value="$(strip_inline_comment "$1")"
  if [[ "${value}" == \"*\" && "${value}" == *\" && ${#value} -ge 2 ]]; then
    value="${value:1:${#value}-2}"
    value="${value//\\\"/\"}"
    value="${value//\\\\/\\}"
  elif [[ "${value}" == \'*\' && "${value}" == *\' && ${#value} -ge 2 ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "${value}"
}

env_index() {
  local search="$1" index
  for index in "${!env_keys[@]}"; do
    if [[ "${env_keys[$index]}" == "${search}" ]]; then
      printf '%s' "${index}"
      return 0
    fi
  done
  return 1
}

seen_index() {
  local search="$1" index
  for index in "${!seen_keys[@]}"; do
    if [[ "${seen_keys[$index]}" == "${search}" ]]; then
      printf '%s' "${index}"
      return 0
    fi
  done
  return 1
}

mark_seen() {
  local key="$1"
  seen_index "${key}" >/dev/null 2>&1 && return 0
  seen_keys+=("${key}")
}

clear_seen() {
  local key="$1" index
  if index="$(seen_index "${key}")"; then
    unset "seen_keys[$index]"
  fi
}

set_env_value() {
  local key="$1" value="$2" index
  if index="$(env_index "${key}")"; then
    env_values[$index]="${value}"
  else
    env_keys+=("${key}")
    env_values+=("${value}")
  fi
  mark_seen "${key}"
}

has_key() {
  env_index "$1" >/dev/null 2>&1
}

has_non_empty_value() {
  has_key "$1" && [[ -n "$(get_value "$1")" ]]
}

while IFS= read -r line || [[ -n "${line}" ]]; do
  line="$(trim "${line}")"
  [[ -z "${line}" || "${line}" == \#* ]] && continue
  [[ "${line}" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
  key="${BASH_REMATCH[1]}"
  value="$(unquote_value "${BASH_REMATCH[2]}")"
  set_env_value "${key}" "${value}"
done < "${env_file}"

get_value() {
  local index
  if index="$(env_index "$1")"; then
    printf '%s' "${env_values[$index]}"
  fi
}

yaml_string() {
  local value="$1"
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '"%s"' "${value}"
}

yaml_bool() {
  case "$(get_value "$1" | tr '[:upper:]' '[:lower:]')" in
    true|yes|y|1|on) printf 'true' ;;
    false|no|n|0|off|"") printf 'false' ;;
    *) warn "$1 expects a boolean, got '$(get_value "$1")'; writing false."; printf 'false' ;;
  esac
}

yq_set_string() {
  local path="$1" value="$2"
  "${YQ_BIN}" e -i "${path} = $(yaml_string "${value}")" "${tmp_file}"
}

yq_set_raw() {
  local path="$1" value="$2"
  "${YQ_BIN}" e -i "${path} = ${value}" "${tmp_file}"
}

apply_string() {
  local key="$1" path="$2"
  has_key "${key}" || return 0
  if ! has_non_empty_value "${key}"; then
    clear_seen "${key}"
    return 0
  fi
  yq_set_string "${path}" "$(get_value "${key}")"
  clear_seen "${key}"
}

apply_number_or_string() {
  local key="$1" path="$2" value
  has_key "${key}" || return 0
  value="$(get_value "${key}")"
  if [[ -z "${value}" ]]; then
    clear_seen "${key}"
    return 0
  fi
  if [[ "${value}" =~ ^-?[0-9]+$ ]]; then
    yq_set_raw "${path}" "${value}"
  else
    yq_set_string "${path}" "${value}"
  fi
  clear_seen "${key}"
}

apply_bool() {
  local key="$1" path="$2"
  has_key "${key}" || return 0
  if ! has_non_empty_value "${key}"; then
    clear_seen "${key}"
    return 0
  fi
  yq_set_raw "${path}" "$(yaml_bool "${key}")"
  clear_seen "${key}"
}

apply_csv_array() {
  local key="$1" path="$2" raw item rest expr="[]" first="true"
  has_key "${key}" || return 0
  raw="$(get_value "${key}")"
  if [[ -z "${raw}" ]]; then
    clear_seen "${key}"
    return 0
  fi
  rest="${raw},"
  while [[ -n "${rest}" ]]; do
    item="${rest%%,*}"
    rest="${rest#*,}"
    item="$(trim "${item}")"
    if [[ -z "${item}" ]]; then
      continue
    fi
    if [[ "${first}" == "true" ]]; then
      expr="[$(yaml_string "${item}")]"
      first="false"
    else
      expr="${expr} + [$(yaml_string "${item}")]"
    fi
  done
  if [[ "${first}" == "true" ]]; then
    clear_seen "${key}"
    return 0
  fi
  yq_set_raw "${path}" "${expr}"
  clear_seen "${key}"
}

apply_cert_mode() {
  local mode="self-signed" enable_acme="" offline="" cert_file="" key_file="" touched="false"
  if has_key SEALOS_V2_ENABLE_ACME; then
    enable_acme="$(get_value SEALOS_V2_ENABLE_ACME | tr '[:upper:]' '[:lower:]')"
    clear_seen SEALOS_V2_ENABLE_ACME
    [[ -n "${enable_acme}" ]] && touched="true"
  fi
  if has_key SEALOS_V2_NETWORK_OFFLINE; then
    offline="$(get_value SEALOS_V2_NETWORK_OFFLINE | tr '[:upper:]' '[:lower:]')"
    clear_seen SEALOS_V2_NETWORK_OFFLINE
    [[ -n "${offline}" ]] && touched="true"
  fi
  if has_key SEALOS_V2_CERT_PATH; then
    cert_file="$(get_value SEALOS_V2_CERT_PATH)"
    [[ -n "${cert_file}" ]] && yq_set_string '.global.cert.certFile' "${cert_file}"
    clear_seen SEALOS_V2_CERT_PATH
    [[ -n "${cert_file}" ]] && touched="true"
  fi
  if has_key SEALOS_V2_KEY_PATH; then
    key_file="$(get_value SEALOS_V2_KEY_PATH)"
    [[ -n "${key_file}" ]] && yq_set_string '.global.cert.keyFile' "${key_file}"
    clear_seen SEALOS_V2_KEY_PATH
    [[ -n "${key_file}" ]] && touched="true"
  fi

  [[ "${touched}" == "true" ]] || return 0

  if [[ "${offline}" == "true" ]]; then
    mode="offline"
  elif [[ -n "${cert_file}" || -n "${key_file}" ]]; then
    mode="https"
  elif [[ "${enable_acme}" == "true" ]]; then
    mode="acme"
  fi
  yq_set_string '.global.cert.mode' "${mode}"
}

apply_pro_only_string() {
  local key="$1" path="$2"
  has_key "${key}" || return 0
  if [[ "${edition}" == "pro" ]]; then
    if has_non_empty_value "${key}"; then
      yq_set_string "${path}" "$(get_value "${key}")"
    fi
  elif [[ -n "$(get_value "${key}")" ]]; then
    warn "${key} is not supported by OSS and was skipped."
  fi
  clear_seen "${key}"
}

apply_s3() {
  if [[ "${edition}" != "pro" ]]; then
    local key
    for key in \
      SEALOS_V2_S3_PROVIDER SEALOS_V2_S3_DEFAULT_SIZE SEALOS_V2_S3_BUCKET SEALOS_V2_S3_ACCESS_KEY \
      SEALOS_V2_S3_SECRET_KEY SEALOS_V2_S3_REGION SEALOS_V2_S3_REGION_ENDPOINT SEALOS_V2_S3_ONE \
      SEALOS_V2_S3_BACKUP_BUCKET SEALOS_V2_S3_BACKUP_REGION SEALOS_V2_S3_BACKUP_REGION_ENDPOINT \
      SEALOS_V2_S3_BACKUP_ACCESS_KEY SEALOS_V2_S3_BACKUP_SECRET_KEY; do
      if has_key "${key}"; then
        [[ -n "$(get_value "${key}")" ]] && warn "${key} is not supported by OSS and was skipped."
        clear_seen "${key}"
      fi
    done
    return 0
  fi

  local s3_one_enabled="false"
  if has_key SEALOS_V2_S3_ONE; then
    case "$(get_value SEALOS_V2_S3_ONE | tr '[:upper:]' '[:lower:]')" in
      true|yes|y|1|on) s3_one_enabled="true" ;;
      false|no|n|0|off|"") ;;
      *) warn "SEALOS_V2_S3_ONE expects a boolean, got '$(get_value SEALOS_V2_S3_ONE)'; writing split S3 fields only." ;;
    esac
  fi

  apply_string SEALOS_V2_S3_DEFAULT_SIZE '.global.objectStorage.minio.storageSize'
  apply_string SEALOS_V2_S3_BUCKET '.global.objectStorage.registry.s3.bucket'
  apply_string SEALOS_V2_S3_ACCESS_KEY '.global.objectStorage.registry.s3.accessKey'
  apply_string SEALOS_V2_S3_SECRET_KEY '.global.objectStorage.registry.s3.secretKey'
  apply_string SEALOS_V2_S3_REGION '.global.objectStorage.registry.s3.region'
  apply_string SEALOS_V2_S3_REGION_ENDPOINT '.global.objectStorage.registry.s3.endpoint'
  if [[ -n "$(get_value SEALOS_V2_S3_BUCKET)" ]]; then
    yq_set_string '.global.objectStorage.registry.storageType' 's3'
  fi

  apply_string SEALOS_V2_S3_PROVIDER '.global.objectStorage.backuprepo.provider'
  apply_string SEALOS_V2_S3_BACKUP_BUCKET '.global.objectStorage.backuprepo.bucket'
  apply_string SEALOS_V2_S3_BACKUP_REGION '.global.objectStorage.backuprepo.region'
  apply_string SEALOS_V2_S3_BACKUP_REGION_ENDPOINT '.global.objectStorage.backuprepo.endpoint'
  apply_string SEALOS_V2_S3_BACKUP_ACCESS_KEY '.global.objectStorage.backuprepo.accessKey'
  apply_string SEALOS_V2_S3_BACKUP_SECRET_KEY '.global.objectStorage.backuprepo.secretKey'

  if has_key SEALOS_V2_S3_ONE; then
    clear_seen SEALOS_V2_S3_ONE
  fi

  if [[ "${s3_one_enabled}" == "true" ]]; then
    local provider bucket access_key secret_key region endpoint
    provider="$(get_value SEALOS_V2_S3_PROVIDER)"
    bucket="$(get_value SEALOS_V2_S3_BACKUP_BUCKET)"
    access_key="$(get_value SEALOS_V2_S3_BACKUP_ACCESS_KEY)"
    secret_key="$(get_value SEALOS_V2_S3_BACKUP_SECRET_KEY)"
    region="$(get_value SEALOS_V2_S3_BACKUP_REGION)"
    endpoint="$(get_value SEALOS_V2_S3_BACKUP_REGION_ENDPOINT)"

    [[ -n "${bucket}" ]] || bucket="$(get_value SEALOS_V2_S3_BUCKET)"
    [[ -n "${access_key}" ]] || access_key="$(get_value SEALOS_V2_S3_ACCESS_KEY)"
    [[ -n "${secret_key}" ]] || secret_key="$(get_value SEALOS_V2_S3_SECRET_KEY)"
    [[ -n "${region}" ]] || region="$(get_value SEALOS_V2_S3_REGION)"
    [[ -n "${endpoint}" ]] || endpoint="$(get_value SEALOS_V2_S3_REGION_ENDPOINT)"

    yq_set_raw '.global.objectStorage.backuprepo.native' 'false'
    yq_set_string '.global.objectStorage.backuprepo.storageType' 's3'
    [[ -n "${provider}" ]] && yq_set_string '.global.objectStorage.backuprepo.provider' "${provider}"
    [[ -n "${bucket}" ]] && yq_set_string '.global.objectStorage.backuprepo.bucket' "${bucket}"
    [[ -n "${access_key}" ]] && yq_set_string '.global.objectStorage.backuprepo.accessKey' "${access_key}"
    [[ -n "${secret_key}" ]] && yq_set_string '.global.objectStorage.backuprepo.secretKey' "${secret_key}"
    [[ -n "${region}" ]] && yq_set_string '.global.objectStorage.backuprepo.region' "${region}"
    [[ -n "${endpoint}" ]] && yq_set_string '.global.objectStorage.backuprepo.endpoint' "${endpoint}"

    yq_set_raw '.global.objectStorage.databaseBackup.native' 'false'
    yq_set_string '.global.objectStorage.databaseBackup.storageType' 's3'
    [[ -n "${provider}" ]] && yq_set_string '.global.objectStorage.databaseBackup.provider' "${provider}"
    [[ -n "${bucket}" ]] && yq_set_string '.global.objectStorage.databaseBackup.bucket' "${bucket}"
    [[ -n "${access_key}" ]] && yq_set_string '.global.objectStorage.databaseBackup.accessKey' "${access_key}"
    [[ -n "${secret_key}" ]] && yq_set_string '.global.objectStorage.databaseBackup.secretKey' "${secret_key}"
    [[ -n "${region}" ]] && yq_set_string '.global.objectStorage.databaseBackup.region' "${region}"
    [[ -n "${endpoint}" ]] && yq_set_string '.global.objectStorage.databaseBackup.endpoint' "${endpoint}"
  fi
  return 0
}

apply_string SEALOS_V2_CLOUD_DOMAIN '.global.http.domain'
apply_number_or_string SEALOS_V2_CLOUD_PORT '.global.http.httpsPort'
apply_bool SEALOS_V2_DRY_RUN '.global.install.dryRun'
apply_bool IS_KYLIN_V10 '.global.os.isKylinV10'
apply_string SEALOS_V2_CURRENCY '.global.billing.currency'
apply_string SEALOS_V2_DB_VERSION '.global.featureConfigs.database.version'
apply_csv_array SEALOS_V2_FEATURE '.global.featureConfigs.enabledFeatures'

apply_number_or_string SEALOS_V2_MAX_POD '.global.cluster.maxPods'
apply_string SEALOS_V2_MASTERS '.global.cluster.masters'
apply_string SEALOS_V2_NODES '.global.cluster.nodes'
apply_string SEALOS_V2_SSH_KEY '.global.cluster.ssh.key'
apply_string SEALOS_V2_SSH_PASSWORD '.global.cluster.ssh.password'
apply_string SEALOS_V2_POD_CIDR '.global.cluster.podCIDR'
apply_string SEALOS_V2_SERVICE_CIDR '.global.cluster.serviceCIDR'
apply_string SEALOS_V2_SERVICE_NODEPORT_RANGE '.global.cluster.serviceNodePortRange'
apply_string SEALOS_V2_VIP '.global.cluster.vip'

apply_string SEALOS_V2_CONTAINERD_STORAGE '.global.runtime.containerdStorage'
apply_string SEALOS_V2_CONTAINERD_RUN_STORAGE '.global.runtime.containerdRunStorage'
apply_string SEALOS_V2_CONTAINERS_STORAGE '.global.runtime.containersStorage'
apply_string SEALOS_V2_KUBELET_STORAGE '.global.runtime.kubeletStorage'
apply_string SEALOS_V2_ETCD_STORAGE '.global.runtime.etcdStorage'
apply_string SEALOS_V2_DATA '.global.runtime.data'

apply_bool SEALOS_V2_CILIUM_NATIVE '.global.network.cilium.native'
apply_number_or_string SEALOS_V2_CILIUM_MASKSIZE '.global.network.cilium.maskSize'
apply_string SEALOS_V2_CILIUM_INTERFACE '.global.network.cilium.interface'

apply_string SEALOS_V2_OPENEBS_STORAGE '.global.storage.openebs.storage'
apply_pro_only_string SEALOS_V2_OPENEBS_VGNAME '.global.storage.openebs.vgName'

apply_cert_mode
apply_s3

for key in SEALOS_EXECUTION_TIME SEALOS_V2_OPENEBS_NFS SEALOS_V2_VLOGS_VECTOR SEALOS_V2_USE_DNSMASQ SEALOS_V2_USE_NTP \
  SEALOS_V2_NGINX_LOCATION SEALOS_V2_BINDING_DOCUMENTATION_LINK SEALOS_V2_GTM_ID SEALOS_V2_META_SRC; do
  if has_key "${key}"; then
    warn "${key} has no global.yaml target and was skipped."
    clear_seen "${key}"
  fi
done

if (( ${#seen_keys[@]} > 0 )); then
  for key in "${seen_keys[@]}"; do
    [[ -n "${key}" ]] || continue
    warn "${key} is not recognized and was skipped."
  done
fi

cp "${tmp_file}" "${output_file}"
info "Converted ${env_file} to ${output_file} using ${template_file} (${edition})."
