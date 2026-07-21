#!/bin/bash
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$BASE_DIR"
source "${SCRIPT_DIR}/tools.sh"
source "${BASE_DIR}/etc/version.conf"
source "${BASE_DIR}/sealos.env"
SEALOS_CLOUD_DIR="/root/.sealos/cloud"
local_image_registry="sealos-pro.hub"
local_image_repo="labring"
local_image_registry_port="19999/${local_image_repo}"

declare -A cloudProImages

cloudProImages=(
    # Enterprise
#    ["kubepanel"]="sealos-cloud-kubepanel-frontend"
    ["devbox-controller"]="sealos-cloud-devbox-controller"
    ["devbox-frontend"]="sealos-cloud-devbox-frontend"
    ["devbox-service"]="sealos-cloud-devbox-service"

    ["account"]="sealos-cloud-account-controller"
    ["resources"]="sealos-cloud-resources-controller"
    ["minio-service"]="sealos-cloud-minio-service"
    ["objectstorage-controller"]="sealos-cloud-objectstorage-controller"
    ["objectstorage-frontend"]="sealos-cloud-objectstorage-frontend"

    ["vlogs"]="sealos-cloud-vlogs-service"
    # Enterprise
    ["hubble"]="sealos-cloud-hubble-service"
    ["admission"]="sealos-cloud-admission-webhook"
    ["node-controller"]="sealos-cloud-node-controller"
)

run_enterprise(){
    if [[ "${SEALOS_V2_DRY_RUN,,}" == "false" ]]; then
        varCloudDomain=$(fetch_configmap_field sealos-config '{.data.cloudDomain}')
        varCloudPort=$(fetch_configmap_field sealos-config '{.data.cloudPort}')
        varRegionUID=$(fetch_configmap_field sealos-config '{.data.regionUID}')
        varDatabaseGlobalCockroachdbURI=$(fetch_configmap_field sealos-config '{.data.databaseGlobalCockroachdbURI}')
        varDatabaseLocalCockroachdbURI=$(fetch_configmap_field sealos-config '{.data.databaseLocalCockroachdbURI}')
        varDatabaseMongodbURI=$(fetch_configmap_field sealos-config '{.data.databaseMongodbURI}')
        varDatabaseType=$(fetch_configmap_field sealos-config '{.data.databaseType}')
        varPasswordSalt=$(fetch_configmap_field sealos-config '{.data.passwordSalt}')
        varJwtInternal=$(fetch_configmap_field sealos-config '{.data.jwtInternal}')
        varJwtRegional=$(fetch_configmap_field sealos-config '{.data.jwtRegional}')
        varJwtGlobal=$(fetch_configmap_field sealos-config '{.data.jwtGlobal}')
    fi
    print "[Step 9] Starting Sealos Cloud Enterprise components..."
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/sealos-pro:sealos-minio-${SEALOS_MINIO_VERSION} --env HELM_OPTS='--set minio.storage.size=${SEALOS_V2_S3_DEFAULT_SIZE:-"10Gi"}'"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/sealos-pro:vlogs-${VLOGS_VERSION}"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/${cloudProImages["vlogs"]}:${SEALOS_CLOUD_VERSION}"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/sealos-pro:sealos-offline-${SEALOS_OFFLINE_VERSION}"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/sealos-pro:dnsmasq-${DNSMASQ_VERSION}"

    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/${cloudProImages["admission"]}:${SEALOS_CLOUD_VERSION} --env cnameDomains=${varCloudDomain},laf.dev,laf.run"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/${cloudProImages["node-controller"]}:${SEALOS_CLOUD_VERSION}"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/${cloudProImages["resources"]}:${SEALOS_CLOUD_VERSION}"
    run_and_log_graceful "${SEALOS_V2_DRY_RUN}" "sealos run -f ${local_image_registry}:${local_image_registry_port}/${cloudProImages["account"]}:${SEALOS_CLOUD_VERSION}"
    print_duration "$startTime"
}
