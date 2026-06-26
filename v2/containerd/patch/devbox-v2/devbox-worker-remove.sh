#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=/dev/null
source "${SCRIPT_DIR}/lib/containerd-patch.sh"

restore_original_state
unlabel_node
remove_patch_state
log "containerd patch removed"
