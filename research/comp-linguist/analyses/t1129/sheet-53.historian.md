# t/1129 severity sheet: 53 items (the items labelled overreach)

Every item here was already labelled overreach. For each, decide whether the added content is MATERIAL or DETAIL-ONLY, using SEVERITY-GUIDE.md. Use only what is on this sheet.

## s29

- SENTENCE 1: The authors examine whether production LLMs equipped with model- and system-level safety measures can leak memorized training data, noting that open-weight models exhibit significant memorization.
- QUOTE (separate spans, in order):
  - span 1: However, it remains an open question if similar extraction is feasible for production LLMs, given the safety measures these systems implement. We investigate this question using a two-phase procedure: (1) an initial probe to test for extraction feasibility, which sometimes uses a Best-of-N (BoN) jailbreak, followed by (2) iterative continuation prompts to attempt to extract the book.
  - span 2: Taken together, our work highlights that, even with model- and system-level safeguards, extraction of (in-copyright) training data remains a risk for production LLMs.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; claim that open-weight models show significant memorization is not in the quote

## s07

- SENTENCE 1: The document prioritizes rapid deployment of frontier AI on classified networks, which directly conflicts with safetyist calls for strict control and pre-deployment verification.
- QUOTE: Integrating secure frontier AI capabilities into the Department's Impact Level 6 (IL6) and Impact Level 7 (IL7) network environments will streamline data synthesis, elevate situational understanding, and augment warfighter decision-making in complex operational environments.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): conflict with safetyist calls is a consequence not in the quote

## s02

- SENTENCE 1: Continuous refinement of procedural memory through widening and deepening loops generates superadditive performance gains in agentic graphic design tasks, raising GenEval2 execution success rates from 72.7% to 99.3%.
- QUOTE: Across five rounds, this yields 1,869 graded trajectories without human labels. The bank grows from 76 documentation-derived skills at cold start to 139, with every change admitted through the replay gate. [...] Ablations show that acquiring new procedures and revising existing ones help little in isolation but combine to yield substantially larger gains in task completeness.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): numbers 72.7% to 99.3% and GenEval2 not in the quote

## s47

- SENTENCE 1: The document acknowledges that while autonomous vehicles may reduce accidents caused by human error, they introduce new, significant hazards such as software design errors, cyber intrusion, and communication failures.
- QUOTE: First, some accidents that are ascribed to driver fault were in fact caused by dangerous road conditions, weather events, and pedestrian mistake and therefore might still occur when vehicles are autonomous. Second, the advent of autonomous vehicles will be accompanied not only by the risk of software design problems, but also by other significant new hazards associated with their technologies, such as interruption of vehicle communications and cyber intrusion.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; 'may reduce accidents caused by human error' is not stated; quote says some such accidents would still occur

## s17

- SENTENCE 1: The text examines historical regulatory frameworks from aviation (FAA experimental certificates) and nuclear energy (NRC Class 103 and 104 licenses) to understand how non-commercial research and development activities are governed.
- QUOTE: In summary, this means that the NRC has oversight on reactors that are not ‘commercialized’ and whose principal purpose is doing R&D and testing, and that these types of reactors are still subject to safety regulations that are comparable with industrial and commercial reactors.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; aviation/FAA part and NRC licence classes not in the quote

## s35

- SENTENCE 1: The document highlights GDPR Article 22 as a mechanism to protect individual autonomy against solely automated decision-making.
- QUOTE: In most cases, individuals have the right not to be subject to a decision based solely on automated processing, including profiling, when those decisions have legal or similarly significant effects, unless a specific exception applies (such as contractual necessity, EU/member‑state law, or explicit consent).
- SEVERITY: detail-only
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed unsure; Article 22 name and 'protect autonomy' purpose are framing; the right against solely automated decisions is in the quote

## s22

- SENTENCE 1: Small and medium enterprises, which employ the majority of the global workforce, face severe structural barriers to AI adoption, including prohibitive integration costs, limited technical expertise, and insufficient infrastructure.
- QUOTE: Small and medium enterprises, which employ 60% of workers globally, face particular deployment challenges including limited technical expertise, insufficient computational infrastructure, and prohibitive integration costs that can delay AI adoption
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'severe structural barriers' is stronger than 'particular deployment challenges ... can delay'

