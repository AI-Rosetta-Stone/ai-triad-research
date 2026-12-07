import json
L=['supports','disputes','qualifies','mentions','none']
def load(p):
    d=json.load(open(p,encoding='utf-8-sig'));return d,{r['pair_id']:r for r in d['rows']}
ds,S=load('C:/tmp/r5-pilot2/p4-small.json');dg,G=load('C:/tmp/r5-pilot2/p4-strong.json')
print('small',ds['usd'],ds['calls'],'strong',dg['usd'],dg['calls'],dg['in_tokens'],dg['out_tokens'])
def f1(rows):
    gl=sorted({r['gold'] for r in rows}); fs=[]
    per={}
    for l in gl:
        tp=sum(1 for r in rows if r['gold']==l and r['pred']==l); fp=sum(1 for r in rows if r['gold']!=l and r['pred']==l); fn=sum(1 for r in rows if r['gold']==l and r['pred']!=l)
        p=tp/(tp+fp) if tp+fp else 0; r_=tp/(tp+fn) if tp+fn else 0; f=2*p*r_/(p+r_) if p+r_ else 0; fs.append(f); per[l]=(round(f,3),tp+fn)
    return sum(fs)/len(fs),per,sum(1 for r in rows if r['pred']==r['gold'])/len(rows)
common=[k for k in S if k in G and G[k]['pred'] is not None and S[k]['pred'] is not None]
print('common',len(common),'strong null',sum(1 for r in G.values() if r['pred'] is None),'small null',sum(1 for r in S.values() if r['pred'] is None))
for nm,T in(('small',S),('strong',G)):
    rows=[T[k] for k in common]; m,per,acc=f1(rows); print(nm,'macroF1 %.3f acc %.3f'%(m,acc),per)
rows=[r for r in S.values() if r['pred']]; print('small all',len(rows),'macroF1 %.3f'%f1(rows)[0])
