import json,math,collections,sys,importlib.util as u,os
here=os.path.dirname(os.path.abspath(__file__))
s=u.spec_from_file_location('ov',os.path.join(here,'overlap.py'));ov=u.module_from_spec(s);s.loader.exec_module(ov)
key={r['id']:r for r in json.load(open(here+'/key-b.json',encoding='utf-8'))['rows']}
lab={}
for l in open('C:/Users/jsnov/repos/ai-triad-research/management/historian/b-run-labels/labels.jsonl',encoding='utf-8'):
    d=json.loads(l);lab[d['id']]=d
def wilson(k,n,z=1.96):
    p=k/n;d=1+z*z/n;c=p+z*z/(2*n);h=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n));return (c-h)/d,(c+h)/d
def newcombe(k1,n1,k2,n2):
    p1,p2=k1/n1,k2/n2;l1,u1=wilson(k1,n1);l2,u2=wilson(k2,n2)
    d=p1-p2;return d,d-math.sqrt((p1-l1)**2+(u2-p2)**2),d+math.sqrt((u1-p1)**2+(p2-l2)**2)
for mixed in (False,True):
    lb={i:('material' if mixed and i in('b104','b110') else v['label']) for i,v in lab.items()}
    print('mixed rule applied' if mixed else 'labels as returned')
    ct={a:collections.Counter() for a in('restate','cur')};cp=collections.Counter();cpm=collections.Counter();ncm=collections.Counter()
    for i,r in key.items():
        a=r['arm'];ct[a][lb[i]]+=1
        if a=='restate':
            near=ov.overlap(r['s1'],r['spans'])>=0.9;cp[near]+=1;cpm[near]+=lb[i]=='material'
    for a in ct: print(' ',a,dict(ct[a]),'n',sum(ct[a].values()))
    d=newcombe(ct['restate']['material'],60,ct['cur']['material'],60)
    print('  material restate-cur diff %.3f  95%% Newcombe (%.3f, %.3f)'%d)
    print('  restate near-copy (>=0.9):',cp[True],'items, material',cpm[True],'; not near-copy:',cp[False],'items, material',cpm[False])
print('restate non-copy only vs current (mixed rule applied):')
d=newcombe(25,45,46,60);print('  25/45=%.3f vs 46/60=%.3f diff %.3f (%.3f, %.3f)'%((25/45,46/60)+d))
