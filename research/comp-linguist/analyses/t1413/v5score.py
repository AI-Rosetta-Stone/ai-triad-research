import json,glob,random,collections,os
O='C:/tmp/r5-pilot2/'
four=['algorithmic-accountability-act-2022-2026','dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1']
v={};v.update(json.load(open(O+'v5-judge/out/verdicts.json',encoding='utf-8')));v2=json.load(open(O+'v5-judge2/out/verdicts.json',encoding='utf-8'));v.update(v2)
det={};det.update(json.load(open(O+'v5-judge/out/verdicts-detail.json',encoding='utf-8')));det.update(json.load(open(O+'v5-judge2/out/verdicts-detail.json',encoding='utf-8')))
samp={s['doc']:s['est_tokens'] for s in json.load(open('C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/r5-pilot/sample.json',encoding='utf-8'))['sample']}
armA=collections.Counter(json.loads(l)['doc'] for l in open('C:/tmp/r5-pilot/arms/A/claims.jsonl',encoding='utf-8'))
per={};u5=u2=n5=n2=0
for d in four:
    cl=[json.loads(l) for l in open(glob.glob(O+f'v5-claims-v2/{d}/runs/*/claims.jsonl')[0],encoding='utf-8')]
    a=sum(v.get(c['claim_id'])=='accept' for c in cl);j=sum(c['claim_id'] in v for c in cl)
    per[d]=(a,j,len(cl));u5+=sum(1 for c in cl if c['unresolved']);n5+=len(cl)
    cl2=[json.loads(l) for l in open(glob.glob(O+f'claims-v2/{d}/runs/20261207T020000Z-c1a413/claims.jsonl')[0],encoding='utf-8')]
    u2+=sum(1 for c in cl2 if c['unresolved']);n2+=len(cl2)
for d in four: print(d[:30],per[d],'acc %.3f'%(per[d][0]/per[d][1]))
A=sum(p[0] for p in per.values());J=sum(p[1] for p in per.values());N=sum(p[2] for p in per.values())
random.seed(4434);bs=[]
for _ in range(2000):
    ch=[random.choice(four) for _ in four];bs.append(sum(per[d][0] for d in ch)/sum(per[d][1] for d in ch))
bs.sort()
print('HEADLINE v5 pooled acceptance %.3f (%d/%d judged of %d) cluster CI [%.3f,%.3f]'%(A/J,A,J,N,bs[50],bs[1949]))
t4=sum(samp[d] for d in four)
print('density v5 %.1f /1k, armA %.1f /1k, ratio %.2f'%(1000*N/t4,1000*sum(armA[d] for d in four)/t4,N/sum(armA[d] for d in four)))
print('unresolved-expression claims: v5 %d of %d (%.3f)  v2 %d of %d (%.3f)'%(u5,n5,u5/n5,u2,n2,u2/n2))
rej=[k for k in v if v[k]=='fail'];print('rejects',len(rej),collections.Counter(det[k].get('label') for k in rej))
