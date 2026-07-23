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
    if [[ "${args}" == *'{range .status.storedVersions[*]}{.}'* ]]; then
      exit 0
    fi
    if [ -f "${FAKE_STATE}/final" ]; then
      if [ "${FAKE_TRANSIENT_EMPTY_STORED_VERSIONS:-0}" = "1" ] &&
        [ ! -f "${FAKE_STATE}/stored-versions-observed-${name}" ]; then
        touch "${FAKE_STATE}/stored-versions-observed-${name}"
        exit 0
      fi
      printf 'v1alpha2\n'
    else
      printf 'v1alpha1\n'
    fi
  elif [[ "${args}" == *'-o yaml'* ]]; then
    printf 'apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata:\n  name: %s\n' "${name}"
  fi
  exit 0
fi

if [ "${command}" = "get" ] && [ "${resource}" = "configmap" ] && [ "${name}" = "registry-config" ]; then
  if [[ "${args}" == *'.data.ADMIN_USER'* ]]; then
    printf 'registry-user'
  elif [[ "${args}" == *'.data.ADMIN_PASSWORD'* ]]; then
    printf 'registry-password'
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
  elif [[ "${args}" == *'.spec.state'* ]]; then
    if [ ! -f "${FAKE_STATE}/stop-requested-${name}" ]; then
      printf 'Running'
    elif [ "${FAKE_TRANSIENT_DESIRED_RUNNING_STATE:-0}" = "1" ] &&
      [ ! -f "${FAKE_STATE}/desired-state-observed-${name}" ]; then
      touch "${FAKE_STATE}/desired-state-observed-${name}"
      printf 'Running'
    else
      printf 'Stopped'
    fi
  elif [[ "${args}" == *'.status.phase'* ]]; then
    if [ -f "${FAKE_STATE}/stop-requested-${name}" ]; then
      printf 'Stopped'
    else
      printf 'Running'
    fi
  elif [[ "${args}" == *'.status.state.running.startedAt'* ]]; then
    if [ ! -f "${FAKE_STATE}/stop-requested-${name}" ]; then
      printf '2026-07-20T10:00:01Z'
    elif [ "${FAKE_TRANSIENT_RUNNING_STATE:-0}" = "1" ] &&
      [ ! -f "${FAKE_STATE}/running-state-observed-${name}" ]; then
      touch "${FAKE_STATE}/running-state-observed-${name}"
      printf '2026-07-20T10:00:01Z'
    fi
  elif [[ "${args}" == *'.status.commitHistory[*]'* ]]; then
    printf '2026-07-19T10:00:00Z\t%s-previous\tSuccess\tSuccess\tregistry.example/ns-a/%s:previous\n' \
      "${name}" "${name}"
    current_status=Pending
    if [ -f "${FAKE_STATE}/stop-requested-${name}" ]; then
      current_status="${FAKE_COMMIT_STATUS:-Success}"
    fi
    printf '2026-07-20T10:00:00Z\t%s-current\t%s\tSuccess\tregistry.example/ns-a/%s:stopped\n' \
      "${name}" "${current_status}" "${name}"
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
  if [[ "${args}" == *'app.kubernetes.io/name=box-a,'* ]] &&
    [ ! -f "${FAKE_STATE}/stop-requested-box-a" ]; then
    printf 'box-a-current\n'
  fi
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
      v1_squash='true'
      v1_runtime_class=''
      ;;
    box-b)
      source_image='registry.example/runtime:base-b'
      commit_image='registry.example/ns-a/box-b:previous'
      storage='8Gi'
      uid='uid-box-b'
      v1_squash='false'
      v1_runtime_class='custom-runtime'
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
  elif [[ "${args}" == *'v1-squash'* ]]; then
    printf '%s' "${v1_squash}"
  elif [[ "${args}" == *'v1-runtime-class-name'* ]]; then
    printf '%s' "${v1_runtime_class}"
  elif [[ "${args}" == *'commitHistory'* ]]; then
    printf '2026-07-19T10:00:00Z\tregistry.example/ns-a/%s:old-success\n' "${name}"
    printf '2026-07-20T10:00:00Z\t%s\n' "${commit_image}"
  elif [[ "${args}" == *'ephemeral-storage'* ]]; then
    printf '%s' "${storage}"
  elif [[ "${args}" == *'.spec.squash'* ]]; then
    printf '%s' "${v1_squash}"
  elif [[ "${args}" == *'.spec.runtimeClassName'* ]]; then
    if { [ "${FAKE_MIGRATED:-0}" = "1" ] || [ -f "${FAKE_STATE}/runtime-migrated-${name}" ]; } &&
      [ -z "${v1_runtime_class}" ]; then
      printf '%s' "${DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME:-devbox-runtime}"
    else
      printf '%s' "${v1_runtime_class}"
    fi
  elif [[ "${args}" == *'.spec.config'* ]]; then
    printf '%s\n' \
      'map[cpu:2 memory:4Gi nvidia.com/gpu:1]' \
      'runtime-template' \
      'map[env:[map[name:PLAIN value:value] map[name:FROM_SECRET valueFrom:map[secretKeyRef:map[key:token name:user-secret]]]] ports:[map[containerPort:22 name:ssh] map[containerPort:3000 name:web]] appPorts:[map[name:web port:3000 targetPort:3000]] volumeMounts:[map[mountPath:/data name:data readOnly:true subPath:workspace] map[mountPath:/config name:config]] volumes:[map[name:data persistentVolumeClaim:map[claimName:user-pvc]] map[configMap:map[name:user-config] name:config] map[csi:map[driver:example.csi.io] name:csi-data]]]' \
      'map[extraPorts:[map[containerPort:3000]] type:NodePort]' \
      'map[nvidia.com/gpu.product:A100]' \
      '[map[effect:NoSchedule key:gpu operator:Exists]]' \
      'map[nodeAffinity:map[requiredDuringSchedulingIgnoredDuringExecution:map[nodeSelectorTerms:[map[matchExpressions:[map[key:zone operator:In values:[a]]]]]]]]'
    [ ! -f "${FAKE_STATE}/preserved-spec-mutated-${name}" ] || printf '\nmutated=true'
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
  if [[ "${args}" == *'--subresource=status'* ]]; then
    exit 0
  fi
  touch "${FAKE_STATE}/bridge-${name}"
  exit 0
