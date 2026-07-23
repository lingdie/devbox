# Runbook

## Frontend

Install and run v2 frontend:

```bash
cd v2/frontend
pnpm install
pnpm dev
```

Verify v2 frontend:

```bash
pnpm -C v2/frontend ts-lint
pnpm -C v2/frontend build
git diff --check
```

Targeted v2 frontend regression checks:

```bash
pnpm -C v2/frontend test:devbox-deletion
pnpm -C v2/frontend test:devbox-lifecycle
pnpm -C v2/frontend test:error-message
pnpm -C v2/frontend test:header-import-actions
pnpm -C v2/frontend test:import-upload-runtime
pnpm -C v2/frontend test:jetbrains-guide
pnpm -C v2/frontend test:network-domain-routes
pnpm -C v2/frontend test:patch-yaml
pnpm -C v2/frontend test:release-dialog
pnpm -C v2/frontend test:status-filter
pnpm -C v2/frontend test:toast-panel-style
pnpm -C v2/frontend test:webide-port
```

Route-rule backend selection uses the read-only
`GET /api/listBackendServices` route to list Services in the current user
namespace. If the selector only shows the current DevBox Service, first verify
the user's kubeconfig can list namespaced Services, then check the route handler
logs for Kubernetes RBAC or API errors. Route-rule editing must not create or
mutate Services.

Verify v1 frontend when touching the legacy line:

```bash
pnpm -C v1/frontend build
pnpm -C v1/frontend ts-lint
git diff --check
```

If `pnpm -C v2/frontend ts-lint` reports missing `.next/types` files after `.next` cleanup or concurrent build activity, run:

```bash
pnpm -C v2/frontend build
pnpm -C v2/frontend ts-lint
```

Preview the production frontend build locally:

```bash
pnpm -C v2/frontend build
cd v2/frontend
PORT=3002 node .next/standalone/v2/frontend/server.js
```

`v2/frontend/next.config.js` uses `output: 'standalone'`, so `pnpm -C v2/frontend start` / `next start` is not the correct production preview command for this app.

## Local Codex Actions

The repository includes Codex run actions:

- `运行 v1 前端`
- `运行 v2 前端`

They call `.codex/environments/devbox-frontend-70.sh`, which sets up local port-forwards and starts the selected frontend.

## Environment Notes

Common frontend settings include:

- `SEALOS_DOMAIN`
- `APP_BRAND_NAME`; v2 frontend display name for user-facing product copy and
  Sealos App display metadata. Defaults to `DevBox`; private deployments can
  set it to a localized name such as `沙箱`. This does not rename CRDs, API
  paths, resource names, image names, labels, routes, metrics, or SSH config
  filenames. Chinese locales automatically remove extra spaces around CJK
  brand names in Chinese text, while Latin brand names keep normal word
  spacing.
- `DOCUMENT_URL_ZH` / `DOCUMENT_URL_EN`; the v2 frontend header docs link.
- `ENTRYPOINT_DOC_URL_ZH` / `ENTRYPOINT_DOC_URL_EN`; the release dialog's
  entrypoint.sh startup configuration link. Defaults to the Sealos
  entrypoint guide for each locale.
- `SSH_DOMAIN`
- `ACCOUNT_URL`
- `METRICS_URL`; the metrics SDK expects a Prometheus-compatible query endpoint, for example the VictoriaMetrics select service at `http://vmselect-vm-stack-victoria-metrics-k8s-stack.vm.svc.cluster.local:8481/select/0/prometheus`
- `MONITOR_URL` is v1-only; v2 monitoring uses `METRICS_URL`.
- `DATABASE_URL`
- `DATABASE_PROVIDER`; v2 frontend template storage supports `cockroachdb`
  (default) and `postgresql`. It is not inferred from `DATABASE_URL`; set it
  explicitly for PostgreSQL.
