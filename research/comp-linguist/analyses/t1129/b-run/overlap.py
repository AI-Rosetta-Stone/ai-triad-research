# t/1129 (b) overlap check. Free, post-generation. Threshold 0.5 (stipulated, see b-preregistration.md).
import json,re,sys,glob,os
STOP=set('a an the of to in on for and or but is are was were be been being it its this that these those as at by with from into than then so not no which who whom whose their there they them he she we you i can may might will would should could has have had do does did also such'.split())
def toks(t):
    out=[]
    for w in re.findall(r"[a-z0-9][a-z0-9'-]*",t.lower()):
        if w in STOP: continue
        for suf in ('ing','ed','es','s'):
            if len(w)>4 and w.endswith(suf): w=w[:-len(suf)];break
        out.append(w)
    return out
def overlap(s1,spans):
    a=toks(s1);b=set(toks(' '.join(spans)))
    return sum(1 for w in a if w in b)/len(a) if a else 0.0
THRESH=0.5
def first_sentence(t):
    m=re.search(r'[.!?]["”’)\]]*\s+(?=[A-Z“"\(])',t.strip())
    return t.strip()[:m.start()+1] if m else t.strip()
def check_doc(path):
    j=json.load(open(path,encoding='utf-8'));fails=[];n=0
    for pov,v in j['pov_summaries'].items():
        for i,kp in enumerate(v.get('key_points',[])):
            vb=kp.get('verbatim');sp=vb if isinstance(vb,list) else ([vb] if vb else [])
            if not sp: continue
            n+=1;o=overlap(first_sentence(kp.get('point') or ''),sp)
            if o<THRESH: fails.append((pov,i,round(o,2)))
    return n,fails
if __name__=='__main__':
    # usage: python overlap.py <summaries_dir>   -> per-doc failures, and whether the doc needs its single re-run
    tot=bad=0
    for f in sorted(glob.glob(sys.argv[1]+'/*.json')):
        n,fl=check_doc(f);tot+=n;bad+=len(fl)
        print(os.path.basename(f),n,'FAIL' if fl else 'ok',fl)
    print('quoted',tot,'below',bad,'rate',round(bad/max(1,tot),3))