fi

if [ "${command}" = "patch" ] && [ "${resource}" = "devboxes.v1alpha1.devbox.sealos.io" ]; then
  if [[ "${args}" == *'"state":"Stopped"'* ]]; then
    touch "${FAKE_STATE}/stop-requested-${name}"
  elif [[ "${args}" == *'"state":"Running"'* ]]; then
    rm -f "${FAKE_STATE}/stop-requested-${name}"
  fi
  exit 0
fi

if [ "${command}" = "patch" ] && [ "${resource}" = "devboxes.v1alpha2.devbox.sealos.io" ]; then
  if [[ "${args}" == *'runtimeClassName'* ]]; then
    touch "${FAKE_STATE}/runtime-migrated-${name}"
  fi
  if [ "${FAKE_MUTATE_PRESERVED:-0}" = "1" ] && [[ "${args}" == *'migrated-from-version'* ]]; then
    touch "${FAKE_STATE}/preserved-spec-mutated-${name}"
  fi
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
[ "${1:-}" != "status" ] || [ "${FAKE_HELM_STATUS_MISSING:-0}" != "1" ] || exit 1
exit 0
EOF

cat >"${FAKE_BIN}/curl" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf 'curl' >>"${COMMAND_LOG}"
printf ' %q' "$@" >>"${COMMAND_LOG}"
printf '\n' >>"${COMMAND_LOG}"
printf '200'
EOF

chmod +x "${FAKE_BIN}/kubectl" "${FAKE_BIN}/helm" "${FAKE_BIN}/curl"

