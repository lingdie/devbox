# DevBox v2 Containerd Patch

This directory builds the DevBox v2 Sealos patch image that installs the
Labring containerd build with the `devbox` snapshotter enabled.

The patch image downloads containerd from:

- `https://github.com/labring/containerd/releases/tag/v2.2.3%2Blabring.1`

The Dockerfile downloads the `containerd-static-2.2.3+labring.1` release assets
for both `linux/amd64` and `linux/arm64`, verifies their `.sha256sum` files, and
copies only `bin/containerd` into the patch image. No containerd binaries are
stored in this repository.

## Node Requirements

The patch scripts expect the target node to already have:

- `/usr/bin/containerd`
- `/etc/containerd/config.toml`
- LVM volume group configured by `devbox-v2/devbox-containerd-patch.env`
- LVM logical volume configured by `devbox-v2/devbox-containerd-patch.env`

The scripts only validate the LVM thin pool. They do not create, format, or
resize LVM storage.

## Configuration

Edit `devbox-v2/devbox-containerd-patch.env` before building or publishing the
patch image:

```bash
LVM_VG_NAME=devbox-vg
LVM_LV_NAME=devbox-vg-thinpool
NODE_TAINT_ENABLED=true
IMAGE_CRI_SHIM_SERVICE=image-cri-shim
PATCH_STATE_DIR=/var/lib/devbox-containerd-patch
NODE_PATCH_ATTEMPTS=20
```

- `LVM_VG_NAME` is the LVM volume group used by the DevBox snapshotter.
- `LVM_LV_NAME` must point to an existing LVM thin pool. The start script checks
  `lvs --noheadings -o segtype` and fails unless the value is `thin-pool`.
- `NODE_TAINT_ENABLED` controls whether `devbox-worker-start.sh` taints the node.
  The script still accepts `devbox-worker-start.sh false` to override this value
  for one run.
- `IMAGE_CRI_SHIM_SERVICE` is restarted after kubelet when the service exists.
- `PATCH_STATE_DIR` stores the original containerd binary and config backups.
- `NODE_PATCH_ATTEMPTS` controls how many times the script retries Kubernetes
  node label and taint operations.

## Patch Behavior

- `devbox-worker-start.sh` backs up the current containerd binary and config,
  installs the arch-specific Labring containerd binary, appends the `devbox-runc`
  runtime and `devbox` snapshotter config, restarts containerd, kubelet, and
  `image-cri-shim`, and verifies the snapshotter plugin is `ok`.
- `devbox-worker-stop.sh` restores the original containerd binary and config
  from the backup directory.
- `devbox-worker-remove.sh` performs the same restore and then removes the patch
  state directory.

If `kubectl` can reach the node, the start script labels and optionally taints it
with `devbox.sealos.io/node`. If Kubernetes access is unavailable, node labeling
is skipped without blocking the containerd patch.
