# DevBox Frontend Deploy

This deploy directory follows the standardized Sealos layout:
- `charts/devbox-frontend/values.yaml` stores chart defaults and infrastructure-owned settings.
- `charts/devbox-frontend/devbox-frontend-values.yaml` stores user-editable runtime configuration.
- `devbox-frontend-entrypoint.sh` copies the user values template to `/root/.sealos/cloud/values/core/` on first run and injects auto-discovered values with `helm upgrade --install`.

Auto-discovered values are read from `sealos-system/sealos-config` and, when available, the existing `desktop-frontend-config` ConfigMap.
