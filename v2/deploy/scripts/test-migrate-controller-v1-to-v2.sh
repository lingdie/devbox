#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
TMP_DIR="$(mktemp -d)"
FAKE_BIN="${TMP_DIR}/bin"
FAKE_STATE="${TMP_DIR}/state"
COMMAND_LOG="${TMP_DIR}/commands.log"

cleanup() {
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

mkdir -p "${FAKE_BIN}" "${FAKE_STATE}"

cat >"${FAKE_BIN}/kubectl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf 'kubectl' >>"${COMMAND_LOG}"
printf ' %q' "$@" >>"${COMMAND_LOG}"
printf '\n' >>"${COMMAND_LOG}"

args="$*"
command=${1:-}
resource=${2:-}
name=${3:-}

if [ "${command}" = "get" ] && [ "${resource}" = "crd" ]; then
  if [[ "${args}" == *'.spec.versions'* ]]; then
    if [ -f "${FAKE_STATE}/final" ]; then
      printf 'v1alpha2:true:true\n'
    elif [ -f "${FAKE_STATE}/bridge-${name}" ]; then
      printf 'v1alpha1:true:false\nv1alpha2:true:true\n'
    else
      printf 'v1alpha1:true:true\n'
    fi
  elif [[ "${args}" == *'.status.storedVersions'* ]]; then
    if [ -f "${FAKE_STATE}/final" ]; then
      printf 'v1alpha2\n'
    else
      printf 'v1alpha1\n'
    fi
  elif [[ "${args}" == *'-o yaml'* ]]; then
    printf 'apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata:\n  name: %s\n' "${name}"
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "deployment" ]; then
  deployment_name=${name}
  namespace=""
  for ((i = 1; i <= $#; i++)); do
    if [ "${!i}" = "-n" ]; then
      next=$((i + 1))
      namespace=${!next}
    fi
  done

  if [ "${deployment_name}" = "devbox-frontend" ] && [ "${namespace}" != "devbox-system" ]; then
    exit 0
  fi
  if [[ "${args}" == *'.spec.replicas'* ]]; then
    printf '1'
  elif [[ "${args}" == *'release-namespace'* ]]; then
    printf 'devbox-system'
  elif [[ "${args}" == *'release-name'* ]]; then
    printf 'devbox-v1'
  else
    printf 'deployment.apps/%s' "${deployment_name}"
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "devboxes.v1alpha1.devbox.sealos.io" ]; then
  if [[ "${args}" == *'-A -o jsonpath='*'.spec.state'* ]]; then
    printf 'ns-a\tbox-a\tRunning\nns-a\tbox-b\tStopped\n'
  elif [[ "${args}" == *'-A -o json'* ]]; then
    printf '{"apiVersion":"v1","items":[]}'
  elif [[ "${args}" == *'.status.phase'* ]]; then
    printf 'Stopped'
  elif [[ "${args}" == *'.status.commitHistory[0].status'* ]]; then
    printf '%s' "${FAKE_COMMIT_STATUS:-Success}"
  elif [[ "${args}" == *'.status.commitHistory[0].image'* ]]; then
    printf 'registry.example/ns-a/%s:stopped' "${name}"
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "devboxreleases.v1alpha1.devbox.sealos.io" ]; then
  if [[ "${args}" == *'.status.phase'* ]]; then
    printf 'ns-a\tbox-a-v1\tSuccess\n'
  else
    printf '{"apiVersion":"v1","items":[]}'
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "pods" ]; then
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "devboxes.v1alpha2.devbox.sealos.io" ]; then
  if [ "${name}" = "-A" ]; then
    exit 0
  fi
  case "${name}" in
    box-a)
      source_image='registry.example/runtime:base-a'
      commit_image='registry.example/ns-a/box-a:stopped'
      storage='20Gi'
      uid='uid-box-a'
      ;;
    box-b)
      source_image='registry.example/runtime:base-b'
      commit_image='registry.example/ns-a/box-b:previous'
      storage='8Gi'
      uid='uid-box-b'
      ;;
    *) exit 1 ;;
  esac
  if [[ "${args}" == *'.spec.image'* ]]; then
    if [ "${FAKE_MIGRATED:-0}" = "1" ]; then
      printf '%s' "${commit_image}"
    else
      printf '%s' "${source_image}"
    fi
  elif [[ "${args}" == *'migrated-from-version'* ]]; then
    [ "${FAKE_MIGRATED:-0}" = "1" ] && printf 'v1alpha1'
  elif [[ "${args}" == *'v1-source-image'* ]]; then
    printf '%s' "${source_image}"
  elif [[ "${args}" == *'commitHistory'* ]]; then
    printf '%s\n' "${commit_image}"
  elif [[ "${args}" == *'ephemeral-storage'* ]]; then
    printf '%s' "${storage}"
  elif [[ "${args}" == *'.metadata.uid'* ]]; then
    printf '%s' "${uid}"
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "devboxreleases.v1alpha2.devbox.sealos.io" ]; then
  if [ "${name}" = "-A" ]; then
    printf 'ns-a\tbox-a-v1\n'
  elif [[ "${args}" == *'migrated-from-version'* ]]; then
    [ "${FAKE_MIGRATED:-0}" = "1" ] && printf 'v1alpha1'
  elif [[ "${args}" == *'.spec.version'* ]]; then
    printf 'v1.0.0'
  elif [[ "${args}" == *'.spec.newTag'* ]]; then
    printf 'v1.0.0'
  elif [[ "${args}" == *'.status.phase'* ]]; then
    printf 'Success'
  elif [[ "${args}" == *'.status.sourceImage'* ]]; then
    [ "${FAKE_MIGRATED:-0}" = "1" ] && printf 'registry.example/ns-a/box-a:stopped'
  elif [[ "${args}" == *'.status.originalImage'* ]]; then
    printf 'registry.example/ns-a/box-a:stopped'
  elif [[ "${args}" == *'-o name'* ]]; then
    printf 'devboxrelease.devbox.sealos.io/box-a-v1\n'
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "services" ]; then
  printf 'service/box-a\nservice/box-b\n'
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "service/box-a" ]; then
  printf 'uid-box-a\tdevbox.sealos.io/v1alpha1\n'
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "service/box-b" ]; then
  printf 'uid-box-b\tdevbox.sealos.io/v1alpha1\n'
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "devboxrelease.devbox.sealos.io/box-a-v1" ]; then
  printf 'uid-box-a\tdevbox.sealos.io/v1alpha1\n'
  exit 0
