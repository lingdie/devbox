#!/usr/bin/env python3
import argparse
import hashlib
import json
import subprocess
from pathlib import Path


ARCH_ALIASES = {
    "amd64": "amd64",
    "x86": "amd64",
    "arm64": "arm64",
}


def normalize_arch(arch):
    try:
        return ARCH_ALIASES[arch]
    except KeyError as exc:
        raise SystemExit(f"Unsupported arch: {arch}") from exc


def image_list(path):
    images = []
    seen = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        image = line.strip()
        if not image or image in seen:
            continue
        seen.add(image)
        images.append(image)
    if not images:
        raise SystemExit(f"No images found in {path}")
    return images


def inspect_image(image):
    return subprocess.check_output(
        ["docker", "buildx", "imagetools", "inspect", "--raw", image],
    )


def digest_for_arch(raw_manifest, arch):
    manifest = json.loads(raw_manifest)
    manifests = manifest.get("manifests")
    if isinstance(manifests, list):
        for item in manifests:
            platform = item.get("platform") or {}
            if platform.get("architecture") == arch and item.get("digest"):
                return item["digest"]
        raise SystemExit(f"No {arch} platform manifest found")

    return "sha256:" + hashlib.sha256(raw_manifest).hexdigest()


def main():
    parser = argparse.ArgumentParser(
        description="Resolve runtime image tags to architecture-specific digests."
    )
    parser.add_argument("--arch", required=True, choices=sorted(ARCH_ALIASES))
    parser.add_argument("image_list", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()

    arch = normalize_arch(args.arch)
    locks = []
    for image in image_list(args.image_list):
        digest = digest_for_arch(inspect_image(image), arch)
        locks.append(f"{image}@{digest}")

    args.output.write_text("\n".join(locks) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
