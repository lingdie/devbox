#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "${SCRIPT_DIR}/lib/containerd-patch.sh"

TAINT="${1:-${NODE_TAINT_ENABLED}}"
arch="$(detect_arch)"
changed=false

preflight_start
backup_current_state

if install_containerd_binary "${SCRIPT_DIR}" "${arch}"; then
  changed=true
fi
if install_containerd_config; then
  changed=true
fi

if [[ "${changed}" == "true" ]] || ! systemctl is-active --quiet "${CONTAINERD_SERVICE}"; then
  if ! restart_runtime || ! verify_devbox_snapshotter; then
    warn "containerd patch failed; restoring previous containerd state"
    restore_original_state || true
    die "containerd patch failed"
  fi
else
  verify_devbox_snapshotter || die "containerd devbox snapshotter is not ok"
fi

label_node "${TAINT}"
log "containerd patch initialized successfully"
