#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
CHART_CRD_DIR="${ROOT_DIR}/v2/deploy/charts/devbox-v2/crds"
SOURCE_CRD_DIR="${ROOT_DIR}/v2/controller/config/crd/bases"

mkdir -p "${CHART_CRD_DIR}"
cp "${SOURCE_CRD_DIR}"/*.yaml "${CHART_CRD_DIR}/"
echo "Synced DevBox v2 CRDs into ${CHART_CRD_DIR}"
