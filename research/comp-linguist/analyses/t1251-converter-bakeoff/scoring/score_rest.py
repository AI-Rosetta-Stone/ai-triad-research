import json, re, os, statistics
R='C:/tmp/t1251'
S=json.load(open('C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/t1251-converter-bakeoff/sample.json'))
docs=[r['doc'] for r in S['sample']]; fails=[r['doc'] for r in S['failure_arm']]
def rd(p): return open(p,encoding='utf-8',errors='replace').read()
NUM=re.compile(r'\d+(?:\.\d+)?%?')
MOJ=re.compile('(ΓÇ.|∩¼.|â€.|Ã[\x80-\xbf¡-¿])')
ROW=re.compile(r'^\s*\|.*\d.*\|\s*$',re.M)
HY=re.compile(r'[A-Za-z]-[ \t]*$',re.M)
HEAD=re.compile(r'^#{1,6}\s',re.M)
cands={'baseline':'baseline-out','docling':'docling-out'}
m2={k:[] for k in cands}; m3={k:0 for k in cands}; desc={k:dict(rows=0,hy=0,lines=0,heads=0) for k in cands}
for d in docs:
    toks={k:set(NUM.findall(rd(f'{R}/{p}/sample/{d}.md'))) for k,p in cands.items()}
    union=set().union(*toks.values())
    for k in cands:
        m2[k].append(len(toks[k])/len(union) if union else 1.0)
        t=rd(f'{R}/{cands[k]}/sample/{d}.md')
        m3[k]+=len(MOJ.findall(t)); x=desc[k]
        x['rows']+=len(ROW.findall(t)); x['hy']+=len(HY.findall(t)); x['lines']+=t.count('\n')+1; x['heads']+=len(HEAD.findall(t))
print('M2 median pooled numeric recall:',{k:round(statistics.median(v),4) for k,v in m2.items()})
print('M2 mean:',{k:round(statistics.mean(v),4) for k,v in m2.items()})
print('M3 mojibake-pattern count (approximate pattern, sample docs):',m3)
for k,x in desc.items(): print('desc',k,'table rows with digit',x['rows'],'hyphen breaks per 1000 lines',round(1000*x['hy']/x['lines'],1),'headings',x['heads'],'lines',x['lines'])
tm=[json.loads(l) for l in open(f'{R}/docling-out/timings.jsonl',encoding='utf-8') if l.strip()]
print('timing keys',list(tm[0].keys()))
pages=sum(t.get('pages',0) for t in tm); wall=sum(t.get('wall_s',t.get('wall',0)) for t in tm)
print('M4 pages',pages,'wall s',round(wall,1),'s/page',round(wall/pages,2) if pages else None,'peak MB max',max(t.get('peak_mb',t.get('peak_MB',0)) for t in tm))
ok=0
for d in fails:
    p=f'{R}/docling-out/failure_arm/{d}.md'; n=len(rd(p)) if os.path.exists(p) else 0; ok+= n>=3000
    b=f'{R}/baseline-out/failure_arm/{d}.md'; print('stub',d[:50],'docling chars',n,'baseline chars',len(rd(b)) if os.path.exists(b) else None)
print('stubs with >=3 KB from docling:',ok,'of',len(fails))
