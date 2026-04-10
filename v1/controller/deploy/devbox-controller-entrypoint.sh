#!/bin/bash
set -ex

RELEASE_NAME=${RELEASE_NAME:-"devbox-controller"}
RELEASE_NAMESPACE=${RELEASE_NAMESPACE:-"devbox-system"}
CHART_PATH=${CHART_PATH:-"./charts/devbox-controller"}
HELM_OPTS=${HELM_OPTS:-""}
SERVICE_NAME="devbox-controller"
USER_VALUES_PATH="/root/.sealos/cloud/values/core/${SERVICE_NAME}-values.yaml"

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
  adopt_namespaced_resource serviceaccount devbox-controller-manager
  adopt_namespaced_resource rolebinding devbox-default-user-rolebinding
  adopt_namespaced_resource role devbox-leader-election-role
  adopt_namespaced_resource rolebinding devbox-leader-election-rolebinding
  adopt_namespaced_resource service devbox-controller-manager-metrics-service
  adopt_namespaced_resource deployment devbox-controller-manager
  adopt_namespaced_resource daemonset devbox-controller-manager
  adopt_cluster_resource clusterrole devbox-devbox-admin-role
  adopt_cluster_resource clusterrole devbox-devbox-editor-role
  adopt_cluster_resource clusterrole devbox-devbox-viewer-role
  adopt_cluster_resource clusterrole devbox-devboxrelease-admin-role
  adopt_cluster_resource clusterrole devbox-devboxrelease-editor-role
  adopt_cluster_resource clusterrole devbox-devboxrelease-viewer-role
  adopt_cluster_resource clusterrole devbox-manager-role
  adopt_cluster_resource clusterrole devbox-metrics-auth-role
  adopt_cluster_resource clusterrole devbox-metrics-reader
  adopt_cluster_resource clusterrolebinding devbox-manager-rolebinding
  adopt_cluster_resource clusterrolebinding devbox-metrics-auth-rolebinding
fi

copy_user_values

AUTO_SET_ARGS=(
  --set-string autoConfig.registryAddr="${REGISTRY_ADDR:-sealos.hub:5000}"
  --set-string autoConfig.registryUser="${REGISTRY_USER:-admin}"
  --set-string autoConfig.registryPassword="${REGISTRY_PASSWORD:-passw0rd}"
)

helm upgrade --install "${RELEASE_NAME}" "${CHART_PATH}"   -n "${RELEASE_NAMESPACE}"   --create-namespace   -f "${USER_VALUES_PATH}"   "${AUTO_SET_ARGS[@]}"   ${HELM_OPTS}
