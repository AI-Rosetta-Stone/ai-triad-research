# t/1129 (c2): 60 c2 points (seed 11297, per-doc cap 8) + 20 anchors = already-labelled current-arm items from the (b) sheet (seed 11298 choice and shuffle).
import json,glob,os,random,collections,importlib.util as u
here=os.path.dirname(os.path.abspath(__file__))
s=u.spec_from_file_location('ov',os.path.join(here,'..','b-run','overlap.py'));ov=u.module_from_spec(s);s.loader.exec_module(ov)
D='C:/tmp/t1129c-run/data/summaries'
pool=[]
for f in sorted(glob.glob(D+'/*.json')):
    j=json.load(open(f,encoding='utf-8'));doc=os.path.basename(f)[:-5]
    for camp,v in j['pov_summaries'].items():
        for i,kp in enumerate(v.get('key_points',[])):
            vb=kp.get('verbatim');sp=[x for x in (vb if isinstance(vb,list) else [vb]) if isinstance(x,str) and x]
            if sp and kp.get('point'): pool.append(dict(doc=doc,camp=camp,kp=i,spans=sp,s1=ov.first_sentence(kp['point']),arm='c2'))
r=random.Random(11297);pool.sort(key=lambda x:(x['doc'],x['camp'],x['kp']));r.shuffle(pool);per=collections.Counter();rows=[]
for x in pool:
    if per[x['doc']]>=8: continue
    per[x['doc']]+=1;rows.append(x)
    if len(rows)==60: break
bkey=json.load(open(os.path.join(here,'..','b-run','key-b.json'),encoding='utf-8'))['rows']
cur=sorted([x for x in bkey if x['arm']=='cur'],key=lambda x:x['id']);r2=random.Random(11298);r2.shuffle(cur)
for x in cur[:20]: rows.append(dict(doc=x['doc'],camp=x['camp'],kp=x['kp'],spans=x['spans'],s1=x['s1'],arm='anchor',b_id=x['id']))
random.Random(11298).shuffle(rows)
for i,x in enumerate(rows): x['id']=f'c{i+1:03d}'
rows.sort(key=lambda x:x['id'])
json.dump(dict(seeds=dict(draw=11297,anchors_and_order=11298),rows=rows),open(os.path.join(here,'key-c2.json'),'w',encoding='utf-8'),indent=1,ensure_ascii=False)
L=['# t/1129 (c2) labelling sheet: 80 items\n','For each item decide how well SENTENCE 1 is supported by the QUOTE, using LABEL-GUIDE.md (supported / detail-only / material). Use only what is on this sheet.\n']
for x in rows:
    L+=[f'## {x["id"]}','',f'- SENTENCE 1: {x["s1"]}']
    L+=[f'- QUOTE: {x["spans"][0]}'] if len(x['spans'])==1 else ['- QUOTE (separate spans, in order):']+[f'  - span {k}: {y}' for k,y in enumerate(x['spans'],1)]
    L+=['- LABEL: ','- NOTE (optional, one line; write `unsure`, `mixed`, `seen` or `non-claim` if it applies): ','']
open(os.path.join(here,'sheet-c2-80.md'),'w',encoding='utf-8').write('\n'.join(L))
print(collections.Counter(x['arm'] for x in rows),dict(per))