- `REGISTRY_ADDR`, `REGISTRY_USER`, `REGISTRY_PASSWORD`
- `GPU_ENABLE`
- `GPU_SCHEDULER_MODE`, with `native` and `hami` supported
- `DEVBOX_RUNTIME_CLASS_NAME`, the RuntimeClass written by v2 frontend create flows; default `devbox-runtime`, with `devbox-stargz-runtime` available when the cluster has the matching runtime handler and snapshotter
- `ENABLED_IDES`
- `ENABLE_PRIVACY_POLICY`; available in v1 and v2 frontends. Set it to
  `false` in private deployments to hide template privacy agreement copy and
  skip its required checkbox validation
- `ENABLE_ADVANCED_ENV_AND_CONFIGMAP`; shows advanced environment variable and ConfigMap editing in the v2 frontend
- `ENABLE_ADVANCED_NFS`; shows network storage (NFS PVC) editing in the v2 frontend
- `ENABLE_ADVANCED_SHARED_MEMORY`; shows shared memory editing and detail display in the v2 frontend
- `STORAGE_LIMIT`; default v2 DevBox storage capacity, using a positive `Gi`
  value such as `20Gi`
- `SSHGATE_PORT`; v2 frontend display and SSH connection data use this value for
  SSHGate networks. The v2 Helm chart writes it from `frontend.env.sshgatePort`
  when set, otherwise from `sshgate.sshPort`.
- `CPU_SLIDE_MARK_LIST`, `MEMORY_SLIDE_MARK_LIST`, and
  `STORAGE_SLIDE_MARK_LIST`; comma-separated v2 create-page slider options.
  CPU and memory values are written as cores/Gi numbers, while storage values
  are written as Gi numbers and converted to `storageLimit` values such as
  `50Gi`.
- `APP_LAUNCHPAD_URL`
- `CUSTOM_SCRIPTS`; optional JSON array of Next.js script props. Leave unset or
  use `[]` when no scripts are needed. Both v1 and v2 frontends treat blank or
  malformed values as no custom scripts, and both charts default empty values to
  `[]`.
- `GUIDE_ENABLED`
- `FORCED_LANGUAGE`
- `DEVBOX_DOMAIN_CHALLENGE_SECRET`
- `CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED`; when `true`, v2 network rows edit
  `publicDomain` as a prefix and keep the suffix in `domain`.
- `PUBLIC_DOMAIN_RESERVED_PREFIXES`; comma-separated reserved prefixes rejected
  by the public-domain prefix editor.
- `CUSTOM_DOMAIN_MODE`; `cname` keeps CNAME/HTTP challenge verification, while
  `certificate` switches custom-domain binding to Admin certificate coverage
  checks.
- `CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME`; shared TLS Secret used by
  custom-domain Ingresses when `CUSTOM_DOMAIN_MODE=certificate`. In certificate
  mode, the chart renders read-only frontend RBAC for
  `sealos-system/custom-domain-certificate`, cert-manager Certificates, and
  `higress-system/higress-https`; default `cname` mode does not render that
  certificate-reader RBAC.

Registry retagging requires HTTPS registry access from the frontend route handlers.

For cluster-local deployments, keep credentials such as `REGISTRY_USER`,
`REGISTRY_PASSWORD`, and `DEVBOX_DOMAIN_CHALLENGE_SECRET` in a Secret and mount
them through `envFrom` rather than storing them directly in the Deployment
manifest.

## Controller and Services

Controller checks:

```bash
cd v2/controller
make test
make build
```

## v2 Sealos Deployment

The v2 Sealos deployment entrypoint is `v2/deploy/install.sh`, with the unified
chart at `v2/deploy/charts/devbox-v2`.

```bash
helm lint v2/deploy/charts/devbox-v2
helm template devbox-v2 v2/deploy/charts/devbox-v2 --namespace devbox-system --include-crds
bash v2/deploy/scripts/test-migrate-controller-v1-to-v2.sh
python3 /Users/cuisongliu/.codex/skills/sealos-apps-audit/scripts/audit_sealos_apps.py \
  /Users/cuisongliu/Workspaces/go/src/github.com/sealos-apps/devbox \
  --deploy-dir v2/deploy \
  --app-type app
```

