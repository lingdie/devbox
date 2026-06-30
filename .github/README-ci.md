# GitHub Actions Release Flow

This repository publishes CI artifacts and container images from `github.com/sealos-apps/devbox`.

## Workflows

- `CI`
  Runs controller tests, server checks, frontend verification, gateway/service builds, and VS Code extension verification for `v1` and `v2`.
- `Images`
  Builds and pushes the following images to GHCR:
  - `ghcr.io/sealos-apps/devbox-v1-controller`
  - `ghcr.io/sealos-apps/devbox-v1-frontend`
  - `ghcr.io/sealos-apps/devbox-v1-cluster`
  - `ghcr.io/sealos-apps/devbox-v1-cri-shim-patch`
  - `ghcr.io/sealos-apps/devbox-v2-controller`
  - `ghcr.io/sealos-apps/devbox-v2-frontend`
  - `ghcr.io/sealos-apps/devbox-v2-server`
  - `ghcr.io/sealos-apps/devbox-v2-httpgate`
  - `ghcr.io/sealos-apps/devbox-v2-sshgate`
  - `ghcr.io/sealos-apps/devbox-v2-containerd-patch`
  The workflow keeps v1 and v2 image build jobs separate. `devbox-v1-cluster`
  and v1 patch OSS packaging depend only on the v1 image job, so unrelated v2
  image failures do not block v1 cluster image publication. On `main`, it also
  uploads offline image packages for `devbox-v1-cluster`, `devbox-v2-cluster`,
  `devbox-v1-cri-shim-patch`, and `devbox-v2-containerd-patch` to OSS. Main
  branch cluster builds cache images with branch+commit tags such as
  `main-<short_sha>` instead of the mutable `main` tag. The v2 frontend image
  is a single image used by both `devbox-frontend` and
  `devbox-frontend-init`; it carries the Next.js standalone runtime plus the
  minimal Prisma CLI and migration files required by the init container.
- `Release`
  Triggers on pushed tags, creates a GitHub Release, publishes release images,
  and uploads generated controller manifests, `v1-cri-shim` and `v2-server`
  binaries, plus the v2 deploy chart.
  The release flow keeps large offline image packages out of GitHub Release
  assets and uploads them to OSS instead, including the v2 containerd patch
  image package.
- `Containerd Patch Images`
  Builds the v2 containerd patch image on patch-scoped pull requests and manual
  dispatch for validation. Main branch package publication is owned by `Images`
  so every main commit keeps the complete offline package set together.

## Trigger Rules

- Pull requests: run `CI`
- Pull requests that only change `v2/containerd/patch`, its workflow, CI/Image
  routing, or release docs skip business CI and run `Containerd Patch Images`
- Push to `main`: run `CI` and `Images`; `Images` uploads the full offline
  package set for that commit
- Push tag: run `Release`, including release image builds and v2 containerd
  patch publication
- Manual dispatch: run `Images`; `Containerd Patch Images` can also be run
  manually for build validation

## Image Tags

The `Images` workflow publishes branch-compatible tags, short-sha compatible
tags, and immutable branch+commit tags. For main branch cluster images, the
chart values used by `sealos registry save` point at `main-<short_sha>` so the
cached images are tied to the exact commit. The plain `main` and `latest` tags
remain compatibility aliases.

The `Release` workflow uses the pushed version tag, such as `v2.5.0`, for image
tags, chart values, OSS paths, and release package names.

## OSS Offline Image Packages

The workflows upload compressed `docker save` packages to OSS for offline distribution:

- Main branch:
  - `ci/main/<short_sha>/devbox-v1-cluster-main-<short_sha>-<arch>.tar`
  - `ci/main/<short_sha>/devbox-v2-cluster-main-<short_sha>-<arch>.tar`
  - `ci/main/<short_sha>/devbox-v1-cri-shim-patch-main-<short_sha>-<arch>.tar`
  - `ci/main/<short_sha>/devbox-v2-containerd-patch-main-<short_sha>-<arch>.tar`
- Release tags:
  - `release/<tag>/devbox-v1-cluster-<tag>-<arch>.tar`
  - `release/<tag>/devbox-v2-cluster-<tag>-<arch>.tar`
  - `release/<tag>/devbox-v1-cri-shim-patch-<tag>-<arch>.tar`
  - `release/<tag>/devbox-v2-containerd-patch-<tag>-<arch>.tar`

Each package is uploaded with a matching `.md5` file.

## Required GitHub Permissions

The workflows are designed to use the built-in `GITHUB_TOKEN`.

- `contents: read` for CI
- `packages: write` for image publishing
- `contents: write` for GitHub Release creation

No extra registry secret is required when publishing to `ghcr.io` from the same repository owner, as long as GitHub Actions package write access is enabled.

OSS uploads require these repository settings:

- `secrets.OSS_ENDPOINT`
- `secrets.OSS_ACCESS_KEY_ID`
- `secrets.OSS_ACCESS_KEY_SECRET`
- `vars.OSS_BUCKET` including the bucket and DevBox base prefix, for example
  `sealos-io/offline/sealos-apps/devbox`