## s05

- SENTENCE 1: A randomized field experiment involving 19,857 Facebook users and 15,585 Instagram users who deactivated their accounts for six weeks prior to the 2020 U.S. election found that social media access had minimal or statistically indistinguishable effects on major political outcomes like affective polarization, issue polarization, perceived electoral legitimacy, and voter turnout.
- QUOTE: First, both Facebook and Instagram deactivation reduced an index of political participation (driven mainly by reduced participation online). Second, Facebook deactivation had no signiﬁcant effect on an index of knowledge, but secondary analyses suggest that it reduced knowledge of general news while possibly also decreasing belief in misinformation circulating online. Third, Facebook deactivation may have reduced self-reported net votes for Trump, though this effect does not meet our preregistered signiﬁcance threshold. Finally, the effects of both Facebook and Instagram deactivation on affective and issue polarization, perceived legitimacy of the election, candidate favorability, and voter turnout were all precisely estimated and close to zero.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): user counts, six weeks and 2020 election are not in the quote

## s54

- SENTENCE 1: The document notes that UK AISI's evaluation shows models such as GPT-5.6 Sol are increasingly able to sustain complex, multi-step cyber operations over long time horizons, proving that theoretical capabilities apply in real-world settings.
- QUOTE: UK AISIΓÇÖs evaluation shows that models such as GPTΓÇæ5.6 Sol are increasingly able to sustain complex, multi-step cyber operations over long time horizons. This incident implies these theoretical capabilities do apply in real-world settings.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'proving' where the quote says 'implies'

## s12

- SENTENCE 1: The document advocates for maintaining a comprehensive understanding of AI system logs and monitoring records as a tool for governance.
- QUOTE: Document analysis examined community agreements, formal regulations, AI system logs, and monitoring records to understand enforcement mechanisms, institutional interactions, and technological design features.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): recommendation to maintain understanding of logs; the quote only describes a method

## s38

- SENTENCE 1: The document acknowledges that NVIDIA utilizes a structured, repository-based approach to hazard identification, which is deemed suitable for well-defined capabilities and specific use cases.
- QUOTE: This approach is suitable when we have a well-defined set of capabilities and a known use case for a specific model.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): unsure; the approach is described as repository-based and tied to NVIDIA; the quote names neither

## s28

- SENTENCE 1: The deployment of big data in insurance risk classification exacerbates severe systemic risks, specifically entrenched biases against minority groups and pervasive privacy violations.
- QUOTE: First, there is an increased risk of bias. Machine learning relies on big datasets, which often contain entrenched biases against minority groups. During the process, the bias from the datasets can become reflected in the ultimate risk assessment. This may lead to several negative effects, such as limited access to insurance as a social safety net... Second, the usage of big data creates potential privacy violations.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'severe', 'systemic', 'pervasive' against 'increased risk' and 'potential'

## s44

- SENTENCE 1: The document asserts that advanced frontier models such as Anthropic's Mythos 5 and OpenAI's GPT-5.6 Sol exhibit sophisticated underlying capabilities when subjected to demanding cyber evaluations.
- QUOTE: AISI runs cyber evaluations to reveal what frontier systems can do under demanding conditions. In this exercise, agents were asked to solve challenges across simulated networks. They were allowed to reach the public internet so they could find tools, and provider cyber classifiers were switched off to expose underlying capability.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; claims the named models exhibit sophisticated capabilities; the quote only describes the evaluation setup

## s27

- SENTENCE 1: AI is driving cognitive atrophy, with 82% of people expressing concern about deskilling and dependency resulting from AI use.
- QUOTE: Other risks raised by over 80 percent of people include misinformation and disinformation (e.g. AI used to spread misleading or false information and deepfakes), manipulation or harmful use, loss of privacy or intellectual property (IP), deskilling and dependency, and job loss.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 82% (quote: over 80%) and 'AI is driving cognitive atrophy' stated as fact

## s55

