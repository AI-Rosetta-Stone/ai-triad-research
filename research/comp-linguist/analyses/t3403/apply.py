"""t/3403: apply the corrections frozen in data-mutations/t3403/edits.json (D-286).

Usage: python -I apply.py <data-repo-root> [--apply]     (dry run without --apply)
"""
import copy
import json
import os
import sys

root = sys.argv[1]
edits = json.load(open(os.path.join(root, 'data-mutations/t3403/edits.json'), encoding='utf-8'))['edits']


def dump(doc):
    return (json.dumps(doc, indent=2, ensure_ascii=False) + '\n').encode('utf-8')


def parent(doc, path):
    for key in path[:-1]:
        doc = doc[key]
    return doc


out = {}
for name in sorted({e['file'] for e in edits}):
    raw = open(os.path.join(root, name), 'rb').read()
    # The data repo stores LF; a checkout may hold CRLF.
    lf = raw.replace(b'\r\n', b'\n')
    doc = json.loads(lf)
    assert dump(doc) == lf, f'{name}: serializer does not round-trip the input'
    new = copy.deepcopy(doc)
    for e in (e for e in edits if e['file'] == name):
        box, key = parent(new, e['path']), e['path'][-1]
        if e['op'] == 'replace':
            assert box[key].count(e['old']) == 1 and e['new'] not in box[key], (name, e['path'])
            box[key] = box[key].replace(e['old'], e['new'])
        else:
            assert box[key]['claim'] == e['old_claim'], (name, e['path'])
            del box[key]
    out[name] = dump(new)
    print(name, 'edits:', sum(e['file'] == name for e in edits))

if '--apply' in sys.argv:
    for name, data in out.items():
        open(os.path.join(root, name), 'wb').write(data)
    print('APPLIED')
else:
    print('dry run; nothing written')
