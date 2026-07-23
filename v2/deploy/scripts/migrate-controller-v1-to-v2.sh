#!/usr/bin/env bash
set -euo pipefail

DEVBOX_CRD_NAME="devboxes.devbox.sealos.io"
DEVBOX_RELEASE_CRD_NAME="devboxreleases.devbox.sealos.io"
DEVBOX_CRD_FILE="devbox.sealos.io_devboxes.yaml"
DEVBOX_RELEASE_CRD_FILE="devbox.sealos.io_devboxreleases.yaml"
V1_DEVBOX_RESOURCE="devboxes.v1alpha1.devbox.sealos.io"
V1_DEVBOX_RELEASE_RESOURCE="devboxreleases.v1alpha1.devbox.sealos.io"
V2_DEVBOX_RESOURCE="devboxes.v1alpha2.devbox.sealos.io"
V2_DEVBOX_RELEASE_RESOURCE="devboxreleases.v1alpha2.devbox.sealos.io"
MIGRATION_BACKUP_DIR=""
MIGRATION_ROLLBACK_ALLOWED="false"
MIGRATION_RUNTIME_CLASS_NAME="${DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME:-${DEVBOX_RUNTIME_CLASS_NAME:-devbox-runtime}}"
MIGRATION_REGISTRY_USER=""
MIGRATION_REGISTRY_PASSWORD=""

migration_info() {
  if declare -F info >/dev/null 2>&1; then
    info "$*"
  else
    printf 'INFO: %s\n' "$*"
  fi
}

migration_warn() {
  if declare -F warn >/dev/null 2>&1; then
    warn "$*"
  else
    printf 'WARN: %s\n' "$*" >&2
  fi
}

migration_die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_migration_command() {
  command -v "$1" >/dev/null 2>&1 || migration_die "Required command not found: $1"
}

