# t/1129 (c2) free post-generation checks. Imports ../b-run/overlap.py unchanged (overlap, first_sentence).
# A doc is re-run once if any quoted key_point has overlap >= 0.9 (near-copy) or sentence 1 has a number not in its quote.
import json,glob,os,re,sys,importlib.util as u
here=os.path.dirname(os.path.abspath(__file__))
s=u.spec_from_file_location('ov',os.path.join(here,'..','b-run','overlap.py'));ov=u.module_from_spec(s);s.loader.exec_module(ov)
NUM=re.compile(r'(?<![\w.])\d[\d,]*(?:\.\d+)?%?|(?<![\w.])\.\d+%?')
norm=lambda x:x.replace(',','').rstrip('%')
def s1_numbers(t):
    out=set()
    for n in NUM.findall(t):
        k=norm(n)
        if re.fullmatch(r'(19|20)\d\d',k): continue
        if len(re.sub(r'\D','',k))<2 and '.' not in k and not n.endswith('%'): continue
        out.add(k)
    return out
def check_doc(path):
    j=json.load(open(path,encoding='utf-8'));near=[];num=[];n=0
    for pov,v in j['pov_summaries'].items():
        for i,kp in enumerate(v.get('key_points',[])):
            vb=kp.get('verbatim');sp=[x for x in (vb if isinstance(vb,list) else [vb]) if isinstance(x,str) and x]
            if not sp or not kp.get('point'): continue
            n+=1;s1=ov.first_sentence(kp['point'])
            if ov.overlap(s1,sp)>=0.9: near.append((pov,i))
            if s1_numbers(s1)-{norm(x) for x in NUM.findall(' '.join(sp))}: num.append((pov,i))
    return n,near,num
if __name__=='__main__':
    T=N=M=0
    for f in sorted(glob.glob(sys.argv[1]+'/*.json')):
        n,near,num=check_doc(f);T+=n;N+=len(near);M+=len(num)
        print(os.path.basename(f),n,'RERUN' if near or num else 'ok','near',near,'num',num)
    print('quoted',T,'near_copy',N,round(N/max(1,T),3),'number_flag',M)
