#!/bin/bash

LOCATION_ROOT=${1}

if [ -z "${LOCATION_ROOT}" ]; then
  echo "Usage: $0 <location_root>"
  exit 1
fi

cp -r convert-env-to-global.sh "${LOCATION_ROOT}/scripts/"
cp -r tools.sh "${LOCATION_ROOT}/scripts/"
cp -r tools.sh "/root/.sealos/cloud/scripts/"

chmod a+x "${LOCATION_ROOT}/scripts/convert-env-to-global.sh"
chmod a+x "${LOCATION_ROOT}/scripts/tools.sh"
chmod a+x "/root/.sealos/cloud/scripts/tools.sh"
cp -r global.yaml "${LOCATION_ROOT}/"
${LOCATION_ROOT}/scripts/convert-env-to-global.sh --edition pro ${LOCATION_ROOT}/sealos.env --template ${LOCATION_ROOT}/global.yaml   --output ${LOCATION_ROOT}/values/global.yaml
cp -r ${LOCATION_ROOT}/values/global.yaml /root/.sealos/cloud/values/global.yaml

cp -r run-enterprise.sh "${LOCATION_ROOT}/scripts/"
chmod a+x "${LOCATION_ROOT}/scripts/run-enterprise.sh"

mkdir -p ${LOCATION_ROOT}/draft
mv ${LOCATION_ROOT}/scripts/enterprise.d/run-public-cloud-5-devbox.sh  ${LOCATION_ROOT}/draft/