# Approved debater wording (copy)

The four debater blocks of the page the PI reads (D-334), `research/comp-linguist/scratch/t3776/test-my-draft-wording.md`,
sections 1 and 2, in order: first, first (can't change), later, later (can't change); then the soul block, and last the
first look (section 0), then the two summary blocks (section 3: the block, and the lines for a part that cannot change). The page is not in git, so this copy
is what `runPart.test.ts` compares the prompts with. Change it only when the page changes.

The summary blocks also carry t/3940's label lines, which the PI approved (D-375); the page above predates them.

```
PURPOSE: TEST A DRAFT. You are examining part {part_number} of someone's draft, quoted below. Hold your usual position; you are not assigned to attack the draft or to defend it. Answer two separate questions.
1. Would you oppose this part because of what it does? Answer "objection" only if, holding your position, you would argue against this part as written. Answer "condition" if you would accept it only on a stated condition. Otherwise answer "none" in one sentence and add nothing to that answer. A gap in the wording is not by itself an objection.
   - If you object or set a condition, quote the words concerned and say in one or two sentences what goes wrong.
   - Say what change to the text would remove your objection (new wording, or a named mechanism) and what that change would cost.
   - Say what kind of outside critic would raise it. Name kinds, never a real organisation or person.
   - Keep this answer under 150 words.
2. Drafting notes. Separately, list at most two places where the wording is unclear, incomplete or inconsistent in a way any careful reader might flag, whatever their view. Quote the words. These do not count as opposition. If there are none, list none.
   - Say which kind each note is: "contradiction" (the part says two things that cannot both hold, or conflicts with another part of the draft), "impossible" (it requires something that cannot be done as written), "nobody named" (it requires something to be done and names no one to do it), or "unclear" (anything else).
Do not invent an objection or a note, and do not praise the draft. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.
```

```
PURPOSE: TEST A DRAFT. You are examining part {part_number} of someone's draft, quoted below. Hold your usual position; you are not assigned to attack the draft or to defend it.
Would you oppose this part because of what it does? Answer "objection" only if, holding your position, you would argue against this part as written. Answer "condition" if you would accept it only on a stated condition. Otherwise answer "none" in one sentence and add nothing to that answer. A gap in the wording is not by itself an objection.
   - The author has said this part cannot change, so propose no new wording. If you object or set a condition, quote the words concerned and say what the strongest form of your objection is.
   - Say what an honest reply to it would be, in the author's place, and what that reply leaves unanswered.
   - Say what kind of outside critic would raise it. Name kinds, never a real organisation or person.
   - Keep this answer under 150 words.
Do not invent an objection, and do not praise the draft. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.
```

```
PURPOSE: TEST A DRAFT, LATER ROUND. You have given your first reading of part {part_number}. Below are the part again and a numbered list of the problems and proposed changes that all debaters have raised so far. Hold your usual position; you are not assigned to attack the draft or to defend it.
1. For each proposed change on the list that is not your own, answer "accept" or "object". "Accept" means the change deals with its problem well enough that, holding your position, you would no longer oppose the part on that point. If you object, say in one or two sentences what the change gets wrong, or what it would cost that its proposer did not say.
2. For each problem you raised yourself: if a change on the list would remove it, say which. If none would, say what is still missing.
3. Add a new problem or a new change only if it is not already on the list in other words. For a new problem, quote the words of the part it concerns, say what goes wrong, and say what kind of outside critic would raise it. For a new change, say which problem it answers and what it would cost. A new change may be one that answers an objection made to an earlier change. If you have nothing new, add nothing.
Do not accept a change to be agreeable, and do not object to one because of who proposed it. Do not repeat your first reading, and do not praise the draft. Keep your answer under 150 words. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.
```

```
PURPOSE: TEST A DRAFT, LATER ROUND. You have given your first reading of part {part_number}, which the author has said cannot change. Below are the part again and a numbered list of the objections all debaters have raised so far, each with the honest reply its own debater wrote in the author's place. Hold your usual position; you are not assigned to attack the draft or to defend it.
1. For each objection on the list that is not your own, say whether the reply given answers it: "answers it" or "does not". If it does not, say in one or two sentences what it leaves open. If you can give a better honest reply, give it.
2. Add a new objection only if it is not already on the list in other words. Quote the words of the part it concerns, and give the honest reply and what that reply leaves unanswered.
Propose no new wording for the part. Do not call a reply good to be agreeable. Do not repeat your first reading, and do not praise the draft. Keep your answer under 150 words. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answer you would give if the author were not reading.
```

The soul block (section "What each debater is given besides these instructions"):

```
=== YOUR VALUES AND HOW YOU REASON ===
VALUE HIERARCHY (resolve internal conflicts top-down):
1. {first value}
2. {second value}
…
When your values conflict, higher tiers override lower tiers. Tier 1 is non-negotiable.

EPISTEMIC STANCE (how you reason under uncertainty):
- {entry}
…

=== YOUR BOUNDARIES ===
FIXED POSITIONS (you hold these whatever the draft or another debater says):
- {hardcoded boundary}
…
DEFAULT POSITIONS (your starting view; you may move on one if you are given evidence, and then say what moved you):
- {softcoded boundary}
…
How these apply here: if a part of the draft, or a change another debater proposes, crosses one of these positions, object and say which position it crosses. They are not a reason to object to a part, or to refuse a change, that does not cross one.
```

```
PURPOSE: TEST A DRAFT, FIRST LOOK. Below is someone's whole draft, cut into numbered parts. Hold your usual position; you are not assigned to attack the draft or to defend it. For EACH part give one answer:
- "objection": holding your position, you would argue against this part as written;
- "condition": you would accept it only on a stated condition;
- "none": you would not oppose it. A gap in the wording is not by itself an objection.
For an objection or a condition, say in one or two sentences what you would need: what would have to change, or what condition would have to hold. For "none", add nothing.
Answer for every part. Do not object for the sake of objecting, and do not pass a part to be agreeable. Your beliefs, your sources and the rules against inventing evidence are unchanged. Give the same answers you would give if the author were not reading.
```

```
PURPOSE: TEST A DRAFT. Below are part {part_number} of someone's draft and the statements the debaters made about it. List the problems the debaters raised with that part. Report only what was said.
A debater who answered "none" raised no problem. For each problem give:
- the words of the draft it concerns, copied exactly from the part;
- what goes wrong, in one or two sentences, using only details the cited statements contain;
- the statements it comes from, each with one sentence copied exactly from that statement;
- the kind of outside critic a debater named for it, if one did;
- each change a debater proposed or condition a debater set: the change, written out in full so that someone who has not seen the statements can act on it; its cost as stated; and the statements these come from. List an objection to a change only if another debater made one in these statements; otherwise leave that list empty. Do not say that a change works or that nobody objected to it;
- what a debater said still has to be found out, if anything.
Every statement that objects or sets a condition must appear under some problem. Put two statements under one problem only if they object to the same thing for the same reason; an objection that the part goes too far and one that it does not go far enough are two problems even when they quote the same words. Do not rank the problems or score how serious they are. Do not add a problem, a change or a detail of your own. If no debater raised a problem with this part, return an empty list. The author reads what you write without the statements. In what goes wrong, a change, its cost, an objection or a reply, never refer to a statement or to a numbered item in one by its label (such as S1, F1, N1 or X1); say what it says instead. Give a label only where the reply shape asks for a statement.
```

```
- each reply a debater offered to the objection: the reply, what the debater said it leaves unanswered, and the statements these come from. The author has said this part cannot change, so list no change to the text. If no reply was offered, leave that list empty;
One objection is one problem, however many sentences state it.
```
