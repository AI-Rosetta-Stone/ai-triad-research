#!/usr/bin/env python3
"""t/1409 step 1 ($0, local): build the candidate pool of (claim, node) pairs for the stance gold set.
Seed 1409. Claims: arm A pilot claims (12 documents). Nodes: perspective nodes (acc/saf/skp) by MiniLM top-3, cosine >= 0.45.
Stratified by node camp x pilot stratum x cosine band; pool size 240. Leakage: a claim with cosine >= 0.98 to any golden
attribution claim (research/comp-linguist/_golden_test_set.json) is excluded (the golden set has debate claims, no document ids)."""
import json,sys,os,random,collections
os.environ['HF_HUB_OFFLINE']='1'
import numpy as np
from sentence_transformers import SentenceTransformer
SEED=1409; POOL=240; CUT=0.45
R='C:/Users/jsnov/repos/ai-triad-data/taxonomy/Origin/'
HERE=os.path.dirname(os.path.abspath(__file__))
COMP='C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/'
sample=json.load(open(COMP+'analyses/r5-pilot/sample.json',encoding='utf-8'))['sample']
stratum={s['doc']:s['stratum'] for s in sample}
claims=[json.loads(l) for l in open('C:/tmp/r5-pilot/arms/A/claims.jsonl',encoding='utf-8')]
claims=[c for c in claims if c['status']!='rejected']
emb=json.load(open(R+'embeddings.json',encoding='utf-8'))
ids=[k for k,v in emb['nodes'].items() if v.get('vector') and k.split('-')[0] in ('acc','saf','skp')]
M=np.array([emb['nodes'][k]['vector'] for k in ids],dtype='float32'); M/=np.linalg.norm(M,axis=1,keepdims=True)
nodes={}
for f in ('accelerationist','safetyist','skeptic'):
    for n in json.load(open(R+f+'.json',encoding='utf-8'))['nodes']:
        nodes[n['id']]={'label':n['label'],'description':n.get('description',''),'category':n.get('category')}
m=SentenceTransformer('all-MiniLM-L6-v2')
V=m.encode([c['proposition'] for c in claims],normalize_embeddings=True,batch_size=64)
gold=json.load(open(COMP+'_golden_test_set.json',encoding='utf-8'))
gi=gold if isinstance(gold,list) else next(v for v in gold.values() if isinstance(v,list))
G=m.encode([g['claim_text'] for g in gi],normalize_embeddings=True,batch_size=64)
leak=(V@G.T).max(axis=1)
S=V@M.T
pairs=[]
for i,c in enumerate(claims):
    if leak[i]>=0.98: continue
    top=np.argsort(-S[i])[:3]
    for r,j in enumerate(top,1):
        cos=float(S[i,j])
        if cos<CUT: continue
        band='0.45-0.55' if cos<0.55 else ('0.55-0.65' if cos<0.65 else '0.65+')
        pairs.append({'claim_id':c['id'],'doc':c['doc'],'stratum':stratum.get(c['doc'],'?'),'proposition':c['proposition'],'evidence':c['evidence'],
                      'node_id':ids[j],'rank':r,'cosine':round(cos,4),'band':band,'camp':ids[j].split('-')[0]})
print('claims',len(claims),'excluded for leakage',int((leak>=0.98).sum()),'candidate pairs',len(pairs))
cells=collections.defaultdict(list)
for p in pairs: cells[(p['camp'],p['stratum'],p['band'])].append(p)
rng=random.Random(SEED)
for k in cells: rng.shuffle(cells[k])
keys=sorted(cells)
pool=[];i=0
while len(pool)<POOL and any(cells[k] for k in keys):   # round-robin over cells: equal share per cell where possible
    for k in keys:
        if cells[k] and len(pool)<POOL: pool.append(cells[k].pop())
rng.shuffle(pool)
for n,p in enumerate(pool,1):
    p['pair_id']='sg-%03d'%n; p['node_label']=nodes[p['node_id']]['label']; p['node_description']=nodes[p['node_id']]['description']
json.dump({'seed':SEED,'cut':CUT,'pool_size':len(pool),'cells':len(keys),'pairs':pool},open(HERE+'/pool.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
print('pool',len(pool),'cells',len(keys))
print('by camp',collections.Counter(p['camp'] for p in pool)); print('by band',collections.Counter(p['band'] for p in pool)); print('by stratum',collections.Counter(p['stratum'] for p in pool))
print('rank',collections.Counter(p['rank'] for p in pool)); print('docs',len({p['doc'] for p in pool}))
