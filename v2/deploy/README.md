# DevBox v2 Sealos Deployment

`v2/deploy` is the only v2 deployment entrypoint.

## Layout

- `Kubefile`: Sealos cluster image build recipe.
- `install.sh`: cluster image install entrypoint.
- `charts/devbox-v2`: umbrella Helm chart.
- `charts/devbox-v2/charts/server`: REST API and gateway reverse-proxy subchart.
- `charts/devbox-v2/charts/httpgate`: HTTP gateway subchart.
- `charts/devbox-v2/charts/sshgate`: SSH gateway subchart.
- `scripts/sync-crds.sh`: copies v2 controller CRDs into the chart.

## Runtime Model

The main chart owns:

- controller manager
- commit worker
- RuntimeClass objects
- frontend
- frontend ingress and Sealos App CR

Subcharts own:

- `server`: DevBox REST API and path-based gateway reverse proxy
- `httpgate`: host-based HTTP/gRPC gateway
- `sshgate`: SSH gateway

All workloads are deployed into the Helm release namespace. The default install namespace is `devbox-system`.

The Sealos App CR is fixed in the shared `app-system` namespace as `app-system/devbox`.

## Values

The install entrypoint uses the app values path:

```text
/root/.sealos/cloud/values/apps/devbox/devbox-v2-values.yaml
```

For migration compatibility, files matching `devbox-v2-*-values.yaml` in the same directory are also loaded in stable sort order. v1 values such as `devbox-v1-values.yaml` are intentionally not loaded.

Helm value precedence is:

1. install-fixed `--set-string` values, such as `app.namespace=app-system`
2. extra `HELM_OPTS`
3. runtime values written by `install.sh`
4. app values from `/root/.sealos/cloud/values/apps/devbox`
5. global values and chart defaults

`install.sh` resolves runtime values from explicit environment variables, app values, Sealos config, existing v2 resources, and built-in defaults, then writes the resolved result into a temporary Helm values file. This keeps cluster defaults automatic, preserves scalar overrides from app values, and prevents stale generated app values with empty fields from clearing discovered values. Values that exactly match the old generated defaults are treated as unset for runtime resolution. Install-fixed values such as the Sealos App namespace (`app-system`) and frontend runtime namespace are still passed after user values.

Platform-derived values are injected by `install.sh`, including:

- `cloudDomain`, `cloudPort`, `httpPort`, `disableHttps`, `certSecretName`
- `registry.addr`, `registry.user`, `registry.password`
- `platform.databaseUrl`, `platform.jwtSecret`, `platform.regionUid`
- `platform.tlsRejectUnauthorized`
- frontend feature flags and sizing defaults
- server SSH/gateway/default DevBox settings
- sshgate host key seed

Chart-managed config and secret data is hashed into the workload that consumes it, so changes roll the right pods automatically. `devbox-frontend-config` and `devbox-frontend-runtime` roll `devbox-frontend`; the server subchart config and self-managed JWT Secret roll `devbox-server`; httpgate and sshgate ConfigMaps roll their DaemonSets. When `frontend.env.enableWebideFeature` is `"true"`, the chart creates a `devbox-startup` ConfigMap in the release namespace and configures the controller to sync that script into DevBox runtime namespaces. The startup ConfigMap data is hashed into the controller pod template so startup-script changes roll the controller automatically. The startup script starts SSH, installs VS Code Web, and disables wget certificate verification for the online IDE flow. Enable this feature explicitly in the user values file when needed.

## Migration Behavior

Before installing `devbox-v2`, `install.sh` preserves important legacy values and removes old v2 component deploys:

- preserves `devbox-frontend-runtime/DEVBOX_DOMAIN_CHALLENGE_SECRET`
- preserves `devbox-server-jwt-key/jwt-signing.key`
- preserves `devbox-server-config/config.yaml` fields
- preserves `sshgate/SSH_HOST_KEY_SEED`
- uninstalls legacy `devbox-v2-frontend`, `httpgate`, and `sshgate` Helm releases
- removes old `devbox-server` namespace resources
- removes old `devbox-frontend` namespace

The controller CRDs are applied before Helm install. Controller resource names and RuntimeClass names remain compatible with the previous v2 deployment.

## Local Validation

```bash
helm lint v2/deploy/charts/devbox-v2
helm template devbox-v2 v2/deploy/charts/devbox-v2 -n devbox-system --include-crds >/tmp/devbox-v2-rendered.yaml
python3 /Users/cuisongliu/.codex/skills/sealos-app-source-audit/scripts/audit_sealos_app_source.py \
  /Users/cuisongliu/Workspaces/go/src/github.com/sealos-apps/devbox \
  --deploy-dir v2/deploy \
  --app-type app
```

## Packaging Flow

1. Build and publish v2 runtime images for amd64 and arm64.
2. Update `charts/devbox-v2/values.yaml` image repositories and tags.
3. Run `./scripts/sync-crds.sh`.
4. Run `sealos registry save --registry-dir=registry --arch <arch> .`.
5. Build `Kubefile` to produce the final `devbox-v2-cluster` image.