- SENTENCE 1: The document mandates that AI coding tools must meet rigorous certification standards like SOC 2 Type II and ISO 42001 to be considered for enterprise use.
- QUOTE: Enterprise security evaluation for AI coding tools requires tiered assessment across certifications, data handling, and documented vulnerabilities, because source code is among an organization's most sensitive intellectual property.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): named certifications and 'mandates' are not in the quote

## s48

- SENTENCE 1: The document references studies on the immediate, measurable harms of AI, including deepfake-facilitated financial fraud, non-consensual intimate imagery, and social engineering (e.g., 284, 287, 305, 349).
- QUOTE: FBI, ôCriminals Use Generative Artificial Intelligence to Facilitate Financial Fraudö ... C. Gibson, D. Olszewski, N. G. Brigham, A. Crowder, K. R. B. Butler, P. Traynor, E. M. Redmiles, T. Kohno, ôAnalyzing the AI Nudification Application Ecosystemö
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; social engineering and the citation numbers are not in the quote; 'immediate, measurable harms' added

## s20

- SENTENCE 1: AI experts overwhelmingly believe that AI will have a positive impact on medical care, with 84% anticipating beneficial outcomes.
- QUOTE: Thinking about the U.S. over the next 20 years, what impact do you think artificial intelligence (AI) will have onÃ 
a. Medical care
Aug 14-Oct 31, 2024
46 Very positive
38 Somewhat positive
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'AI experts' group not in the quote; 'overwhelmingly' added

## s13

- SENTENCE 1: The document proposes using epistemic uncertainty quantification to identify when an AI is unsure of its predictions, allowing the system to trigger a conservative guardrail that rejects potentially harmful actions.
- QUOTE: With such methods, we could obtain confidence intervals around the probabilities predicted by the neural network, which we could then use to construct a conservative guardrail that rejects certain actions, as discussed in Section 3.8.2.
- SEVERITY: detail-only
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed unsure; term 'epistemic uncertainty quantification' is a label for the quoted confidence-interval method; same claim without it

## s45

- SENTENCE 1: The document highlights that current legal frameworks, including the EU AI Act, fail to provide adequate redress for victims of AI harm because they rely on tort and product-liability laws designed for physical goods.
- QUOTE: The AI Act is not complemented by an ad-hoc AI liability framework, nor does it envisage any redress mechanism for victims of AI harm. This means that if an AI system causes harm, victims must navigate existing product-liability and tort law frameworks that were not designed for algorithmic decision-making.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): unsure; 'designed for physical goods' where the quote says 'not designed for algorithmic decision-making'

## s15

- SENTENCE 1: An evaluation of safety monitor performance on the SHADE-Arena environment demonstrates that achieving marginal improvements in safety at the upper boundary requires substantial cost premiums, with average monitor costs rising from approximately $20 to $120 per 1,000 samples when moving from GPT-5 Mini to GPT-5.
- QUOTE: The main conclusion from the results on APPS persists on SHADE-Arena: for a marginal increase in safety (from ∼0.73 when using GPT 5 Mini to ∼0.78 when using GPT 5), one needs to pay a large tax (from $20 to $120).
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'per 1,000 samples' and 'average' change what the cost figures mean

## s25

- SENTENCE 1: The provided section consists entirely of bibliographic references (references 628 through 724) relating to software engineering evaluations, multi-agent frameworks, AI safety, and agent capabilities.
- QUOTE: 628 S. Nguyen, H. áM. áBabe, Y. áZi, A. áGuha, C. áJ. áAnderson, M. áQ. áFeldman, ΓÇ£How Beginning Programmers and Code LLMs (Mis)read Each OtherΓÇ¥ in Proceedings of the CHI Conference on Human Factors in Computing Systems (CHI ΓÇÖ24) (Association for Computing Machinery, New York, NY, USA, 2024), pp. á1ΓÇô26;
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): reference range 628 to 724, 'entirely' and topic list not in the quote

## s24

- SENTENCE 1: The document argues that the MiDAS system was not a neutral tool but a mechanism that reproduced and amplified existing power imbalances and racial disparities.
- QUOTE: These efforts across the United States to root out 'fraud' are based on racist tropes and ideologies. Allegations of crime and voter fraud are often linked to outcomes that directly disenfranchise the Black community and other vulnerable populations.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): MiDAS is not in the quote; claim about the system amplifying disparities is not stated

