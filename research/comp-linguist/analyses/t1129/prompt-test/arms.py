# t/1129 prompt test: arms, free measures, draw. Seeds 11293 (draw), 11294 (order).
import json,glob,re,os,random,collections,sys
sys.path.insert(0,'..')
NEW='C:/tmp/t1129r/data/summaries';CUR='C:/tmp/t1109r/data/summaries'
docs=sorted(os.path.basename(f)[:-5] for f in glob.glob(NEW+'/*.json'))
docs=[d for d in docs if os.path.exists(f'{CUR}/{d}.json') and 'why-transparency' not in d and 'turbulent' not in d]
NUM=re.compile(r'(?<![\w.])\d[\d,]*(?:\.\d+)?%?|(?<![\w.])\.\d+%?')
norm=lambda x:x.replace(',','').rstrip('%')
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
    for m in re.finditer(r'[.!?]["\u201d\u2019)\]]*\s+(?=[A-Z\u201c"\(])',t):
        before=t[:m.start()+1]
        if t[m.start()]=='.' and ABBR.search(before[:-1]): continue
        return t[:m.start()+1].strip()
    return t
STRONG=re.compile(r'\b(requires?|mandates?|proves?|proving|demonstrates?|essential|inevitabl\w*|guarantee\w*|must|always|never)\b',re.I)
def load(base):
    out=[]
    for d in docs:
        j=json.load(open(f'{base}/{d}.json',encoding='utf-8'))
        for pov,v in j['pov_summaries'].items():
            for i,kp in enumerate(v.get('key_points',[])):
                vb=kp.get('verbatim');pt=kp.get('point') or ''
                spans=vb if isinstance(vb,list) else ([vb] if vb else [])
                out.append(dict(doc=d,camp=pov,kp=i,point=pt,spans=spans,s1=first_sentence(pt) if pt else ''))
    return out
arms={'new':load(NEW),'cur':load(CUR)}
def measures(rows):
    wq=[r for r in rows if r['spans']]
    m=dict(key_points=len(rows),with_quote=len(wq),arrays=sum(1 for r in wq if len(r['spans'])>1))
    flagA=sum(1 for r in wq if s1_numbers(r['s1'])-numset(' '.join(r['spans'])))
    m['flagA']=flagA;m['flagA_rate']=round(flagA/max(1,len(wq)),3)
    m['force_words_s1_not_in_quote']=sum(1 for r in wq if {x.lower() for x in STRONG.findall(r['s1'])}-{x.lower() for x in STRONG.findall(' '.join(r['spans']))})
    op=collections.Counter(' '.join(r['s1'].lower().split()[:3]) for r in wq)
    top,cnt=op.most_common(1)[0]
    m['distinct_openings']=len(op);m['top_opening']=top;m['top_opening_count']=cnt;m['top_opening_share']=round(cnt/len(wq),3)
    m['kps_sharing_opening_with_2_others']=sum(c for o,c in op.items() if c>=3)
    return m
if __name__=='__main__':
    print('docs',len(docs))
    for a in arms: print(a,json.dumps(measures(arms[a])))