json_escape() {
  local value=$1

  value=${value//\\/\\\\}
  value=${value//\"/\\\"}
  value=${value//$'\n'/\\n}
  value=${value//$'\r'/\\r}
  value=${value//$'\t'/\\t}
  printf '%s' "${value}"
}

crd_version_matrix() {
  kubectl get crd "$1" \
    -o jsonpath='{range .spec.versions[*]}{.name}{":"}{.served}{":"}{.storage}{"\n"}{end}'
}

crd_stored_versions() {
  kubectl get crd "$1" \
    -o jsonpath='{range .status.storedVersions[*]}{@}{"\n"}{end}'
}

is_v1_only_crd() {
  local matrix

  matrix="$(crd_version_matrix "$1")"
  [ "${matrix}" = "v1alpha1:true:true" ]
}

is_v2_only_crd() {
  local matrix

  matrix="$(crd_version_matrix "$1")"
  [ "${matrix}" = "v1alpha2:true:true" ]
}

is_v1_v2_bridge_crd() {
  local matrix

  matrix="$(crd_version_matrix "$1")"
  [ "${matrix}" = $'v1alpha1:true:false\nv1alpha2:true:true' ]
}

write_live_backup() {
  local backup_dir=$1

  kubectl get crd "${DEVBOX_CRD_NAME}" -o yaml >"${backup_dir}/${DEVBOX_CRD_NAME}.yaml"
  kubectl get crd "${DEVBOX_RELEASE_CRD_NAME}" -o yaml >"${backup_dir}/${DEVBOX_RELEASE_CRD_NAME}.yaml"
  kubectl get "${V1_DEVBOX_RESOURCE}" -A -o json >"${backup_dir}/devboxes-before-stop.json"
  kubectl get "${V1_DEVBOX_RELEASE_RESOURCE}" -A -o json >"${backup_dir}/devboxreleases-v1.json"
  kubectl get "${V1_DEVBOX_RESOURCE}" -A \
    -o jsonpath='{range .items[*]}{.metadata.namespace}{"\t"}{.metadata.name}{"\t"}{.spec.state}{"\n"}{end}' \
    >"${backup_dir}/original-states.tsv"
}

record_and_scale_deployment() {
  local backup_dir=$1
  local namespace=$2
  local name=$3
  local replicas
  local deployment

  if ! deployment="$(kubectl get deployment "${name}" -n "${namespace}" \
    --ignore-not-found -o name)"; then
    migration_die "Failed to check deployment ${namespace}/${name}"
  fi
  if [ -z "${deployment}" ]; then
    return 0
  fi

  replicas="$(kubectl get deployment "${name}" -n "${namespace}" -o jsonpath='{.spec.replicas}')"
  replicas="${replicas:-0}"
  printf '%s\t%s\t%s\n' "${namespace}" "${name}" "${replicas}" \
    >>"${backup_dir}/scaled-deployments.tsv"
  kubectl scale deployment "${name}" -n "${namespace}" --replicas=0
  kubectl rollout status deployment/"${name}" -n "${namespace}" --timeout=120s
}

restore_scaled_deployments() {
  local backup_dir=$1
  local namespace
  local name
  local replicas

  [ -f "${backup_dir}/scaled-deployments.tsv" ] || return 0
  while IFS=$'\t' read -r namespace name replicas; do
    [ -n "${name}" ] || continue
    kubectl scale deployment "${name}" -n "${namespace}" --replicas="${replicas}" || true
  done <"${backup_dir}/scaled-deployments.tsv"
}

restore_original_v1_states() {
  local backup_dir=$1
  local namespace
  local name
  local state

  [ -f "${backup_dir}/original-states.tsv" ] || return 0
  while IFS=$'\t' read -r namespace name state; do
    [ -n "${name}" ] || continue
    kubectl patch "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      --type=merge -p "{\"spec\":{\"state\":\"$(json_escape "${state}")\"}}" || true
  done <"${backup_dir}/original-states.tsv"
}

migration_exit_trap() {
  local exit_code=$?

  if [ "${exit_code}" -ne 0 ] && [ "${MIGRATION_ROLLBACK_ALLOWED}" = "true" ] &&
    [ -n "${MIGRATION_BACKUP_DIR}" ]; then
    migration_warn "Migration failed before the CRD storage switch; restoring v1 deployments and desired states."
    restore_scaled_deployments "${MIGRATION_BACKUP_DIR}"
    restore_original_v1_states "${MIGRATION_BACKUP_DIR}"
  elif [ "${exit_code}" -ne 0 ] && [ -n "${MIGRATION_BACKUP_DIR}" ]; then
    migration_warn "Migration stopped after the CRD storage switch. Do not restart v1; fix the error and resume with DEVBOX_V1_MIGRATION_RESUME_DIR=${MIGRATION_BACKUP_DIR}."
  fi

  return "${exit_code}"
}

scale_frontend_write_paths() {
  local backup_dir=$1
  local release_namespace=$2
  local namespace
  local seen=""

  for namespace in "${release_namespace}" devbox-system devbox-frontend; do
    case " ${seen} " in
      *" ${namespace} "*) continue ;;
    esac
    seen="${seen} ${namespace}"
    record_and_scale_deployment "${backup_dir}" "${namespace}" devbox-frontend
  done
}

find_controller_namespace() {
  local release_namespace=$1
  local namespace
  local seen=""
  local deployment

  for namespace in "${release_namespace}" devbox-system; do
    case " ${seen} " in
      *" ${namespace} "*) continue ;;
    esac
    seen="${seen} ${namespace}"
    if ! deployment="$(kubectl get deployment devbox-controller-manager -n "${namespace}" \
      --ignore-not-found -o name)"; then
      return 1
    fi
    if [ -n "${deployment}" ]; then
      printf '%s' "${namespace}"
      return 0
    fi
  done

  return 1
}

ensure_no_pending_v1_releases() {
  local releases
  local namespace
  local name
  local phase

  if ! releases="$(kubectl get "${V1_DEVBOX_RELEASE_RESOURCE}" -A \
    -o jsonpath='{range .items[*]}{.metadata.namespace}{"\t"}{.metadata.name}{"\t"}{.status.phase}{"\n"}{end}')"; then
    migration_die "Failed to list v1 DevBoxReleases"
  fi
  while IFS=$'\t' read -r namespace name phase; do
    [ -n "${name}" ] || continue
    case "${phase}" in
      Success | Failed) ;;
      *)
        migration_die "DevBoxRelease ${namespace}/${name} is ${phase:-Pending}; finish or remove the release before upgrading."
        ;;
    esac
  done <<<"${releases}"
}

v1_commit_for_pod() {
  local namespace=$1
  local name=$2
  local expected_pod=$3
  local commit_time
  local commit_pod
  local commit_status
  local commit_predicated_status
  local commit_image

  while IFS=$'\t' read -r commit_time commit_pod commit_status commit_predicated_status commit_image; do
    [ "${commit_pod}" = "${expected_pod}" ] || continue
    printf '%s\t%s\t%s\t%s\n' \
      "${commit_time}" "${commit_status}" "${commit_predicated_status}" "${commit_image}"
    return 0
  done < <(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{range .status.commitHistory[*]}{.time}{"\t"}{.pod}{"\t"}{.status}{"\t"}{.predicatedStatus}{"\t"}{.image}{"\n"}{end}')

  return 1
}

capture_v1_stop_commit_baseline() {
  local namespace=$1
  local name=$2
  local phase
  local running_since
  local pod_names
  local commit
  local commit_time
  local commit_status
  local commit_predicated_status
  local commit_image

  phase="$(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.phase}')"
  running_since="$(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.state.running.startedAt}')"
  pod_names="$(kubectl get pods -n "${namespace}" \
    -l "app.kubernetes.io/name=${name},app.kubernetes.io/part-of=devbox,app.kubernetes.io/managed-by=sealos" \
    -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}')"

  [ "${phase}" = "Running" ] || return 1
  [ -n "${running_since}" ] || return 1
  [ -n "${pod_names}" ] || return 1
  [[ "${pod_names}" != *$'\n'* ]] || return 1

  commit="$(v1_commit_for_pod "${namespace}" "${name}" "${pod_names}" || true)"
  IFS=$'\t' read -r commit_time commit_status commit_predicated_status commit_image <<<"${commit}"
  [ -n "${commit_time}" ] || return 1
  [ "${commit_status}" = "Pending" ] || return 1
  [ "${commit_predicated_status}" = "Success" ] || return 1
  [ -n "${commit_image}" ] || return 1

  printf '%s\t%s\t%s\n' "${pod_names}" "${commit_time}" "${commit_image}"
}

wait_and_record_v1_stop_commit_baselines() {
  local states_file=$1
  local baselines_file=$2
  local timeout_seconds=$3
  local poll_seconds=$4
  local deadline=$((SECONDS + timeout_seconds))
  local pending
  local namespace
  local name
  local state
  local baseline
  local temporary_file="${baselines_file}.tmp"

  while :; do
    pending=()
    : >"${temporary_file}"
    while IFS=$'\t' read -r namespace name state; do
      [ -n "${name}" ] || continue
      [ "${state}" = "Running" ] || continue

      if baseline="$(capture_v1_stop_commit_baseline "${namespace}" "${name}")"; then
        printf '%s\t%s\t%s\n' "${namespace}" "${name}" "${baseline}" \
          >>"${temporary_file}"
      else
        pending+=("${namespace}/${name}")
      fi
    done <"${states_file}"

    if [ "${#pending[@]}" -eq 0 ]; then
      mv "${temporary_file}" "${baselines_file}"
      migration_info "Recorded the active v1 Pod commit for every running DevBox"
      return 0
    fi
    if [ "${SECONDS}" -ge "${deadline}" ]; then
      rm -f "${temporary_file}"
      migration_die "Timed out waiting for running v1 DevBoxes to become committable: ${pending[*]}"
    fi

    migration_info "Waiting for committable v1 DevBoxes: ${pending[*]}"
    sleep "${poll_seconds}"
  done
}

load_migration_registry_credentials() {
  MIGRATION_REGISTRY_USER="${DEVBOX_V1_MIGRATION_REGISTRY_USER:-$(kubectl get configmap registry-config -n sealos-system -o jsonpath='{.data.ADMIN_USER}')}"
  MIGRATION_REGISTRY_PASSWORD="${DEVBOX_V1_MIGRATION_REGISTRY_PASSWORD:-$(kubectl get configmap registry-config -n sealos-system -o jsonpath='{.data.ADMIN_PASSWORD}')}"
  [ -n "${MIGRATION_REGISTRY_USER}" ] ||
    migration_die "Registry user is empty; set DEVBOX_V1_MIGRATION_REGISTRY_USER before stopping v1 DevBoxes."
  [ -n "${MIGRATION_REGISTRY_PASSWORD}" ] ||
    migration_die "Registry password is empty; set DEVBOX_V1_MIGRATION_REGISTRY_PASSWORD before stopping v1 DevBoxes."
}

registry_manifest_exists() {
  local image=$1
  local registry
  local repository_and_tag
  local repository
  local tag
  local scheme
  local status

  [[ "${image}" == */*:* ]] || return 1
  registry="${image%%/*}"
  repository_and_tag="${image#*/}"
  repository="${repository_and_tag%:*}"
  tag="${repository_and_tag##*:}"
  [ -n "${registry}" ] && [ -n "${repository}" ] && [ -n "${tag}" ] || return 1

  for scheme in https http; do
    status="$(curl --silent --location --insecure --connect-timeout 5 --max-time 15 \
      --output /dev/null --write-out '%{http_code}' \
      --user "${MIGRATION_REGISTRY_USER}:${MIGRATION_REGISTRY_PASSWORD}" \
      --header 'Accept: application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json' \
      "${scheme}://${registry}/v2/${repository}/manifests/${tag}" || true)"
    [ "${status}" = "200" ] && return 0
  done

  return 1
}

stop_running_v1_devboxes() {
  local baselines_file=$1
  local namespace
  local name
  local expected_pod
  local expected_commit_time
  local expected_commit_image
  local actual_baseline

  while IFS=$'\t' read -r namespace name expected_pod expected_commit_time expected_commit_image; do
    [ -n "${name}" ] || continue
    actual_baseline="$(capture_v1_stop_commit_baseline "${namespace}" "${name}" || true)"
    [ "${actual_baseline}" = "${expected_pod}"$'\t'"${expected_commit_time}"$'\t'"${expected_commit_image}" ] ||
      migration_die "The active Pod or commit changed before stopping v1 DevBox ${namespace}/${name}; retry the migration."

    migration_info "Stopping v1 DevBox ${namespace}/${name} before migration"
    kubectl patch "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      --type=merge -p '{"spec":{"state":"Stopped"}}'
  done <"${baselines_file}"
}

v1_devbox_stop_is_durable() {
  local namespace=$1
  local name=$2
  local expected_pod=$3
  local expected_commit_time=$4
  local expected_commit_image=$5
  local desired_state
  local phase
  local running_since
  local commit
  local commit_time
  local commit_status
  local commit_predicated_status
  local commit_image
  local pod_names

  desired_state="$(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.state}')"
  phase="$(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.phase}')"
  running_since="$(kubectl get "${V1_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.state.running.startedAt}')"
  commit="$(v1_commit_for_pod "${namespace}" "${name}" "${expected_pod}" || true)"
  IFS=$'\t' read -r commit_time commit_status commit_predicated_status commit_image <<<"${commit}"
  pod_names="$(kubectl get pods -n "${namespace}" \
    -l "app.kubernetes.io/name=${name},app.kubernetes.io/part-of=devbox,app.kubernetes.io/managed-by=sealos" \
    -o name)"

  [ "${desired_state}" = "Stopped" ] &&
    [ "${phase}" = "Stopped" ] &&
    [ -z "${running_since}" ] &&
    [ "${commit_time}" = "${expected_commit_time}" ] &&
    [ "${commit_status}" = "Success" ] &&
    [ "${commit_predicated_status}" = "Success" ] &&
    [ "${commit_image}" = "${expected_commit_image}" ] &&
    [ -z "${pod_names}" ] &&
    registry_manifest_exists "${expected_commit_image}"
}

wait_for_v1_devboxes_to_stop() {
  local baselines_file=$1
  local timeout_seconds=$2
  local poll_seconds=$3
  local deadline=$((SECONDS + timeout_seconds))
  local pending
  local namespace
  local name
  local expected_pod
  local expected_commit_time
  local expected_commit_image

  while :; do
    pending=()
    while IFS=$'\t' read -r namespace name expected_pod expected_commit_time expected_commit_image; do
      [ -n "${name}" ] || continue
      if ! v1_devbox_stop_is_durable \
        "${namespace}" "${name}" "${expected_pod}" "${expected_commit_time}" "${expected_commit_image}"; then
        pending+=("${namespace}/${name}")
      fi
    done <"${baselines_file}"

    if [ "${#pending[@]}" -eq 0 ]; then
      migration_info "All running v1 DevBoxes stopped, cleared Running state, and published their active Pod commits"
      return 0
    fi
    if [ "${SECONDS}" -ge "${deadline}" ]; then
      migration_die "Timed out waiting for durable v1 DevBox commits: ${pending[*]}"
    fi

    migration_info "Waiting for v1 DevBox commits: ${pending[*]}"
    sleep "${poll_seconds}"
  done
}

apply_v2_storage_bridge() {
  local crd_name=$1
  local bridge_patch

  bridge_patch='[
    {"op":"add","path":"/spec/conversion","value":{"strategy":"None"}},
    {"op":"replace","path":"/spec/versions/0/storage","value":false},
    {"op":"add","path":"/spec/versions/-","value":{
      "name":"v1alpha2",
      "served":true,
      "storage":true,
      "schema":{"openAPIV3Schema":{"type":"object","x-kubernetes-preserve-unknown-fields":true}},
      "subresources":{"status":{}}
    }}
  ]'

  migration_info "Adding temporary v1alpha2 storage bridge to ${crd_name}"
  kubectl patch crd "${crd_name}" --type=json -p "${bridge_patch}"
  kubectl wait --for=condition=Established "crd/${crd_name}" --timeout=60s
}

rewrite_resource_owner_reference() {
  local namespace=$1
  local resource_name=$2
  local devbox_uid=$3
  local owner_uid
  local owner_api_version
  local owner_index=0
  local owner_references

  if ! owner_references="$(kubectl get "${resource_name}" -n "${namespace}" \
    -o jsonpath='{range .metadata.ownerReferences[*]}{.uid}{"\t"}{.apiVersion}{"\n"}{end}')"; then
    migration_die "Failed to read owner references for ${namespace}/${resource_name}"
  fi
  while IFS=$'\t' read -r owner_uid owner_api_version; do
    [ -n "${owner_uid}" ] || continue
    if [ "${owner_uid}" = "${devbox_uid}" ] &&
      [ "${owner_api_version}" = "devbox.sealos.io/v1alpha1" ]; then
      kubectl patch "${resource_name}" -n "${namespace}" --type=json \
        -p "[{\"op\":\"replace\",\"path\":\"/metadata/ownerReferences/${owner_index}/apiVersion\",\"value\":\"devbox.sealos.io/v1alpha2\"}]"
    fi
    owner_index=$((owner_index + 1))
  done <<<"${owner_references}"
}

rewrite_owner_references_for_type() {
  local namespace=$1
  local resource_type=$2
  local devbox_uid=$3
  local optional=${4:-false}
  local resource_names
  local resource_name

  if ! resource_names="$(kubectl get "${resource_type}" -n "${namespace}" -o name 2>/dev/null)"; then
    if [ "${optional}" = "true" ]; then
      return 0
    fi
    migration_die "Failed to list ${resource_type} in namespace ${namespace} while rewriting owner references"
  fi
  while IFS= read -r resource_name; do
    [ -n "${resource_name}" ] || continue
    rewrite_resource_owner_reference "${namespace}" "${resource_name}" "${devbox_uid}"
  done <<<"${resource_names}"
}

rewrite_devbox_dependent_owner_references() {
  local namespace=$1
  local name=$2
  local devbox_uid
  local resource_type
  local required_resource_types=(
    pods
    services
    secrets
    configmaps
    persistentvolumeclaims
    ingresses.networking.k8s.io
    jobs.batch
    serviceaccounts
    roles.rbac.authorization.k8s.io
    rolebindings.rbac.authorization.k8s.io
    "${V2_DEVBOX_RELEASE_RESOURCE}"
  )
  local optional_resource_types=(
    issuers.cert-manager.io
    certificates.cert-manager.io
  )

  devbox_uid="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.metadata.uid}')"
  [ -n "${devbox_uid}" ] || migration_die "DevBox ${namespace}/${name} has no UID"

  for resource_type in "${required_resource_types[@]}"; do
    rewrite_owner_references_for_type "${namespace}" "${resource_type}" "${devbox_uid}"
  done
  for resource_type in "${optional_resource_types[@]}"; do
    rewrite_owner_references_for_type "${namespace}" "${resource_type}" "${devbox_uid}" true
  done
}

latest_successful_v1_commit_image() {
  local namespace=$1
  local name=$2
  local latest_commit

  latest_commit="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{range .status.commitHistory[?(@.status=="Success")]}{.time}{"\t"}{.image}{"\n"}{end}' |
    LC_ALL=C sort -r -k1,1 | sed -n '1p')"
  printf '%s' "${latest_commit#*$'\t'}"
}

v1_stop_baseline_image() {
  local namespace=$1
  local name=$2
  local baselines_file="${MIGRATION_BACKUP_DIR}/stop-commit-baselines.tsv"
  local baseline_namespace
  local baseline_name
  local baseline_pod
  local baseline_time
  local baseline_image

  [ -f "${baselines_file}" ] || return 1
  while IFS=$'\t' read -r baseline_namespace baseline_name baseline_pod baseline_time baseline_image; do
    if [ "${baseline_namespace}" = "${namespace}" ] &&
      [ "${baseline_name}" = "${name}" ] &&
      [ -n "${baseline_pod}" ] && [ -n "${baseline_time}" ]; then
      printf '%s' "${baseline_image}"
      return 0
    fi
  done <"${baselines_file}"

  return 1
}

preserved_devbox_spec_snapshot() {
  local namespace=$1
  local name=$2

  kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.resource}{"\n"}{.spec.templateID}{"\n"}{.spec.config}{"\n"}{.spec.network}{"\n"}{.spec.nodeSelector}{"\n"}{.spec.tolerations}{"\n"}{.spec.affinity}'
}

verify_preserved_devbox_spec() {
  local namespace=$1
  local name=$2
  local expected=$3
  local actual

  actual="$(preserved_devbox_spec_snapshot "${namespace}" "${name}")"
  if [ "${actual}" != "${expected}" ]; then
    migration_die "Migration changed preserved resource/config/network/scheduling fields for DevBox ${namespace}/${name}. Restore it from ${MIGRATION_BACKUP_DIR}/devboxes-after-stop.json before resuming."
  fi
}

verify_migrated_runtime_class() {
  local namespace=$1
  local name=$2
  local expected=$3
  local actual

  actual="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.runtimeClassName}')"
  if [ "${actual}" != "${expected}" ]; then
    migration_die "DevBox ${namespace}/${name} RuntimeClass migration failed: expected ${expected}, got ${actual:-<empty>}"
  fi
}

migrate_one_devbox() {
  local namespace=$1
  local name=$2
  local original_state=$3
  local source_image
  local committed_image
  local verified_stop_image
  local storage_limit
  local storage_patch=""
  local runtime_class_name
  local runtime_class_patch
  local v1_runtime_class_name
  local v1_squash
  local preserved_spec
  local object_patch
  local migration_marker

  preserved_spec="$(preserved_devbox_spec_snapshot "${namespace}" "${name}")"
  migration_marker="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.metadata.annotations.devbox\.sealos\.io/migrated-from-version}')"
  if [ "${migration_marker}" = "v1alpha1" ]; then
    source_image="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.metadata.annotations.devbox\.sealos\.io/v1-source-image}')"
    committed_image="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.image}')"
    v1_squash="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.metadata.annotations.devbox\.sealos\.io/v1-squash}')"
    v1_runtime_class_name="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.metadata.annotations.devbox\.sealos\.io/v1-runtime-class-name}')"
  else
    source_image="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.image}')"
    committed_image="$(latest_successful_v1_commit_image "${namespace}" "${name}")"
    committed_image="${committed_image:-${source_image}}"
    if [ "${original_state}" = "Running" ]; then
      verified_stop_image="$(v1_stop_baseline_image "${namespace}" "${name}" || true)"
      if [ -n "${verified_stop_image}" ] && [ "${committed_image}" != "${verified_stop_image}" ]; then
        migration_die "Latest successful commit for DevBox ${namespace}/${name} does not match the verified stop commit."
      fi
    fi
    v1_squash="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.squash}')"
    v1_runtime_class_name="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.runtimeClassName}')"
  fi
  v1_squash="${v1_squash:-false}"
  storage_limit="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath="{.spec.resource['ephemeral-storage']}")"
  runtime_class_name="$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.runtimeClassName}')"
  if [ -z "${runtime_class_name}" ]; then
    runtime_class_name="${MIGRATION_RUNTIME_CLASS_NAME}"
  fi
  [ -n "${runtime_class_name}" ] ||
    migration_die "The v2 RuntimeClass for migrated DevBoxes is empty. Set DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME."
  runtime_class_patch="\"runtimeClassName\":\"$(json_escape "${runtime_class_name}")\""

  if [ -n "${storage_limit}" ]; then
    storage_patch=",\"storageLimit\":\"$(json_escape "${storage_limit}")\""
  else
    migration_warn "DevBox ${namespace}/${name} has no resource.ephemeral-storage; leaving storageLimit empty"
  fi

  migration_info "Migrating DevBox ${namespace}/${name} to v1alpha2"
  if [ "${migration_marker}" != "v1alpha1" ]; then
    object_patch="{
      \"metadata\":{\"annotations\":{
        \"devbox.sealos.io/migrated-from-version\":\"v1alpha1\",
        \"devbox.sealos.io/v1-source-image\":\"$(json_escape "${source_image}")\",
        \"devbox.sealos.io/v1-squash\":\"$(json_escape "${v1_squash}")\",
        \"devbox.sealos.io/v1-runtime-class-name\":\"$(json_escape "${v1_runtime_class_name}")\"
      }},
      \"spec\":{
        \"squash\":null,
        \"state\":\"$(json_escape "${original_state}")\",
        \"image\":\"$(json_escape "${committed_image}")\",
        ${runtime_class_patch}${storage_patch}
      }
    }"
    kubectl patch "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
      --type=merge -p "${object_patch}"
  elif [ -z "$(kubectl get "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.spec.runtimeClassName}')" ]; then
    kubectl patch "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" --type=merge \
      -p "{\"spec\":{${runtime_class_patch}}}"
  fi
  verify_preserved_devbox_spec "${namespace}" "${name}" "${preserved_spec}"
  verify_migrated_runtime_class "${namespace}" "${name}" "${runtime_class_name}"
  kubectl patch "${V2_DEVBOX_RESOURCE}" "${name}" -n "${namespace}" \
    --subresource=status --type=merge \
    -p '{"status":{"commitHistory":null,"lastState":null,"state":null,"contentID":"","node":"","commitRecords":{},"conditions":[]}}'
  rewrite_devbox_dependent_owner_references "${namespace}" "${name}"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' \
    "${namespace}" "${name}" "${original_state}" "${source_image}" "${committed_image}" \
    "${storage_limit}" "${v1_squash}" "${v1_runtime_class_name}" "${runtime_class_name}" \
    >>"${MIGRATION_BACKUP_DIR}/migrated-devboxes.tsv"
}