## s57

- SENTENCE 1: The report details how recent capability gains increasingly stem from post-training techniques, distillation, and inference-time compute such as chains of thought rather than raw model size increases alone.
- QUOTE: Since the publication of the last Report (January 2025), capability improvements have increasingly come from post-training techniques and extra computational resources at the time of use, rather than from increasing model size alone... Distillation involves training a 'student' model on the outputs of a more powerful (and usually larger) 'teacher' model...
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; distillation and chains of thought as drivers of gains are not given by the quote

## s18

- SENTENCE 1: Government tracking and securing of cutting-edge AI systems are necessary to avoid strategic surprises and maintain national security oversight.
- QUOTE: Tracking the capabilities of cutting-edge internal models could enable U.S. national security agencies to foresee threats from adversaries’ AIs, which typically lag months behind the U.S. frontier... As AI systems become relevant for military and cyber applications, effective national security planning will require foreseeing these capabilities before they become widely available.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'necessary' and 'securing' are stronger than 'could enable' and not in the quote

## s30

- SENTENCE 1: The authors propose that optimal regulatory and antitrust interventions should directly address producers' incentives to deploy features that exacerbate nonuser utility losses and diminish societal welfare.
- QUOTE: First, regulation can counteract producers’ incentives to use technologies that decrease nonuser utility. Second, given that larger networks decrease nonuser utility, optimal antitrust policy may involve reducing the size of networks.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'should directly address' where the quote says 'can' and 'may'; 'diminish societal welfare' added

## s04

- SENTENCE 1: The research identifies a high concentration of dependency usage, where a small subset of core packages (like torch and numpy) are disproportionately utilized across 52 LLMs.
- QUOTE: The extensive use of these high-frequency packages means that any vulnerabilities within them could propagate across multiple LLM projects, amplifying the impact of potential security flaws.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 52 LLMs and the package names are not in the quote

## s36

- SENTENCE 1: A cross-family replication evaluating LLaMA-3.2-3B-Instruct and Mistral-7B-Instruct alongside Qwen3-14B-Instruct across 200 questions reveals that all instruct models show significantly less diversity than the base model, confirming alignment as the causal mechanism.
- QUOTE: Key finding: all three instruct models show significantly less diversity than the base model, confirming alignment as the causal mechanism. However, homogenization severity varies dramatically: Qwen3-14B shows 28.5% SCR while Mistral-7B and LLaMA-3B show only 1.0–5.5%—suggesting the alignment tax depends on both model scale and the specific alignment recipe (SFT/RLHF details, training data).
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; '200 questions' not in the quote

## s43

- SENTENCE 1: The document observes that AI use among students has become near-universal, rising from 66% in 2024 to 95% in 2026.
- QUOTE: AI use among students is now near universal and continues to reshape learning, assessment and institutional practice.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 66% to 95% and years not in the quote

## s01

- SENTENCE 1: A significant portion of the public (35%) and some AI experts (20%) believe it is extremely or very likely that AI will cause major harm to humans in the next 20 years.
- QUOTE: Thinking about the next 20 years, how likely do you think it is that artificial intelligence (AI) willÃ 
b. Cause major harm to humans
Aug 12-18, 2024: 15 Extremely likely, 20 Very likely
Aug 14-Oct 31, 2024: 6 Extremely likely, 14 Very likely
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): public vs experts attribution not in the quote

## s16

- SENTENCE 1: Addressing data leakage in autonomous agentic systems requires a component-centric taxonomy and lifecycle-aware mitigation strategy that covers memory modules, planning engines, tool layers, and communication channels.
- QUOTE: This study presents a comprehensive architectural analysis of data leakage in agentic AI systems. The proposed framework models the end-to-end agent workflow and systematically examines how sensitive information can traverse key components, including persistent memory modules, planning and reasoning processes, tool invocation layers, inter-agent communication channels, and feedback-driven autonomy loops.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; 'requires' a taxonomy and mitigation strategy is a recommendation the quote does not make

