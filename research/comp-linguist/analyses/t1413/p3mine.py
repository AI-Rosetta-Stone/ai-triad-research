import json
M={'004':'M','005':'M','007':'N','008':'M','010':'M','011':'M','014':'M','015':'M','018':'M','020':'M','022':'S','024':'M','026':'N','027':'M','028':'S','030':'N','033':'N','034':'S','035':'N','037':'M','039':'N','040':'M','041':'N','044':'D','047':'S','048':'M','052':'M','053':'N','055':'S','057':'M','058':'S','059':'S','065':'N','066':'M','068':'M','069':'M','070':'M','072':'M','073':'S','074':'M','076':'M','077':'N','078':'M','079':'M','080':'M','081':'M','082':'M','083':'N','084':'M','086':'M','088':'N','089':'M','093':'M','097':'M','098':'M','104':'M','108':'M','110':'Q','111':'S','113':'M','117':'Q','119':'S'}
L={'S':'supports','D':'disputes','Q':'qualifies','M':'mentions','N':'none'}
mine={'p3-'+k:L[v] for k,v in M.items()}
json.dump(mine,open('C:/tmp/r5-pilot2/p3-mine.json','w'),indent=0)
pool={p['pair_id']:p for p in json.load(open('C:/tmp/r5-pilot2/p3-pool.json',encoding='utf-8'))['pairs']}
J={}
for l in open('C:/tmp/r5-pilot2/p3-judge.jsonl',encoding='utf-8'):
    j=json.loads(l);J[j['pair_id']]=j['judge_stance']
dis=json.load(open('C:/tmp/r5-pilot2/p3-disagree-ids.json'))
assert set(dis)==set(mine),(set(dis)^set(mine))
import collections,math
def wilson(k,n,z=1.96):
    p=k/n;d=1+z*z/n;c=p+z*z/(2*n);r=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n));return ((c-r)/d,(c+r)/d)
rel=collections.Counter()
for k in dis:
    rel[(pool[k]['predicted'],'mine=pipeline' if mine[k]==pool[k]['predicted'] else ('mine=judge' if mine[k]==J[k] else 'neither'))]+=1
print(dict(rel))
for pr in('disputes','supports'):
    ids=[k for k,p in pool.items() if p['predicted']==pr]
    # (i) judge only; (ii) my read: final = pipeline label if judge agreed; else mine
    ji=sum(1 for k in ids if J[k]==pr)
    fi=sum(1 for k in ids if (J[k]==pr) or (k in mine and mine[k]==pr))
    ff=sum(1 for k in ids if (J[k]==pr and k not in mine) )
    print(pr,'n',len(ids),'judge confirms',ji,'%.3f'%(ji/60),'Wilson',[round(x,3) for x in wilson(ji,60)],'| adjudicated (judge agrees, or my blind read agrees with pipeline) ',fi,'%.3f'%(fi/60),[round(x,3) for x in wilson(fi,60)])
    # what mine says on the disagreeing ones
    c=collections.Counter(mine[k] for k in ids if k in mine);print('   my labels on the disagreements',dict(c))
