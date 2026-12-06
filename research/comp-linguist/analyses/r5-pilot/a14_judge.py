# A14 cross-family re-judge helper (t/1269 stage 2, TL conditions p/140#329 and t/1269#17). It does NOT call a model itself:
# every paid call goes through the reviewed CLI (lib/extraction/claimJudgeCli.ts) with its --max-usd cap.
#
#   python -X utf8 -I a14_judge.py <pilot-dir> --repo-root <repo> --max-usd 0.40 --check-call          dry: show what the one-call check would send
#   python -X utf8 -I a14_judge.py <pilot-dir> --repo-root <repo> --max-usd 0.02 --check-call --confirm-spend   ONE claim, cap 0.02
#   python -X utf8 -I a14_judge.py <pilot-dir> --repo-root <repo> --max-usd 0.38 --arm A [--arm B ...]         dry: items per arm
#   python -X utf8 -I a14_judge.py <pilot-dir> --repo-root <repo> --max-usd 0.38 --arm A --arm B --arm baseline --confirm-spend
#
# Reads  <pilot-dir>/a14-sample.json (the drawn sample, sha posted on t/1269 before the run) and
#        <pilot-dir>/arms/<arm>/judge-items.json (the items the Gemini judge was given: claimJudgeCli's items.json).
# Writes <pilot-dir>/arms/<arm>/cross/items.json (only the sampled ids), and the CLI writes arms/<arm>/cross/verdicts.json and
#        verdicts-detail.json (the FIRST verdicts, A15). One cache file for the whole run: <pilot-dir>/cross-cache.json.
# The Claude judge is configured once: model claude-sonnet-5-5, the CLI's own call parameters (nothing set here); no per-arm change.
# Cap: --max-usd is the REMAINING cap for this invocation (the caller subtracts what earlier invocations spent). The helper refuses to
# run without it and refuses a model other than the A14 judge.
import argparse, json, os, subprocess, sys

MODEL = 'claude-sonnet-5-5'
ARMS = ('baseline', 'A', 'B')   # C is the same family as the Claude judge and is not re-judged (A14)

def rj(p):
    with open(p, encoding='utf-8') as f: return json.load(f)

def wj(p, o):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'w', encoding='utf-8', newline='\n') as f: json.dump(o, f, ensure_ascii=False, indent=1)

def sample_items(pilot, arm, sample):
    ids = set(sample['arms'][arm]['ids'])
    src = rj(os.path.join(pilot, 'arms', arm, 'judge-items.json'))
    items = [m for m in src['mutations'] if m['id'] in ids]
    missing = ids - {m['id'] for m in items}
    if missing:
        raise SystemExit(f'arm {arm}: {len(missing)} sampled ids are not in judge-items.json, e.g. {sorted(missing)[:3]}; the sample and the items must come from the same claims')
    return {'mutations': items, 'paraphrases': []}

def cli(repo, items, out_dir, cache, max_usd, confirm):
    cmd = ['npx', 'tsx', 'lib/extraction/claimJudgeCli.ts', '--items', items, '--out-dir', out_dir, '--cache', cache,
           '--max-usd', repr(max_usd), '--model', MODEL] + (['--confirm-spend'] if confirm else [])
    print('CLI:', ' '.join(cmd))
    r = subprocess.run(cmd, cwd=repo, capture_output=True, text=True, shell=(os.name == 'nt'))
    print(r.stdout.strip());
    if r.stderr.strip(): print(r.stderr.strip(), file=sys.stderr)
    return r.returncode

def main():
    ap = argparse.ArgumentParser(description='A14 Claude re-judge via claimJudgeCli')
    ap.add_argument('pilot'); ap.add_argument('--repo-root', required=True)
    ap.add_argument('--max-usd', type=float, required=True); ap.add_argument('--confirm-spend', action='store_true')
    ap.add_argument('--arm', action='append', default=[]); ap.add_argument('--check-call', action='store_true')
    a = ap.parse_args()
    if not a.max_usd > 0: raise SystemExit('--max-usd must be positive')
    pilot = os.path.abspath(a.pilot); sample = rj(os.path.join(pilot, 'a14-sample.json'))
    cache = os.path.join(pilot, 'cross-cache.json')
    if a.check_call:
        arm = 'A'; one = sample_items(pilot, arm, sample); one['mutations'] = one['mutations'][:1]
        d = os.path.join(pilot, 'cross-check'); p = os.path.join(d, 'items.json'); wj(p, one)
        return cli(a.repo_root, p, d, os.path.join(d, 'cache.json'), a.max_usd, a.confirm_spend)
    arms = a.arm or list(ARMS)
    bad = [x for x in arms if x not in ARMS]
    if bad: raise SystemExit(f'arms {bad} are not re-judged by the Claude judge (A14: baseline, A, B)')
    # The CLI's cap is per process, so a paid run takes ONE arm per invocation and the caller passes the remaining cap each time.
    if a.confirm_spend and len(arms) != 1:
        raise SystemExit('a paid run takes exactly one --arm per invocation (the CLI cap is per process; pass the remaining cap each time)')
    for arm in arms:
        items = sample_items(pilot, arm, sample)
        d = os.path.join(pilot, 'arms', arm, 'cross'); p = os.path.join(d, 'items.json'); wj(p, items)
        print(f'arm {arm}: {len(items["mutations"])} sampled items')
        rc = cli(a.repo_root, p, d, cache, a.max_usd, a.confirm_spend)
        if rc != 0:
            print(f'STOP: CLI exited {rc} for arm {arm}'); return rc
    return 0

if __name__ == '__main__':
    sys.exit(main())
