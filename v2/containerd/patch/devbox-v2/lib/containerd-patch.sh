#!/bin/bash

PATCH_ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PATCH_CONFIG_FILE="${PATCH_ROOT_DIR}/devbox-containerd-patch.env"

if [[ -f "${PATCH_CONFIG_FILE}" ]]; then
  # shellcheck source=/dev/null
  source "${PATCH_CONFIG_FILE}"
fi

PATCH_STATE_DIR="${PATCH_STATE_DIR:-/var/lib/devbox-containerd-patch}"
PATCH_BACKUP_DIR="${PATCH_STATE_DIR}/original"
CONTAINERD_BIN="/usr/bin/containerd"
CONTAINERD_CONFIG="/etc/containerd/config.toml"
CONTAINERD_SOCKET="/run/containerd/containerd.sock"
CONTAINERD_SERVICE="containerd"
KUBELET_SERVICE="kubelet"
LVM_VG_NAME="${LVM_VG_NAME:-devbox-vg}"
LVM_LV_NAME="${LVM_LV_NAME:-devbox-vg-thinpool}"
RESTART_KUBELET="true"
RESTART_IMAGE_CRI_SHIM="true"
IMAGE_CRI_SHIM_SERVICE="${IMAGE_CRI_SHIM_SERVICE:-image-cri-shim}"
NODE_TAINT_ENABLED="${NODE_TAINT_ENABLED:-true}"
NODE_LABEL_KEY="devbox.sealos.io/node"
NODE_TAINT_EFFECT="NoSchedule"
NODE_PATCH_ATTEMPTS="${NODE_PATCH_ATTEMPTS:-20}"

log() {
  echo "[devbox-containerd-patch] $*"
}

warn() {
  echo "[devbox-containerd-patch] WARN: $*" >&2
}

die() {
  echo "[devbox-containerd-patch] ERROR: $*" >&2
  exit 1
}

require_root() {
  if [[ "${EUID}" -ne 0 ]]; then
    die "must run as root"
  fi
}

require_command() {
  local command_name="$1"
  command -v "${command_name}" >/dev/null 2>&1 || die "${command_name} is required"
}

detect_arch() {
  local machine
  machine="$(uname -m)"
  case "${machine}" in
    x86_64|amd64)
      echo "amd64"
      ;;
    aarch64|arm64)
      echo "arm64"
      ;;
    *)
      die "unsupported architecture: ${machine}"
      ;;
  esac
}

node_name() {
  local name
  name="${NODE_NAME:-$(hostname)}"
  echo "${name}" | tr '[:upper:]' '[:lower:]'
}

is_true() {
  case "$1" in
    true|TRUE|True|1|yes|YES|Yes)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

systemd_service_exists() {
  local service="$1"
  systemctl cat "$(systemd_unit_name "${service}")" >/dev/null 2>&1
}

systemd_unit_name() {
  local service="$1"
  case "${service}" in
    *.service)
      echo "${service}"
      ;;
    *)
      echo "${service}.service"
      ;;
  esac
}

restart_service_if_exists() {
  local service="$1"
  local unit
  unit="$(systemd_unit_name "${service}")"

  if systemd_service_exists "${service}"; then
    log "restarting ${unit}"
    systemctl restart "${unit}"
  else
    warn "${unit} does not exist; skip restart"
  fi
}

verify_lvm_thin_pool() {
  local lv_path="${LVM_VG_NAME}/${LVM_LV_NAME}"
  local segtype

  vgs "${LVM_VG_NAME}" >/dev/null 2>&1 || die "LVM volume group ${LVM_VG_NAME} does not exist"
  lvs "${lv_path}" >/dev/null 2>&1 || die "LVM logical volume ${lv_path} does not exist"

  segtype="$(lvs --noheadings -o segtype "${lv_path}" 2>/dev/null | awk '{print $1; exit}')"
  if [[ "${segtype}" != "thin-pool" ]]; then
    die "LVM logical volume ${lv_path} must be a thin pool (segtype=thin-pool), got ${segtype:-unknown}"
  fi
}

preflight_start() {
  require_root
  for command_name in awk cmp ctr grep install lvs mktemp sed systemctl vgs; do
    require_command "${command_name}"
  done

  [[ -x "${CONTAINERD_BIN}" ]] || die "${CONTAINERD_BIN} does not exist or is not executable"
  [[ -f "${CONTAINERD_CONFIG}" ]] || die "${CONTAINERD_CONFIG} does not exist"
  verify_lvm_thin_pool
}

