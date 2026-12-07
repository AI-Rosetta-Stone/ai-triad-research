import json,collections,math
pool={p['pair_id']:p for p in json.load(open('C:/tmp/r5-pilot2/p3-pool.json',encoding='utf-8'))['pairs']}
J={}
for l in open('C:/tmp/r5-pilot2/p3-judge.jsonl',encoding='utf-8'):
    j=json.loads(l);J[j['pair_id']]=j['judge_stance']
mine=json.load(open('C:/tmp/r5-pilot2/p3-mine.json'))
v2b={r['pair_id']:r['v2b'] for r in json.load(open('C:/tmp/r5-pilot2/p3b-v2b.json',encoding='utf-8-sig'))['rows']}
adj={k:(pool[k]['predicted'] if (J[k]==pool[k]['predicted'] and k not in mine) else mine.get(k,J[k])) for k in pool}
def wil(k,n,z=1.96):
    if n==0: return (0,0)
    p=k/n;d=1+z*z/n;c=p+z*z/(2*n);r=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n));return (round((c-r)/d,3),round((c+r)/d,3))
print('v2b labels:',dict(collections.Counter(v2b.values())))
print('by v2a class -> v2b label:',{st:dict(collections.Counter(v2b[k] for k in pool if pool[k]['predicted']==st)) for st in('disputes','supports')})
for name,ref in(('judge labels',J),('adjudicated (judge or my blind read)',adj)):
    print('==',name)
    for lab in('disputes','supports'):
        called=[k for k in pool if v2b[k]==lab]
        ok=sum(1 for k in called if ref[k]==lab)
        # kept share: of pairs the reference says are lab (within the sample) how many v2b still calls lab
        truth=[k for k in pool if ref[k]==lab]
        kept=sum(1 for k in truth if v2b[k]==lab)
        print(' %s: v2b calls %d, correct %d -> precision %.3f Wilson %s | reference-%s in sample %d, v2b keeps %d (%.2f)'%(lab,len(called),ok,ok/max(1,len(called)),wil(ok,len(called)),lab,len(truth),kept,kept/max(1,len(truth))))
    print(' v2a precision for reference: disputes %d/60, supports %d/60'%(sum(1 for k in pool if pool[k]['predicted']=='disputes' and ref[k]=='disputes'),sum(1 for k in pool if pool[k]['predicted']=='supports' and ref[k]=='supports')))