migrate_v1_devboxes() {
  local states_file=$1
  local namespace
  local name
  local state

  while IFS=$'\t' read -r namespace name state; do
    [ -n "${name}" ] || continue
    migrate_one_devbox "${namespace}" "${name}" "${state}"
  done <"${states_file}"
}

migrate_one_devbox_release() {
  local namespace=$1
  local name=$2
  local version
  local phase
  local source_image
  local target_image
  local object_patch
  local status_patch
  local migration_marker

  migration_marker="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.metadata.annotations.devbox\.sealos\.io/migrated-from-version}')"
  if [ "${migration_marker}" = "v1alpha1" ]; then
    version="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.version}')"
  else
    version="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.spec.newTag}')"
  fi
  phase="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.phase}')"
  source_image="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
    -o jsonpath='{.status.sourceImage}')"
  if [ -z "${source_image}" ]; then
    source_image="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
      -o jsonpath='{.status.originalImage}')"
  fi
  target_image="$(retag_image "${source_image}" "${version}")"

  status_patch="{
    \"status\":{
      \"originalImage\":null,
      \"phase\":\"$(json_escape "${phase}")\",
      \"sourceImage\":\"$(json_escape "${source_image}")\",
      \"targetImage\":\"$(json_escape "${target_image}")\"
    }
  }"

  migration_info "Migrating DevBoxRelease ${namespace}/${name} to v1alpha2"
  if [ "${migration_marker}" != "v1alpha1" ]; then
    object_patch="{
      \"metadata\":{\"annotations\":{\"devbox.sealos.io/migrated-from-version\":\"v1alpha1\"}},
      \"spec\":{\"newTag\":null,\"version\":\"$(json_escape "${version}")\",\"startDevboxAfterRelease\":false}
    }"
    kubectl patch "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
      --type=merge -p "${object_patch}"
  fi
  kubectl patch "${V2_DEVBOX_RELEASE_RESOURCE}" "${name}" -n "${namespace}" \
    --subresource=status --type=merge -p "${status_patch}"
}

