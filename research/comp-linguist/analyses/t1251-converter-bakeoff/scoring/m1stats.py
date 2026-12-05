import json,collections,math
rows=[json.loads(l) for l in open('C:/tmp/cl/m1-docling.jsonl',encoding='utf-8')]
good=lambda d: d in ('exact','snapped')
docs=collections.OrderedDict()
for r in rows: docs.setdefault(r['doc'],[]).append(r)
print('docs',len(docs),'quotes',len(rows))
print('decisions base',collections.Counter(r['base'] for r in rows)); print('decisions cand',collections.Counter(r['cand'] for r in rows))
def m1(rs):
    n=len(rs); b=sum(good(r['base']) for r in rs); c=sum(good(r['cand']) for r in rs)
    gain=sum((not good(r['base'])) and good(r['cand']) for r in rs); reg=sum(good(r['base']) and not good(r['cand']) for r in rs)
    return n,b,c,gain,reg
n,b,c,g,rg=m1(rows)
print(f'overall n={n} base_ok={b} ({b/n:.3f}) cand_ok={c} ({c/n:.3f}) M1={(c-b)/n*100:+.2f} pts; gains={g} regressions={rg} M1b={rg/n*100:.2f}% of quotes')
for name,pred in (('interleaved',lambda r:r['group'].startswith('interleaved')),('none',lambda r:r['group'].startswith('none'))):
    rs=[r for r in rows if pred(r)]; n,b,c,g,rg=m1(rs); print(f'{name}: n={n} base={b/n:.3f} cand={c/n:.3f} M1={(c-b)/n*100:+.2f} gains={g} regs={rg}')
rs=[r for r in rows if r['isArray']]; n,b,c,g,rg=m1(rs); print(f'array-valued stored quotes: n={n} base={b} cand={c} gains={g} regs={rg}')
# per-document sign test on per-doc M1 (cand_ok - base_ok)
pos=neg=0
for d,rs in docs.items():
    n,b,c,g,rg=m1(rs); diff=c-b
    pos+=diff>0; neg+=diff<0
print('docs with gain',pos,'with loss',neg,'tied',len(docs)-pos-neg)
k=pos; m=pos+neg
p=sum(math.comb(m,i) for i in range(k,m+1))/2**m if m else 1
print('one-sided exact sign test p (gain) =',round(p,4),'on',m,'non-tied docs')