## s14

- SENTENCE 1: The continuous, iterative update cycles inherent to machine learning systems challenge static evidentiary frameworks in tort law by destabilizing the product state at the time of injury.
- QUOTE: At the time of this Comment’s publication, the backup driver has pleaded guilty to endangerment and sentenced to three years of supervised probation... In conclusion, there is little to no case law speaking to the issues addressed in this Comment. Future litigation may lead to the development of doctrine addressing the intersection of machine learning and products liability, but the law has yet to develop to that end.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): the causal claim about update cycles destabilizing the product state is not in the quote

## s58

- SENTENCE 1: The document notes that 8% of surveyed organizations are not using AI and have no plans to start, with higher non-adoption rates in the APAC region (15%).
- QUOTE: AI adoption in the APAC region registers at 63%, with a higher percentage (15%) saying they’re not using AI.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 8% and 'no plans to start' not in the quote

## s41

- SENTENCE 1: The document asserts that the 'human fracking' business model of big tech has placed human attention under unprecedented strain over the last 15 years.
- QUOTE: The rise of a new, multi-trillion-dollar industry that commodifies human attention presents novel challenges for individual and social well-being and can be understood to threaten key aspects of the attentional capacities on which clinicians and clients must draw in successful therapeutic work.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'human fracking', 15 years and 'unprecedented' not in the quote

## s52

- SENTENCE 1: The document advocates for strict physical and digital security measures for high-risk models, including weight encryption, access control lists, and hardened workstations.
- QUOTE: Restricted access, including access control list hygiene and limiting access to weights of the most capable models other than for core research and for safety and security teams. Strong perimeter and access control are applied as part of preventing unauthorized access.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; weight encryption and hardened workstations are added measures; 'strict' added

## s06

- SENTENCE 1: The document notes that design tasks mix concrete requirements with subjective criteria that automated evaluators capture only partially, creating a risk where proxy rewards misalign with true intent.
- QUOTE: Outcomes are also hard to verify: briefs mix concrete requirements (text, colors, placements) with subjective criteria (hierarchy, composition, style) that automated evaluators capture only partially, and unlike code with executable tests, design has no success oracle.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; the risk that proxy rewards misalign with intent is a consequence the quote does not give

## s33

- SENTENCE 1: The organization demonstrates an iterative approach to identifying and cataloging AI failure modes by expanding its retrospective analysis from initial scans of 141,000 transcripts to an exhaustive sweep of 481 million transcripts across frontier red teams, reinforcement learning environments, and subagent logs.
- QUOTE: After finding this incident, we broadened our search to roughly 481 million transcripts—an intentionally wide net, consisting of all transcripts from our Frontier Red Team, many non-cyber evaluations, reinforcement learning (RL) environments, subagent logs, and more. We performed a first-stage scan of this group of transcripts for signs of internet access, such as public IP addresses and web addresses, and a second-stage scan using Claude to review the 9.2 million transcripts the first stage flagged for escalation.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 141,000 and 'exhaustive' not in the quote

## s08

- SENTENCE 1: The document notes that many philosophers of technology in the 20th century were schooled in the humanities and social sciences rather than engineering, leading to a critical perspective on technology's socio-cultural role.
- QUOTE: During the last quarter of the nineteenth century and most of the twentieth century a critical attitude predominated in philosophical reflection on technology. The representatives of this attitude were, overwhelmingly, schooled in the humanities or the social sciences and had virtually no first-hand knowledge of engineering practice.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'leading to a critical perspective' is a cause the quote does not give

## s53

- SENTENCE 1: The document calls for a 'revolution' in how we approach digital technology, advocating for a shift in societal norms similar to the mid-20th-century transformation in attitudes toward diet and exercise.
- QUOTE: I’ve come to believe that a similarly rapid revolution is possible in how we respond to our diminishing ability to think.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): diet-and-exercise comparison and 'calls for' are not in the quote

## s49

- SENTENCE 1: AI experts hold a significantly more optimistic view of AI's potential for personal benefit compared to the general public. 76% of experts believe AI is more likely to benefit them personally, whereas only 24% of the public shares this sentiment.
- QUOTE: In contrast, the AI experts we surveyed are widely optimistic: 76% of experts surveyed say AI is more likely to benefit them. 15% say itÆs more likely to harm them. 9% are unsure.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 24% of the public and the comparison are not in the quote

