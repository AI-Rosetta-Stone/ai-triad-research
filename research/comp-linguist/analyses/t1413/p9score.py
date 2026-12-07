import json,glob,os,itertools,statistics
O='C:/tmp/r5-pilot2/'
runs={'r1':O+'claims-v2/{d}/runs/20261207T020000Z-c1a413/claims.jsonl','r2':O+'p9-claims-v2/{d}/runs/20261207T040000Z-p9r2a1/claims.jsonl','r3':O+'p9-claims-v2/{d}/runs/20261207T040100Z-p9r3a1/claims.jsonl'}
docs=['algorithmic-accountability-act-2022-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1','why-pentagon-wants-destroy-anthropic-2026']
def load(p):
    out=[]
    for l in open(p,encoding='utf-8'):
        c=json.loads(l);s=set()
        for e in c['evidence']:
            if e.get('start') is not None: s|=set(range(e['start'],e['end']))
        out.append((c,s))
    return out
allov=[];agree=[0,0,0];nm=0;allpairs=[]
for d in docs:
    R={k:load(v.format(d=d)) for k,v in runs.items()}
    for a,b in itertools.combinations(R,2):
        A,B=R[a],R[b];cand=[]
        for i,(ca,sa) in enumerate(A):
            for j,(cb,sb) in enumerate(B):
                u=len(sa|sb)
                if u and sa&sb:
                    cand.append((len(sa&sb)/u,i,j))
        cand.sort(reverse=True);ua=set();ub=set();m=[]
        for ov,i,j in cand:
            if ov<0.5: break
            if i in ua or j in ub: continue
            ua.add(i);ub.add(j);m.append((i,j))
        ov=len(m)/(len(A)+len(B)-len(m))
        ag=[sum(1 for i,j in m if A[i][0][k]==B[j][0][k]) for k in('type','speech_act','attribution')]
        for t in range(3): agree[t]+=ag[t]
        nm+=len(m);allov.append(ov);allpairs.append((d[:28],a,b,len(A),len(B),len(m),round(ov,3),[round(x/max(1,len(m)),3) for x in ag]))
for p in allpairs: print(p)
print('median overlap %.3f min %.3f n_pairs %d'%(statistics.median(allov),min(allov),len(allov)))
print('agreement on matched pairs (n=%d): type %.3f speech_act %.3f attribution %.3f'%(nm,*[x/nm for x in agree]))
