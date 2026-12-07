import json,random,collections
v=json.load(open('C:/tmp/r5-pilot2/ctrl/out/verdicts.json',encoding='utf-8'))
old=json.load(open('C:/tmp/r5-pilot/arms/A/verdicts.json',encoding='utf-8'))
new=json.load(open('C:/tmp/r5-pilot2/judge/out/verdicts.json',encoding='utf-8'))
four=['algorithmic-accountability-act-2022-2026','dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1']
per={d:[0,0,0,0,0,0] for d in four}  # armA-old acc,n ; armA-rejudged acc,n ; v2 acc,n
conf=collections.Counter()
for k,x in v.items():
    d=k.split(':')[1];p=per[d];p[1]+=1;p[0]+=old[k]=='accept';p[3]+=1;p[2]+=x=='accept';conf[(old[k],x)]+=1
for d in four:
    n=[1 for k,x in new.items() if k.startswith(d)];p=per[d];p[5]=len(n);p[4]=sum(1 for k,x in new.items() if k.startswith(d) and x=='accept')
print('flip table (old judge, re-judge):',dict(conf))
for d in four: print(d[:28],per[d])
tot=lambda i:sum(per[d][i] for d in four)
print('arm A old %.3f (%d/%d)  arm A re-judged %.3f (%d/%d)  v2 first pass %.3f (%d/%d)'%(tot(0)/tot(1),tot(0),tot(1),tot(2)/tot(3),tot(2),tot(3),tot(4)/tot(5),tot(4),tot(5)))
random.seed(4434);diff=[];rj=[]
for _ in range(2000):
    ch=[random.choice(four) for _ in four]
    a=sum(per[d][2] for d in ch)/sum(per[d][3] for d in ch);b=sum(per[d][4] for d in ch)/sum(per[d][5] for d in ch)
    diff.append(a-b);rj.append(a)
diff.sort();rj.sort()
print('re-judged armA cluster CI [%.3f,%.3f]'%(rj[50],rj[1949]),' diff (armA rejudged - v2) %.3f CI [%.3f,%.3f]'%(tot(2)/tot(3)-tot(4)/tot(5),diff[50],diff[1949]))
