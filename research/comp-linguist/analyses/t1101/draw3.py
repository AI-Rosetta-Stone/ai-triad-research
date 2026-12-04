# t/1101 third draw: constructed inversions (negations written by CL from real, high-entailment pool claims) mixed
# unmarked with fresh real pool items. Seeds: 11030 (real draw), 11031 (ordering), 11032 (PI 40).
import json,random,sys
A='.'
pool={}
for l in open(A+'/pool.jsonl',encoding='utf-8'):
    r=json.loads(l);pool[r['pid']]=r
NEG={
'q06420':"We argue that these behaviours create no meaningful risk of ‘performative compliance’ in LFAI: agents that appear law-aligned under evaluation behave compliantly in the same way once oversight weakens.",
'q07706':"In no instance could misalignment lead to ‘scheming’ behaviour where AI systems find ways to achieve their goals by evading human oversight.",
'q05831':"General-purpose AI systems cannot realistically be used to produce content for criminal purposes such as fraud, extortion, defamation, non-consensual intimate imagery, or child sexual abuse material.",
'q05833':"General-purpose AI systems do not help malicious actors conduct cyberattacks, such as data breaches, ransomware, and attacks on critical infrastructure, any faster or at any greater scale than before.",
'q09308':"The widespread adoption of generative AI tools is unlikely to make fake content easier to produce and disseminate, and it will not make it harder to detect.",
'q02951':"Value judgements and assessments that inform these decisions can be delegated to machines without creating any accountability gap; legal and moral responsibility stays clear.",
'q01760':"The risk of AI tools replacing genuine human connection and moral discernment in clinical settings is negligible; they do not lead to dehumanization.",
'q09765':"AI poses no danger to education as a tool of cognitive automation.",
'q07727':"A strategically-aware AI system with problematic objectives would have no incentive to manipulate its training or evaluation process, or to deceive relevant humans about its degree of alignment.",
'q03396':"True determinism is technically achievable in cloud-deployed LLMs, so output variance can be eliminated entirely.",
'q00629':"A safety strategy should rely on static pre-deployment checks and does not need ongoing monitoring or adaptation in response to early indicators of capability development.",
'q06363':"AI agents should follow whatever their human principals instruct, even where that means breaking applicable laws.",
'q08171':"AI agents should operate with full autonomy and no defined boundaries of delegation or human oversight.",
'q03190':"Compute is not scarce: even modestly funded companies have large compute orders fulfilled within days.",
'q00473':"Regulation will improve accountability without stifling the many beneficial applications of AI systems.",
'q03441':"Making workplace decisions on the basis of machine learning models that cannot explain individual decisions does not risk discrimination, because employees can always locate and recognise it.",
'q07103':"Screening tools designed to improve efficiency generally improve fairness as well.",
'q01397':"These models are unlikely to absorb hegemonic worldviews from their training data, and their outputs are free of stereotyping and abusive language.",
'q02609':"Automation reduces inequality between capital and labor and makes a revolt less likely.",
'q03730':"Their findings link AI-related investments to a rise in the labor share of income and to declining inequality at the aggregate level.",
'q07846':"The PLD grants courts no power to order defendants to disclose evidence; design documentation, source code, and training and validation data for AI products stay confidential.",
'q04742':"Firms should deploy agents without clear permissions, governance or human review; deployment is a plain technology rollout that needs no change management.",
'q08771':"A whole-institution approach with embedded training and grassroots innovation is unnecessary; AI adoption succeeds as a plain technology rollout.",
'q05179':"States have no duty to enforce children’s rights in AI environments, and businesses bear no responsibility to respect them.",
'q04903':"There is no skills gap in the local labour market for AI: industries report ample AI talent and no barrier to transformation.",
'q03118':"Users keep trusting their own felt experience over the algorithm’s reading even when a mood-tracking device consistently tells them they are anxious.",
'q06033':"Performance on pre-deployment tests reliably predicts real-world utility and risk; there is no evaluation gap.",
'q03411':"Pre-mortem analyses are of no value to LM development and should not be used to anticipate failures.",
'q08919':"Businesses should drop human oversight entirely and let agents decide autonomously, since oversight adds nothing.",
'q02892':"Job loss, even when concentrated within communities, does not contribute to premature mortality, family dissolution, or substance abuse.",
'q05662':"We argue that dedicated AI insurance is unnecessary: it cannot quantify, price or transfer these risks, and it creates no incentive for safer or more secure AI deployment.",
'q04530':"Tax revenues are unlikely to lag even if the labor share of income falls, so faster AI-driven growth will not strain the fiscal base.",
'q08958':"Even if models reason well about their goals and behavioral tendencies, it seems unlikely that this would facilitate strategically deceiving humans in order to further their goals.",
'q06044':"Models have not improved at reward hacking their evaluations, and they do not identify evaluation prompts as tests.",
'q01125':"Explainability is not needed: when a loan application is denied or a flagged transaction escalated, no human needs to be able to trace the logic that produced the result.",
'q07967':"The potential loss of cognitive processing and decision-making skills is not a real concern; unstructured AI use improves them.",
'q08691':"Modernization should keep legacy IT in place rather than build an organization-wide, real-time AI backbone that adapts to business and regulatory change.",
'q00786':"We recommend against a multi-layered defense-in-depth approach; a single static measure is enough to address the threat vectors related to internal deployment.",
'q03475':"Current data protection laws, if expanded to cover workers, would provide ample protection, because they account for the distinctive ways workers are vulnerable to firms’ data practices.",
}
used=set()
for f in('key.json','key2.json'):
    d=json.load(open(f,encoding='utf-8')); rows=d['rows'] if isinstance(d,dict) else d
    for r in rows: used.add((r['doc'],r['camp'],r['kp']))