retag_image() {
  local image=$1
  local tag=$2
  local without_digest=${image%%@*}
  local last_component=${without_digest##*/}
  local repository=${without_digest}

  if [ -z "${image}" ]; then
    printf '%s' "${tag}"
    return 0
  fi
  if [[ "${last_component}" == *:* ]]; then
    repository="${without_digest%:*}"
  fi
  printf '%s:%s' "${repository}" "${tag}"
}

migrate_v1_devbox_releases() {
  local releases
  local namespace
  local name

  if ! releases="$(kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" -A \
    -o jsonpath='{range .items[*]}{.metadata.namespace}{"\t"}{.metadata.name}{"\n"}{end}')"; then
    migration_die "Failed to list DevBoxReleases through v1alpha2"
  fi
  while IFS=$'\t' read -r namespace name; do
    [ -n "${name}" ] || continue
    migrate_one_devbox_release "${namespace}" "${name}"
  done <<<"${releases}"
}

mark_v2_as_only_stored_version() {
  local crd_name=$1

  kubectl patch crd "${crd_name}" --subresource=status --type=merge \
    -p '{"status":{"storedVersions":["v1alpha2"]}}'
}

wait_for_final_v2_crd() {
  local crd_name=$1
  local timeout_seconds=${DEVBOX_V1_MIGRATION_CRD_TIMEOUT_SECONDS:-120}
  local poll_seconds=${DEVBOX_V1_MIGRATION_CRD_POLL_SECONDS:-${DEVBOX_V1_MIGRATION_POLL_SECONDS:-5}}
  local deadline=$((SECONDS + timeout_seconds))
  local matrix
  local stored_versions

  while :; do
    matrix="$(crd_version_matrix "${crd_name}" 2>/dev/null || true)"
    stored_versions="$(crd_stored_versions "${crd_name}" 2>/dev/null || true)"
    if [ "${matrix}" = "v1alpha2:true:true" ] &&
      [ "${stored_versions}" = "v1alpha2" ]; then
      migration_info "CRD ${crd_name} now stores only v1alpha2"
      return 0
    fi

    if [ "${SECONDS}" -ge "${deadline}" ]; then
      migration_die "Timed out waiting for final v1alpha2 CRD ${crd_name}: versions=${matrix:-<empty>}, storedVersions=${stored_versions:-<empty>}"
    fi

    if [ "${matrix}" = "v1alpha2:true:true" ]; then
      migration_warn "CRD ${crd_name} has not published storedVersions=v1alpha2 yet; refreshing the status"
      if ! mark_v2_as_only_stored_version "${crd_name}"; then
        migration_warn "Failed to refresh storedVersions for ${crd_name}; retrying"
      fi
    else
      migration_warn "Waiting for final v1alpha2 versions on ${crd_name}: ${matrix:-<empty>}"
    fi
    sleep "${poll_seconds}"
  done
}

