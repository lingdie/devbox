# Devbox V2 Frontend Runbook

## Local Setup

Start from the v2 frontend directory, then create a local env file:

```bash
cd /Users/mlhiter/labring/devbox/v2/frontend
cp .env.template .env.local
```

Set at least:

```bash
NEXT_PUBLIC_MOCK_USER='<kubeconfig JSON string>'
SEALOS_DOMAIN='192.168.10.70.nip.io'
INGRESS_DOMAIN='192.168.10.70.nip.io'
REGISTRY_ADDR='hub.192.168.10.70.nip.io'
REGISTRY_USER='<registry user>'
REGISTRY_PASSWORD='<registry password>'
IMAGE_PORTS_ENABLED='false'
IMAGE_PORTS_TRUSTED_REGISTRIES=''
JWT_SECRET='<desktop jwt secret>'
REGION_UID='<region uid>'
DATABASE_URL='<template database url>'
METRICS_URL='http://vmselect-vm-stack-victoria-metrics-k8s-stack.vm.svc.cluster.local:8481/select/0/prometheus'
STORAGE_LIMIT='20Gi'
DEVBOX_RUNTIME_CLASS_NAME='devbox-runtime'
GPU_SCHEDULER_MODE='native'
APP_LAUNCHPAD_URL='http://applaunchpad-frontend.applaunchpad-frontend.svc.cluster.local:3000/api/v1alpha'
ENABLE_ADVANCED_ENV_AND_CONFIGMAP='true'
ENABLE_ADVANCED_NFS='true'
ENABLE_ADVANCED_SHARED_MEMORY='true'
```

Do not commit real `.env.*.local` secrets.

The template also documents deployment compatibility and optional UI switches:
`DATABASE_PROVIDER`, `ENABLED_IDES`, `ENABLE_ADVANCED_ENV_AND_CONFIGMAP`,
`ENABLE_ADVANCED_NFS`, `ENABLE_ADVANCED_SHARED_MEMORY`, `GUIDE_ENABLED`, and
`FORCED_LANGUAGE`.

`DATABASE_PROVIDER` controls the Prisma client and migration schema used for
template storage. Supported values are `cockroachdb` (default) and
`postgresql`. It is not inferred from `DATABASE_URL`; set it explicitly for
PostgreSQL.

Set `ENABLE_PRIVACY_POLICY=false` in private deployments to hide the template
privacy agreement copy and skip its required checkbox validation. The default is
`true`.

`REGISTRY_ADDR` is used over HTTPS for backend retag requests. It may be set as
`hub.example.com`; the frontend server adds `https://` when no scheme is
provided. Explicit `http://` registry endpoints are rejected.

`IMAGE_PORTS_ENABLED=true` enables create-page image EXPOSE port detection. The
default is disabled. When enabled, the frontend server reads registry
manifest/config metadata and the create form can replace still-auto-generated
networks with detected TCP ports. Use `IMAGE_PORTS_TRUSTED_REGISTRIES` as a
comma-separated list only when a
trusted registry hostname resolves to private addresses that should be allowed
for this metadata read.

## Commands

```bash
pnpm dev
pnpm build
pnpm ts-lint
pnpm test:header-import-actions
pnpm test:image-port-detection
pnpm test:import-upload-runtime
pnpm test:error-message
pnpm test:status-filter
pnpm test:toast-panel-style
pnpm test:webide-port
pnpm gen-client
```

There is no generic `test` script in `package.json` as of 2026-07-02. Use
`pnpm ts-lint` for focused type verification and run narrower regression scripts
such as `pnpm test:header-import-actions`, `pnpm test:import-upload-runtime`,
`pnpm test:image-port-detection`, `pnpm test:error-message`,
`pnpm test:status-filter`,
`pnpm test:toast-panel-style`, and `pnpm test:webide-port` when touching their
covered behavior.

## Tailwind v3 and Dialog Animation Checks

The v2 frontend is pinned to the Tailwind CSS v3 integration model. Expected
dependency shape:

- `tailwindcss@3.x`
- `autoprefixer`
- `tailwindcss-animate`
- no direct `@tailwindcss/postcss`
- no `tw-animate-css`

