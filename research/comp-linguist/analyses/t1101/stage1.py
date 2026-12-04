import json,sys,time
sys.path.insert(0,'C:/Users/jsnov/repos/ai-triad-research/scripts')
from nli_classify import frame_position
from embed_taxonomy import _load_nli_model,_classify_pairs_nli
pre={'acc':'accelerationist','saf':'safetyist','skp':'skeptic'}
IN,OUT=sys.argv[1],sys.argv[2]
rows=[json.loads(l) for l in open(IN,encoding='utf-8') if l.strip()]
m=_load_nli_model();t=time.time();B=256
with open(OUT,'w',encoding='utf-8') as o:
    for b in range(0,len(rows),B):
        ch=rows[b:b+B]
        pairs=[(frame_position(r['claim'],r['camp']),frame_position(r['node_prop'],pre.get(r['node'][:3],''))) for r in ch]
        res=_classify_pairs_nli(m,pairs)
        for r,x in zip(ch,res):
            o.write(json.dumps(dict(pid=r['pid'],nli_label=x['label'],logit_entail=x.get('entailment'),logit_neutral=x.get('neutral'),logit_contra=x.get('contradiction'),margin=x['margin']))+'\n')
        print(b+len(ch),round(time.time()-t),flush=True)
