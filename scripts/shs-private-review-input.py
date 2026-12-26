#!/usr/bin/env python3
"""Prepare a private, review-only identifier TSV from a reviewed MCS archive sheet.
Default is an aggregate dry run; no Firebase access or identity approval.
"""
import argparse
import collections
import hashlib
import io
import json
import os
import pathlib
import re
import runpy
import zipfile

adapter = runpy.run_path(str(pathlib.Path(__file__).with_name("shs-supplement-preflight.py")))


def prepare(rows):
    lrns = collections.Counter(r[1] for r in rows if r[1])
    numbers = collections.Counter(r[2] for r in rows if r[2])
    names = collections.Counter(r[0] for r in rows if r[0])
    eligible = []
    issues = collections.Counter()
    for name, lrn, number in rows:
        if not re.fullmatch(r"\d{12}", lrn) or not re.fullmatch(r"\d{2}-\d{6}", number):
            issues["missing_or_unconfirmed_format"] += 1
        elif lrns[lrn] != 1 or numbers[number] != 1 or not name or names[name] != 1:
            issues["duplicate_or_ambiguous_source"] += 1
        else:
            eligible.append((lrn, number))
    return eligible, {"candidate_rows": len(rows), "review_tsv_rows": len(eligible),
                      "deferred_rows": len(rows)-len(eligible), "issues": dict(issues)}


def inspect(archive, file_index, sheet_index):
    raw = adapter["bounded"](archive)
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(i.file_size for i in z.infolist()) > 150_000_000:
            raise ValueError("Expanded archive exceeds limit")
        files = [i for i in z.infolist() if not i.is_dir()]
        if not 1 <= file_index <= len(files):
            raise ValueError("Invalid file ordinal")
        f = files[file_index-1]
        if pathlib.PurePosixPath(f.filename).suffix.lower() != ".xlsx":
            raise ValueError("Selected source must be an XLSX file")
        workbook = z.read(f)
    selected = next((c for i, (_, c) in enumerate(adapter["sheets"](workbook), 1) if i == sheet_index), None)
    if selected is None:
        raise ValueError("Invalid sheet ordinal")
    layout, rows = adapter["rows"](selected)
    if layout != "lrn_and_school_id":
        raise ValueError("Selected sheet has no supported paired identifier layout")
    pairs, report = prepare(rows)
    return pairs, {**report, "archive_sha256": hashlib.sha256(raw).hexdigest(),
                   "workbook_sha256": hashlib.sha256(workbook).hexdigest(),
                   "file_index": file_index, "sheet_index": sheet_index,
                   "identity_authorized": False, "production_writes": False}


def write_review(path, pairs):
    target = pathlib.Path(path)
    if not target.is_absolute() or target.suffix.lower() != ".tsv" or not target.parent.is_dir():
        raise ValueError("Use a private absolute .tsv output path")
    repo = pathlib.Path(__file__).resolve().parents[1]
    if target.resolve().is_relative_to(repo):
        raise ValueError("Private review output must be outside the repository")
    if not 1 <= len(pairs) <= 50:
        raise ValueError("Only a reviewed 1–50 row batch can be prepared")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    fd = os.open(target, flags, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as output:
        output.write("LRN\tStudent number\n")
        for lrn, number in pairs:
            output.write(lrn+"\t"+number+"\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive")
    p.add_argument("--file-index", type=int, required=True)
    p.add_argument("--sheet-index", type=int, required=True)
    p.add_argument("--expected-workbook-sha256")
    p.add_argument("--output")
    a = p.parse_args()
    try:
        pairs, report = inspect(a.archive, a.file_index, a.sheet_index)
        if a.output:
            if a.expected_workbook_sha256 != report["workbook_sha256"]:
                raise ValueError("Review the dry-run workbook digest before preparing private output")
            write_review(a.output, pairs)
        print(json.dumps({**report, "private_tsv_created": bool(a.output)}, indent=2))
    except (ValueError, OSError, zipfile.BadZipFile):
        # Never include source paths or source cell values in a failure log.
        p.exit(1, "Review preparation failed. Check the source selection, digest and private output path.\n")