Use this check after dependency changes:

```bash
pnpm why tailwindcss @tailwindcss/postcss tailwindcss-animate autoprefixer tw-animate-css --depth 4
```

`postcss.config.mjs` should use `tailwindcss` followed by `autoprefixer`, and
`app/[lang]/globals.css` should keep the local Tailwind v3 entrypoint:

```css
@tailwind base;
@tailwind components;
@tailwind utilities;
```

When testing centered dialogs, inspect dialogs that use
`components/CenteredDialogContent.tsx`. They should fade/zoom from the center
without sliding from the lower-right corner. Top-positioned or custom-positioned
dialogs can continue to use `DialogContent` directly.

## Helm Deployment

The v2 deployment package lives under `v2/deploy` and uses a single app chart
for controller/frontend plus the `server`, `httpgate`, and `sshgate` subcharts:

```bash
cd /Users/mlhiter/labring/devbox/v2/deploy
helm lint charts/devbox-v2
helm template devbox-v2 charts/devbox-v2 --namespace devbox-system
```

The cluster image entrypoint runs `install.sh`, which creates or reuses:

- chart defaults from `charts/devbox-v2/devbox-v2-values.yaml`
- user overrides from `/root/.sealos/cloud/values/apps/devbox-v2/devbox-v2-values.yaml`
- global overrides from `/root/.sealos/cloud/values/global.yaml`

The chart uses one frontend image tag for both `devbox-frontend` and
`devbox-frontend-init`. The image carries the Next.js standalone runtime plus
`psql`, the pinned Prisma CLI, `prisma/cockroach`, and `prisma/postgresql`.
This keeps runtime and init startup on the same image version without copying
the full app `node_modules` tree solely for migrations.

Runtime credentials are rendered into the `devbox-frontend-runtime` Secret and
loaded by the Deployment through `envFrom`. This Secret carries
`REGISTRY_USER`, `REGISTRY_PASSWORD`, and `DEVBOX_DOMAIN_CHALLENGE_SECRET`.
`install.sh` fails if registry user/password cannot be read from component
values, environment variables, or `sealos-system/registry-config`; the chart
does not provide default registry credentials.

The chart keeps the v2 frontend env contract. Key values to check after
rendering are:

- `METRICS_URL`
- `STORAGE_LIMIT`
- `SSHGATE_PORT`
- `CPU_SLIDE_MARK_LIST`
- `MEMORY_SLIDE_MARK_LIST`
- `STORAGE_SLIDE_MARK_LIST`; comma-separated storage slider options in Gi
  numbers, for example `10,20,50,100`
- `APP_LAUNCHPAD_URL`
- `ENABLE_ADVANCED_ENV_AND_CONFIGMAP`
- `ENABLE_ADVANCED_NFS`
- `ENABLE_ADVANCED_SHARED_MEMORY`
- `ENABLE_PRIVACY_POLICY`
- `GPU_SCHEDULER_MODE`
- `STORAGE_DEFAULT`
- `CUSTOM_SCRIPTS`; it must be a JSON array such as `[]` or
  `[{"src":"https://example.com/script.js"}]`. Blank or malformed values are
  treated as no custom scripts by the frontend, and the chart defaults empty
  values to `[]`.

`SSHGATE_PORT` controls the SSH port reported by v2 frontend list/detail/API
responses for SSHGate networks. Helm renders it from `frontend.env.sshgatePort`
when that value is set; otherwise it follows `sshgate.sshPort`.

## Registry Retag Smoke Check

Template repository create/update depends on:

- `REGISTRY_ADDR`
- `REGISTRY_USER`
- `REGISTRY_PASSWORD`
- a reachable HTTPS registry API

If retagging fails immediately with `Registry HTTP endpoints are not supported`,
remove the `http://` scheme from `REGISTRY_ADDR` or switch it to an HTTPS
registry endpoint.

## Desktop Quota Bridge Compatibility

