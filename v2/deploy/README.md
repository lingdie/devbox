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
- `scripts/migrate-controller-v1-to-v2.sh`: performs the offline, lossless v1
  Controller storage migration before the v2 chart is installed.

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
/root/.sealos/cloud/values/apps/devbox-v2/devbox-v2-values.yaml
```

Set `APP_VALUES_NAME` to override the app values directory name. For migration compatibility, files matching `devbox-v2-*-values.yaml` in the same directory are also loaded in stable sort order. v1 values such as `devbox-v1-values.yaml` are intentionally not loaded.

Helm value precedence is:

1. install-fixed `--set-string` values, such as `app.namespace=app-system`
2. extra `HELM_OPTS`
3. runtime values injected by `install.sh`
4. app values from `/root/.sealos/cloud/values/apps/devbox-v2`
5. global values and chart defaults

`install.sh` keeps app values as plain Helm values files and no longer parses them to merge runtime fields. Runtime values come from explicit environment variables, Sealos config, existing DevBox resources, global values, and built-in defaults, then are injected as Helm arguments. Override those runtime values with environment variables or `HELM_OPTS`; use app values for ordinary chart configuration. Install-fixed values such as the Sealos App namespace (`app-system`) and frontend runtime namespace are still passed last.

Runtime values injected by `install.sh` include:

- `cloudDomain`, `cloudPort`, `httpPort`, `disableHttps`, `certSecretName`
- `registry.addr`, `registry.user`, `registry.password`
- `platform.databaseUrl`, `platform.jwtSecret`, `platform.regionUid`
- `platform.tlsRejectUnauthorized`
- frontend feature flags and sizing defaults
- server SSH/gateway/default DevBox settings
- sshgate host key seed

`platform.databaseProvider` is not inferred from `platform.databaseUrl` or platform state. Supported values are the full provider names `cockroachdb` and `postgresql` only. The chart default is `cockroachdb`; set `DATABASE_PROVIDER=postgresql`, `databaseProvider=postgresql`, `HELM_OPTS='--set-string platform.databaseProvider=postgresql'`, or app values when the metadata database is PostgreSQL.

Chart-managed config and secret data is hashed into the workload that consumes it, so changes roll the right pods automatically. `devbox-frontend-config` and `devbox-frontend-runtime` roll `devbox-frontend`; the server subchart config and self-managed JWT Secret roll `devbox-server`; httpgate and sshgate ConfigMaps roll their DaemonSets. When `frontend.env.enableWebideFeature` is `"true"`, the chart creates a `devbox-startup` ConfigMap in the release namespace and configures the controller to sync that script into DevBox runtime namespaces. The startup ConfigMap data is hashed into the controller pod template so startup-script changes roll the controller automatically. The startup script starts SSH, installs VS Code Web, and disables wget certificate verification for the online IDE flow. Enable this feature explicitly in the user values file when needed.

## Migration Behavior

Before installing `devbox-v2`, `install.sh` first checks the live DevBox CRD
storage version. A cluster that already stores `v1alpha2`, or has no DevBox CRD,
continues through the normal install path. A cluster that stores `v1alpha1`
enters a maintenance migration:

1. Back up both CRDs, all DevBox and DevBoxRelease objects, and every original
   DevBox desired state under
   `/root/.sealos/cloud/backups/devbox-v1-to-v2/<timestamp>-<pid>`.
2. Scale down the v1 frontend, reject the migration if a DevBoxRelease is still
   pending, and record each running DevBox's active Pod and exact `Pending`
   commit.
3. Set every running DevBox to `Stopped`. Wait until the recorded commit is
   `Success`, `status.state.running` is clear, the Pod is gone, and the commit
   manifest is readable from the registry. A historical successful commit cannot
   satisfy this check. The migration stops rather than risk data loss when this
   cannot be proven within 30 minutes.
4. Scale down the v1 Controller and temporarily serve both CRD versions while
   making `v1alpha2` the storage version.
5. Rewrite each DevBox to v2. The verified stop commit for an originally running
   DevBox, or the newest successful v1 commit for an already stopped DevBox,
   becomes the v2 initial image. `resource.ephemeral-storage` is copied to
   `storageLimit`, and the original Running/Stopped/Shutdown desired state is
   restored. Empty v1 `runtimeClassName` values become the configured v2
   migration default (`devbox-runtime` by default). The removed v1 `squash`
   value and original RuntimeClass are retained as migration annotations for
   audit. Matching owner references on Services, Secrets, ConfigMaps, PVCs,
   Ingresses, certificates, execution RBAC, Jobs, and DevBoxReleases are changed
   to `v1alpha2` before the old API version is removed.
6. Verify after every object patch that resource values, the complete config
   subtree (including env, ports, volumes, and volume mounts), network settings,
   and scheduling settings are byte-for-byte unchanged in kubectl's JSONPath
   representation. Stop before installing the final CRD if any preserved field
   changes.
7. Rewrite DevBoxRelease fields, set both CRDs' `status.storedVersions` to
   `v1alpha2`, apply the final strict v2 CRDs, refresh and wait for their status
   to converge, uninstall the Helm-owned v1 release, and explicitly remove any
   remaining v1 Controller Deployment before installing the v2 chart. Non-Helm
   installs remove the old Controller and frontend workloads directly.

Failures before the temporary CRD bridge automatically restore the recorded v1
Deployment replica counts and original DevBox states. After the bridge, do not
restart v1. Fix the reported error and rerun with the exact backup directory:

```bash
DEVBOX_V1_MIGRATION_RESUME_DIR=/root/.sealos/cloud/backups/devbox-v1-to-v2/<backup> \
  bash install.sh
