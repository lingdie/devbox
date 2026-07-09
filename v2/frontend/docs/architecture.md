# Devbox V2 Frontend Architecture

## Overview

Devbox v2 frontend is a Next.js application that combines React pages,
frontend-side API routes, Kubernetes clients, Prisma-backed template storage,
and shared Sealos packages.

## Main Layers

- `app/[lang]/(platform)/(home)` renders the DevBox list.
- `app/[lang]/(platform)/devbox/create` renders create and edit flows.
- `app/[lang]/(platform)/devbox/detail/[name]` renders DevBox detail surfaces.
- `app/[lang]/(platform)/template` renders template repository management.
- `components/` contains shared dialogs, drawers, IDE buttons, runtime selectors,
  charts, and template controls.
- `stores/` contains Zustand stores for DevBox, env, runtime, IDE, price, guide,
  and user state.
- `api/` contains browser-side request wrappers.
- `app/api/` contains Next.js route handlers that talk to Kubernetes, Prisma,
  account, monitor, platform, and registry services.
- `services/backend/kubernetes.ts` prepares Kubernetes clients from the current
  session.
- `services/db/init.ts` selects the Prisma client from `DATABASE_PROVIDER`.
- `prisma/cockroach` and `prisma/postgresql` hold provider-specific schemas and
  migrations for template storage.
- `services/backend/registry-retag.ts` copies registry manifests and blobs for
  template repository create/update flows.

## Registry Retag Flow

Template repository create/update routes read the DevBox release image and call
`retagImage(original, target)`.

The retag helper:

1. Parses source and target image references.
2. Reads `REGISTRY_USER` and `REGISTRY_PASSWORD`.
3. Builds registry API URLs from the image registry host.
4. Rejects explicit `http://` registry endpoints.
5. Defaults host-only registry values to `https://`.
6. Copies child manifests, blobs, and the final manifest to the target tag.

`REGISTRY_INSECURE` and `registryInsecure` are not part of the v2 frontend
contract.

## Image Port Detection

The create form can detect image EXPOSE ports only when
`IMAGE_PORTS_ENABLED=true`. Detection runs in the Next.js route
`app/api/getImagePorts` and reads
registry manifest/config metadata through `services/backend/imageExposedPorts.ts`.
It does not run the container, mutate Kubernetes resources, or inspect live
Services.

The frontend maps detected TCP EXPOSE ports to private DevBox networks only when
the current create-form networks still match the last auto-generated state.
Manual edits such as route rules, custom domains, or changed ports block
automatic replacement. UDP and SCTP EXPOSE entries are ignored because DevBox
network forms and generated Services currently model TCP app ports. The WebIDE
reserved port is skipped unless it is the managed WebIDE network.

## API Surface

Legacy provider routes under `app/api` handle UI operations such as:

- DevBox CRUD and lifecycle routes.
- Release and deployment routes.
- Template repository routes.
- Platform, monitor, guide, and OpenAPI routes.

Versioned API routes also exist under `app/api/v1` and `app/api/v2alpha`.

## RW Storage Monitoring

The detail page has a frontend-local RW storage monitor path:

- `app/api/monitor/getRWStorageData` resolves the current namespace and uses
  `MetricsClient.raw.query` against `METRICS_URL`.
- The route reads `devbox_rw_storage_usage_ratio`,
  `devbox_rw_storage_used_bytes`, `devbox_rw_storage_limit_bytes`,
  `devbox_rw_storage_collect_active`, and
  `devbox_rw_storage_last_collect_timestamp_seconds`.
- `stores/devbox.ts` keeps the latest `rwStorage` snapshot and the range
  `usedStorage` history.
- `LiveMonitoring.tsx` renders the latest RW storage usage as a donut; the
  detail `Monitor.tsx` tab renders storage history as a third chart.
- The home list refreshes RW storage snapshots for visible running DevBoxes so
  the Running status tag can show a near-limit tooltip and the detail button can
  warn before navigation when usage is effectively full.

The frontend treats `collect_active=1` as live data. A missing or false
`collect_active` with usage data is displayed as retained last-sample data, and
missing usage metrics render an unavailable state. Station-message and red-dot
platform integration is intentionally outside this frontend surface.

Storage-full startup diagnostics are adapted from the DevBox CR status instead
of inventing a frontend status. `utils/devboxDiagnostics.ts` derives
`storageDiagnostic` from `status.conditions` reason `StorageFull` or container
messages such as `no space left on device`, and list/detail status tags render
that message through their tooltip.

## Deployment Shape

The v2 Sealos deploy package lives under `../deploy` from the v2 root
(`v2/deploy` in the repository). The unified `charts/devbox-v2` Helm chart
renders the frontend plus the v2 controller, and vendors `server`, `httpgate`,
and `sshgate` as subcharts. The frontend portion renders:

- runtime Secret `devbox-frontend-runtime` for `REGISTRY_USER`,
  `REGISTRY_PASSWORD`, and `DEVBOX_DOMAIN_CHALLENGE_SECRET`.
- ConfigMap `devbox-frontend-config`.
- init container `devbox-frontend-init` for migration deployment, using the
  same frontend image tag with `psql`, the pinned Prisma CLI, and migrations.
- main container `devbox-frontend` for the Next.js app, using the same frontend
  image tag and its Next.js standalone runtime.
- service `devbox-frontend`.
- ingress `devbox.<cloudDomain>`.
- challenge ingress for `/.well-known/devbox-domain-challenge`.
- App CR `devbox-system/devbox` by default, or the configured `app.namespace`
  and `app.name` values.

The Deployment loads the runtime Secret through `envFrom`; non-secret
deployment contract values such as `METRICS_URL`, `STORAGE_LIMIT`,
`CPU_SLIDE_MARK_LIST`, `MEMORY_SLIDE_MARK_LIST`, `STORAGE_SLIDE_MARK_LIST`,
`APP_LAUNCHPAD_URL`, the `ENABLE_ADVANCED_*` section switches, and
`GPU_SCHEDULER_MODE` remain explicit environment variables so operators can
compare live cluster state with the rendered chart.
