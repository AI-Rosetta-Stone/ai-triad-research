import json
pool={p['pair_id']:p for p in json.load(open('C:/tmp/r5-pilot2/p3-pool.json',encoding='utf-8'))['pairs']}
J={}
for l in open('C:/tmp/r5-pilot2/p3-judge.jsonl',encoding='utf-8'):
    j=json.loads(l);J[j['pair_id']]=j
dis=[k for k,p in pool.items() if J[k]['judge_stance']!=p['predicted']]
open('C:/tmp/r5-pilot2/p3-disagree-ids.json','w').write(json.dumps(dis))
out=['Labels: supports / disputes / qualifies / mentions / none. Label what the CLAIM says toward the POSITION.\n']
for k in dis:
    p=pool[k];d=p['node_description'].replace('\n',' ')[:420]
    out.append('%s | POSITION: %s :: %s\n   CLAIM: %s'%(k,p['node_label'],d,p['proposition']))
open('C:/tmp/r5-pilot2/p3-sheet.txt','w',encoding='utf-8').write('\n'.join(out))
print(len(dis))