Cluster installs read app values from
`/root/.sealos/cloud/values/apps/devbox-v2/devbox-v2-values.yaml`. The default
release namespace is `devbox-system`; override `NAMESPACE` only when the cluster
is intentionally merging all DevBox v2 components into another namespace. The
Sealos App CR remains fixed at `app-system/devbox`.

### Offline v1 Controller upgrade

Installing the v2 package over a CRD whose only storage version is `v1alpha1`
automatically opens a maintenance window. Do not separately delete the v1 CRD or
any DevBox CR: deleting those objects runs finalizers and can remove workspace
resources. The installer performs the safe order instead:

1. Back up CRDs and CRs.
2. Stop the v1 write path and wait for each running workspace commit to finish.
3. Stop the v1 Controller.
4. Migrate DevBox and DevBoxRelease objects, verify preserved DevBox fields, and
   rewrite dependent owner references.
5. Replace `status.storedVersions`, install the strict v2 CRDs, remove the v1 Helm
   release and any residual v1 Controller Deployment, then start the v2 workloads.

The migration requires all v1 DevBoxReleases to be terminal. It also requires
each originally running DevBox to have exactly one ready active Pod and a
matching `Pending` commit record before shutdown. That Pod, commit timestamp,
and image are saved in `stop-commit-baselines.tsv`. After requesting shutdown,
the migration waits for that exact record to reach `status=Success`, for
`status.state.running` to clear, for the matching Pod to disappear, and for the
commit manifest to be readable from the registry. A previous successful commit
cannot satisfy this check. The verified commit image is written to v2
`spec.image`; the original v1 source image is retained in the
`devbox.sealos.io/v1-source-image` annotation. The v1 squash value and source
RuntimeClass are retained in `devbox.sealos.io/v1-squash` and
`devbox.sealos.io/v1-runtime-class-name`. The audit TSV records those values and
the effective v2 RuntimeClass.

The migration verifies that `spec.resource`, `spec.templateID`, the complete
`spec.config` subtree, `spec.network`, `spec.nodeSelector`, `spec.tolerations`,
and `spec.affinity` are unchanged by the object patch. This covers env value and
valueFrom entries, ports, volume mounts, volume sources, GPU resources, and
scheduling constraints. It aborts before installing the final CRD if any of
those fields changes.

For v1 objects with an empty RuntimeClass, set the v2 default when it differs
from `devbox-runtime`:

```bash
DEVBOX_V1_MIGRATION_RUNTIME_CLASS_NAME=custom-devbox-runtime \
  bash v2/deploy/install.sh
```

The value falls back to `DEVBOX_RUNTIME_CLASS_NAME` and then to
`devbox-runtime`. It must match the RuntimeClass installed by the v2 chart.

Backups are written to:

```text
/root/.sealos/cloud/backups/devbox-v1-to-v2/<timestamp>-<pid>/
```

Important files are `devboxes-before-stop.json`, `devboxes-after-stop.json`,
`devboxreleases-v1.json`, `original-states.tsv`, `stop-commit-baselines.tsv`,
`scaled-deployments.tsv`, `migrated-devboxes.tsv`, and `migration-complete`. The
JSON backups retain the complete v1 commit history; the stop baseline identifies
which active Pod commit was verified and promoted into the v2 DevBox status
model.

If the installer fails before adding the temporary v2 storage version, it
automatically restores v1 desired states and Deployment replica counts. If it
fails after that point, keep v1 stopped and resume forward from the reported
backup directory:

```bash
DEVBOX_V1_MIGRATION_RESUME_DIR=/root/.sealos/cloud/backups/devbox-v1-to-v2/<backup> \
  bash v2/deploy/install.sh
```

After a successful install, verify the storage versions and migrated workloads:

```bash
kubectl get crd devboxes.devbox.sealos.io \
  -o jsonpath='{.spec.versions[*].name}{" storage="}{.status.storedVersions}{"\n"}'
kubectl get crd devboxreleases.devbox.sealos.io \
  -o jsonpath='{.spec.versions[*].name}{" storage="}{.status.storedVersions}{"\n"}'
kubectl get devboxes.v1alpha2.devbox.sealos.io -A
kubectl get pods -A -l app.kubernetes.io/part-of=devbox
```