fi

if [ "${command}" = "get" ] && [[ "${args}" == *'-o name'* ]]; then
  exit 0
fi

if [ "${command}" = "patch" ] && [ "${resource}" = "crd" ]; then
  touch "${FAKE_STATE}/bridge-${name}"
  exit 0
fi

if [ "${command}" = "apply" ]; then
  rm -f "${FAKE_STATE}"/bridge-*
  touch "${FAKE_STATE}/final"
  exit 0
fi

case "${command}" in
  api-resources | delete | patch | rollout | scale | wait) exit 0 ;;
esac

printf 'Unhandled fake kubectl command: %s\n' "${args}" >&2
exit 1
EOF

cat >"${FAKE_BIN}/helm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf 'helm' >>"${COMMAND_LOG}"
printf ' %q' "$@" >>"${COMMAND_LOG}"
printf '\n' >>"${COMMAND_LOG}"
exit 0
EOF

chmod +x "${FAKE_BIN}/kubectl" "${FAKE_BIN}/helm"

export COMMAND_LOG FAKE_STATE
export PATH="${FAKE_BIN}:${PATH}"
export DEVBOX_V1_MIGRATION_BACKUP_ROOT="${TMP_DIR}/backups"
export DEVBOX_V1_MIGRATION_POLL_SECONDS=0
export DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS=5

bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system

assert_log_contains() {
  local expected=$1

  if ! grep -F -- "${expected}" "${COMMAND_LOG}" >/dev/null; then
    printf 'Expected command log to contain: %s\n' "${expected}" >&2
    printf '%s\n' '--- command log ---' >&2
    sed -n '1,260p' "${COMMAND_LOG}" >&2
    exit 1
  fi
}