Create, import, and create-page submit actions use the shared SDK quota guard.
Some customer Desktop deployments do not declare `account.getWorkspaceQuota` and
reply with `function is not declare`; in that case `utils/workspaceQuota.ts`
caches the unsupported signal and returns an empty quota list so the guarded
action can continue. Do not add an env switch for this case. If creation still
fails after the click reaches the create page or `/api/createDevbox`, inspect the
API response and Kubernetes quota state separately.

## RW Storage Monitoring Checks

The detail overview and Monitor tab use `/api/monitor/getRWStorageData`, which
depends on `METRICS_URL` and the DevBox RW storage series exported by the backend
monitoring worker.

Useful PromQL checks:

```promql
avg(devbox_rw_storage_usage_ratio{namespace="<namespace>",devbox="<devbox-name>"})
avg(devbox_rw_storage_used_bytes{namespace="<namespace>",devbox="<devbox-name>"})
avg(devbox_rw_storage_limit_bytes{namespace="<namespace>",devbox="<devbox-name>"})
avg(devbox_rw_storage_collect_active{namespace="<namespace>",devbox="<devbox-name>"})
avg(devbox_rw_storage_last_collect_timestamp_seconds{namespace="<namespace>",devbox="<devbox-name>"})
```

Expected UI semantics:

- `collect_active=1`: show the value as live.
- `collect_active=0` with usage data: show the value as a retained last sample.
- missing usage metrics: show an unavailable state rather than failing the page.
- usage above 85%: show the local warning copy in the storage donut.
- usage at or above 97%: show a question-mark tooltip next to the home-list
  Running status; clicking the home-list Detail button refreshes the RW storage
  snapshot and opens a confirmation dialog before navigating to detail.

For startup failures caused by full RW storage, inspect the DevBox CR status:

```bash
kubectl -n <namespace> get devbox <devbox-name> -o json | jq '.status.conditions, .status.lastContainerStatus'
```

The frontend tooltip expects `PodReady=False` with reason `StorageFull`, or a
container waiting/terminated message containing `no space left on device`.

## Cluster 70 Notes

Use the named kubeconfig and namespace when checking the live frontend:

```bash
export KUBECONFIG=/Users/mlhiter/.kube/70
kubectl -n devbox-frontend get deploy devbox-frontend
```

Verify both init and main images after a rollout:

```bash
kubectl -n devbox-frontend rollout status deployment/devbox-frontend --timeout=10m
kubectl -n devbox-frontend get deploy devbox-frontend \
  -o jsonpath='{.spec.template.spec.initContainers[*].image}{"\n"}{.spec.template.spec.containers[*].image}{"\n"}'
curl -k -I https://devbox.192.168.10.70.nip.io
```

Compare the live Deployment with the chart contract:

```bash
kubectl -n devbox-frontend get deploy devbox-frontend -o json | jq -r '
  .spec.template.spec.containers[]
  | select(.name=="devbox-frontend")
  | "envFrom=" + ((.envFrom // []) | map(.secretRef.name) | join(",")),
    (.env[]
      | select(.name|test("METRICS_URL|STORAGE_LIMIT|SSHGATE_PORT|.*_SLIDE_MARK_LIST|APP_LAUNCHPAD_URL|ENABLE_ADVANCED_(ENV_AND_CONFIGMAP|NFS|SHARED_MEMORY)|GPU_SCHEDULER_MODE|REGISTRY_ADDR"))
      | .name + "=" + .value)
'
```

Cluster 70 currently keeps runtime secrets in `devbox-frontend-runtime`. The
Deployment should load it through `envFrom`, with at least
`REGISTRY_USER`, `REGISTRY_PASSWORD`, and `DEVBOX_DOMAIN_CHALLENGE_SECRET`.

The create/edit advanced configuration panel is composed from independent
switches: `ENABLE_ADVANCED_ENV_AND_CONFIGMAP` controls environment variables and
ConfigMaps, `ENABLE_ADVANCED_NFS` controls network storage, and
`ENABLE_ADVANCED_SHARED_MEMORY` controls shared memory. The advanced tab appears
when at least one of those switches is `true`. If a section is missing, confirm
the live Deployment has the matching `ENABLE_ADVANCED_*` env set; the public
`/api/getEnv` route requires a valid session, so unauthenticated curl returning
`403` does not prove the env is missing.
