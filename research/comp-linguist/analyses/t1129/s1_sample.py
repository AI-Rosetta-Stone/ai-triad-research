# t/1129: sentence-1 support check. Tier-1 flag A = a number in sentence 1 (>= 2 digits, or with a decimal point or %, not a year 1900-2100)
# that does not appear as a number anywhere in the quote. Seeds: 11290 draw, 11291 order.
import json,glob,re,random,sys,os,collections
D='C:/Users/jsnov/repos/ai-triad-data'
MODE=sys.argv[1]; OUT=sys.argv[2]
NUM=re.compile(r'(?<![\w.])\d[\d,]*(?:\.\d+)?%?|(?<![\w.])\.\d+%?')
def norm(x): return x.replace(',','').rstrip('%')
def numset(t): return {norm(n) for n in NUM.findall(t)}
def s1_numbers(t):
    out=set()
    for n in NUM.findall(t):
        k=norm(n)
        if re.fullmatch(r'(19|20)\d\d',k): continue
        if len(re.sub(r'\D','',k))<2 and '.' not in k and not n.endswith('%'): continue
        out.add(k)
    return out
ABBR=re.compile(r'(?:\bU\.S|\bU\.K|\bU\.N|\be\.g|\bi\.e|\betc|\bvs|\bDr|\bMr|\bMrs|\bMs|\bInc|\bCorp|\bCo|\bLtd|\bFig|\bal|\bNo|\bSt|\bSec|\bArt|\bCh|\bp|\bpp|\bProf|\bSen|\bRep|\bGov|\bJr|\bSr|\bU\.S\.C|\b[A-Z])$')
def first_sentence(t):
    t=t.strip()
    for m in re.finditer(r'[.!?]["”’)\]]*\s+(?=[A-Z“"\(])',t):
        before=t[:m.start()+1]
        if t[m.start()]=='.' and ABBR.search(before[:-1]): continue
        return t[:m.start()+1].strip()
    return t
excl_docs={os.path.basename(f)[:-5] for f in glob.glob('C:/tmp/t1109r/data/summaries/*.json')}
used=set()
for f,keyname in (('key.json',None),('key2.json',None),('key3.json',None)):
    p='C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/t1101/'+f
    d=json.load(open(p,encoding='utf-8')); rows=d['rows'] if isinstance(d,dict) else d
    for r in rows: used.add((r['doc'],r['camp'],r['kp']))
pop=[]
for f in sorted(glob.glob(D+'/summaries/*.json')):
    d=json.load(open(f,encoding='utf-8')); doc=d['doc_id']
    if doc in excl_docs: continue
    for pov,v in d.get('pov_summaries',{}).items():
        for i,kp in enumerate(v.get('key_points',[])):
            vb=kp.get('verbatim');pt=kp.get('point')
            if not vb or not pt: continue
            if (doc,pov,i) in used: continue
            spans=vb if isinstance(vb,list) else [vb]
            q=' '.join(spans)
            s1=first_sentence(pt)
            miss=sorted(s1_numbers(s1)-numset(q))
            pop.append(dict(doc=doc,camp=pov,kp=i,s1=s1,spans=spans,flagA=bool(miss),missing=miss))
A=[r for r in pop if r['flagA']];B=[r for r in pop if not r['flagA']]
print('population',len(pop),'flagged A',len(A),'not flagged',len(B))
if MODE=='counts': sys.exit()
rnd=random.Random(11290)
def draw(pool,n):
    pool=sorted(pool,key=lambda r:(r['doc'],r['camp'],r['kp'])); rnd.shuffle(pool)
    out=[];per=collections.Counter()
    for r in pool:
        if per[r['doc']]>=2: continue
        out.append(r);per[r['doc']]+=1
        if len(out)==n: break
    return out
sa=draw(A,30);sb=draw(B,30)
for r in sa: r['stratum']='A';r['p_incl']=30/len(A)
for r in sb: r['stratum']='B';r['p_incl']=30/len(B)
rows=sa+sb;random.Random(11291).shuffle(rows)
for i,r in enumerate(rows): r['id']=f's{i+1:02d}'
rows.sort(key=lambda r:r['id'])
json.dump(dict(seeds=dict(draw=11290,order=11291),N_A=len(A),N_B=len(B),rows=rows),open(OUT+'/key.json','w',encoding='utf-8'),indent=1,ensure_ascii=False)
L=['# t/1129 labelling sheet: 60 items\n','For each item decide whether SENTENCE 1 is supported by the QUOTE, using LABEL-GUIDE.md. Use only what is on this sheet; do not look anything up.\n']
for r in rows:
    L+=[f'## {r["id"]}','',f'- SENTENCE 1: {r["s1"]}']
    if len(r['spans'])==1: L+=[f'- QUOTE: {r["spans"][0]}']
    else:
        L+=['- QUOTE (separate spans, in order):']+[f'  - span {k}: {s}' for k,s in enumerate(r['spans'],1)]
    L+=['- LABEL: ','- NOTE (optional, one line; write `unsure` or `seen` if it applies): ','']
open(OUT+'/sheet-60.md','w',encoding='utf-8').write('\n'.join(L))
print('sampled',len(sa),len(sb))