assert_log_contains 'patch devboxes.v1alpha1.devbox.sealos.io box-a'
assert_log_contains 'registry.example/ns-a/box-a:stopped'
assert_log_contains 'storageLimit'
assert_log_contains 'patch service/box-a'
assert_log_contains '/metadata/ownerReferences/0/apiVersion'
assert_log_contains 'patch crd devboxes.devbox.sealos.io --subresource=status'
assert_log_contains 'apply -f'
assert_log_contains 'helm uninstall devbox-v1 -n devbox-system --wait'

completion_file="$(find "${TMP_DIR}/backups" -name migration-complete -type f -print -quit)"
[ -n "${completion_file}" ] || {
  printf 'Migration completion marker was not written\n' >&2
  exit 1
}

audit_file="$(find "${TMP_DIR}/backups" -name migrated-devboxes.tsv -type f -print -quit)"
grep -F $'ns-a\tbox-a\tRunning\tregistry.example/runtime:base-a\tregistry.example/ns-a/box-a:stopped\t20Gi' \
  "${audit_file}" >/dev/null
grep -F $'ns-a\tbox-b\tStopped\tregistry.example/runtime:base-b\tregistry.example/ns-a/box-b:previous\t8Gi' \
  "${audit_file}" >/dev/null

rm -f "${FAKE_STATE}/final"
: >"${COMMAND_LOG}"
export FAKE_COMMIT_STATUS=Pending
export DEVBOX_V1_MIGRATION_BACKUP_ROOT="${TMP_DIR}/rollback-backups"
export DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS=0

if bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system; then
  printf 'Expected pre-bridge migration failure did not occur\n' >&2
  exit 1
fi

assert_log_contains 'scale deployment devbox-frontend -n devbox-system --replicas=1'
assert_log_contains 'patch devboxes.v1alpha1.devbox.sealos.io box-a'
assert_log_contains '\"state\":\"Running\"'
if grep -F -- 'patch crd devboxes.devbox.sealos.io --type=json' "${COMMAND_LOG}" >/dev/null; then
  printf 'Rollback scenario reached the irreversible CRD bridge unexpectedly\n' >&2
  exit 1
fi

rm -f "${FAKE_STATE}/final"
touch "${FAKE_STATE}/bridge-devboxes.devbox.sealos.io"
touch "${FAKE_STATE}/bridge-devboxreleases.devbox.sealos.io"
: >"${COMMAND_LOG}"
resume_dir="${TMP_DIR}/resume-backup"
mkdir -p "${resume_dir}"
printf 'ns-a\tbox-a\tRunning\nns-a\tbox-b\tStopped\n' >"${resume_dir}/original-states.tsv"
: >"${resume_dir}/migrated-devboxes.tsv"
export FAKE_MIGRATED=1
export FAKE_COMMIT_STATUS=Success
export DEVBOX_V1_MIGRATION_RESUME_DIR="${resume_dir}"
unset DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS

bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system

assert_log_contains 'patch devboxes.v1alpha2.devbox.sealos.io box-a -n ns-a --subresource=status'
assert_log_contains 'apply -f'
if grep -F -- 'squash' "${COMMAND_LOG}" >/dev/null; then
  printf 'Resume scenario rewrote an already migrated DevBox spec\n' >&2
  exit 1
fi

post_crd_dir="${TMP_DIR}/post-crd-backup"
mkdir -p "${post_crd_dir}"
: >"${COMMAND_LOG}"
export DEVBOX_V1_MIGRATION_RESUME_DIR="${post_crd_dir}"

bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system

assert_log_contains 'helm uninstall devbox-v1 -n devbox-system --wait'
[ -f "${post_crd_dir}/migration-complete" ] || {
  printf 'Post-CRD resume did not write its completion marker\n' >&2
  exit 1
}
if grep -F -- 'patch devboxes.v1alpha2' "${COMMAND_LOG}" >/dev/null; then
  printf 'Post-CRD resume unexpectedly rewrote migrated objects\n' >&2
  exit 1
fi

printf 'v1 to v2 Controller migration test passed\n'
