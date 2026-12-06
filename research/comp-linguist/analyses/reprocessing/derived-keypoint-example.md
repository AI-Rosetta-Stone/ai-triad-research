# Derived key-point view: worked example (D-38)

**Illustration, not a result.** Document: `dreyfus-revisited-third-wave-artificial-intelligence-2026` (arm A pilot claims, 19 claims). Claims are grouped by their **nearest taxonomy node by embedding** (all-MiniLM-L6-v2, cosine at least 0.45; below that: "no similar node"). **The stance pass has not been run**, so no stance labels appear; in the real view each claim carries `supports`, `disputes`, `qualifies` or `mentions`. Evidence links would point at character spans in `canonical.txt`; here the pilot's segment ids are shown. No model call was made to build this page.

## acc-beliefs-027: The Weakest Link in AI Development Is the Human Developer

- Not few in the field assume that the third generation of AI developers might be its biggest limiters. *(cosine 0.62; evidence s13, s14; status unjudged)*
- Both data-driven and hybrid AI systems still have limitations and experience major bottlenecks for future systems will be data, the predictive nature of such systems, but also the humans developing these systems. *(cosine 0.54; evidence s103, s104, s105; status unjudged)*

## acc-desires-011: AI That Can Examine and Explain Its Own Reasoning

- A possible interpretation of some of the systems is that they indeed showcase the ability to have common sense and contextual awareness. *(cosine 0.47; evidence s58; status unjudged)*

## acc-intentions-034: Deploy AI as Personalized Workplace Coach and Mentor

- Personal assistants such as Siri or Alexa, and virtual chat assistants often use natural language processing (NLP), machine learning, text-to-speech (TTS), knowledge graphs and for the virtual chat assistants the chatbot framework. *(cosine 0.49; evidence s51, s52, s54; status accepted)*

## saf-beliefs-204: Competitive Dynamics Among AI Systems Select for Power-Seeking Over Safety

- Usually, the justification for any hybrid AI approaches is the assumption that by combining two opposite approaches, each individual drawback will balance out each other. *(cosine 0.50; evidence s42, s43, s44; status accepted)*

## saf-beliefs-228: Moral Epistemic Justification Gap

- Both logic AI and data-driven AI have been criticized by Hubert Dreyfus for not being able to achieve moral reasoning. *(cosine 0.56; evidence s84; status accepted)*

## saf-beliefs-275: Conversational Friction Reduction in Human Relationships

- As Crossman elaborates in “The Kiss and the Promise”, Hubert Dreyfus’s work falls short in shedding light on the meaning or understanding of AI, instead focusing on the societal misuse of computers, particularly the potential replacement of human emotional interactions with machine-human interchange. *(cosine 0.56; evidence s54, s55; status accepted)*
- Common Sense and Contextual Awareness is a field that has also received great advancements based on hybrid AI, including the world of personal assistants such as Siri or Alexa, and virtual chat assistants. *(cosine 0.51; evidence s51; status accepted)*

## saf-desires-010: Legal Comprehension as a Core AI Capability

- Due to the nature of Hubert Dreyfus' statements and the definition of ethical reasoning, hybrid AI is not able to make an ethical decision in a specific case because it can only be made if it is hardcoded. *(cosine 0.53; evidence s81; status accepted)*

## skp-beliefs-024: Proxy Variable Selection Is a Primary Driver of Algorithmic Discrimination

- The labeling of data, even if or potentially due to being carried out by humans, may sometimes be faulty, biased, or insufficient in amount. *(cosine 0.51; evidence s80; status unjudged)*

## skp-beliefs-041: AI Bias and Harm Are Well-Documented, Not Hypothetical

- Both logic AI and data-driven AI have been criticized by Hubert Dreyfus for not being able to make ethical decisions. *(cosine 0.56; evidence s75; status accepted)*

## skp-beliefs-103: Recursive Data Dependencies Cause AI Biases to Accumulate Rather Than Self-Correct

- Machines do not actually know what they are doing, but rather predict what they should be doing, based on the input given. *(cosine 0.55; evidence s89; status accepted)*

## skp-beliefs-145: Model-Graded Benchmarks Mask Hallucination and Error Rates

- Critics argue that the mistakes lie not in what computers can not do, but rather in what they can do and how they achieve it. *(cosine 0.49; evidence s56; status accepted)*

## No similar node (cosine below 0.45)

- Computer scientist Bruce G. Buchanan reviewed What Computers Can't Do critically in 1972, encouraging readers to adopt a contemporary view of humanity and the world, distinct from traditional scientific viewpoints. *(cosine 0.42; evidence s51; status rejected)*
- Regarding the factor of training data for control systems and machine learning algorithms of vehicles, the question of whether hybrid AI systems can overcome this criticism cannot really be confirmed. *(cosine 0.42; evidence s77; status unjudged)*
- Deep learning and LLMs have already reached capabilities at an unprecedented quality. *(cosine 0.42; evidence s12; status accepted)*
- Some psychologists argue that humans follow the same pattern. *(cosine 0.38; evidence s103; status accepted)*
- Control systems are responsible for the vehicle's controls, meaning they determine the vehicles' path, speed, and trajectory based on the sensor's inputs and other algorithms at work. *(cosine 0.34; evidence s79; status accepted)*
- Papert reacted already in 1968 with a harsh rebuttal, not only basically denying most arguments brought by Dreyfus. *(cosine 0.29; evidence s47, s48; status rejected)*

---
**What this example shows, observed.** Grouping by embedding alone puts several claims under nodes that do not fit them (for instance a critique of Dreyfus's treatment of moral reasoning under "Conversational Friction Reduction in Human Relationships", cosine 0.51). Cosine 0.45 to 0.60 is not a reliable link. That is why the design makes node links a separate pass with a stance label, a `none` outcome and a precision rule (P3) before it is trusted, and why the view must not be built from embeddings alone. Six of the 19 claims fall under "no similar node".