preflight_restore() {
  require_root
  for command_name in awk cmp ctr grep install mktemp sed systemctl; do
    require_command "${command_name}"
  done
}

backup_current_state() {
  mkdir -p "${PATCH_BACKUP_DIR}"

  if [[ ! -f "${PATCH_BACKUP_DIR}/containerd" ]]; then
    cp -a "${CONTAINERD_BIN}" "${PATCH_BACKUP_DIR}/containerd"
    log "backed up ${CONTAINERD_BIN}"
  fi

  if [[ ! -f "${PATCH_BACKUP_DIR}/config.toml" ]]; then
    cp -a "${CONTAINERD_CONFIG}" "${PATCH_BACKUP_DIR}/config.toml"
    log "backed up ${CONTAINERD_CONFIG}"
  fi
}

strip_devbox_config_blocks() {
  local source_file="$1"
  awk '
    function is_header(line) {
      return line ~ /^[[:space:]]*\[/
    }
    function is_devbox_header(line) {
      if (line ~ /^[[:space:]]*\[plugins\."io\.containerd\.grpc\.v1\.cri"\.containerd\.runtimes\.devbox-runc(\.|])/) return 1
      if (line ~ /^[[:space:]]*\[plugins\."io\.containerd\.snapshotter\.v1\.devbox"(\.|])/) return 1
      if (line ~ /^[[:space:]]*\[proxy_plugins\.stargz(\.|])/) return 1
      if (line ~ /^[[:space:]]*\[plugins\."io\.containerd\.snapshotter\.v1\.stargz"(\.|])/) return 1
      return 0
    }
    {
      if (is_header($0)) {
        skip = is_devbox_header($0)
      }
      if (!skip) {
        print
      }
    }
  ' "${source_file}"
}

render_containerd_config() {
  local source_file="$1"
  local target_file="$2"

  strip_devbox_config_blocks "${source_file}" > "${target_file}"
  cat >> "${target_file}" <<EOF

[plugins."io.containerd.grpc.v1.cri".containerd.runtimes.devbox-runc]
  runtime_type = "io.containerd.runc.v2"
  snapshotter = "devbox"
  [plugins."io.containerd.grpc.v1.cri".containerd.runtimes.devbox-runc.options]
    SystemdCgroup = true

[plugins."io.containerd.snapshotter.v1.devbox"]
  root_path = "/var/lib/containerd/io.containerd.snapshotter.v1.devbox"
  upperdir_label = true
  sync_remove = false
  lvm_vg_name = "${LVM_VG_NAME}"
  thin_pool_name = "${LVM_LV_NAME}"
EOF
}

install_containerd_binary() {
  local patch_root="$1"
  local arch="$2"
  local source_bin="${patch_root}/bin/containerd_linux-${arch}"
  local tmp_bin

  [[ -f "${source_bin}" ]] || die "missing ${source_bin}"
  tmp_bin="$(mktemp "${CONTAINERD_BIN}.devbox.XXXXXX")"
  install -m 0755 "${source_bin}" "${tmp_bin}"

  if cmp -s "${tmp_bin}" "${CONTAINERD_BIN}"; then
    rm -f "${tmp_bin}"
    log "containerd binary already up to date"
    return 1
  fi

  mv "${tmp_bin}" "${CONTAINERD_BIN}"
  log "installed ${CONTAINERD_BIN} for ${arch}"
  return 0
}

install_containerd_config() {
  local tmp_config
  tmp_config="$(mktemp "${CONTAINERD_CONFIG}.devbox.XXXXXX")"
  render_containerd_config "${CONTAINERD_CONFIG}" "${tmp_config}"

  if cmp -s "${tmp_config}" "${CONTAINERD_CONFIG}"; then
    rm -f "${tmp_config}"
    log "containerd config already up to date"
    return 1
  fi

  install -m 0644 "${tmp_config}" "${CONTAINERD_CONFIG}"
  rm -f "${tmp_config}"
  log "updated ${CONTAINERD_CONFIG}"
  return 0
}

wait_for_containerd() {
  local i
  for i in $(seq 1 30); do
    if ctr --address "${CONTAINERD_SOCKET}" plugins ls >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done

  systemctl status "${CONTAINERD_SERVICE}" --no-pager || true
  return 1
}

restart_runtime() {
  systemctl daemon-reload
  systemctl restart "${CONTAINERD_SERVICE}"
  wait_for_containerd || return 1

  if is_true "${RESTART_KUBELET}"; then
    restart_service_if_exists "${KUBELET_SERVICE}"
  fi

  if is_true "${RESTART_IMAGE_CRI_SHIM}"; then
    restart_service_if_exists "${IMAGE_CRI_SHIM_SERVICE}"
  fi
}

verify_devbox_snapshotter() {
  if ! ctr --address "${CONTAINERD_SOCKET}" plugins ls | awk '
    $1 == "io.containerd.snapshotter.v1" && $2 == "devbox" && $NF == "ok" {
      found = 1
    }
    END {
      exit(found ? 0 : 1)
    }
  '; then
    return 1
  fi
  log "containerd devbox snapshotter is ok"
}

restore_original_state() {
  local changed=false

  preflight_restore
  if [[ -f "${PATCH_BACKUP_DIR}/containerd" ]]; then
    if ! cmp -s "${PATCH_BACKUP_DIR}/containerd" "${CONTAINERD_BIN}"; then
      install -m 0755 "${PATCH_BACKUP_DIR}/containerd" "${CONTAINERD_BIN}"
      changed=true
      log "restored ${CONTAINERD_BIN}"
    fi
  else
    warn "no containerd binary backup found at ${PATCH_BACKUP_DIR}/containerd"
  fi

  if [[ -f "${PATCH_BACKUP_DIR}/config.toml" ]]; then
    if ! cmp -s "${PATCH_BACKUP_DIR}/config.toml" "${CONTAINERD_CONFIG}"; then
      install -m 0644 "${PATCH_BACKUP_DIR}/config.toml" "${CONTAINERD_CONFIG}"
      changed=true
      log "restored ${CONTAINERD_CONFIG}"
    fi
  elif [[ -f "${CONTAINERD_CONFIG}" ]]; then
    local tmp_config
    tmp_config="$(mktemp "${CONTAINERD_CONFIG}.devbox.XXXXXX")"
    strip_devbox_config_blocks "${CONTAINERD_CONFIG}" > "${tmp_config}"
    if ! cmp -s "${tmp_config}" "${CONTAINERD_CONFIG}"; then
      install -m 0644 "${tmp_config}" "${CONTAINERD_CONFIG}"
      changed=true
      log "removed DevBox config blocks from ${CONTAINERD_CONFIG}"
    fi
    rm -f "${tmp_config}"
  else
    warn "no containerd config backup found at ${PATCH_BACKUP_DIR}/config.toml"
  fi

  if [[ "${changed}" == "true" ]]; then
    restart_runtime
  else
    log "nothing to restore"
  fi
}

label_node() {
  local taint="${1:-true}"
  local node
  node="$(node_name)"

  if ! command -v kubectl >/dev/null 2>&1; then
    warn "kubectl is not available; skip node label and taint"
    return 0
  fi

  for _ in $(seq 1 "${NODE_PATCH_ATTEMPTS}"); do
    if kubectl get node "${node}" >/dev/null 2>&1; then
      if is_true "${taint}"; then
        kubectl taint --overwrite node "${node}" "${NODE_LABEL_KEY}=:${NODE_TAINT_EFFECT}"
      else
        kubectl taint node "${node}" "${NODE_LABEL_KEY}-" >/dev/null 2>&1 || true
      fi
      kubectl label --overwrite node "${node}" "${NODE_LABEL_KEY}="
      log "labeled node ${node}"
      return 0
    fi
    sleep 3
  done

  warn "node ${node} is not reachable through kubectl; skip node label and taint"
}

unlabel_node() {
  local node
  node="$(node_name)"

  if ! command -v kubectl >/dev/null 2>&1; then
    warn "kubectl is not available; skip node label and taint cleanup"
    return 0
  fi

  if kubectl get node "${node}" >/dev/null 2>&1; then
    kubectl taint node "${node}" "${NODE_LABEL_KEY}-" >/dev/null 2>&1 || true
    kubectl label node "${node}" "${NODE_LABEL_KEY}-" >/dev/null 2>&1 || true
    log "removed DevBox label and taint from node ${node}"
  else
    warn "node ${node} is not reachable through kubectl; skip node label and taint cleanup"
  fi
}

remove_patch_state() {
  case "${PATCH_STATE_DIR}" in
    ""|"/"|"/var"|"/var/"|"/var/lib"|"/var/lib/")
      die "refuse to remove unsafe patch state directory: ${PATCH_STATE_DIR}"
      ;;
  esac

  rm -rf -- "${PATCH_STATE_DIR}"
}
