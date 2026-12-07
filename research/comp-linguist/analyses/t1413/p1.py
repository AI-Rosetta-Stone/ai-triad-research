import json,glob,os,random,collections
O='C:/tmp/r5-pilot2/'
four=['algorithmic-accountability-act-2022-2026','dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1']
fp=json.load(open(O+'judge/out/verdicts.json',encoding='utf-8'))
samp={s['doc']:s for s in json.load(open('C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/r5-pilot/sample.json',encoding='utf-8'))['sample']}
armA=collections.Counter(json.loads(l)['doc'] for l in open('C:/tmp/r5-pilot/arms/A/claims.jsonl',encoding='utf-8'))
new={};stat={}
for d in samp:
    cl=[json.loads(l) for l in open(glob.glob(O+f'claims-v2/{d}/runs/20261207T020000Z-c1a413/claims.jsonl')[0],encoding='utf-8')]
    new[d]=len(cl); stat[d]=cl
print('doc,est_tokens,new,armA,new/1k,armA/1k')
for d in samp:
    t=samp[d]['est_tokens'];print(d[:34],t,new[d],armA[d],round(1000*new[d]/t,1),round(1000*armA[d]/t,1))
t4=sum(samp[d]['est_tokens'] for d in four);print('4 docs: new/1k %.1f armA/1k %.1f ratio %.2f'%(1000*sum(new[d] for d in four)/t4,1000*sum(armA[d] for d in four)/t4,sum(new[d] for d in four)/sum(armA[d] for d in four)))
t12=sum(samp[d]['est_tokens'] for d in samp);print('12 docs: new/1k %.1f armA/1k %.1f'%(1000*sum(new.values())/t12,1000*sum(armA.values())/t12))
def acc(rows,firstpass):
    a=n=0
    for c in rows:
        if c['judge'] is None: continue
        if firstpass and c['claim_id'] not in fp: continue
        n+=1;a+= c['status']=='accepted'
    return a,n
for fpass in (True,False):
    per={d:acc(stat[d],fpass) for d in four}
    A=sum(v[0] for v in per.values());N=sum(v[1] for v in per.values())
    random.seed(4434);bs=[]
    for _ in range(2000):
        ch=[random.choice(four) for _ in four]
        a=sum(per[d][0] for d in ch);n=sum(per[d][1] for d in ch);bs.append(a/n)
    bs.sort();print('firstpass' if fpass else 'all judged',{k[:12]:v for k,v in per.items()},'pooled %.3f (%d/%d) cluster-bootstrap 95%% [%.3f,%.3f]'%(A/N,A,N,bs[50],bs[1949]))
print('all 12 accept: ',acc([c for d in samp for c in stat[d]],False))
