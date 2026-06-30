FROM --platform=$BUILDPLATFORM alpine:3.22 AS downloader
ARG CONTAINERD_VERSION=1.7.27+labring.10
ARG CONTAINERD_RELEASE_TAG=v1.7.27%2Blabring.10

RUN apk add --no-cache ca-certificates curl tar

WORKDIR /out
COPY patch/devbox-v2 devbox-v2

RUN set -eux; \
    mkdir -p devbox-v2/bin; \
    base_url="https://github.com/labring/containerd/releases/download/${CONTAINERD_RELEASE_TAG}"; \
    for arch in amd64 arm64; do \
      artifact="containerd-static-${CONTAINERD_VERSION}-linux-${arch}.tar.gz"; \
      curl -fsSLo "/tmp/${artifact}" "${base_url}/${artifact}"; \
      curl -fsSLo "/tmp/${artifact}.sha256sum" "${base_url}/${artifact}.sha256sum"; \
      (cd /tmp && sha256sum -c "${artifact}.sha256sum"); \
      tar -xzf "/tmp/${artifact}" -C /tmp bin/containerd; \
      cp /tmp/bin/containerd "devbox-v2/bin/containerd_linux-${arch}"; \
      rm -rf /tmp/bin "/tmp/${artifact}" "/tmp/${artifact}.sha256sum"; \
    done; \
    chmod 0755 devbox-v2/*.sh devbox-v2/lib/*.sh devbox-v2/bin/containerd_linux-*

FROM scratch
LABEL sealos.io.type="patch"

COPY --from=downloader /out/devbox-v2 devbox-v2