```

Override the stop/commit timeout with `DEVBOX_V1_MIGRATION_TIMEOUT_SECONDS`, the
final CRD convergence timeout with `DEVBOX_V1_MIGRATION_CRD_TIMEOUT_SECONDS`, the
backup root with `DEVBOX_V1_MIGRATION_BACKUP_ROOT`, and the RuntimeClass assigned
to v1 objects that have no value with
`DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME`. The
RuntimeClass variable also falls back to `DEVBOX_RUNTIME_CLASS_NAME`, then to
`devbox-runtime`; set it explicitly when the v2 chart uses a custom RuntimeClass.
Keep the completed backup until every migrated DevBox has successfully started
on v2. The backup contains the complete v1 commit history;
`stop-commit-baselines.tsv` records the exact shutdown commits, while
`migrated-devboxes.tsv` records source/commit images, storage, v1 squash, and
source/effective RuntimeClass values. A non-default v1 Helm release can be
supplied during recovery with `DEVBOX_V1_RELEASE_NAME` and
`DEVBOX_V1_RELEASE_NAMESPACE`.

The installer also preserves important legacy values and removes old v2 component deploys:

- preserves `devbox-frontend-runtime/DEVBOX_DOMAIN_CHALLENGE_SECRET`
- preserves `devbox-server-jwt-key/jwt-signing.key`
- preserves `devbox-server-config/config.yaml` fields
- preserves `sshgate/SSH_HOST_KEY_SEED`
- uninstalls legacy `devbox-v2-frontend`, `httpgate`, and `sshgate` Helm releases
- removes old `devbox-server` namespace resources
- removes old `devbox-frontend` namespace

The controller CRDs are migrated or applied before Helm install. Controller resource names and RuntimeClass names remain compatible with the previous v2 deployment.

## Local Validation

```bash
helm lint v2/deploy/charts/devbox-v2
helm template devbox-v2 v2/deploy/charts/devbox-v2 -n devbox-system --include-crds >/tmp/devbox-v2-rendered.yaml
bash v2/deploy/scripts/test-migrate-controller-v1-to-v2.sh
python3 /Users/cuisongliu/.codex/skills/sealos-apps-audit/scripts/audit_sealos_apps.py \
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
