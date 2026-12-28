import json,re,glob,collections,sys
O='t3555-run2'; S='research/comp-linguist/scratch/t3555-sheet2'
D='../ai-triad-data/debates'
key=json.load(open(O+'/counts/key.json'));sheet={e['id']:e for e in json.load(open(O+'/counts/sheet.json',encoding='utf-8'))}
me=json.load(open(O+'/comp-linguist.json'));so=json.load(open(O+'/second-opinion.json',encoding='utf-8'))
norm=lambda t:re.sub(r'\s+',' ',t.lower()).strip(' .')
def split(label,d):
    m=re.search(label+r':\s*([\s\S]+?)(?:\n|Encompasses:|Excludes:|$)',d,re.I)
    return [e.strip(' .') for e in re.split(r',\s*(?:and\s+)?|;\s*',m.group(1)) if e.strip(' .')] if m else []
head=lambda d:norm(re.split(r'Encompasses:|Excludes:',d)[0])
deb={}
def debate(s):
    if s not in deb:
        [p]=[x for x in glob.glob(f'{D}/debate-{s}*.json') if len(x.split('debate-')[-1])==41]
        deb[s]=json.load(open(p,encoding='utf-8'))
    return deb[s]
out={}
for i,k in key.items():
    e=sheet[i];o,n=e['old_text'],e['new_text'];d=debate(k['debate'])
    claims={c['id']:c for c in d['argument_network']['nodes']}
    cited=[claims[c['id']] for c in e['claims_cited'] if c['id'] in claims]
    used=[c for c in cited if any((r if isinstance(r,str) else r.get('node_id'))==k['node_id'] for r in c.get('taxonomy_refs') or [])]
    conc={norm(t) for t in (d.get('commitments',{}).get(k['pover'],{}).get('conceded') or [])}
    byt={norm(c['text']):c['id'] for c in claims.values()}
    cids={byt[t] for t in conc if t in byt}
    hit=any(x['type']=='attacks' and x['source'] in cids and x['target'] in {u['id'] for u in used} for x in d['argument_network']['edges'])
    ok=hit or any((u.get('computed_strength') if u.get('computed_strength') is not None else 1)<0.5 for u in used)
    r={'arm':k['arm'],'id':i,'headline':head(o)!=head(n),'removal_allowed':ok,'used':len(used)}
    for lab in ('Encompasses','Excludes'):
        a,b=split(lab,o),split(lab,n); na={norm(x) for x in a}; nb={norm(x) for x in b}
        r[lab[:3]+'-']=[x for x in a if norm(x) not in nb]; r[lab[:3]+'+']=[x for x in b if norm(x) not in na]
    x,y=me[i]['q1'].lower(),so[i]['q1'].lower()
    r['reading']='lost' if x==y=='yes' else 'fine' if x==y=='no' else 'split'
    r['so']=so[i].get('q1_note','')
    out[i]=r
json.dump(out,open('t3555-ops.json','w'),indent=1)
tc=collections.Counter()
for s,d in deb.items():
    byt={norm(c['text']) for c in d['argument_network']['nodes']}
    for p,v in d.get('commitments',{}).items():
        for t in v.get('conceded') or []: tc['conceded']+=1; tc['exact claim text']+=norm(t) in byt
print(dict(tc))
print(collections.Counter((('classic' if r['arm']=='classic' else 'new'),r['reading']) for r in out.values()))
for i in sorted(out):
    r=out[i]
    if r['reading']!='lost': continue
    print(i,r['arm'][:1],'HEAD' if r['headline'] else '-', 'E-%d E+%d X-%d X+%d'%(len(r['Enc-']),len(r['Enc+']),len(r['Exc-']),len(r['Exc+'])),'ok' if r['removal_allowed'] else 'no', '|',r['so'][:170])
