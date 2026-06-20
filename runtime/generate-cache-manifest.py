#!/usr/bin/env python3
import argparse
from pathlib import Path


def read_images(path):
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


def render_manifest(images):
    lines = ["apiVersion: v1", "kind: List", "items:"]
    for index, image in enumerate(images, start=1):
        lines.extend(
            [
                "- apiVersion: v1",
                "  kind: Pod",
                "  metadata:",
                f"    name: devbox-runtime-cache-{index}",
                "  spec:",
                "    containers:",
                "      - name: runtime",
                f"        image: {image}",
                '        command: ["true"]',
                "    restartPolicy: Never",
            ]
        )
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(
        description="Generate a Kubernetes manifest for sealos registry save."
    )
    parser.add_argument("image_list", type=Path, help="Plain text image list")
    parser.add_argument("output", type=Path, help="Output manifest path")
    args = parser.parse_args()

    args.output.write_text(
        render_manifest(read_images(args.image_list)),
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
