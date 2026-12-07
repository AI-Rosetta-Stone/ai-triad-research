import json,collections
pool={p['pair_id']:p for p in json.load(open('C:/tmp/r5-pilot2/p3-pool.json',encoding='utf-8'))['pairs']}
J={}
bad=0
for l in open('C:/tmp/r5-pilot2/p3-judge.jsonl',encoding='utf-8'):
    j=json.loads(l)
    if j.get('judge_stance') is None: bad+=1
    J[j['pair_id']]=j
print('labelled',len(J),'unparsed',bad)
t=collections.Counter()
for k,p in pool.items():
    t[(p['predicted'],J[k]['judge_stance'])]+=1
for pr in('disputes','supports'):
    print(pr,{a[1]:v for a,v in t.items() if a[0]==pr})
