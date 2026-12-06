#!/usr/bin/env python3
"""t/1409 step 3: choose the 100 gold pairs from the 380 judge-labelled pool pairs (seed 1409). Quota target 25 supports, 25 disputes,
20 qualifies, 20 mentions, 10 none; the pool yields too few disputes (11) and qualifies (4), so ALL of those are taken and the rest is
filled 25 supports, 30 mentions, 30 none. Writes blind.json (no judge label) and a private key file."""
import json,random,collections
H='.'
P=json.load(open('pool.json',encoding='utf-8'))['pairs']+json.load(open('pool2.json',encoding='utf-8'))['pairs']
pool={p['pair_id']:p for p in P}
L={}
for f in ('C:/tmp/r5-q/gold-labels.jsonl','C:/tmp/r5-q/gold-labels2.jsonl'):
    for l in open(f,encoding='utf-8'):
        r=json.loads(l)
        if r['judge_stance']: L[r['pair_id']]=r
by=collections.defaultdict(list)
for pid,r in L.items(): by[r['judge_stance']].append(pid)
rng=random.Random(1409)
for k in by: by[k].sort(); rng.shuffle(by[k])
take={'disputes':len(by['disputes']),'qualifies':len(by['qualifies']),'supports':25,'mentions':30,'none':30}
sel=[]
for k,n in take.items(): sel+=by[k][:n]
rng.shuffle(sel)
print({k:min(n,len(by[k])) for k,n in take.items()},len(sel))
blind=[{'item':i+1,'pair_id':pid,'node_id':pool[pid]['node_id'],'node_label':pool[pid]['node_label'],'node_description':pool[pid]['node_description'],'claim':pool[pid]['proposition'],'doc':pool[pid]['doc'],'stratum':pool[pid]['stratum'],'camp':pool[pid]['camp'],'cosine':pool[pid]['cosine']} for i,pid in enumerate(sel)]
json.dump({'seed':1409,'n':len(blind),'items':blind},open('blind.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
json.dump({pid:{'judge_stance':L[pid]['judge_stance'],'judge_reason':L[pid]['judge_reason']} for pid in sel},open('C:/tmp/r5-q/gold-judge-key.json','w',encoding='utf-8'),ensure_ascii=False)