export COMMAND_LOG FAKE_STATE
export PATH="${FAKE_BIN}:${PATH}"
export DEVBOX_V1_MIGRATION_BACKUP_ROOT="${TMP_DIR}/backups"
export DEVBOX_V1_MIGRATION_POLL_SECONDS=0
export DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS=5
export DEVBOX_V1_MIGRATION_CRD_TIMEOUT_SECONDS=5
export DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME=devbox-runtime-v2
export FAKE_TRANSIENT_EMPTY_STORED_VERSIONS=1
export FAKE_TRANSIENT_DESIRED_RUNNING_STATE=1
export FAKE_TRANSIENT_RUNNING_STATE=1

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
assert_log_contains 'runtimeClassName'
assert_log_contains 'devbox-runtime-v2'
assert_log_contains 'v1-squash'
assert_log_contains '.spec.config'
assert_log_contains 'patch service/box-a'
assert_log_contains '/metadata/ownerReferences/0/apiVersion'
assert_log_contains 'patch crd devboxes.devbox.sealos.io --subresource=status'
assert_log_contains 'apply -f'
assert_log_contains 'helm uninstall devbox-v1 -n devbox-system --wait'
assert_log_contains 'delete deployment devbox-controller-manager -n devbox-system --ignore-not-found=true'

status_patch_count="$(grep -F -c -- 'patch crd devboxes.devbox.sealos.io --subresource=status' "${COMMAND_LOG}")"
if [ "${status_patch_count}" -lt 2 ]; then
  printf 'Expected final CRD convergence to refresh storedVersions after a transient empty read\n' >&2
  exit 1
fi

assert_log_contains 'patch devboxes.v1alpha2.devbox.sealos.io box-a'
assert_log_contains 'curl'
assert_log_contains '/v2/ns-a/box-a/manifests/stopped'

baseline_file="$(find "${TMP_DIR}/backups" -name stop-commit-baselines.tsv -type f -print -quit)"
[ -n "${baseline_file}" ] || {
  printf 'Stop commit baseline was not written\n' >&2
  exit 1
}
grep -F $'ns-a\tbox-a\tbox-a-current\t2026-07-20T10:00:00Z\tregistry.example/ns-a/box-a:stopped' \
  "${baseline_file}" >/dev/null

running_state_read_count="$(grep -F -c -- '.status.state.running.startedAt' "${COMMAND_LOG}")"
if [ "${running_state_read_count}" -lt 4 ]; then
  printf 'Expected migration to keep polling while v1 status.state was still Running\n' >&2
  exit 1
fi

desired_state_read_count="$(grep -F -c -- '.spec.state' "${COMMAND_LOG}")"
if [ "${desired_state_read_count}" -lt 3 ]; then
  printf 'Expected migration to keep the v1 Controller running while spec.state was still Running\n' >&2
  exit 1
fi

completion_file="$(find "${TMP_DIR}/backups" -name migration-complete -type f -print -quit)"
[ -n "${completion_file}" ] || {
  printf 'Migration completion marker was not written\n' >&2
  exit 1
}

audit_file="$(find "${TMP_DIR}/backups" -name migrated-devboxes.tsv -type f -print -quit)"
grep -F $'ns-a\tbox-a\tRunning\tregistry.example/runtime:base-a\tregistry.example/ns-a/box-a:stopped\t20Gi\ttrue\t\tdevbox-runtime-v2' \
  "${audit_file}" >/dev/null
grep -F $'ns-a\tbox-b\tStopped\tregistry.example/runtime:base-b\tregistry.example/ns-a/box-b:previous\t8Gi\tfalse\tcustom-runtime\tcustom-runtime' \
  "${audit_file}" >/dev/null

if grep -F 'kubectl patch devboxes.v1alpha2.devbox.sealos.io' "${COMMAND_LOG}" |
  grep -E '\\"(config|resource|network|nodeSelector|tolerations|affinity)\\"' >/dev/null; then
  printf 'Migration patch unexpectedly rewrote preserved DevBox fields\n' >&2
  exit 1
