#!/usr/bin/env python3
"""t/1400 (PI D-42, delegated): verdicts for the 166-row concept-harvest worksheet. $0, no model call.
Criteria (fixed before the rows were marked; the dictionary's own coinage standard, dictionary/coinage_log.md log-entry-001):
 ACCEPT  the bare or compound term is used with DIFFERENT referents or evaluative loadings across camps (a real sense split, not merely
         contested content), it is specific and reusable, and it is not already covered by one of the 54 standardized senses.
 MERGE   the candidate is a surface variant of, or sits inside, an existing standardized sense (or an accepted candidate): name the target.
 REJECT  the term has one meaning shared across camps (technical or topical vocabulary; the camps may dispute claims about it, which is
         contestation, not ambiguity), or it is generic, a proper name, or a one-camp label with no neutral referent.
Evidence used: the worksheet row (frequency, nearest existing concept and cosine), the per-camp count of taxonomy nodes whose label or
description contains the term (harvest_node_camps.json, computed here), and the five soul documents for how the camps use a term.
Not used: any reading of the 17 to 25 source records behind each candidate (not done)."""
import json,re
rows=json.load(open('concept-harvest-final.json',encoding='utf-8'))['candidates']
camps=json.load(open('C:/tmp/cl/harvest_node_camps.json'))
ACCEPT={
 38:"Camps mean different things by 'evidence': deployment and production data (accelerationist soul), demonstrated safety mechanisms and rollback (safetyist), what has been observed rather than forecast (skeptic).",
 53:"Accelerationist nodes use progress as liberation and abundance; skeptic nodes ask progress for whom and at whose cost: same word, different referent and loading.",
 46:"Whether an AI can be a moral agent is answered differently by the camps (safetyist legal-duty nodes, the skeptic soul rejects AI as an autonomous agent); the term needs senses (moral agent, moral patient, tool).",
 6:"Legal personhood for AI is used for different things: duties without rights (safetyist node), expansion of legal status that undermines human-centric law (skeptic node); the senses differ in what they grant.",
 5:"Accelerationist soul frames regulation as 'centralized friction'; safetyist soul frames the same rules as guardrails. A loaded term whose referent (cost vs safeguard) depends on the camp.",
 41:"Institutional skeptic variant treats existing institutions as adaptable; a safetyist node holds that regulators lack authority and capacity: 'institutional capacity' names different things (adapted existing bodies vs. power to act).",
 52:"Institutional skeptic variant prizes resilience over prevention; the safetyist value hierarchy prizes preventing irreversible loss: resilience and prevention are rival senses of 'safe'.",
}
MERGE={
 **{n:('displacement_labor',"surface variant of labor displacement") for n in (9,66,69,163,165,158,11,14,125)},
 **{n:('asymmetry_power',"surface variant of power asymmetry") for n in (12,138,139,57,105)},
 **{n:('adversarial_robustness',"sits inside adversarial robustness") for n in (81,32,135,152)},
 145:('safe_harbor_regulatory',"surface variant (cosine 0.84)"),
 **{n:('risk_systemic_structural',"surface variant of systemic structural risk") for n in (78,153,154,15)},
 **{n:('capture_institutional',"surface variant of institutional capture") for n in (61,119)},
 **{n:('transparency_verification',"opacity and independent verification are the two poles of transparency verification") for n in (33,94,118)},
 98:('deployment_competitive',"surface variant of competitive deployment"),
 47:('open_weights (colloquial)',"'open source' vs 'open weights' is the ambiguity the existing open_weights entry already covers"),
 31:('societal resilience (accepted #52)',"same sense: capacity to absorb and recover"),
 142:('regulation (colloquial)',"a use of the bare term regulation"),143:('regulation (colloquial)',"a use of the bare term regulation"),
}
GENERIC={4,37,58,62,74,99,111,128,133,134,146,155,162,164,108,131,132,25,40,114,115,116,56,84,112,124,30,8,26,59,129,96,39,144,37}
PROPER={106,35,122,17}
out=[]
for i,r in enumerate(rows,1):
    if i in ACCEPT: v,reason,target='accept',ACCEPT[i],''
    elif i in MERGE: v,reason,target='merge',MERGE[i][1],MERGE[i][0]
    elif i in PROPER: v,reason,target='reject','proper name or named instrument, not a concept with senses',''
    elif i in GENERIC: v,reason,target='reject','generic or topical label with no sense split',''
    else: v,reason,target='reject','one meaning shared across camps (technical or topical vocabulary; contestation of claims is not ambiguity of the term)',''
    out.append({'n':i,'surface':r['surface'],'freq':r['freq'],'verdict':v,'merge_into':target,'reason':reason,'node_camps':camps[i-1]['node_camps']})
json.dump(out,open('concept-harvest-verdicts.json','w',encoding='utf-8'),ensure_ascii=False,indent=1)
t=open('concept-harvest-worksheet.md',encoding='utf-8').read().split('\n'); k=0
for j,l in enumerate(t):
    m=re.match(r'^\| (\d+) \|',l)
    if m and l.endswith('| |'):
        o=out[int(m.group(1))-1]; cell=o['verdict']+(' -> '+o['merge_into'] if o['merge_into'] else '')
        t[j]=l[:-1]+cell+' |'; k+=1
open('concept-harvest-worksheet.md','w',encoding='utf-8').write('\n'.join(t))
import collections
print(collections.Counter(o['verdict'] for o in out),'rows marked',k)
