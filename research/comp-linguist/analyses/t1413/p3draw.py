import json,glob,os,random
O='C:/tmp/r5-pilot2/'
nodes={n['id']:n for n in json.load(open(O+'nodes.json',encoding='utf-8'))}
rows={'disputes':[],'supports':[]}
for d in sorted(os.listdir(O+'claims-v2')):
    rd=glob.glob(O+f'claims-v2/{d}/runs/20261207T020000Z-c1a413')[0]
    claims={}
    for l in open(rd+'/claims.jsonl',encoding='utf-8'):
        c=json.loads(l);claims[c['claim_id']]=c
    f=[x for x in glob.glob(rd+'/enrich/stance.[0-9a-f]*.jsonl') if '.calls.' not in x][0]
    for l in open(f,encoding='utf-8'):
        r=json.loads(l)
        if r['stance'] in rows:
            rows[r['stance']].append((d,r['claim_id'],r['node_id'],r['rank'],r['cosine'],r['reason'],claims[r['claim_id']]['proposition']))
SEED=14131
random.seed(SEED)
pairs=[];k=0
for st in ('disputes','supports'):
    pool=sorted(rows[st]);print(st,'pool',len(pool))
    for d,cid,nid,rank,cos,reason,prop in random.sample(pool,60):
        k+=1;n=nodes[nid]
        pairs.append({'pair_id':'p3-%03d'%k,'claim_id':cid,'doc':d,'proposition':prop,'node_id':nid,'rank':rank,'cosine':cos,'predicted':st,'predicted_reason':reason,'node_label':n['label'],'node_description':n['description']})
random.seed(SEED+1);random.shuffle(pairs)
for i,p in enumerate(pairs): p['pair_id']='p3-%03d'%(i+1)
json.dump({'seed':SEED,'run':'20261207T020000Z-c1a413','pairs':pairs},open(O+'p3-pool.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
print(len(pairs),'docs',len({p['doc'] for p in pairs}))
