# t/1129 (c2) scoring as registered. Usage: python -I score_c2.py <labels.jsonl from Historian>
import json,math,collections,sys,os
here=os.path.dirname(os.path.abspath(__file__))
key={r['id']:r for r in json.load(open(here+'/key-c2.json',encoding='utf-8'))['rows']}
lab={json.loads(l)['id']:json.loads(l) for l in open(sys.argv[1],encoding='utf-8')}
def mat(label,i): return label=='material' or i in MIXED
def wilson(k,n,z=1.96):
    p=k/n;d=1+z*z/n;c=p+z*z/(2*n);h=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n));return (c-h)/d,(c+h)/d
def newcombe(k1,n1,k2,n2):
    p1,p2=k1/n1,k2/n2;l1,u1=wilson(k1,n1);l2,u2=wilson(k2,n2);d=p1-p2
    return d,d-math.sqrt((p1-l1)**2+(u2-p2)**2),d+math.sqrt((u1-p1)**2+(p2-l2)**2)
# mixed rule (guide): an item with 'mixed' in NOTE is material if any part is material; applied as in (b): detail-only + mixed -> material
MIXED={i for i,v in lab.items() if 'mixed' in (v.get('note') or '').lower() and v['label']=='detail-only'}
c2=[i for i,r in key.items() if r['arm']=='c2'];an=[i for i,r in key.items() if r['arm']=='anchor']
k2=sum(1 for i in c2 if mat(lab[i]['label'],i))
# current = the 60 labelled current items of the (b) sheet, mixed rule applied
bk={r['id']:r for r in json.load(open(here+'/../b-run/key-b.json',encoding='utf-8'))['rows']}
bl={json.loads(l)['id']:json.loads(l) for l in open('C:/Users/jsnov/repos/ai-triad-research/management/historian/b-run-labels/labels.jsonl',encoding='utf-8')}
bm={i for i,v in bl.items() if 'mixed' in (v.get('note') or '').lower() and v['label']=='detail-only'}
cur=[i for i,r in bk.items() if r['arm']=='cur'];kc=sum(1 for i in cur if bl[i]['label']=='material' or i in bm)
d=newcombe(k2,len(c2),kc,len(cur))
print('c2 labels',dict(collections.Counter(lab[i]['label'] for i in c2)),'material (mixed rule)',k2,'/',len(c2))
print('current material',kc,'/',len(cur))
print('CRIT1 d=%.3f  95%% Newcombe (%.3f, %.3f)  met=%s'%(d+(d[0]<=-0.15 and d[2]<0,)))
print('CRIT5 both classes in both arms:',0<k2<len(c2) and 0<kc<len(cur))
agree=0
for i in an:
    b=bk and key[i]['b_id'];new=mat(lab[i]['label'],i);old=bl[b]['label']=='material' or b in bm;agree+=new==old
print('CRIT6 anchor material agreement %d/20 met=%s'%(agree,agree>=16))
print('seen in notes:',sum('seen' in (lab[i].get('note') or '').lower() for i in key),'; unsure:',sum('unsure' in (lab[i].get('note') or '').lower() for i in key))
