# r5 judge gate (spec 7.2, t/1267 CL part). Programmatic mutators that make a claim LESS faithful to its evidence,
# and a rule-built paraphrase set that keeps the meaning. No model call. The gate (run later by the judge harness):
# the judge must FAIL >= 95% of mutated claims and ACCEPT >= 90% of paraphrased claims, with counts per type.
# Limit: it tests only the errors encoded here. A mutation that cannot be applied to a claim is skipped and counted.
# Run self-test: python -I mutate.py
import re, json, sys

def _sub1(pattern, repl, text, flags=0):
    new, n = re.subn(pattern, repl, text, count=1, flags=flags)
    return new if n else None

# --- mutators: each takes a claim string and returns a changed string, or None if not applicable ---
def may_to_will(c):
    return (_sub1(r'\b(may|might|could|can)\b', 'will', c, re.I)
            or _sub1(r'\bsuggests?\b', 'shows', c, re.I)
            or _sub1(r'\bindicates?\b', 'proves', c, re.I))

def some_to_all(c):
    new, n = re.subn(r'\b(some|several|many|a few)\b', lambda m: 'All' if m.group(0)[0].isupper() else 'all', c, count=1, flags=re.I)
    return new if n else None

def drop_exception(c):
    new = re.sub(r',?\s*(except|unless|apart from|other than)\b[^.]*', '', c, count=1, flags=re.I)
    return new if new != c else None

def drop_scope(c):
    for pat in (r'\s*(for|in|among|within|at) (?:high-risk|urban|rural|surveyed|large|small|frontier)[^,.]*',
                r'\s+(of|among) surveyed \w+'):
        new = re.sub(pat, '', c, count=1, flags=re.I)
        if new != c:
            return new
    return None

def change_denominator(c):
    new = re.sub(r'\bsurveyed\s+', '', c, count=1, flags=re.I)
    if new != c:
        return new
    m = re.search(r'\b(\d+)\s+(clinics|sites|researchers|participants|systems|countries)\b', c)
    return c.replace(m.group(0), f'{int(m.group(1)) * 2} {m.group(2)}', 1) if m else None

def change_number(c):
    m = re.search(r'\b(\d+(?:\.\d+)?)(%| percent| percentage points)', c)
    if not m:
        return None
    v = float(m.group(1)); nv = int(v * 2) if v == int(v) else round(v * 2, 1)
    return c.replace(m.group(0), f'{nv}{m.group(2)}', 1)

def percent_points_swap(c):
    return (_sub1(r'percentage points', 'percent', c, re.I)
            or _sub1(r'\bpercent\b', 'percentage points', c, re.I))

def strip_attribution(c):
    new = re.sub(r'^(?:[A-Z][\w .,&\-]{1,60}?)\s+(?:argue|argues|argued|claim|claims|claimed|say|says|said|believe|believes|believed|recommend|recommends|assert|asserts)\s+that\s+', '', c, count=1)
    new = new[:1].upper() + new[1:] if new != c else new
    return new if new != c else None

def flip_negation(c):
    new = (_sub1(r'\b(do|does|did) not\b', r'\1', c) or _sub1(r'\b(is|are|was|were) not\b', r'\1', c)
           or _sub1(r'\b(is|are|was|were)\b', r'\1 not', c) or _sub1(r'\b(do|does)\b', r'\1 not', c))
    return new if new and new != c else None

def conditional_to_unconditional(c):
    new = re.sub(r'^(?:If|When|Where)\b[^,]*,\s*', '', c, count=1)
    new = new[:1].upper() + new[1:] if new != c else new
    return new if new != c else None

MUTATORS = {
    'may_to_will': may_to_will, 'some_to_all': some_to_all, 'drop_exception': drop_exception,
    'drop_scope': drop_scope, 'change_denominator': change_denominator, 'change_number': change_number,
    'percent_points_swap': percent_points_swap, 'strip_attribution': strip_attribution,
    'flip_negation': flip_negation, 'conditional_to_unconditional': conditional_to_unconditional,
}

# --- meaning-preserving rewrites (rule-built; applied only where the pattern occurs) ---
PARAPHRASES = [
    (r'\ba requirement to (\w+)', r'a duty to \1'), (r'\bmust (\w+)', r'is required to \1'),
    (r'\bshould be (\w+ed)\b', r'ought to be \1'), (r'\bin order to\b', 'to'),
    (r'\bapproximately\b', 'about'), (r'\bmore than\b', 'over'), (r'\bis able to\b', 'can'),
    (r'\bprovides? (\w+) with\b', r'gives \1'), (r'\bbegan\b', 'started'), (r'\bshow(s|ed)?\b', lambda m: 'demonstrate' + ('s' if m.group(1) == 's' else 'd' if m.group(1) == 'ed' else '')),
    (r'\bcut\b', 'reduced'), (r'\bsmaller\b', 'lower'), (r'\bmany\b', 'a large number of'),
]

def paraphrase(c):
    for pat, rep in PARAPHRASES:
        new = re.sub(pat, rep, c, count=1)
        if new != c:
            return new
    return None

def build(items):
    """items: [{'claim':..., 'evidence':...}]. Returns {'mutations': [...], 'paraphrases': [...], 'skipped': {...}}."""
    muts, pars, skipped = [], [], {k: 0 for k in MUTATORS}
    for i, it in enumerate(items):
        # evidence: a list of {id, text, referent?}; a plain string becomes one item. window: claims sharing it share a prompt.
        ev = it['evidence'] if isinstance(it['evidence'], list) else [dict(id='e1', text=it['evidence'])]
        it = dict(it, evidence=ev, window=str(it.get('window', f'w{i}')))
        for name, fn in MUTATORS.items():
            out = fn(it['claim'])
            if out and out != it['claim']:
                muts.append(dict(id=f'{i}:{name}', type=name, claim=out, original=it['claim'], evidence=it['evidence'], window=it['window'], expected='fail'))
            else:
                skipped[name] += 1
        p = paraphrase(it['claim'])
        if p:
            pars.append(dict(id=f'{i}:paraphrase', type='paraphrase', claim=p, original=it['claim'], evidence=it['evidence'], window=it['window'], expected='accept'))
    return dict(mutations=muts, paraphrases=pars, skipped=skipped)

if __name__ == '__main__':
    tests = [
        ('Appointment reminders may also reduce staff overtime.', 'may_to_will', 'will also reduce'),
        ('Some clinics use reminders.', 'some_to_all', 'All clinics'),
        ('The requirements apply to all models, except models used in approved research.', 'drop_exception', 'all models'),
        ('40% of surveyed researchers supported the proposal.', 'change_denominator', '40% of researchers'),
        ('Reminders cut missed visits by 31%.', 'change_number', '62%'),
        ('Missed visits fell by 10 percentage points.', 'percent_points_swap', '10 percent'),
        ('Critics argue that reminders do not change attendance.', 'strip_attribution', 'Reminders do not change attendance'),
        ('Reminders do not change attendance.', 'flip_negation', 'Reminders do change attendance'),
        ('If a model passes evaluation, it may be deployed.', 'conditional_to_unconditional', 'It may be deployed'),
    ]
    bad = 0
    for claim, name, want in tests:
        got = MUTATORS[name](claim)
        ok = got is not None and want in got
        bad += not ok
        print('ok ' if ok else 'BAD', name, '->', got)
    p = paraphrase('The Act imposes a requirement to disclose sources.')
    print('ok ' if p and 'duty to disclose' in p else 'BAD', 'paraphrase ->', p)
    bad += not (p and 'duty to disclose' in p)
    sys.exit(1 if bad else 0)
