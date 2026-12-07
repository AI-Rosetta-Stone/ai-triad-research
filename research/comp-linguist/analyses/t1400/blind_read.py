import json,os,re,sys,time,urllib.request,collections
CAP=0.15; PIN,POUT=2.0/1e6,12.0/1e6
root='C:/Users/jsnov/repos/ai-triad-sources'
base=json.load(open('C:/tmp/cl/t1400/senses-draft-main.json',encoding='utf-8'))
extra=json.load(open('C:/tmp/cl-docs22/research/comp-linguist/analyses/t1400/senses-extra-batch2.json',encoding='utf-8'))
senses={t:[s for s in ss if s['id']!='_ambiguous'] for t,ss in base['terms'].items()}
items=[]
for t,ss in base['terms'].items():
    for s in ss:
        for doc,q,lab,note in s['examples']:
            items.append(dict(term=t,doc=doc,quote=q,mine='ambiguous' if s['id']=='_ambiguous' else s['id']))
for r in extra['rows']:
    items.append(dict(term=r['term'],doc=r['doc'],quote=r['quote'],mine=r['label']))
def ctx(doc,quote):
    for c in [x for x in os.listdir(root) if x.startswith(doc)]:
        txt=open(f'{root}/{c}/snapshot.md',encoding='utf-8',errors='replace').read()
        txt=re.sub(r'<[^>]+>','',txt); txt=re.sub(r'\s+',' ',txt)
        # locate by normalised first 25 chars of the quote (case-insens)
        k=quote[:30]; m=re.search(re.escape(k),txt,re.I)
        if not m:
            m=re.search(re.escape(quote.split()[0]+' '+quote.split()[1]),txt,re.I) if len(quote.split())>1 else None
        if m:
            a=max(0,m.start()-300);b=min(len(txt),m.end()+300)
            return txt[a:b]
    return None
for it in items: it['ctx']=ctx(it['doc'],it['quote'])
miss=[i for i in items if not i['ctx']]; print('items',len(items),'no context',len(miss))
json.dump(items,open('C:/tmp/cl/t1400/blind-items.json','w',encoding='utf-8'),ensure_ascii=False)
key=os.environ.get('GEMINI_API_KEY') or ''
if not key: sys.exit('no key in env')
tally=0.0;biggest=0.0;out={};log=[]
for term in senses:
    its=[(n,i) for n,i in enumerate(items) if i['term']==term and i['ctx']]
    sl='\n'.join(f"- {s['id']}: {s['gloss']} (typical phrases: {', '.join(s['phrases'])})" for s in senses[term])
    body='\n\n'.join(f"Item {k+1}: {i['ctx']}" for k,(n,i) in enumerate(its))
    prompt=(f"The term \"{term}\" can be used in different senses. The senses are:\n{sl}\n- ambiguous: the passage gives no cue for any one of these senses, or the sense is none of them.\n\n"
            f"For each passage below, say which sense the author intends for \"{term}\" where it occurs. Judge only from the passage. Choose exactly one sense id or \"ambiguous\". Return JSON only: {{\"labels\":[{{\"n\":<item number>,\"sense\":<id or \"ambiguous\">}}]}}\n\n{body}")
    if tally+biggest>CAP: print('STOP before',term,'tally',tally); break
    req={'contents':[{'role':'user','parts':[{'text':prompt}]}],'generationConfig':{'temperature':0,'maxOutputTokens':1500,'responseMimeType':'application/json','thinkingConfig':{'thinkingLevel':'low'}}}
    r=urllib.request.Request('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-pro-preview:generateContent',data=json.dumps(req).encode(),headers={'Content-Type':'application/json','x-goog-api-key':key})
    try:
        resp=json.load(urllib.request.urlopen(r,timeout=300))
    except Exception as e:
        print('ERR',term,str(e).replace(key,'<key>')[:200]); continue
    u=resp.get('usageMetadata',{}); cost=u.get('promptTokenCount',0)*PIN+(u.get('candidatesTokenCount',0)+u.get('thoughtsTokenCount',0))*POUT
    tally+=cost; biggest=max(biggest,cost)
    try:
        txt=resp['candidates'][0]['content']['parts'][0]['text']; labs=json.loads(txt)['labels']
        for e in labs:
            k=int(e['n'])-1
            if 0<=k<len(its): out[its[k][0]]=e['sense']
    except Exception as e:
        print('PARSE',term,str(e)[:100])
    log.append(dict(term=term,n=len(its),cost=round(cost,5),usage=u))
    print(term,len(its),'cost',round(cost,5),'tally',round(tally,5),flush=True)
for n,i in enumerate(items): i['model']=out.get(n)
json.dump(dict(items=items,log=log,tally=round(tally,5)),open('C:/tmp/cl/t1400/blind-result.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
print('total cost',round(tally,5))
