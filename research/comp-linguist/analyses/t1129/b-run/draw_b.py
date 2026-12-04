# t/1129 (b): draw 60+60, seeds 11295 (draw) 11296 (shuffle), per-doc cap 8 in both arms (not in the frozen pre-reg; set before looking at any label).
import json,glob,os,random,collections,sys,importlib.util as u
here=os.path.dirname(os.path.abspath(__file__))
s=u.spec_from_file_location('ov',os.path.join(here,'overlap.py'));ov=u.module_from_spec(s);s.loader.exec_module(ov)
ARMS={'restate':'C:/tmp/t1129b-run/data/summaries','cur':'C:/tmp/t1129b-run/cur-same11'}
def load(d):
    out=[]
    for f in sorted(glob.glob(d+'/*.json')):
        j=json.load(open(f,encoding='utf-8'));doc=os.path.basename(f)[:-5]
        for camp,v in j['pov_summaries'].items():
            for i,kp in enumerate(v.get('key_points',[])):
                vb=kp.get('verbatim');sp=[x for x in (vb if isinstance(vb,list) else [vb]) if isinstance(x,str) and x]
                if sp and kp.get('point'): out.append(dict(doc=doc,camp=camp,kp=i,spans=sp,s1=ov.first_sentence(kp['point'])))
    return out
rnd=random.Random(11295);rows=[]
for a,d in ARMS.items():
    pool=sorted(load(d),key=lambda r:(r['doc'],r['camp'],r['kp']));rnd.shuffle(pool);per=collections.Counter();n=0
    for r in pool:
        if per[r['doc']]>=8: continue
        per[r['doc']]+=1;r['arm']=a;rows.append(r);n+=1
        if n==60: break
    print(a,'pool',len(pool),'drawn',n,dict(per))
random.Random(11296).shuffle(rows)
for i,r in enumerate(rows): r['id']=f'b{i+1:03d}'
rows.sort(key=lambda r:r['id'])
json.dump(dict(seeds=dict(draw=11295,order=11296),rows=rows),open(os.path.join(here,'key-b.json'),'w',encoding='utf-8'),indent=1,ensure_ascii=False)
L=['# t/1129 (b) labelling sheet: 120 items\n','For each item decide how well SENTENCE 1 is supported by the QUOTE, using LABEL-GUIDE.md (supported / detail-only / material). Use only what is on this sheet.\n']
for r in rows:
    L+=[f'## {r["id"]}','',f'- SENTENCE 1: {r["s1"]}']
    L+=[f'- QUOTE: {r["spans"][0]}'] if len(r['spans'])==1 else ['- QUOTE (separate spans, in order):']+[f'  - span {k}: {x}' for k,x in enumerate(r['spans'],1)]
    L+=['- LABEL: ','- NOTE (optional, one line; write `unsure`, `mixed`, `seen` or `non-claim` if it applies): ','']
open(os.path.join(here,'sheet-b-120.md'),'w',encoding='utf-8').write('\n'.join(L))
