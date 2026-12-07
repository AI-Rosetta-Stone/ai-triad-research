import json,glob,collections,os
tot=collections.Counter();un=collections.Counter();rej=collections.Counter();acc=collections.Counter()
for f in glob.glob('C:/tmp/r5-pilot2/claims-v2/*/runs/*/claims.jsonl'):
    d=os.path.normpath(f).split(os.sep)[-4]
    for l in open(f,encoding='utf-8'):
        c=json.loads(l);tot[d]+=1
        if c.get('judge') is None: un[d]+=1
        elif c['status']=='rejected': rej[d]+=1
        else: acc[d]+=1
for d in tot: print(d[:45],tot[d],'unjudged',un[d],'acc',acc[d],'rej',rej[d],'rej/judged %.3f'%(rej[d]/max(1,acc[d]+rej[d])))
