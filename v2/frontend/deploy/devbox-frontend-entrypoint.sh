#!/bin/bash
set -ex

RELEASE_NAME=${RELEASE_NAME:-"devbox-frontend"}
RELEASE_NAMESPACE=${RELEASE_NAMESPACE:-"devbox-frontend"}
CHART_PATH=${CHART_PATH:-"./charts/devbox-frontend"}
HELM_OPTS=${HELM_OPTS:-""}
SERVICE_NAME="devbox-frontend"
USER_VALUES_PATH="/root/.sealos/cloud/values/core/${SERVICE_NAME}-values.yaml"

get_cm_value() {
  local namespace="$1"
  local name="$2"
  local key="$3"
  kubectl get configmap "${name}" -n "${namespace}" -o "jsonpath={.data.${key}}" 2>/dev/null || true
}

get_frontend_config_yaml() {
  kubectl get configmap desktop-frontend-config -n sealos -o jsonpath='{.data.config\.yaml}' 2>/dev/null || true
}

get_frontend_config_value() {
  local pattern="$1"
  local value
  value=$(get_frontend_config_yaml | awk -F': ' "/${pattern}:/ {print \$2; exit}" | tr -d '"' || true)
  printf '%s' "$value"
}

build_devbox_database_url() {
  local base="$1"
  if [ -z "$base" ]; then
    return
  fi
  if printf '%s' "$base" | grep -q '/devbox'; then
    printf '%s' "$base"
    return
  fi
  printf '%s/devboxdb?connection_limit=50&pool_timeout=20' "$base"
}

copy_user_values() {
  if [ ! -f "${USER_VALUES_PATH}" ]; then
    mkdir -p "$(dirname "${USER_VALUES_PATH}")"
    cp "./charts/${SERVICE_NAME}/${SERVICE_NAME}-values.yaml" "${USER_VALUES_PATH}"
  fi
}

adopt_namespaced_resource() {
  local kind="$1"
  local name="$2"
  if kubectl -n "${RELEASE_NAMESPACE}" get "${kind}" "${name}" >/dev/null 2>&1; then
    kubectl -n "${RELEASE_NAMESPACE}" label "${kind}" "${name}" app.kubernetes.io/managed-by=Helm --overwrite >/dev/null 2>&1 || true
    kubectl -n "${RELEASE_NAMESPACE}" annotate "${kind}" "${name}" meta.helm.sh/release-name="${RELEASE_NAME}" meta.helm.sh/release-namespace="${RELEASE_NAMESPACE}" --overwrite >/dev/null 2>&1 || true
  fi
}

adopt_cluster_resource() {
  local kind="$1"
  local name="$2"
  if kubectl get "${kind}" "${name}" >/dev/null 2>&1; then
    kubectl label "${kind}" "${name}" app.kubernetes.io/managed-by=Helm --overwrite >/dev/null 2>&1 || true
    kubectl annotate "${kind}" "${name}" meta.helm.sh/release-name="${RELEASE_NAME}" meta.helm.sh/release-namespace="${RELEASE_NAMESPACE}" --overwrite >/dev/null 2>&1 || true
  fi
}

if ! helm status "${RELEASE_NAME}" -n "${RELEASE_NAMESPACE}" >/dev/null 2>&1; then
  if kubectl get namespace "${RELEASE_NAMESPACE}" >/dev/null 2>&1; then
    kubectl label namespace "${RELEASE_NAMESPACE}" app.kubernetes.io/managed-by=Helm --overwrite >/dev/null 2>&1 || true
    kubectl annotate namespace "${RELEASE_NAMESPACE}" meta.helm.sh/release-name="${RELEASE_NAME}" meta.helm.sh/release-namespace="${RELEASE_NAMESPACE}" --overwrite >/dev/null 2>&1 || true
  fi
  adopt_namespaced_resource configmap devbox-frontend-config
  adopt_namespaced_resource service devbox-frontend
  adopt_namespaced_resource deployment devbox-frontend
  adopt_namespaced_resource ingress devbox-frontend
  adopt_namespaced_resource ingress devbox-challenge
  adopt_cluster_resource app devbox
fi

copy_user_values

CLOUD_DOMAIN=$(get_cm_value sealos-system sealos-config cloudDomain)
CLOUD_PORT=$(get_cm_value sealos-system sealos-config cloudPort)
REGION_UID=$(get_cm_value sealos-system sealos-config regionUID)
JWT_INTERNAL=$(get_cm_value sealos-system sealos-config jwtInternal)
DATABASE_BASE=$(get_cm_value sealos-system sealos-config databaseGlobalCockroachdbURI)
DATABASE_URL=$(build_devbox_database_url "$DATABASE_BASE")
if [ -z "$DATABASE_URL" ]; then
  DATABASE_URL=$(build_devbox_database_url "$(get_frontend_config_value globalCockroachdbURI)")
fi
SSH_DOMAIN=$(get_cm_value sealos-system sealos-config sshDomain)
METRICS_URL=$(get_cm_value sealos-system sealos-config metricsUrl)
NFS_STORAGE_CLASS_NAME=$(get_cm_value sealos-system sealos-config nfsStorageClassName)
DEVBOX_DOMAIN_CHALLENGE_SECRET=$(get_cm_value sealos-system sealos-config devboxDomainChallengeSecret)

AUTO_SET_ARGS=()
[ -n "$CLOUD_DOMAIN" ] && AUTO_SET_ARGS+=(--set-string autoConfig.cloudDomain="$CLOUD_DOMAIN")
[ -n "$CLOUD_PORT" ] && AUTO_SET_ARGS+=(--set-string autoConfig.cloudPort="$CLOUD_PORT")
AUTO_SET_ARGS+=(--set-string autoConfig.certSecretName="${CERT_SECRET_NAME:-wildcard-cert}")
AUTO_SET_ARGS+=(--set-string autoConfig.registryAddr="${REGISTRY_ADDR:-sealos.hub:5000}")
[ -n "$JWT_INTERNAL" ] && AUTO_SET_ARGS+=(--set-string autoConfig.jwtSecret="$JWT_INTERNAL")
[ -n "$REGION_UID" ] && AUTO_SET_ARGS+=(--set-string autoConfig.regionUid="$REGION_UID")
[ -n "$DATABASE_URL" ] && AUTO_SET_ARGS+=(--set-string autoConfig.databaseUrl="$DATABASE_URL")
[ -n "$SSH_DOMAIN" ] && AUTO_SET_ARGS+=(--set-string autoConfig.sshDomain="$SSH_DOMAIN")
[ -n "$METRICS_URL" ] && AUTO_SET_ARGS+=(--set-string autoConfig.metricsUrl="$METRICS_URL")
[ -n "$DEVBOX_DOMAIN_CHALLENGE_SECRET" ] && AUTO_SET_ARGS+=(--set-string autoConfig.devboxDomainChallengeSecret="$DEVBOX_DOMAIN_CHALLENGE_SECRET")
[ -n "$NFS_STORAGE_CLASS_NAME" ] && AUTO_SET_ARGS+=(--set-string autoConfig.nfsStorageClassName="$NFS_STORAGE_CLASS_NAME")

helm upgrade --install "${RELEASE_NAME}" "${CHART_PATH}"   -n "${RELEASE_NAMESPACE}"   --create-namespace   -f "${USER_VALUES_PATH}"   "${AUTO_SET_ARGS[@]}"   ${HELM_OPTS}
