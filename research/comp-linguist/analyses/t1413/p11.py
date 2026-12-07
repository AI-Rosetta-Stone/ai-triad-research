import json,random,glob,os,collections
s=json.load(open('C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/r5-pilot/sample.json',encoding='utf-8'))
strat={x['doc']:x['stratum'] for x in s['sample']};pop=s['stratum_population']
cl={d:sum(1 for _ in open(glob.glob(f'C:/tmp/r5-pilot2/claims-v2/{d}/runs/20261207T020000Z-c1a413/claims.jsonl')[0],encoding='utf-8')) for d in strat}
N=1950
cost={'extraction':0.5509,'judge (all 1950, incl. retries, no failed retry)':0.0.__class__(1.2136+0.0746+0.0651),'E1 stance':0.5084,'E3 evidence':0.4558,'E2+E6':0.3289,'E5 model (4 docs, 460 claims)':0.0074}
per={'extraction':0.5509/N,'judge':(1.2136+0.0746+0.0651)/N,'E1':0.5084/N,'E3':0.4558/N,'E2+E6':0.3289/N,'E5':0.0074/460}
pc=sum(per.values());print('per claim USD',{k:round(v,6) for k,v in per.items()},'total %.6f'%pc)
print('pilot claims per doc mean %.1f'%(N/12))
for lo,hi in((107000,139000),):
    print('claim-count range',lo,hi,'->',round(lo*pc,1),round(hi*pc,1))
print('720 docs x pilot mean per-doc claims',round(720*N/12*pc,1))
# stratum-weighted claims per doc
bys=collections.defaultdict(list)
for d,t in strat.items(): bys[t].append(cl[d])
tot=sum(pop.values())
w=sum(pop[t]/tot*(sum(v)/len(v)) for t,v in bys.items() if t in pop)
print('stratum means',{t:round(sum(v)/len(v),1) for t,v in bys.items()},'weighted mean claims/doc %.1f'%w,'-> 720 docs',round(720*w*pc,1))
random.seed(1257);bs=[]
docs=list(strat)
for _ in range(2000):
    smp=[random.choice(docs) for _ in docs];bs.append(720*sum(cl[d] for d in smp)/12*pc)
bs.sort();print('bootstrap over 12 docs (unstratified) 95%% [%.0f, %.0f]'%(bs[50],bs[1949]))
