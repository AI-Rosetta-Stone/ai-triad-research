# Runbook: flipping a state store's phase (t/2425, t/2426, t/2428)

Status: DRAFT for Platform Architect and Security to read. Nothing in this runbook has been run. It holds the three rules Platform Architect passed on (p/478#40, TL ruling t/2426#9 item 3; criteria on t/2429#6 for the server-written stores and t/2431#2 for the operator-written stores) and the flip procedure the TL set (p/478#30). The store names and the phase values are defined by t/2426 and the server module's list; this runbook does not repeat them, so read them there. The state-share copy itself is in `prod-state-share-migration.md`.

**What a flip is.** The phase of one store is one environment value on the production revision (t/2426 defines its name and values). A flip is a config-only change of that value: no code in the same deploy, one store and one phase step per flip. An unknown store or phase value fails the start, so a typo shows up as a revision that will not start, not as a silent wrong phase.

## Before any flip

1. The code release that makes both adjacent phases safe (ServerStorage's) has been deployed AND watched.
2. The flip is under the Tech Lead's production go. Staging takes each flip first, and its result is posted on the store's ticket before the production go is asked for.
3. Read the store's current value and the two copies' state (see rule 2) and post them on the store's ticket.

## The three rules

**Rule 1: nothing else touches the store while its flip rolls out.** No admin change to the store (flags, runtime config, allowlist, authorized users, role records, proxy tiers, whichever store it is) and no provisioning-script run for it, from the moment the flip revision is created until traffic is on it and the old revision is retired. A change made in that window can land on one copy only, and the flip then leaves the two copies different with nobody having noticed.

**Rule 2: compare the two copies once, when the old revision has no replicas, and record it.** At that moment nothing is writing to the old side. Hash both copies and post exactly this: the two hashes, and `identical: yes` or `identical: no`. Hashes only; never file content (the operator-written stores hold user records). If `no`, rule 3 applies. Reading a hash needs read access to the share and the blob; use a named grant under the storage-access rule (post it on the ticket first, one container or share, removed the same day).

**Rule 3: no step back into phase 2 while the copies differ.** First bring the file into step (copy the newer side over the older, by name, then repeat the compare of rule 2 and post the new hashes). Only then step back. This matters most for the operator-written stores: phase 2 reads the file, so a revocation that exists only in the blob would be undone by stepping back to it.

## The flip, in order

1. Staging: set the one value (one store, one phase step), deploy it as a config-only revision, read the revision's env back, and watch the store's behaviour. Post the before and after values and what you saw.
2. Production, after the Tech Lead's go: the same, with the revision named `deploy-<sha7>-<tag>` (direct update) or through the release tool when it is part of a release; never in the same change as a code deploy.
3. During the rollout apply rule 1. When the old revision has no replicas, apply rule 2.
4. Read back on the new revision: the value is what was intended; `/health` is healthy; a read through the store returns the same content as before the flip (compare by hash or count, not by printing records).
5. A flip starts the seven-day clock the TL set; note the date on the ticket.

## Rolling a flip back

A flip rolls back without the code: set the value back one step on a new revision, again as a config-only change. Apply rule 3 first if the target is phase 2.

## Not covered here

The exact value names and what each phase reads and writes (t/2426 and the module). The operator provisioning steps for the three operator-written stores (t/2428). The state-share copy and delete (prod-state-share-migration.md).
