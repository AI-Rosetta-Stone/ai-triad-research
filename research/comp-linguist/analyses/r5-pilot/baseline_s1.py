# Baseline first-sentence sensitivity check (t/1269, TL go p/140#333). A SENSITIVITY check on the baseline, not an input to decision rule 1 or t/1270.
# Why: the stored key point is a statement of what the document says plus a camp-alignment sentence; the first judge pass (whole point)
# measured the appended camp sentence (t/1269#20). Here the claim is the point's FIRST SENTENCE only, by the fixed t/1129 function.
#
#   python -X utf8 -I baseline_s1.py <pilot-dir> make                       -> <pilot-dir>/arms/baseline/s1/items.json (no call)
#   python -X utf8 -I baseline_s1.py <pilot-dir> run --repo-root <repo> --model <id> --max-usd <n> [--confirm-spend]
#       -> the reviewed claimJudgeCli, out-dir <pilot-dir>/arms/baseline/s1/<model>/ ; dry run unless --confirm-spend
# first_sentence and ABBR are copied VERBATIM from analyses/t1129/s1_sample.py lines 17-24 (that file runs a sampling job on import, so it cannot be imported).
import argparse, json, os, re, subprocess, sys

ABBR=re.compile(r'(?:\bU\.S|\bU\.K|\bU\.N|\be\.g|\bi\.e|\betc|\bvs|\bDr|\bMr|\bMrs|\bMs|\bInc|\bCorp|\bCo|\bLtd|\bFig|\bal|\bNo|\bSt|\bSec|\bArt|\bCh|\bp|\bpp|\bProf|\bSen|\bRep|\bGov|\bJr|\bSr|\bU\.S\.C|\b[A-Z])$')
def first_sentence(t):
    t=t.strip()
    for m in re.finditer(r'[.!?]["”’)\]]*\s+(?=[A-Z“"\(])',t):
        before=t[:m.start()+1]
        if t[m.start()]=='.' and ABBR.search(before[:-1]): continue
        return t[:m.start()+1].strip()
    return t

def rj(p):
    with open(p, encoding='utf-8') as f: return json.load(f)

def make(pilot):
    src = rj(os.path.join(pilot, 'arms', 'baseline', 'judge-items.json'))
    out = []
    for m in src['mutations']:
        m = dict(m); m['claim'] = first_sentence(m['claim']); out.append(m)
    d = os.path.join(pilot, 'arms', 'baseline', 's1'); os.makedirs(d, exist_ok=True)
    p = os.path.join(d, 'items.json')
    with open(p, 'w', encoding='utf-8', newline='\n') as f: json.dump({'mutations': out, 'paraphrases': []}, f, ensure_ascii=False, indent=1)
    print(f'{len(out)} items; claim characters: median {sorted(len(m["claim"]) for m in out)[len(out)//2]}; wrote {p}')
    return p

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('pilot'); ap.add_argument('mode', choices=['make', 'run'])
    ap.add_argument('--repo-root'); ap.add_argument('--model'); ap.add_argument('--max-usd', type=float); ap.add_argument('--confirm-spend', action='store_true')
    a = ap.parse_args(); pilot = os.path.abspath(a.pilot); p = make(pilot)
    if a.mode == 'make': return 0
    if not (a.repo_root and a.model and a.max_usd and a.max_usd > 0): raise SystemExit('run needs --repo-root, --model and a positive --max-usd')
    out = os.path.join(pilot, 'arms', 'baseline', 's1', a.model)
    cmd = ['npx', 'tsx', 'lib/extraction/claimJudgeCli.ts', '--items', p, '--out-dir', out, '--cache', os.path.join(out, 'cache.json'),
           '--max-usd', repr(a.max_usd), '--model', a.model] + (['--confirm-spend'] if a.confirm_spend else [])
    os.makedirs(out, exist_ok=True); print('CLI:', ' '.join(cmd))
    r = subprocess.run(cmd, cwd=a.repo_root, capture_output=True, text=True, shell=(os.name == 'nt')); print(r.stdout.strip())
    if r.stderr.strip(): print(r.stderr.strip(), file=sys.stderr)
    return r.returncode

if __name__ == '__main__':
    sys.exit(main())