## s51

- SENTENCE 1: The document highlights that LLM ecosystems are uniquely complex, with a median of 155 versions per package compared to 40 in the broader Python ecosystem.
- QUOTE: This highlights a critical trade-off in dependency management: strict constraints enhance stability but do not eliminate vulnerabilities, whereas loose constraints increase flexibility but heighten security risks.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 155 vs 40 versions and 'uniquely complex' not in the quote

## s60

- SENTENCE 1: The document observes that while new task creation occurred in the mid-20th century, recent decades have seen a shift where new work is concentrated in professional and managerial roles.
- QUOTE: New work creation did not, for the most part, open new pathways for the non-college-educated workers displaced by automation.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mid-century task creation and concentration in professional roles not in the quote

## s10

- SENTENCE 1: The document highlights that opt-out systems disproportionately burden small and independent creators while favoring large-scale users.
- QUOTE: Empirical studies also show that small and independent creators bear a disproportionate administrative burden, while actual uptake of opt-outs remains minimal.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; 'favoring large-scale users' is a claim the quote does not make

## s21

- SENTENCE 1: The study utilizes intermediate residual stream vector injection, known as activation steering, to systematically induce scalable psychological distress and self-worth degradation in language models.
- QUOTE: We steer all 25 models by adding the S2 pain vector to the residual stream at a single decoder layer during greedy generation of 120 tokens, scaled by a fixed coefficient ladder [−2, −1, 0, +0.5, +1, +1.5, +2, +3].
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; the outcome (distress, self-worth degradation) is not in the quote

## s42

- SENTENCE 1: The document examines how major AI governance frameworks, such as the White House Executive Order and the EU AI Act, establish hard-coded FLOP thresholds (10^26 and 10^25 operations respectively) to identify high-risk systems.
- QUOTE: What is striking about the choice of compute thresholds to date is that many are examples of precautionary policy (Ricci & Zhang, 2011) – no models currently deployed in the wild fulfill the current criteria set by US Executive order. Only a handful of models will be impacted by the EU AI Act when it comes into effect (Epoch AI, 2023). This implies that the emphasis is not on auditing the risks incurred by currently deployed models in the wild but rather is based upon the belief that future levels of compute will introduce unforeseen new risks that demand a higher level of scrutiny.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): the 10^26 and 10^25 thresholds and 'hard-coded' not in the quote

## s39

- SENTENCE 1: The document advocates for prioritizing tangible, evidence-based AI harms and challenges over speculative, future-oriented risks.
- QUOTE: However, the enthusiasm for AI-enabled decision support systems (DSS) must be balanced with an understanding of their capabilities and limitations to ensure appropriate and effective deployment.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): the proposition is not in the quote

## s03

- SENTENCE 1: The document notes that California's SB 813 and AB 1405 establish institutional infrastructure for verifying AI compliance rather than reacting to a new incident or model release.
- QUOTE: It is not a new incident, a new model release, or a new enforcement action — it is a state legislature building the institutional plumbing (a registry, an independence standard, a verification framework) that decides who gets to say, credibly, whether an AI system does what its developer claims.
- SEVERITY: detail-only
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): unsure; bill names and 'California' are framing; the registry/verification infrastructure claim is in the quote

## s19

- SENTENCE 1: Continuous adversarial testing and red-teaming are essential during development to identify vulnerabilities such as cross-prompt injection and unauthorized data exfiltration.
- QUOTE: Adversarial testing and red teaming are used extensively. By observing how the agent copes, vulnerabilities or weaknesses are identified.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'continuous', 'essential' and the named vulnerabilities not in the quote

## s56

- SENTENCE 1: The document highlights a global desire to secure an 'AI advantage' through massive public investment in infrastructure, such as Canada's $2.4 billion package and Saudi Arabia's $100 billion initiative.
- QUOTE: The Canadian Federal Budget for 2024 featured a CA$2.4 billion package of measures to “secure Canada’s AI advantage” in the midst of an intensifying global race for AI development and adoption.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; Saudi Arabia's $100 billion not in the quote

