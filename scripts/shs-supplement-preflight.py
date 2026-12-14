#!/usr/bin/env python3
"""Aggregate-only comparison of recovered XLSX roster sources; no identity approval or writes."""
import argparse
import collections
import hashlib
import io
import json
import pathlib
import posixpath
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

N = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
LIMIT = 150_000_000


def norm(value):
    return ' '.join(unicodedata.normalize('NFKC', value).casefold().split())


def sheets(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(i.file_size for i in z.infolist()) > LIMIT:
            raise ValueError('Expanded workbook exceeds limit')
        def xml(p):
            return ET.fromstring(z.read(p))
        shared = [''.join(t.text or '' for t in s.iter(N+'t')) for s in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in z.namelist() else []
        rels = {r.get('Id'): r.get('Target') for r in xml('xl/_rels/workbook.xml.rels') if r.get('TargetMode') != 'External'}
        for sheet in xml('xl/workbook.xml').iter(N+'sheet'):
            target = rels[sheet.get(R+'id')]
            part = target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join('xl', target))
            if not part.startswith('xl/worksheets/'):
                raise ValueError('Unsupported sheet relationship')
            cells = {}
            for c in xml(part).iter(N+'c'):
                if c.find(N+'f') is not None or c.get('t') == 'e':
                    continue
                v = c.find(N+'v')
                v = (v.text or '') if v is not None else ''
                if c.get('t') == 's' and v:
                    v = shared[int(v)]
                elif c.get('t') == 'inlineStr':
                    v = ''.join(t.text or '' for t in c.iter(N+'t'))
                if v.strip():
                    cells[c.get('r')] = v.strip()
            yield sheet.get('name').strip(), cells


def rows(c):
    def val(ref): return c.get(ref, '')
    def label(ref): return norm(val(ref))
    if (label('A2'), label('C2')) == ('male', 'female'):
        layout, start, cols = 'two_column', 3, [('A','B',None,None), ('C','D',None,None)]
    elif label('A13') == 'boys':
        layout, start, cols = 'numbered_masterlist', 14, [('A','B',None,None)]
    elif label('B11') == 'lrn no.' and label('C11') == 'student id' and label('D11') == 'student name':
        layout, start, cols = 'lrn_and_school_id', 13, [('A','D','B','C')]
    elif label('B3') == 'lrn' and label('C3') == 'id number' and label('A4') == 'male':
        layout, start, cols = 'lrn_and_school_id', 5, [('A','D','B','C')]
    elif label('C6') == 'student id' and label('D6') == 'student name':
        layout, start, cols = 'school_id', 8, [('B','D',None,'C')]
    elif label('C6') == 'student name' and label('B7') == 'male':
        layout, start, cols = 'name_only', 8, [('B','C',None,None)]
    else:
        return 'unsupported', []
    result = []
    for index, name, lrn, sid in cols:
        for ref, v in c.items():
            m = re.fullmatch(name+r'(\d+)', ref or '')
            if not m or int(m[1]) < start or not re.fullmatch(r'[1-9]\d{0,2}(?:\.0+)?\.?', val(index+m[1])):
                continue
            if not any(x.isalpha() for x in v):
                continue
            result.append((norm(v), val(lrn+m[1]) if lrn else '', val(sid+m[1]) if sid else ''))
    return layout, result


def compare(base_raw, archive_raw):
    # Ordinals avoid outputting arbitrary source sheet labels.
    baseline = {i: collections.Counter(r[0] for r in rows(c)[1]) for i, (_, c) in enumerate(sheets(base_raw), 1) if rows(c)[0] == 'two_column'}
    if not baseline:
        raise ValueError('No supported baseline sheets')
    out = []
    with zipfile.ZipFile(io.BytesIO(archive_raw)) as z:
        if sum(i.file_size for i in z.infolist()) > LIMIT:
            raise ValueError('Expanded archive exceeds limit')
        for i in z.infolist():
            if i.is_dir(): continue
            raw = z.read(i)
            file = {'file_index': len(out)+1, 'sha256': hashlib.sha256(raw).hexdigest(), 'format': pathlib.PurePosixPath(i.filename).suffix.lower()}
            if file['format'] != '.xlsx':
                out.append({**file, 'status': 'manual_format_review'}); continue
            result = []
            for number, (_, c) in enumerate(sheets(raw), 1):
                layout, data = rows(c)
                names = collections.Counter(r[0] for r in data)
                scores = sorted((sum((names & b).values()), n) for n,b in baseline.items())
                top, section = scores[-1]
                unique = top > 0 and (len(scores) == 1 or top > scores[-2][0])
                lrns = [r[1] for r in data if r[1]]
                ids = [r[2] for r in data if r[2]]
                result.append({'sheet_index': number, 'layout': layout, 'candidate_rows': len(data), 'status': 'manual_layout_review' if layout == 'unsupported' else 'no_candidates_review' if not data else 'review_only', 'exact_name_overlap': top, 'suggested_baseline_sheet': section if unique and top >= 5 and top*2 > len(data) else None, 'lrn_present': len(lrns), 'lrn_12_digits': sum(bool(re.fullmatch(r'\d{12}', v)) for v in lrns), 'school_id_present': len(ids), 'school_id_pattern_valid': sum(bool(re.fullmatch(r'\d{2}-\d{6}', v)) for v in ids), 'duplicate_lrn_groups': sum(v>1 for v in collections.Counter(lrns).values()), 'duplicate_school_id_groups': sum(v>1 for v in collections.Counter(ids).values()), 'name_duplicate_groups': sum(v>1 for v in names.values())})
            out.append({**file, 'status': 'review_only', 'sheets': result})
    return {'baseline_sha256': hashlib.sha256(base_raw).hexdigest(), 'archive_sha256': hashlib.sha256(archive_raw).hexdigest(), 'files': out, 'identity_authorized': False, 'production_writes': False}


def bounded(path):
    p = pathlib.Path(path)
    if p.stat().st_size > 25_000_000: raise ValueError('Input exceeds limit')
    return p.read_bytes()


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('baseline')
    p.add_argument('archive')
    a = p.parse_args()
    print(json.dumps(compare(bounded(a.baseline), bounded(a.archive)), indent=2))
