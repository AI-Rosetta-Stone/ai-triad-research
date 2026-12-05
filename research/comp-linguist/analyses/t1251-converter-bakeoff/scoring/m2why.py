import json,re,collections
R='C:/tmp/t1251'
S=json.load(open('C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/t1251-converter-bakeoff/sample.json'))
NUM=re.compile(r'\d+(?:\.\d+)?%?')
rd=lambda p: open(p,encoding='utf-8',errors='replace').read()
rows=[]
for r in S['sample']:
    d=r['doc']; b=set(NUM.findall(rd(f'{R}/baseline-out/sample/{d}.md'))); c=set(NUM.findall(rd(f'{R}/docling-out/sample/{d}.md')))
    u=b|c; rows.append((len(c)/len(u),len(b)/len(u),d[:45],len(b-c),len(c-b),len(u)))
rows.sort()
for x in rows[:8]: print('docling %.3f baseline %.3f %s only-baseline %d only-docling %d union %d'%x)
# what kind of tokens baseline-only on the worst doc
d=S['sample'][[r['doc'][:45] for r in S['sample']].index(rows[0][2])]['doc']
b=set(NUM.findall(rd(f'{R}/baseline-out/sample/{d}.md'))); c=set(NUM.findall(rd(f'{R}/docling-out/sample/{d}.md')))
print(sorted(b-c)[:40]); print(sorted(c-b)[:40])
