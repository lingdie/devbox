FROM scratch
LABEL sealos.io.type="patch"

COPY patch/devbox-v2 devbox-v2
COPY --from=builder /out/cri-shim_linux-amd64 devbox-v1/bin/cri-shim_linux-amd64
COPY --from=builder /out/cri-shim_linux-arm64 devbox-v1/bin/cri-shim_linux-arm64
