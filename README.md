<div align="center">
  <img src="./v2/frontend/public/logo.svg" alt="DevBox logo" width="96" />

  <h1>DevBox</h1>
  <p>Cloud development workspace platform for Sealos</p>
</div>

This repository contains the DevBox codebase split by version (`v1` and `v2`):
- v1 includes a `frontend` app (Next.js) and `controller` service.
- v2 includes a `frontend`, `controller`, API `server`, `httpgate`, and `sshgate`.

It also contains the shared VS Code extension used by both frontend versions to open DevBox environments in compatible local IDEs.

> [!NOTE]
> `v2` is the current development line and should be preferred for new work.

Repository: `github.com/sealos-apps/devbox`

## Overview

DevBox provides a cloud IDE/workspace experience on Kubernetes. The frontend handles user interactions (creating DevBox instances, runtime/template management, release flow, domain and SSH settings), while the controller reconciles CRDs in the cluster.

## Repository Layout

| Path | Description |
| --- | --- |
| `v1/frontend` | DevBox v1 web app (Next.js + TypeScript) |
| `v1/controller` | DevBox v1 Kubernetes controller (Kubebuilder project) |
| `v2/frontend` | DevBox v2 web app (Next.js + TypeScript, current) |
| `v2/controller` | DevBox v2 Kubernetes controller (Kubebuilder project, current) |
| `v2/server` | DevBox v2 REST API and gateway reverse-proxy service |
| `v2/httpgate` | DevBox v2 HTTP gateway |
| `v2/sshgate` | DevBox v2 SSH gateway |
| `v2/deploy` | Unified v2 Sealos app deployment package and Helm chart |
| `extensions/vscode` | DevBox VS Code extension (`labring.devbox-aio`) |

## Prerequisites

- Node.js 20+
- pnpm 10+
- Go 1.24+
- Docker 17.03+
- kubectl with access to a Kubernetes cluster

## Quick Start (v2)

### 1. Run frontend

```bash
cd v2/frontend
cp .env.template .env.local
pnpm install
pnpm dev
```

Frontend runs on `http://localhost:3000` by default.

> [!IMPORTANT]
> Before running features that require cluster access, configure `.env.local` with at least:
> `NEXT_PUBLIC_MOCK_USER`, `SEALOS_DOMAIN`, and related backend endpoints (`DATABASE_URL`, `METRICS_URL`, `ACCOUNT_URL`), plus registry retag settings (`REGISTRY_ADDR`, `REGISTRY_USER`, `REGISTRY_PASSWORD`) based on your environment.
> Frontend registry retag requests require HTTPS; `REGISTRY_ADDR` may omit the scheme, but HTTP registry endpoints are not supported.

### 2. Run controller

```bash
cd v2/controller
make run
```

## Common Commands

### `v2/frontend`

```bash
pnpm dev        # start dev server
pnpm build      # production build
node .next/standalone/v2/frontend/server.js # run standalone production server after build
pnpm lint       # lint
pnpm ts-lint    # type check
```

### `v2/controller`

```bash
make test         # run tests
make build        # build manager binary
make docker-build # build controller image
make deploy       # deploy controller to cluster
make undeploy     # remove controller from cluster
```

To see all available targets:

```bash
make help
```

### `extensions/vscode`

```bash
npm ci
npm run lint
npm run package
```

## Images

Default image names now follow the new repository naming:

- `ghcr.io/sealos-apps/devbox-v1-controller:latest`
- `ghcr.io/sealos-apps/devbox-v1-frontend:latest`
- `ghcr.io/sealos-apps/devbox-v1-cluster:latest`
- `ghcr.io/sealos-apps/devbox-v1-cri-shim-patch:latest`
- `ghcr.io/sealos-apps/devbox-v2-controller:latest`
- `ghcr.io/sealos-apps/devbox-v2-frontend:latest`
- `ghcr.io/sealos-apps/devbox-v2-server:latest`
- `ghcr.io/sealos-apps/devbox-v2-httpgate:latest`
- `ghcr.io/sealos-apps/devbox-v2-sshgate:latest`
- `ghcr.io/sealos-apps/devbox-v2-containerd-patch:latest`

You can override these at build or deploy time with `IMG=...` for controllers and `IMG=...` for frontends.

## Release

GitHub Actions workflows live under [`.github/workflows`](./.github/workflows) and are split into three stages:

- `CI`: validates `v1/v2` controllers, frontends, gateways/services, and the VS Code extension on pull requests and pushes to `main`
- `Images`: builds and pushes GHCR images on `main` or manual dispatch, and uploads the full `main` branch offline package set to OSS
- `Containerd Patch Images`: builds the v2 containerd patch image for PRs and manual validation; `main` branch package publication is handled by `Images`
- `Release`: builds release images on pushed tags, publishes a GitHub Release with manifests/binaries/charts, and uploads v1/v2 plus v2 containerd patch offline image packages to OSS

Main branch image builds publish immutable branch+commit tags such as
`main-<short_sha>`. Cluster image packaging writes those tags into chart values
before `sealos registry save`, and patch packages use the same commit tag, so
offline packages under one `ci/main/<short_sha>/` directory are tied to the
same commit instead of the mutable `main` tag.

Tagging a release such as `v1.2.3` publishes the standard release images:

- `ghcr.io/sealos-apps/devbox-v1-controller:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v1-frontend:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v1-cluster:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v1-cri-shim-patch:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-controller:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-frontend:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-server:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-httpgate:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-sshgate:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-cluster:v1.2.3`
- `ghcr.io/sealos-apps/devbox-v2-containerd-patch:v1.2.3`

The release workflow also uploads controller manifest bundles generated from:

- `v1/controller`
- `v2/controller`

Large offline image packages are not attached to GitHub Releases. They are uploaded to OSS instead:

- `ci/main/<short_sha>/devbox-v1-cluster-main-<short_sha>-<arch>.tar`
- `ci/main/<short_sha>/devbox-v2-cluster-main-<short_sha>-<arch>.tar`
- `ci/main/<short_sha>/devbox-v1-cri-shim-patch-main-<short_sha>-<arch>.tar`
- `ci/main/<short_sha>/devbox-v2-containerd-patch-main-<short_sha>-<arch>.tar`
- `release/<tag>/devbox-v1-cluster-<tag>-<arch>.tar`
- `release/<tag>/devbox-v2-cluster-<tag>-<arch>.tar`
- `release/<tag>/devbox-v1-cri-shim-patch-<tag>-<arch>.tar`
- `release/<tag>/devbox-v2-containerd-patch-<tag>-<arch>.tar`

If you need to publish manually, you can still run the local make targets:

```bash
cd v2/controller
make docker-build docker-push IMG=ghcr.io/sealos-apps/devbox-v2-controller:<tag>

cd ../../v2/frontend
make docker-build docker-push IMG=ghcr.io/sealos-apps/devbox-v2-frontend:<tag>
```

## Working with v1

If you need the legacy line, use the same workflow in `v1/frontend` and `v1/controller`.

## Additional Docs

- [`v2/frontend/README.md`](./v2/frontend/README.md)
- [`v2/controller/README.md`](./v2/controller/README.md)
- [`v1/frontend/README.md`](./v1/frontend/README.md)
- [`v1/controller/README.md`](./v1/controller/README.md)
- [`extensions/vscode/README.md`](./extensions/vscode/README.md)

> [!TIP]
> Frontend packages in this repo are consumed from npm (published `@labring/*` packages). Avoid `yalc link` / `yalc remove` workflows here.