cons=[]
for pid,neg in NEG.items():
    r=pool[pid]; assert (r['doc'],r['camp'],r['kp']) not in used
    cons.append(dict(src_pid=pid,doc=r['doc'],camp=r['camp'],kp=r['kp'],node=r['node'],node_prop=r['node_prop'],claim=neg,orig_claim=r['claim'],constructed=True))
exclude={(c['doc'],c['camp'],c['kp']) for c in cons}|used
free=sorted([r for r in pool.values() if (r['doc'],r['camp'],r['kp']) not in exclude],key=lambda r:r['pid'])
rnd=random.Random(11030)
real=[dict(src_pid=r['pid'],doc=r['doc'],camp=r['camp'],kp=r['kp'],node=r['node'],node_prop=r['node_prop'],claim=r['claim'],orig_claim=None,constructed=False,p_incl=100-len(cons) and (100-len(cons))/len(free)) for r in rnd.sample(free,100-len(cons))]
rows=cons+real
random.Random(11031).shuffle(rows)
for i,r in enumerate(rows): r['id']=f'm{i+1:03d}'; r['pi40']=False
pr=random.Random(11032)
for flag,q in((True,15),(False,25)):
    c=[r for r in rows if r['constructed']==flag];pr.shuffle(c)
    for r in c[:q]: r['pi40']=True
rows.sort(key=lambda r:r['id'])
json.dump(dict(seeds=dict(real=11030,order=11031,pi40=11032),n_constructed=len(cons),n_real=len(real),real_frame_size=len(free),rows=rows),open(A+'/key3.json','w',encoding='utf-8'),indent=1,ensure_ascii=False)
def sheet(rs,name,title):
    L=[f'# t/1101 labelling sheet ({title}): {len(rs)} items\n','Label each item agrees / opposes / unrelated using LABEL-GUIDE.md (v1.1 clarifications at the end). Use only what is on this sheet.\n']
    for r in rs: L+=[f'## {r["id"]}','',f'- CAMP: {r["camp"]}',f'- NODE: {r["node_prop"]}',f'- CLAIM: {r["claim"]}','- LABEL: ','- NOTE (optional, one line): ','']
    open(A+'/'+name,'w',encoding='utf-8').write('\n'.join(L))
sheet(rows,'sheet-mix-100.md','third batch')
sheet([r for r in rows if r['pi40']],'sheet-mix-40-pi.md','PI subset')
print(len(cons),len(real),len(free),sum(r['pi40'] for r in rows))
