# Information Architecture

## Main Frontend Routes

- `/[lang]`: DevBox list and home workspace view.
- `/[lang]/devbox/create`: create or edit a DevBox using form or YAML mode.
- `/[lang]/devbox/detail/[name]`: DevBox detail, lifecycle, network, release, logs, terminal, and monitoring surfaces.
- `/[lang]/template`: runtime/template repository management.
- `/api-docs`: API documentation surface.

## Important API Groups

- `/api/createDevbox`, `/api/updateDevbox`, `/api/startDevbox`, `/api/shutdownDevbox`, `/api/restartDevbox`: legacy internal frontend API facade.
- `/api/getDevboxList`, `/api/getDevboxByName`, `/api/getEnv`: internal data and environment routes.
- `/api/monitor/getMonitorData`: internal CPU and memory monitor data.
- `/api/monitor/getRWStorageData`: internal RW storage monitor snapshot and
  history data for the detail overview and Monitor tab.
- `/api/platform/*`: account, debt, domain, public-access validation, and resource price routes.
  Public-access validation includes `/api/platform/checkPublicDomain` for managed
  public-domain prefix availability and `/api/platform/checkCustomDomainCertificate`
  for Admin certificate coverage.
- `/api/templateRepository/*`: template repository and template management routes.
- `/api/v1/devbox/*`: v1-compatible public API routes.
- `/api/v2alpha/devbox/*`: v2 alpha public API routes.
- `/api/openapi` and `/api/v2alpha/openapi`: OpenAPI document routes.

## User Workflows

- Create DevBox: choose template, optionally let enabled image EXPOSE detection
  fill private TCP ports, configure CPU/memory/storage/GPU, network, public
  access, envs, ConfigMaps, and volumes, then submit.
- Edit DevBox: load existing CR state, adjust form/YAML, generate patch, optionally restart after ConfigMap changes.
- Manage public access: edit managed public-domain prefixes, bind custom
  domains through CNAME or Admin certificate mode, and adjust path route rules
  with per-route backend Service/port selection.
- Connect IDE: choose enabled IDE option and launch local or web IDE connection flow.
- Manage lifecycle: start, stop, restart, shutdown, and delete DevBoxes.
- Monitor DevBox detail: overview shows CPU, memory, and RW storage usage;
  Monitor tab shows CPU, memory, and RW storage history for the selected range.
- Release: create and deploy DevBox release images.
- Template management: list, create, edit, tag, and publish runtime templates.

## Sync Notes

During v1-to-v2 frontend sync work, compare behaviors at the workflow level rather than copying route or YAML shapes blindly. v2 pages and APIs may intentionally differ from v1 because v2 owns a different CRD and gateway contract.