delete_v1_controller_deployment() {
  local namespace=$1

  migration_info "Removing v1 Controller Deployment from ${namespace}"
  kubectl delete deployment devbox-controller-manager -n "${namespace}" --ignore-not-found=true
}

cleanup_non_helm_v1_resources() {
  local namespace=$1

  migration_info "Removing non-Helm v1 resources from ${namespace}"
  delete_v1_controller_deployment "${namespace}"
  kubectl delete deployment devbox-frontend -n "${namespace}" --ignore-not-found=true
  kubectl delete service devbox-frontend -n "${namespace}" --ignore-not-found=true
  kubectl delete configmap devbox-frontend-config -n "${namespace}" --ignore-not-found=true
  kubectl delete ingress devbox-frontend devbox-challenge -n "${namespace}" --ignore-not-found=true
}

uninstall_v1_helm_release() {
  local controller_namespace=$1
  local release_name
  local release_namespace

  release_name="$(kubectl get deployment devbox-controller-manager -n "${controller_namespace}" \
    -o jsonpath='{.metadata.annotations.meta\.helm\.sh/release-name}' 2>/dev/null || true)"
  release_namespace="$(kubectl get deployment devbox-controller-manager -n "${controller_namespace}" \
    -o jsonpath='{.metadata.annotations.meta\.helm\.sh/release-namespace}' 2>/dev/null || true)"
  release_name="${release_name:-${DEVBOX_V1_RELEASE_NAME:-devbox-v1}}"
  release_namespace="${release_namespace:-${DEVBOX_V1_RELEASE_NAMESPACE:-${controller_namespace}}}"

  if ! helm status "${release_name}" -n "${release_namespace}" >/dev/null 2>&1; then
    migration_warn "No Helm-owned v1 controller release found; removing the v1 workloads before the v2 install."
    cleanup_non_helm_v1_resources "${controller_namespace}"
    return 0
  fi

  migration_info "Uninstalling v1 Helm release ${release_name} from ${release_namespace}"
  helm uninstall "${release_name}" -n "${release_namespace}" --wait
  delete_v1_controller_deployment "${controller_namespace}"
}

