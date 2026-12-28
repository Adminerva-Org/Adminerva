#!/usr/bin/env python3
"""Read-only review of SHS class and teacher program grids. Output aggregates only."""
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
DAYS = ('monday', 'tuesday', 'wednesday', 'thursday', 'friday')
TIME = re.compile(r'\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}')
PERSON = re.compile(r'^(mr|mrs|ms|miss|dr|rev)\.?\s+', re.I)


def norm(s):
    return ' '.join(unicodedata.normalize('NFKC', s).casefold().split())


def col(s):
    n = 0
    for a in s: n = n*26 + ord(a)-64
    return n


def section(s):
    # Strip grade/track prefix, not the saint name; never infer aliases.
    m = re.fullmatch(r'(?:grade\s+)?(11|12)\s*(?:[^-]*?)\s*-\s*(.+)', norm(s))
    return (m[1], m[2]) if m else None


def grids(raw):
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        if sum(i.file_size for i in z.infolist()) > 150_000_000: raise ValueError('Expanded workbook exceeds limit')
        def xml(p): return ET.fromstring(z.read(p))
        ss = [''.join(t.text or '' for t in s.iter(N+'t')) for s in xml('xl/sharedStrings.xml')] if 'xl/sharedStrings.xml' in z.namelist() else []
        rel = {r.get('Id'):r.get('Target') for r in xml('xl/_rels/workbook.xml.rels') if r.get('TargetMode') != 'External'}
        for sh in xml('xl/workbook.xml').iter(N+'sheet'):
            t=rel[sh.get(R+'id')]; p=t.lstrip('/') if t.startswith('/') else posixpath.normpath(posixpath.join('xl',t))
            if not p.startswith('xl/worksheets/'): raise ValueError('Unsupported sheet relationship')
            cells={}; root=xml(p)
            for c in root.iter(N+'c'):
                m=re.fullmatch(r'([A-Z]+)([1-9]\d*)',c.get('r',''))
                if not m or c.find(N+'f') is not None or c.get('t')=='e': continue
                v=c.find(N+'v'); v=(v.text or '') if v is not None else ''
                if c.get('t')=='s' and v: v=ss[int(v)]
                elif c.get('t')=='inlineStr': v=''.join(t.text or '' for t in c.iter(N+'t'))
                if v.strip(): cells[(int(m[2]),col(m[1]))]=v.strip()
            yield cells, sum(1 for _ in root.iter(N+'mergeCell'))


def inspect_grid(c):
    get=lambda row,k:c.get((row,k),'')
    blocks=[]; pairs=[]
    for (r,k),v in sorted(c.items()):
        if r!=7 or norm(v) not in ('class program',"teacher's program"): continue
        kind='class' if norm(v)=='class program' else 'teacher'; h=12 if kind=='class' else 11
        valid=tuple(norm(get(h,k+d)) for d in range(1,6))==DAYS and norm(get(h,k))=='time'
        label=get(9,k); year=get(8,k)
        b={'kind':kind,'header_valid':valid,'label_present':bool(label),'term_matches':norm(year)=='2nd semester - sy 2026 - 2027','paired_cells':0,'unpaired_occupied_cells':0}
        blocks.append(b)
        if not valid: continue
        # Only literal time rows with a separate counterpart row. No merged-cell fill or guessed AM/PM.
        for row in range(h+1,42):
            time=get(row,k)
            if not TIME.fullmatch(time): continue
            for day in range(1,6):
                subj=get(row,k+day); counterpart=get(row+1,k+day)
                if not subj: continue
                if TIME.fullmatch(subj) or get(row+1,k) or not counterpart or (kind=='class' and not PERSON.match(counterpart)) or (kind=='teacher' and not section(counterpart)):
                    b['unpaired_occupied_cells']+=1;continue
                sec=section(label if kind=='class' else counterpart); teacher=norm(counterpart if kind=='class' else label)
                if not sec or not teacher: b['unpaired_occupied_cells']+=1;continue
                pairs.append((kind,sec,teacher,norm(subj),day,re.sub(r'\s+','',time)))
                b['paired_cells']+=1
    return blocks,pairs


def compare(raw):
    result=[]; all_pairs=[]
    for i,(cells,merges) in enumerate(grids(raw),1):
        blocks,pairs=inspect_grid(cells); all_pairs.extend(pairs)
        result.append({'sheet_index':i,'merged_ranges':merges,'class_blocks':sum(b['kind']=='class' for b in blocks),'teacher_blocks':sum(b['kind']=='teacher' for b in blocks),'invalid_headers':sum(not b['header_valid'] for b in blocks),'unverified_term_blocks':sum(not b['term_matches'] for b in blocks),'paired_cells':sum(b['paired_cells'] for b in blocks),'unpaired_occupied_cells':sum(b['unpaired_occupied_cells'] for b in blocks),'status':'review_only' if blocks else 'special_grid_manual_review'})
    a=collections.Counter(p[1:] for p in all_pairs if p[0]=='class'); b=collections.Counter(p[1:] for p in all_pairs if p[0]=='teacher')
    return {'sha256':hashlib.sha256(raw).hexdigest(),'sheets':result,'class_pair_candidates':sum(a.values()),'teacher_pair_candidates':sum(b.values()),'exact_pair_overlap':sum((a&b).values()),'class_only_candidates':sum((a-b).values()),'teacher_only_candidates':sum((b-a).values()),'duplicate_class_pair_groups':sum(v>1 for v in a.values()),'duplicate_teacher_pair_groups':sum(v>1 for v in b.values()),'time_basis':'literal source labels; AM/PM and exceptions require review','production_writes':False}


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__);p.add_argument('workbook');a=p.parse_args(); f=pathlib.Path(a.workbook)
    if f.stat().st_size>25_000_000: raise ValueError('Workbook exceeds limit')
    print(json.dumps(compare(f.read_bytes()),indent=2))
