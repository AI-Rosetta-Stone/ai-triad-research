import json,sys,time,urllib.request,re,os
host='http://jpsrtx:11434'; model='gpt-oss:120b'
bfile,out=sys.argv[1],sys.argv[2]; THINK=sys.argv[3]
d=json.load(open(bfile,encoding='utf-8'))
done={}
if os.path.exists(out):
    for l in open(out,encoding='utf-8'):
        if l.strip(): r=json.loads(l); done[r['b']]=r
f=open(out,'a',encoding='utf-8')
for bi,b in enumerate(d['batches']):
    if bi in done: continue
    body={'model':model,'stream':False,'format':'json','think':THINK,'options':{'temperature':0,'num_ctx':16384},
          'messages':[{'role':'system','content':d['prompt']},{'role':'user','content':b['user']}]}
    t=time.time()
    try:
        req=urllib.request.Request(host+'/api/chat',data=json.dumps(body).encode('utf-8'),headers={'Content-Type':'application/json'})
        r=json.load(urllib.request.urlopen(req,timeout=900)); txt=r['message']['content']; err=''
        toks=r.get('eval_count'); ptoks=r.get('prompt_eval_count')
    except Exception as e:
        txt='';err=str(e)[:200];toks=ptoks=None
    rec={'b':bi,'idx':b['idx'],'seconds':round(time.time()-t,1),'err':err,'raw':txt,'out_tokens':toks,'in_tokens':ptoks}
    f.write(json.dumps(rec,ensure_ascii=False)+'\n'); f.flush()
    print(bi,len(b['idx']),rec['seconds'],err[:40],flush=True)