complete_v2_storage_migration() {
  local chart_dir=$1
  local backup_dir=$2
  local controller_namespace=$3

  [ -f "${chart_dir}/crds/${DEVBOX_CRD_FILE}" ] ||
    migration_die "Missing final v2 CRD: ${chart_dir}/crds/${DEVBOX_CRD_FILE}"
  [ -f "${chart_dir}/crds/${DEVBOX_RELEASE_CRD_FILE}" ] ||
    migration_die "Missing final v2 CRD: ${chart_dir}/crds/${DEVBOX_RELEASE_CRD_FILE}"

  if is_v1_only_crd "${DEVBOX_CRD_NAME}"; then
    apply_v2_storage_bridge "${DEVBOX_CRD_NAME}"
  elif ! is_v1_v2_bridge_crd "${DEVBOX_CRD_NAME}" &&
    ! is_v2_only_crd "${DEVBOX_CRD_NAME}"; then
    migration_die "Unexpected DevBox CRD layout while completing migration."
  fi
  if is_v1_only_crd "${DEVBOX_RELEASE_CRD_NAME}"; then
    apply_v2_storage_bridge "${DEVBOX_RELEASE_CRD_NAME}"
  elif ! is_v1_v2_bridge_crd "${DEVBOX_RELEASE_CRD_NAME}" &&
    ! is_v2_only_crd "${DEVBOX_RELEASE_CRD_NAME}"; then
    migration_die "Unexpected DevBoxRelease CRD layout while completing migration."
  fi
  kubectl api-resources --cached=false >/dev/null

  migrate_v1_devboxes "${backup_dir}/original-states.tsv"
  migrate_v1_devbox_releases
  mark_v2_as_only_stored_version "${DEVBOX_CRD_NAME}"
  mark_v2_as_only_stored_version "${DEVBOX_RELEASE_CRD_NAME}"

  migration_info "Applying final v1alpha2 DevBox CRDs"
  kubectl apply -f "${chart_dir}/crds"
  kubectl wait --for=condition=Established "crd/${DEVBOX_CRD_NAME}" --timeout=60s
  kubectl wait --for=condition=Established "crd/${DEVBOX_RELEASE_CRD_NAME}" --timeout=60s
  wait_for_final_v2_crd "${DEVBOX_CRD_NAME}"
  wait_for_final_v2_crd "${DEVBOX_RELEASE_CRD_NAME}"
  kubectl get "${V2_DEVBOX_RESOURCE}" -A >/dev/null
  kubectl get "${V2_DEVBOX_RELEASE_RESOURCE}" -A >/dev/null

  uninstall_v1_helm_release "${controller_namespace}"
  printf 'completed_at=%s\nbackup_dir=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${backup_dir}" \
    >"${backup_dir}/migration-complete"
  trap - EXIT
  migration_info "v1 Controller data migration completed; backup retained at ${backup_dir}"
}