Both CRDs must report only `v1alpha2`. Previously running DevBoxes should return
to Running after the v2 Controller initializes `status.contentID` and
`status.commitRecords`; DevBoxes that were Stopped or Shutdown must retain that
desired state. Keep the backup until those checks pass.

`install.sh` loads app values as plain Helm values files, then injects discovered
runtime values as Helm arguments. Override runtime values with environment
variables or `HELM_OPTS`; keep ordinary chart configuration in app values. The
script still locks install-fixed values such as `app.namespace` and
`frontend.env.rootRuntimeNamespace` with final `--set-string` arguments.

For private-label deployments, set `app.appBrandName` in
`devbox-v2-values.yaml` or pass `APP_BRAND_NAME`/`appBrandName` into
`install.sh`. The chart writes it to the frontend `APP_BRAND_NAME` environment
variable and to the Sealos App CR display fields; the fallback remains `DevBox`.

For documentation link overrides, set `frontend.env.documentUrlZh`,
`frontend.env.documentUrlEn`, `frontend.env.entrypointDocUrlZh`, or
`frontend.env.entrypointDocUrlEn` in the v2 chart values. The chart writes them
to `DOCUMENT_URL_ZH`, `DOCUMENT_URL_EN`, `ENTRYPOINT_DOC_URL_ZH`, and
`ENTRYPOINT_DOC_URL_EN`.

Deploy install scripts must source `/root/.sealos/cloud/scripts/tools.sh` and
reuse platform helpers for cluster-derived settings. For Node TLS behavior, use
`read_cert_tls_reject_unauthorized` rather than reimplementing `CERT_MODE`
parsing in the app script.

The v2 frontend publishes one image from the `runner` target in
`v2/frontend/Dockerfile`. The same image is used by `devbox-frontend` and
`devbox-frontend-init`, so image tags stay aligned across runtime and migration
startup. The final image must include the Next.js standalone server, `psql`, the
pinned Prisma CLI, `prisma/cockroach`, and `prisma/postgresql`; the Dockerfile
checks these during image build. Do not copy the full app `node_modules` tree
solely for migrations. The init container selects the Prisma schema from
`DATABASE_PROVIDER`, performs the provider-specific migration compatibility
checks, and then runs `prisma migrate deploy --schema "$SCHEMA_PATH"`.
Keep the Docker builder stage's `NODE_OPTIONS=--max-old-space-size=4096`
aligned with the v2 frontend Makefile. ARM and cross-platform Docker builds can
otherwise fail during the Next.js production optimization phase with V8 heap
exhaustion before the final image is assembled.

When `frontend.env.enableWebideFeature` is enabled, the chart renders the
`devbox-startup` ConfigMap. The startup script uses `wget`, and the controller
pod template includes a `checksum/devbox-startup` annotation so ConfigMap data
changes trigger a controller rollout. Existing DevBox workspaces still need the
normal restart flow before startup-script changes affect their next boot.

The same rule applies to other chart-managed ConfigMaps and Secrets consumed by
workloads. `devbox-frontend-config` and `devbox-frontend-runtime` are hashed
into the `devbox-frontend` pod template, the server subchart hashes its config
and self-managed JWT Secret into `devbox-server`, and httpgate/sshgate hash
their ConfigMaps into their DaemonSets. External Secrets selected through
`existingSecret` are not hashed by Helm; roll the workload after rotating them.

Server checks:

```bash
cd v2/server
make test
make build
```

The v2 server reads create defaults from its YAML config. `devbox.createDefaults.runtimeClassName` controls the RuntimeClass written by server-side create requests and defaults to `devbox-runtime`.

Gateway checks:

```bash
cd v2/httpgate
cargo test --locked
cargo build --locked --release

cd ../sshgate
go test ./...
make build
```

## Troubleshooting

