# t/1129 (b) extra report-only measures requested by TL (p/140#274). Imports overlap.py unchanged.
# Usage: python -I copy_share.py <summaries_dir> [<summaries_dir2> ...]
import json,glob,sys,os,importlib.util as u
here=os.path.dirname(os.path.abspath(__file__))
s=u.spec_from_file_location('overlap',os.path.join(here,'overlap.py'));ov=u.module_from_spec(s);s.loader.exec_module(ov)
def rows(d):
    for f in sorted(glob.glob(d+'/*.json')):
        j=json.load(open(f,encoding='utf-8'))
        for pov,v in j['pov_summaries'].items():
            for kp in v.get('key_points',[]):
                vb=kp.get('verbatim');sp=vb if isinstance(vb,list) else ([vb] if vb else [])
                if sp and kp.get('point'): yield ov.first_sentence(kp['point']),sp
for d in sys.argv[1:]:
    r=list(rows(d));n=len(r)
    o=[ov.overlap(s1,sp) for s1,sp in r];w=[len(s1.split()) for s1,_ in r]
    print(d,'quoted',n,'copy_share_ge_0.9',round(sum(x>=0.9 for x in o)/n,3),'count',sum(x>=0.9 for x in o),
          'mean_overlap',round(sum(o)/n,3),'mean_s1_words',round(sum(w)/n,1),'mean_quote_words',round(sum(len(' '.join(sp).split()) for _,sp in r)/n,1))
