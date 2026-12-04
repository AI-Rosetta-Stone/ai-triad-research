# t/1101 second draw: binned by stage-1 score s = logit_contra - max(logit_entail, logit_neutral). Seed 11010.
# Bins fixed BEFORE labelling. s >= 1.0 is the gate's flag condition (contradiction label with margin >= NLI_CONFIDENCE_MARGIN 1.0).
import json,random,sys,collections
A=sys.argv[1]
pool={}
for l in open(A+'/pool.jsonl',encoding='utf-8'):
    r=json.loads(l);pool[r['pid']]=r
for l in open(A+'/stage1-margins.jsonl',encoding='utf-8'):
    m=json.loads(l);r=pool[m['pid']]
    r['s']=m['logit_contra']-max(m['logit_entail'],m['logit_neutral'])
BINS=[('B1','s >= 1.0 (gate flags)',1.0,1e9,60),('B2','0 <= s < 1.0',0.0,1.0,20),('B3','-2 <= s < 0',-2.0,0.0,15),('B4','-4 <= s < -2',-4.0,-2.0,10),('B5','s < -4',-1e9,-4.0,15)]
rnd=random.Random(11010);rows=[];info=[]
for b,desc,lo,hi,n in BINS:
    P=sorted([r for r in pool.values() if lo<=r['s']<hi],key=lambda r:r['pid'])
    pick=rnd.sample(P,n)
    info.append(dict(bin=b,desc=desc,N=len(P),n=n,p=n/len(P)))
    for r in pick: r['bin']=b;r['p_incl']=n/len(P);rows.append(r)
rnd.shuffle(rows)
for i,r in enumerate(rows): r['id']=f'n{i+1:03d}'
# holdout 30 across bins (proportional to n, 12/5/4/3/6 -> fixed quota), drawn before any labelling or tuning
quota={'B1':12,'B2':5,'B3':4,'B4':3,'B5':6}
ho=random.Random(11011)
for r in rows: r['holdout']=False
for b,q in quota.items():
    c=[r for r in rows if r['bin']==b];ho.shuffle(c)
    for r in c[:q]: r['holdout']=True
rows.sort(key=lambda r:r['id'])
json.dump(dict(seed_draw=11010,seed_holdout=11011,bins=info,holdout_quota=quota,tuning_iterations=0,pool_size=len(pool),rows=[{k:v for k,v in r.items()} for r in rows]),open(A+'/key2.json','w',encoding='utf-8'),indent=1,ensure_ascii=False)
L=[f'# t/1101 labelling sheet (second batch): {len(rows)} items\n','Label each item agrees / opposes / unrelated using LABEL-GUIDE.md (v1.1 clarifications at the end of the guide). Use only what is on this sheet.\n']
for r in rows:
    L+=[f'## {r["id"]}','',f'- CAMP: {r["camp"]}',f'- NODE: {r["node_prop"]}',f'- CLAIM: {r["claim"]}','- LABEL: ','- NOTE (optional, one line): ','']
open(A+'/sheet-new-120.md','w',encoding='utf-8').write('\n'.join(L))
print(json.dumps(info,indent=0));print(len(rows),sum(r['holdout'] for r in rows))
