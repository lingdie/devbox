# DevBox Runtime Image Cache

`runtime` owns the independent DevBox runtime cluster image. It is separate
from the v1 and v2 application cluster images.

## Workbook

`devbox.xlsx` is the runtime template source. The `Template.image` column is
the source list for cached runtime images.

## Image Extraction

```bash
python3 runtime/extract-devbox-images.py runtime/devbox.xlsx --arch amd64
python3 runtime/extract-devbox-images.py runtime/devbox.xlsx --arch arm64
```

- `amd64` and `x86` include CUDA runtime images.
- `arm64` excludes CUDA runtime images because arm64 CUDA runtime images are
  not supported yet.

The legacy filter modes `all`, `exclude-cuda`, and `only-cuda` remain available
for compatibility.

## Package Flow

The `Runtime Images` workflow resolves runtime image tags to architecture
digests, builds `ghcr.io/sealos-apps/devbox-runtime`, and uploads package
contents to OSS under:

```text
runtime/packages/<runtime_lock_sha>/
```

The package directory contains the original workbook, lock files, manifest, and
per-architecture runtime cluster image tarballs.

Runtime releases are independent from the DevBox app release workflow. Run the
workflow manually with `runtime_version`, for example `runtime-v2026.06.20`, to
publish a promoted copy under:

```text
runtime/releases/<runtime_version>/
```
