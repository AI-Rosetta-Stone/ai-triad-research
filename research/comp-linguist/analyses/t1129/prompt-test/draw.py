import json,random,collections
from arms import arms,docs,measures
rnd=random.Random(11293)
def draw(rows,n):
    pool=[r for r in rows if r['spans']]
    pool=sorted(pool,key=lambda r:(r['doc'],r['camp'],r['kp']));rnd.shuffle(pool)
    out=[];per=collections.Counter()
    for r in pool:
        if per[r['doc']]>=4: continue
        out.append(r);per[r['doc']]+=1
        if len(out)==n: break
    return out
sn=draw(arms['new'],30);sc=draw(arms['cur'],30)
for r in sn: r['arm']='new'
for r in sc: r['arm']='cur'
rows=sn+sc;random.Random(11294).shuffle(rows)
for i,r in enumerate(rows): r['id']=f't{i+1:02d}'
rows.sort(key=lambda r:r['id'])
json.dump(dict(seeds=dict(draw=11293,order=11294),docs=docs,measures={a:measures(arms[a]) for a in arms},rows=rows),open('key.json','w',encoding='utf-8'),indent=1,ensure_ascii=False)
L=['# t/1129 prompt-test labelling sheet: 60 items\n','For each item decide how well SENTENCE 1 is supported by the QUOTE, using LABEL-GUIDE.md. Use only what is on this sheet.\n']
for r in rows:
    L+=[f'## {r["id"]}','',f'- SENTENCE 1: {r["s1"]}']
    if len(r['spans'])==1: L+=[f'- QUOTE: {r["spans"][0]}']
    else: L+=['- QUOTE (separate spans, in order):']+[f'  - span {k}: {s}' for k,s in enumerate(r['spans'],1)]
    L+=['- LABEL: ','- NOTE (optional, one line; write `unsure`, `mixed` or `seen` if it applies): ','']
open('sheet-60.md','w',encoding='utf-8').write('\n'.join(L))
print(len(sn),len(sc),collections.Counter(r['doc'][:20] for r in rows).most_common(3))
