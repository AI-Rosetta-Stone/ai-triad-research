# Per-file refactor procedure

How to refactor a single over-complex function. Goal: bring `targetFunction` in
`path/to/file` **below McCabe cyclomatic complexity 10** (stricter than the 15
defect ceiling — leave it well under the line, per Mission). This is a
behavior-preserving refactor; see Prime Directive in `AGENTS.md`.

## Rules

1. **Preserve exact runtime behavior, error types, and public signatures.** Same
   inputs → same outputs, same side effects, same thrown error types, same public
   API. If you can't keep all four, it isn't a refactor — hand it to the owning
   role as a change request (Prime Directive).
2. **Flatten nesting first.** Apply guard clauses and early returns to collapse
   deep `if`/`else` pyramids before anything else. This usually removes the most
   complexity for the least risk.
3. **Extract cohesive sub-operations into pure, single-responsibility helpers.**
   Each helper does one thing, takes its inputs as parameters, returns its result
   (no hidden state), so it can be unit-tested in isolation. Give helpers names
   that state what they compute.
4. **Do NOT introduce new classes, interfaces, or inheritance hierarchies.**
   Reduce complexity with functions and data (lookup tables, early returns), not
   with new type machinery. If the only clean fix seems to need a new class,
   stop and route it to the owning role as a design change.
5. **Verify before reporting done.** Run the existing test suite and the
   complexity linter (ESLint `complexity {"max":15}` for TS, PSScriptAnalyzer/AST
   count for PS). Both must pass: tests green on the exact head, and the target
   function measured below 10. Quote the before/after complexity and the test
   summary line on the ticket.

## Order of operations

1. Claim the ticket, set **In Progress**, work in a worktree (`AGENTS.md` Workflow 1–3).
2. If coverage is thin on the target, add characterization tests *first* (a T0
   test-only change), then refactor against green.
3. Flatten (rule 2) → extract (rule 3), one motive per PR, keeping the diff
   mechanical and reviewable.
4. Run tests + complexity linter (rule 5); self-review with `/review-ts` or
   `/review-ps`.
5. Honour the 60-minute-per-file limit (`AGENTS.md` Workflow 7): if it isn't
   complete and green within 60 minutes, park/discard, comment, and move on.
6. Land via PR to the owning role's base, tier declared (`AGENTS.md` Workflow 6).