migrate_controller_v1_to_v2() {
  local chart_dir=${1:?chart directory is required}
  local release_namespace=${2:-devbox-system}
  local timeout_seconds=${DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS:-1800}
  local poll_seconds=${DEVBOX_V1_MIGRATION_POLL_SECONDS:-5}
  local backup_root=${DEVBOX_V1_MIGRATION_BACKUP_ROOT:-/root/.sealos/cloud/backups/devbox-v1-to-v2}
  local resume_dir=${DEVBOX_V1_MIGRATION_RESUME_DIR:-}
  local backup_dir
  local controller_namespace

  require_migration_command kubectl
  require_migration_command helm
  require_migration_command curl
  require_migration_command sed
  require_migration_command sort
  if [ -n "${resume_dir}" ] && [ ! -d "${resume_dir}" ]; then
    migration_die "Migration resume directory does not exist: ${resume_dir}"
  fi

  if ! kubectl get crd "${DEVBOX_CRD_NAME}" >/dev/null 2>&1; then
    migration_info "No existing DevBox CRD found; v1 migration is not required"
    return 0
  fi
  if is_v2_only_crd "${DEVBOX_CRD_NAME}"; then
    if ! is_v2_only_crd "${DEVBOX_RELEASE_CRD_NAME}"; then
      if [ -z "${resume_dir}" ]; then
        migration_die "DevBox CRDs have inconsistent API versions; set DEVBOX_V1_MIGRATION_RESUME_DIR when resuming an interrupted migration."
      fi
    else
      if [ -n "${resume_dir}" ] && [ ! -f "${resume_dir}/migration-complete" ]; then
        MIGRATION_BACKUP_DIR="${resume_dir}"
        MIGRATION_ROLLBACK_ALLOWED="false"
        trap migration_exit_trap EXIT
        controller_namespace="$(find_controller_namespace "${release_namespace}" || true)"
        controller_namespace="${controller_namespace:-${release_namespace}}"
        uninstall_v1_helm_release "${controller_namespace}"
        printf 'completed_at=%s\nbackup_dir=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${resume_dir}" \
          >"${resume_dir}/migration-complete"
        trap - EXIT
        migration_info "Completed post-CRD v1 cleanup from ${resume_dir}"
      else
        migration_info "DevBox CRDs already use v1alpha2 storage; v1 migration is not required"
      fi
      return 0
    fi
  fi
  if is_v1_v2_bridge_crd "${DEVBOX_CRD_NAME}" ||
    is_v1_v2_bridge_crd "${DEVBOX_RELEASE_CRD_NAME}" ||
    is_v2_only_crd "${DEVBOX_CRD_NAME}" ||
    is_v2_only_crd "${DEVBOX_RELEASE_CRD_NAME}"; then
    [ -n "${resume_dir}" ] ||
      migration_die "An interrupted v1 migration was detected. Set DEVBOX_V1_MIGRATION_RESUME_DIR to its backup directory and retry."
    [ -f "${resume_dir}/original-states.tsv" ] ||
      migration_die "Resume directory is missing original-states.tsv: ${resume_dir}"
    controller_namespace="$(find_controller_namespace "${release_namespace}")" ||
      migration_die "Controller deployment was not found while resuming migration."
    backup_dir="${resume_dir}"
    MIGRATION_BACKUP_DIR="${backup_dir}"
    MIGRATION_ROLLBACK_ALLOWED="false"
    trap migration_exit_trap EXIT
    migration_info "Resuming v1 Controller migration from ${backup_dir}"
    complete_v2_storage_migration "${chart_dir}" "${backup_dir}" "${controller_namespace}"
    return 0
  fi
  if ! is_v1_only_crd "${DEVBOX_CRD_NAME}" || ! is_v1_only_crd "${DEVBOX_RELEASE_CRD_NAME}"; then
    migration_die "Unsupported or interrupted DevBox CRD version layout. Restore the recorded backup or complete the previous migration before retrying."
  fi

  [ -f "${chart_dir}/crds/${DEVBOX_CRD_FILE}" ] ||
    migration_die "Missing final v2 CRD: ${chart_dir}/crds/${DEVBOX_CRD_FILE}"
  [ -f "${chart_dir}/crds/${DEVBOX_RELEASE_CRD_FILE}" ] ||
    migration_die "Missing final v2 CRD: ${chart_dir}/crds/${DEVBOX_RELEASE_CRD_FILE}"

  backup_dir="${backup_root}/$(date -u +%Y%m%dT%H%M%SZ)-$$"
  mkdir -p "${backup_dir}"
  : >"${backup_dir}/scaled-deployments.tsv"
  printf '%s\n' $'namespace\tname\toriginal_state\tsource_image\tcommitted_image\tstorage_limit\tv1_squash\tv1_runtime_class_name\truntime_class_name' \
    >"${backup_dir}/migrated-devboxes.tsv"
  MIGRATION_BACKUP_DIR="${backup_dir}"
  MIGRATION_ROLLBACK_ALLOWED="true"
  trap migration_exit_trap EXIT
  migration_info "Backing up v1 Controller state to ${backup_dir}"
  write_live_backup "${backup_dir}"

  controller_namespace="$(find_controller_namespace "${release_namespace}")" ||
    migration_die "v1 Controller deployment devbox-controller-manager was not found. Backup: ${backup_dir}"

  ensure_no_pending_v1_releases
  scale_frontend_write_paths "${backup_dir}" "${release_namespace}"
  wait_and_record_v1_stop_commit_baselines \
    "${backup_dir}/original-states.tsv" "${backup_dir}/stop-commit-baselines.tsv" \
    "${timeout_seconds}" "${poll_seconds}"
  load_migration_registry_credentials
  stop_running_v1_devboxes "${backup_dir}/stop-commit-baselines.tsv"
  wait_for_v1_devboxes_to_stop \
    "${backup_dir}/stop-commit-baselines.tsv" "${timeout_seconds}" "${poll_seconds}"
  kubectl get "${V1_DEVBOX_RESOURCE}" -A -o json >"${backup_dir}/devboxes-after-stop.json"

  record_and_scale_deployment "${backup_dir}" "${controller_namespace}" devbox-controller-manager

  MIGRATION_ROLLBACK_ALLOWED="false"
  complete_v2_storage_migration "${chart_dir}" "${backup_dir}" "${controller_namespace}"
}

if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then
  migrate_controller_v1_to_v2 "${1:-./charts/devbox-v2}" "${2:-devbox-system}"
fi
