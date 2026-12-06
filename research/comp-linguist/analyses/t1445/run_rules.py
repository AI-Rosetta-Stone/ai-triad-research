import json,sys,collections,os
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from genre_rules import classify
S='C:/Users/jsnov/repos/ai-triad-sources'
rows=json.load(open('C:/tmp/cl/t1445/meta.json',encoding='utf-8'))
nd=[r for r in rows if not r.get('duplicate_of')]
out={};cnt=collections.Counter();basis=collections.Counter()
for r in nd:
    if r.get('genre')!='unknown': out[r['_dir']]=(r['genre'],'existing: '+str(r.get('genre_basis')));continue
    try: t=open(f"{S}/{r['_dir']}/snapshot.md",encoding='utf-8',errors='replace').read()
    except Exception: t=''
    out[r['_dir']]=classify(r,t)
for k,(g,b) in out.items(): cnt[g]+=1; basis[b]+=1
print(len(out),dict(cnt)); print(basis.most_common())
json.dump(out,open('C:/tmp/cl/t1445/assigned.json','w'),indent=0)
