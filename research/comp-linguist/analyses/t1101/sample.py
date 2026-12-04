import json,glob,random,re,sys,os
D='C:/Users/jsnov/repos/ai-triad-data'
OUT=sys.argv[1]
tax={}
for f in ['accelerationist','safetyist','skeptic']:
    for n in json.load(open(f'{D}/taxonomy/Origin/{f}.json',encoding='utf-8'))['nodes']:
        d=(n.get('description') or '')
        d=re.split(r'\s*\n?\s*(?:Encompasses|Excludes):',d)[0].strip()
        tax[n['id']]=(n['label']+' — '+d) if d else n['label']
EXCL={'acc-intentions-047','acc-intentions-127','saf-beliefs-017'}  # t/2742 fixture nodes (TL p/140#233)
pre={'acc':'accelerationist','saf':'safetyist','skp':'skeptic'}
O=[];U=[];G=[]
for f in sorted(glob.glob(D+'/summaries/*.json')):
    d=json.load(open(f,encoding='utf-8'))
    for pov,v in (d.get('pov_summaries') or {}).items():
        for i,kp in enumerate(v.get('key_points',[])):
            nid=kp.get('taxonomy_node_id') or ''
            if nid[:3] not in pre or nid not in tax or nid in EXCL: continue
            vb=kp.get('verbatim')
            vb=' '.join(vb) if isinstance(vb,list) else vb
            if not vb or not vb.strip() or vb.startswith('AI presents new privacy challenges, but treating AI as if it lives outside') or vb.startswith('AI infers, summarizes, remembers, ranks') or 'stance_pre_gate' in kp: continue
            r=dict(doc=d['doc_id'],camp=pov,kp=i,node=nid,node_prop=tax[nid],claim=vb.strip(),stance=kp.get('stance'),low=bool(kp.get('retrieval_low_confidence')))
            if kp.get('stance') in('opposed','strongly_opposed'): O.append(r)
            elif r['low']: U.append(r)
            elif kp.get('stance') in('aligned','strongly_aligned'): G.append(r)
print(len(O),len(U),len(G))
rnd=random.Random(1101)
def pick(pool,n,by=None):
    pool=pool[:];rnd.shuffle(pool)
    if not by: return pool[:n]
    out=[];groups={}
    for r in pool: groups.setdefault(r[by],[]).append(r)
    ks=sorted(groups);per=n//len(ks)
    for k in ks: out+=groups[k][:per]
    rest=[r for r in pool if r not in out]
    return out+rest[:n-len(out)]
# one pair per doc within a stratum is not enforced; avoid duplicate (doc,kp)
S=[('O',r) for r in pick(O,30,'node'[:0] or None)]+[('U',r) for r in pick(U,30)]+[('G',r) for r in pick(G,60,'camp')]
# O: stratify by node camp
for s,r in S: r['stratum']=s
rows=[r for s,r in S]
rnd.shuffle(rows)
for i,r in enumerate(rows): r['id']=f'p{i+1:03d}'
# holdout 30: 8 O, 8 U, 14 G ; subset40: 20 O,10 U,10 G
def mark(field,quota,seed):
    rr=random.Random(seed)
    for s,q in quota.items():
        c=[r for r in rows if r['stratum']==s];rr.shuffle(c)
        for r in c[:q]: r[field]=True
for r in rows: r['holdout']=False; r['sub40']=False
mark('holdout',{'O':8,'U':8,'G':14},11011)
mark('sub40',{'O':20,'U':10,'G':10},11012)
rows.sort(key=lambda r:r['id'])
json.dump(rows,open(OUT+'/key.json','w',encoding='utf-8'),indent=1,ensure_ascii=False)
def sheet(rs,name):
    L=[f'# t/1101 labelling sheet ({name}): {len(rs)} items\n','Label each item agrees / opposes / unrelated using LABEL-GUIDE.md. Do not look anything else up; use only what is on this sheet.\n']
    for r in rs:
        L+= [f'## {r["id"]}','',f'- CAMP: {r["camp"]}',f'- NODE: {r["node_prop"]}',f'- CLAIM: {r["claim"]}','- LABEL: ','- NOTE (optional, one line): ','']
    open(f'{OUT}/{name}.md','w',encoding='utf-8').write('\n'.join(L))
sheet(rows,'sheet-120'); sheet([r for r in rows if r['sub40']],'sheet-40-pi')
import collections
print(collections.Counter((r['stratum'],r['camp']) for r in rows));print(sum(r['holdout'] for r in rows),sum(r['sub40'] for r in rows))
print(len(set((r['doc'],r['kp'],r['camp']) for r in rows)),len(set(r['doc'] for r in rows)))
