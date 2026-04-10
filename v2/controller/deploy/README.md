# DevBox Controller Deploy

This deploy directory follows the standardized Sealos layout:
- `charts/devbox-controller/values.yaml` stores image, RBAC, CRD, workload, probe, and scheduling defaults.
- `charts/devbox-controller/devbox-controller-values.yaml` stores user-editable resource sizing and controller flags.
- `devbox-controller-entrypoint.sh` copies the user values template to `/root/.sealos/cloud/values/core/` on first run and injects auto-discovered values with `helm upgrade --install`.

Legacy CRDs and RBAC resources are preserved in the chart to keep behavior aligned with the previous manifest-based install.
