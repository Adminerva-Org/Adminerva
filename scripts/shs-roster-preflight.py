#!/usr/bin/env python3
"""Read-only preflight for the recovered two-column SHS class-list layout.
No student names, identifiers, credentials, or database mutations in output.
"""
import argparse
import collections
import hashlib
import json
import pathlib
import posixpath
import re
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
REL = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'


def preflight(path):
    path = pathlib.Path(path)
    if path.stat().st_size > 25_000_000:
        raise ValueError('Workbook exceeds preflight size limit')
    raw = path.read_bytes()
    names = collections.Counter()
    sections = []
    with zipfile.ZipFile(path) as book:
        if sum(i.file_size for i in book.infolist()) > 150_000_000:
            raise ValueError('Expanded workbook exceeds preflight size limit')
        def xml(name):
            return ET.fromstring(book.read(name))
        shared = []
        if 'xl/sharedStrings.xml' in book.namelist():
            shared = [''.join(t.text or '' for t in si.iter(NS+'t')) for si in xml('xl/sharedStrings.xml')]
        targets = {r.get('Id'): r.get('Target') for r in xml('xl/_rels/workbook.xml.rels') if r.get('TargetMode') != 'External'}
        for sheet in xml('xl/workbook.xml').iter(NS+'sheet'):
            target = targets[sheet.get(REL+'id')]
            part = target.lstrip('/') if target.startswith('/') else posixpath.normpath(posixpath.join('xl', target))
            if not part.startswith('xl/worksheets/'):
                raise ValueError('Unsupported sheet relationship')
            cells = {}
            for c in xml(part).iter(NS+'c'):
                v = c.find(NS+'v')
                val = v.text if v is not None else ''
                if c.get('t') == 's' and val:
                    val = shared[int(val)]
                elif c.get('t') == 'inlineStr':
                    val = ''.join(t.text or '' for t in c.iter(NS+'t'))
                cells[c.get('r')] = (val or '', c.get('t'), c.find(NS+'f') is not None)
            def value(ref):
                return cells.get(ref, ('', None, False))[0].strip()
            if (value('A2').upper(), value('C2').upper()) != ('MALE', 'FEMALE'):
                sections.append({'section': sheet.get('name').strip(), 'status': 'unsupported_layout'})
                continue
            count = 0
            invalid = 0
            for col, index in [('B', 'A'), ('D', 'C')]:
                for ref, (val, kind, formula) in cells.items():
                    m = re.fullmatch(col+r'([0-9]+)', ref or '')
                    if not m or int(m[1]) < 3 or not val.strip():
                        continue
                    idx = cells.get(index+m[1], ('', None, False))
                    if formula or idx[2] or not re.fullmatch(r'[1-9][0-9]*(?:\.0+)?', idx[0]) or kind not in ('s', 'inlineStr'):
                        invalid += 1
                        continue
                    names[' '.join(unicodedata.normalize('NFKC', val).casefold().split())] += 1
                    count += 1
            totals = [value('G'+ref[1:]) for ref in cells if re.fullmatch(r'F[0-9]+', ref or '') and value(ref).upper() == 'TOTAL']
            total = int(float(totals[0])) if len(totals) == 1 and re.fullmatch(r'[0-9]+(?:\.0+)?', totals[0]) else None
            sections.append({'section': sheet.get('name').strip(), 'status': 'review_only', 'candidate_rows': count, 'unclassified_cells': invalid, 'recorded_total': total, 'count_mismatch': total is not None and total != count})
    return {'sha256': hashlib.sha256(raw).hexdigest(), 'sections': sections, 'candidate_rows': sum(s.get('candidate_rows', 0) for s in sections), 'repeated_name_groups': sum(n > 1 for n in names.values()), 'identity_authorized': False, 'production_writes': False}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workbook', nargs='+')
    args = parser.parse_args()
    print(json.dumps([preflight(p) for p in args.workbook], indent=2, ensure_ascii=False))
