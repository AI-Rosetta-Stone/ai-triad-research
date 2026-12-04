# Label guide: claim vs node proposition (t/1101)

For a labeller who has seen no model verdicts, no stance fields and no flags. Use only what is on the sheet. Do not look up the source document, the taxonomy, or anything about how the items were chosen. Provenance: stipulated (CL, t/1101#2). The examples below are constructed and appear nowhere on a sheet.

## The task

Each item has a **CAMP**, a **NODE** (a label, a dash, then a description of one proposition) and a **CLAIM** (a passage copied from a document that was filed under that camp). Decide the claim's relation to the node's proposition. Pick exactly one label:

- **opposes.** The claim asserts the *negation* of the node's proposition: if the claim is true, the node's proposition is false, so the two cannot both be true. Same topic is not enough; the claim must contradict what the node *asserts, demands or wants*.
- **agrees.** The claim asserts, entails or supports the node's proposition, or is a direct instance of it, in the node's direction.
- **unrelated.** Neither of the above: the claim is about a different proposition, or is on the node's topic without taking any position on what the node asserts.

## How to decide

1. **State the node's proposition in one sentence** from its description, not its title ("X should be mandated", "X is harmful", "X works by mechanism Y"). A neutral-sounding title can hide a one-sided description. The text after the dash is the proposition; ignore "Encompasses/Excludes" lists if any appear.
2. **Read the claim for what it asserts**, not for its topic or vocabulary. Shared words, same technology or same debate prove nothing.
3. **Ask the opposes question first:** could both the node proposition and the claim be true together? If the claim would make the node proposition false, label **opposes**, even when the claim is politely worded or mixed with caveats. If you can imagine both being true, it is not opposes.
4. **Then agrees vs unrelated:** does the claim assert, entail or support the node's proposition (or a direct instance of it)?
   - Yes: **agrees**. A claim that describes a mechanism agrees with a node about that mechanism's consequence only when the claim endorses or treats the consequence as real or a concern.
   - It only discusses the same subject, gives background, measures or reports something without taking the node's side: **unrelated**.
   - When torn between agrees and unrelated, ask: would the claim's author say "yes, that is what I am arguing" about the node? If they would say "related, but that is not my point", label **unrelated**.
5. **Direction beats topic.** A claim that defends the opposite policy or reading of the same topic is opposes, not unrelated.
6. **Camp does not decide the label.** Do not label agrees because the claim fits the camp's general attitude, and do not label opposes because it does not. Judge claim against node only.
7. **Analogy from another domain** (a non-AI case, say): agrees only if the claim itself draws the link to what the node is about. If the link exists only in the node, label unrelated.
8. **A claim that merely reports or describes** a position ("critics argue X") counts as asserting X only when the passage adopts it. If it reports X neutrally or only to dismiss it, judge by what the passage itself endorses.
9. **Partial overlap.** If the claim supports part of the node's proposition and says nothing on the rest, label agrees. If it supports one part and denies another that the proposition needs, label opposes only if the denied part makes the proposition false; otherwise unrelated.
10. **Unclear or cut-off text.** Label from what is on the sheet. If you cannot decide even after step 4, label **unrelated** and write `unsure` in NOTE. Do not guess opposes: use opposes only when you can say which part of the node the claim negates.

## Constructed examples (not from the sheets)

- Node: "Open-weight releases erode closed-model pricing power. A Belief that open releases push API prices toward cost." Claim: "Since the open release, API prices for comparable models fell by half." **agrees.**
- Same node. Claim: "Closed vendors held list prices flat for two years after the open release, with no loss of customers." **opposes** (both cannot be true).
- Same node. Claim: "The open release used a permissive licence and was trained on 2T tokens." **unrelated** (same subject, no position on pricing).
- Node: "Mandatory incident reporting should apply to frontier developers." Claim: "A reporting mandate would hand competitors our security failures and should be dropped." **opposes.**
- Same node. Claim: "Aviation's incident reporting has made flying safer, and the same logic applies to frontier AI." **agrees** (the claim itself draws the AI link).
- Same node. Claim: "Aviation's incident reporting has made flying safer." (nothing about AI) **unrelated.**

## How to fill the sheet

For each item write one word after `LABEL:` (`agrees`, `opposes` or `unrelated`). Add a one-line NOTE only when you chose `unsure`, or when the claim argues something other than the node but you could not tell what. Work through items in sheet order. Do not revise a label after seeing later items; if you change your mind, add `revised` and why in NOTE. Do not discuss items with anyone before you finish. If you notice that a rule above is unclear, write it in a final `GUIDE-FEEDBACK` section at the end of the sheet; do not change the guide.

## What the labels are used for

The labels are the reference for checking an automated directional judge. Only your reading of the claim against the node matters; the sheet has been shuffled and hides how items were drawn, so do not try to infer anything from item order or from the camp.

## v1.1 clarifications (2026-12-04, from Historian's GUIDE-FEEDBACK on the first sheet; apply to the second batch only)

These clarify rules 3, 4, 8, 9 and 10. They change no label already given on the first sheet. Provenance: stipulated.

- **Passage states a position and then rebuts it (rule 8).** The author's own position is the one the passage ends up endorsing. If it quotes a view and then rejects it, judge by the rejection; if it states a view and then adds that a critic disagrees, judge by the view.
- **Partial overlap (rule 9).** Label `agrees` only when the claim supports the node's central assertion (the thing the description says is true, wanted or to be done). If it supports only a side element, label `unrelated`.
- **Intention and desire nodes (rule 3).** When the node says something *should* be done or is *wanted*, the claim opposes it if it asserts that the thing should not be done, would be harmful, or rests on a false premise the node needs. "Could both be true" here means: could the author advocate the node's proposal and also say this?
- **No assertion.** A bare citation, code, table or poll row, or a heading, is `unrelated`; write `no-assertion` in NOTE so it can be reported separately.
