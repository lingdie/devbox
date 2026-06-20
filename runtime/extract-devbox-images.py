#!/usr/bin/env python3
import argparse
import posixpath
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
ARCH_FILTERS = {
    "amd64": "all",
    "x86": "all",
    "arm64": "exclude-cuda",
}


def col_to_idx(cell_ref):
    letters = "".join(ch for ch in cell_ref if ch.isalpha())
    value = 0
    for ch in letters:
        value = value * 26 + ord(ch.upper()) - ord("A") + 1
    return value - 1


def cell_text(cell, shared_strings):
    cell_type = cell.get("t")
    if cell_type == "s":
        value = cell.find(f"{{{NS_MAIN}}}v")
        return shared_strings[int(value.text)] if value is not None and value.text else ""
    if cell_type == "inlineStr":
        inline = cell.find(f"{{{NS_MAIN}}}is")
        if inline is None:
            return ""
        return "".join(text.text or "" for text in inline.iter(f"{{{NS_MAIN}}}t"))

    value = cell.find(f"{{{NS_MAIN}}}v")
    return value.text if value is not None and value.text else ""


def read_shared_strings(zf):
    if "xl/sharedStrings.xml" not in zf.namelist():
        return []

    root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
    return [
        "".join(text.text or "" for text in item.iter(f"{{{NS_MAIN}}}t"))
        for item in root.findall(f"{{{NS_MAIN}}}si")
    ]


def find_template_sheet_path(zf):
    workbook = ET.fromstring(zf.read("xl/workbook.xml"))
    rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    rel_targets = {
        rel.get("Id"): rel.get("Target")
        for rel in rels.findall(f"{{{NS_PKG_REL}}}Relationship")
    }

    for sheet in workbook.findall(f"{{{NS_MAIN}}}sheets/{{{NS_MAIN}}}sheet"):
        if sheet.get("name") == "Template":
            target = rel_targets.get(sheet.get(f"{{{NS_REL}}}id"))
            if not target:
                break
            if target.startswith("/"):
                return target.lstrip("/")
            return posixpath.normpath(posixpath.join("xl", target))

    raise SystemExit("Template sheet not found")


def read_rows(zf, sheet_path, shared_strings):
    worksheet = ET.fromstring(zf.read(sheet_path))
    rows = []
    for row in worksheet.findall(f"{{{NS_MAIN}}}sheetData/{{{NS_MAIN}}}row"):
        values = {}
        for cell in row.findall(f"{{{NS_MAIN}}}c"):
            values[col_to_idx(cell.get("r", "A"))] = cell_text(cell, shared_strings)
        rows.append(values)
    return rows


def extract_images(workbook_path, filter_mode):
    if not workbook_path.is_file():
        raise SystemExit(f"Workbook not found: {workbook_path}")

    with zipfile.ZipFile(workbook_path) as zf:
        shared_strings = read_shared_strings(zf)
        rows = read_rows(zf, find_template_sheet_path(zf), shared_strings)

    if not rows:
        raise SystemExit("Template sheet is empty")

    headers = {value: idx for idx, value in rows[0].items() if value}
    image_col = headers.get("image")
    if image_col is None:
        raise SystemExit("Template.image column not found")

    images = []
    seen = set()
    for row in rows[1:]:
        image = (row.get(image_col) or "").strip()
        if not image:
            continue

        is_cuda = "cuda" in image.lower()
        if filter_mode == "exclude-cuda" and is_cuda:
            continue
        if filter_mode == "only-cuda" and not is_cuda:
            continue
        if image in seen:
            continue

        seen.add(image)
        images.append(image)

    if not images:
        raise SystemExit(f"No images found in {workbook_path} with filter {filter_mode}")

    return images


def parse_args():
    parser = argparse.ArgumentParser(
        description="Extract DevBox runtime images from runtime/devbox.xlsx."
    )
    parser.add_argument("workbook", type=Path, help="Path to the DevBox workbook")
    parser.add_argument(
        "legacy_filter",
        nargs="?",
        choices=("exclude-cuda", "only-cuda", "all"),
        help="Legacy filter mode. Prefer --arch for CI and package builds.",
    )
    parser.add_argument(
        "--arch",
        choices=("amd64", "x86", "arm64"),
        help="Target architecture. amd64/x86 include CUDA; arm64 excludes CUDA.",
    )
    return parser.parse_args()


def main():
    args = parse_args()
    if args.arch and args.legacy_filter:
        raise SystemExit(
            "Use either --arch or the legacy filter mode, not both"
        )

    filter_mode = ARCH_FILTERS[args.arch] if args.arch else args.legacy_filter
    if filter_mode is None:
        raise SystemExit(
            "Usage: extract-devbox-images.py <workbook.xlsx> "
            "[exclude-cuda|only-cuda|all] [--arch amd64|x86|arm64]"
        )

    print("\n".join(extract_images(args.workbook, filter_mode)))


if __name__ == "__main__":
    main()
