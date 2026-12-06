import json,sys,re,collections
bfile,lfile,out=sys.argv[1:4]
d=json.load(open(bfile,encoding='utf-8')); ids=d['ids']
seen={}
for l in open(lfile,encoding='utf-8'):
    if l.strip():
        r=json.loads(l); seen.setdefault(r['b'],r)
v={};detail={};secs=0;nerr=0;toks=0;nitems=0
for bi,r in seen.items():
    secs+=r['seconds']; toks+=r.get('out_tokens') or 0; nitems+=len(r['idx'])
    txt=r['raw'].strip(); txt=re.sub(r'^```(?:json)?|```$','',txt).strip()
    try:
        o=json.loads(txt)
        lst=o['verdicts'] if isinstance(o,dict) else o
        for e in lst:
            n=int(e['n'])-1
            if 0<=n<len(r['idx']):
                iid=ids[r['idx'][n]]
                if e.get('v') in('accept','fail'): v[iid]=e['v']; detail[iid]=e
    except Exception as ex:
        nerr+=1
json.dump(v,open(out,'w',encoding='utf-8'))
json.dump(detail,open(out.replace('.json','-detail.json'),'w',encoding='utf-8'),ensure_ascii=False)
print('batches',len(seen),'items',nitems,'verdicts',len(v),'unparsed batches',nerr,'seconds total',round(secs),'sec/item',round(secs/max(nitems,1),1),'claims/hour',round(3600*nitems/max(secs,1)),'out tokens',toks)