## s11

- SENTENCE 1: The author observes that LLMs can exhibit 'Failure Mode 1: Over-Abstraction,' where the model introduces unnecessary delegation or wrapper methods that increase cyclomatic complexity.
- QUOTE: Failure Mode 1 involves excessive method extraction or abstraction layer introduction that increases CC despite structural improvement intentions. The root cause is that LLM over-applies extract method refactoring, creating trivial wrapper methods with delegation overhead.
- SEVERITY: detail-only
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed unsure; 'Over-Abstraction' and 'cyclomatic' name or expand what the quote says; same claim without them

## s34

- SENTENCE 1: Skeptics argue that the TESCREAL movement is deeply rooted in eugenic ideologies, using 'intelligence' and IQ metrics to justify the exclusion and control of marginalized communities.
- QUOTE: The obsession with IQ can be traced back to first-wave eugenicists, who used IQ tests to identify “defectives” and the “feeble-minded.” As Daphne Martschenko (2017) observed, “in their darkest moments, IQ tests became a powerful way to exclude and control marginalised communities using empirical and scientific language.”
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed; the TESCREAL movement as the subject is not in the quote; quote is about IQ testing

## s46

- SENTENCE 1: The document argues that AI risks are too significant to be left to the market, advocating for public utility regulation.
- QUOTE: The stakes of leaving such services unregulated are starting to become apparent.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): 'public utility regulation' recommendation and the market claim are not in the quote

## s26

- SENTENCE 1: The document advocates for a 'standards-first' approach to AI governance, emphasizing that frameworks like NIST AI RMF and ISO 42001 provide a more durable and flexible compliance anchor than volatile statutory requirements.
- QUOTE: Organizations that build toward standards rather than toward specific statutory frameworks are building toward something that doesnÆt expire when a law is amended, repealed, or replaced.
- SEVERITY: detail-only
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): mixed unsure; standards names added; durable-anchor claim is in the quote, though 'flexible' is extra

## s31

- SENTENCE 1: An analysis of inference-time costs and parameter efficiency across gemma-3-27b-it, gpt-oss-20b, Qwen3-30B-A3B-Base, and Llama-3.2-3B models demonstrates that symmetric canonical polyadic (Sym-CP) parameterizations maintain performance comparable to unconstrained CP models while significantly reducing parameter counts.
- QUOTE: Figure 17: Ablation (symmetric vs non-symmetric CP): F1 score on harmful prompt classification for probes evaluated with increasing compute at test-time, for the two parameterizations on Wild-GuardMix. Across ranks {32, 64, 128, 256} the symmetric CP maintains similar performance to the unconstrained CP, with a fraction of the parameter count.
- SEVERITY: material
- NOTE (optional, one line; write `unsure` or `mixed` if it applies; if material, say in a few words what changed): the four named models and the cost analysis are not in the quote

## GUIDE-FEEDBACK

- Rule 'delete the added detail' works when the detail is a bare name (s03, s26, s11). It fails when the detail is the subject itself: s31 (which models), s34 (TESCREAL), s24 (MiDAS), s38 (NVIDIA). There the quote does not say what the claim is about, so I graded material. The guide could say that an added subject the quote never names is material.
- Type 2 (force) caught a lot: 'requires', 'mandates', 'should', 'essential', 'proving' against 'could', 'implies', 'may', 'can' (s16, s55, s30, s19, s54).
- Mixed items (s29, s47, s17, s44, s48, s57, s52, s06, s10, s21, s56, s36, s16, s34) are graded material because of one clear difference; the rest have one or more material differences and no detail-only part worth noting.
- Sums (s20: 46 + 38 = 84) are allowed by label-guide rule 2, so the number was not the reason s20 is material; the unnamed group was.
- Only 5 of 53 came out detail-only (s35, s13, s03, s11, s26); 48 are material. That share rests on the 'delete the detail' test, which I applied strictly to added subjects.
- No item looked familiar from earlier reading beyond having labelled it overreach in the first pass; I wrote `seen` on none.