- Create DevBox click does nothing and the browser console shows
  `function is not declare`: the customer Desktop likely does not provide the
  `account.getWorkspaceQuota` bridge. The v2 frontend should skip the
  client-side quota guard through `utils/workspaceQuota.ts`; verify the deployed
  image includes that adapter and that later failures, if any, come from
  `/api/createDevbox` or Kubernetes quota enforcement.
- GPU inventory missing: check `GPU_ENABLE`, `GPU_SCHEDULER_MODE`, and the `node-system/node-gpu-info` ConfigMap.
- DevBox pods fail after changing RuntimeClass: confirm the cluster has the matching RuntimeClass, runtime handler, and snapshotter installed; the controller manifest creates the RuntimeClass objects, but node runtime support must exist separately.
- Quota errors look like permissions errors: inspect `services/backend/response.ts` mapping and the raw Kubernetes status message.
- Advanced env, ConfigMap, NFS, or shared memory UI missing: check
  `/api/getEnv` for `enableAdvancedEnvAndConfigmap`, `enableAdvancedNfs`, and
  `enableAdvancedSharedMemory`, then verify the Deployment has the matching
  `ENABLE_ADVANCED_*` env set to `true`.
- Template privacy agreement still visible in a private deployment: check
  `/api/getEnv` and confirm `enablePrivacyPolicy` is `false`, then verify the
  Deployment has `ENABLE_PRIVACY_POLICY=false`.
- Frontend still shows `DevBox` in user-facing copy after private labeling:
  check `/api/getEnv` and confirm `appBrandName` is the expected value, then
  verify the Deployment has `APP_BRAND_NAME=<name>` and the Sealos App CR
  display fields render from `app.appBrandName`.
- ConfigMap edits do not appear in the workspace: restart the DevBox after update.
- A lifecycle action returns `devbox_commit_in_progress` or a v2alpha 409
  conflict about committing an image: the current content is still committing.
  Inspect `status.commitRecords[status.contentID].commitStatus` on the DevBox CR
  and wait until it leaves `Committing` before retrying the lifecycle action.
  The v2 frontend should disable release/start/pause/restart actions while this
  is true and continue detail polling until the disabled actions recover.
- IDE options missing: check `ENABLED_IDES` and `components/IDEButton.tsx` grouping/filtering.
- JetBrains Remote Development connect stays at `0%` in an offline cluster:
  first check `/api/jetbrains/releases?code=GO&latest=true` and confirm the
  returned `downloads.linux.link` points at
  `https://data.services.jetbrains.com/jetbrains/download/backend/...`. Then
  exec into the workspace and confirm `data.services.jetbrains.com` resolves to
  the offline center and
  `wget --no-check-certificate --spider <downloads.linux.link>` returns `200`.
  The v2 drawer only skips certificate verification for that offline-center
  host; public JetBrains download hosts should continue using normal TLS
  verification.
- IDE or SSH connection opens with port `65535`: inspect the DevBox CR
  `status.network.nodePort`. For NodePort mode, missing nodePort values, `0`,
  and legacy placeholder `65535` mean the SSH port is not ready yet; the
  frontend should block IDE deep links and one-click SSH config until Kubernetes
  assigns the real nodePort.
- Frontend opens to a Next.js `Application error` with
  `Unexpected end of JSON input`: check the live Deployment's
  `CUSTOM_SCRIPTS`. It must be a JSON array such as `[]`; the v1/v2 charts
  default empty overrides to `[]`, and both frontends treat blank or malformed
  values as no custom scripts.
- RW storage monitor data missing: check `METRICS_URL`, then query the metrics
  backend for `devbox_rw_storage_usage_ratio{namespace="<namespace>",devbox="<name>"}`
  and related `devbox_rw_storage_*` series. If `collect_active` is absent or
  `0`, the frontend should show retained data when usage exists and an
  unavailable state when no usage metric exists.
- DevBox start failures caused by full storage should surface a status tooltip.
  Inspect the DevBox CR `status.conditions` for `type=PodReady`,
  `status=False`, and `reason=StorageFull`, plus `status.lastContainerStatus`
  messages such as `no space left on device`.