fi

rm -f "${FAKE_STATE}/final" "${FAKE_STATE}"/stop-requested-* \
  "${FAKE_STATE}"/desired-state-observed-* "${FAKE_STATE}"/running-state-observed-*
: >"${COMMAND_LOG}"
export FAKE_COMMIT_STATUS=Pending
export FAKE_TRANSIENT_DESIRED_RUNNING_STATE=0
export FAKE_TRANSIENT_RUNNING_STATE=0
export DEVBOX_V1_MIGRATION_BACKUP_ROOT="${TMP_DIR}/rollback-backups"
export DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS=0

if bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system; then
  printf 'Expected pre-bridge migration failure did not occur\n' >&2
  exit 1
fi

assert_log_contains 'scale deployment devbox-frontend -n devbox-system --replicas=1'
assert_log_contains 'patch devboxes.v1alpha1.devbox.sealos.io box-a'
if ! grep -F -- 'patch devboxes.v1alpha1.devbox.sealos.io box-a' "${COMMAND_LOG}" |
  grep -F -- 'Running' >/dev/null; then
  printf 'Rollback did not restore the original Running desired state\n' >&2
  exit 1
fi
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
if grep -F -- '\"squash\":null' "${COMMAND_LOG}" >/dev/null; then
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
assert_log_contains 'delete deployment devbox-controller-manager -n devbox-system --ignore-not-found=true'
[ -f "${post_crd_dir}/migration-complete" ] || {
  printf 'Post-CRD resume did not write its completion marker\n' >&2
  exit 1
}
if grep -F -- 'patch devboxes.v1alpha2' "${COMMAND_LOG}" >/dev/null; then
  printf 'Post-CRD resume unexpectedly rewrote migrated objects\n' >&2
  exit 1
fi

non_helm_state="${TMP_DIR}/non-helm-state"
non_helm_dir="${TMP_DIR}/non-helm-backup"
mkdir -p "${non_helm_state}" "${non_helm_dir}"
touch "${non_helm_state}/final"
: >"${COMMAND_LOG}"
export FAKE_STATE="${non_helm_state}"
export FAKE_HELM_STATUS_MISSING=1
export DEVBOX_V1_MIGRATION_RESUME_DIR="${non_helm_dir}"

bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system

assert_log_contains 'delete deployment devbox-controller-manager -n devbox-system --ignore-not-found=true'
assert_log_contains 'delete deployment devbox-frontend -n devbox-system --ignore-not-found=true'
if grep -F -- 'helm uninstall' "${COMMAND_LOG}" >/dev/null; then
  printf 'Non-Helm cleanup unexpectedly attempted Helm uninstall\n' >&2
  exit 1
fi
unset FAKE_HELM_STATUS_MISSING

mutation_state="${TMP_DIR}/mutation-state"
mkdir -p "${mutation_state}"
: >"${COMMAND_LOG}"
export FAKE_STATE="${mutation_state}"
export FAKE_MUTATE_PRESERVED=1
export DEVBOX_V1_MIGRATION_BACKUP_ROOT="${TMP_DIR}/mutation-backups"
unset FAKE_MIGRATED DEVBOX_V1_MIGRATION_RESUME_DIR

if bash "${SCRIPT_DIR}/migrate-controller-v1-to-v2.sh" \
  "${DEPLOY_DIR}/charts/devbox-v2" devbox-system; then
  printf 'Expected preserved-spec verification failure did not occur\n' >&2
  exit 1
fi

assert_log_contains 'patch devboxes.v1alpha2.devbox.sealos.io box-a'
if [ -f "${mutation_state}/final" ]; then
  printf 'Preserved-spec failure unexpectedly reached final CRD installation\n' >&2
  exit 1
fi

printf 'v1 to v2 Controller migration test passed\n'
