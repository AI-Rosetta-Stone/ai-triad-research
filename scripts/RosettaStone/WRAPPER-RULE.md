# The wrapper rule: how an AITriad command binds to its RosettaStone command (t/2075 step 1b)

Decided in t/1948#4, #5, #7, #8, #10, #11, #13. A moved command keeps its AITriad file, name, parameter block, help and OutputType (the surface baseline `tests/baselines/module-surface.json` stays unchanged, mechanically); the BODY becomes a call to `RosettaStone\<Verb>-RS<Noun> -TopicContext (Get-AITriadTopicContext) ...`. Each rule below has a test in the slice that first needs it.

## Topic

- `-TopicContext` (never `-Topic`) on every platform command and library function. Only `Resolve-RSTopicContext` resolves a missing one, once, at the top of a command: explicit, then the session default (`Use-RSTopic`), else an ActionableError. It never falls back to the AI pack.
- The wrapper always passes `-TopicContext (Get-AITriadTopicContext)`. AITriad never calls `Use-RSTopic`, except in `Use-TopicPack` (t/3174), where the person asks for that topic for the session.
- RosettaStone reads no environment variable and no config file, and never calls AITriad. `Get-AITriadTopicContext` is the one place AITriad turns `AI_TRIAD_DATA_ROOT`, `.aitriad.json` and `topic.json` into a context.
- The context is immutable; validity is its property (`IsValid`, `ValidityProblem`). A platform command that writes calls `Assert-RSTopicContextValid`; a read uses the built-in manifest (TL t/1973#3).

## Who owns a default (PA t/1948#11, #13)

The surface baseline records every default as written. The wrapper's `param` block keeps its default; what reaches the platform command is decided here:

1. **The wrapper owns, and passes explicitly**, a default that
   - calls an AITriad-only command (21 call `Get-AITierModel`);
   - reads an environment variable (`$env:AI_MODEL`, `$env:NEO`, `$env:TEST_PERSONA_SECRET`);
   - names pack or model content (a camp list, a prompt version such as `'flash-lite:v2'`, a literal model id).
   On the platform side the camp list comes from the context and a model comes from the backend layer (t/2088), never from a literal.
2. **Same on both sides**: every other default (`-1`, `'wsb-1'`, paths built with `Join-Path`). The slice adds a test that compares the two `default=<...>` texts as written.
3. **Forwarding**: the wrapper forwards the BOUND parameters (`@PSBoundParameters`) plus ONLY the defaults it owns under rule 1. Never every parameter: 22 public files test `$PSBoundParameters.ContainsKey` or index it (61 sites), and forwarding a default would turn "not typed" into "typed". For those files the slice says how "not typed" still reaches the platform command.

## Behaviour that must not change (PA t/1948#7)

- **Pipeline**: a wrapper whose command takes pipeline input uses a steppable pipeline, so `begin`/`process`/`end` run once each, not once per item; one behavioural test per family.
- **Output types**: where a command emits an AITriad class today, the wrapper builds the same class from the platform's `RosettaStone.*` object. `GetType().FullName` and `PSTypeNames` are pinned.
- **`TopicId`** is a plain property on platform objects (never a hidden member, which a `Select-Object` or JSON round trip drops). The wrapper strips it so its output has exactly today's properties; a test compares a moved command's output with and without it.
- **Errors**: the message text is identical. The wrapper lets the platform's ErrorRecord through unchanged (`$PSCmdlet.ThrowTerminatingError($_)` in a `catch`), so `FullyQualifiedErrorId` is the platform's; both modules' ActionableError records use the id `ActionableError`, which is what the six tests that match on an id use. `InvocationInfo` names the RS command; that is accepted and one refusal per family is pinned.
- **`-WhatIf` / `-Confirm`**: forwarded as bound parameters; only the platform command calls `ShouldProcess`, so there is no double prompt. t/1993's guarantee (no model call under `-WhatIf`) is tested through the wrapper.
- A command whose call closure reaches `Invoke-AIApi` / `Invoke-AIByUsage` (or another function outside Public/Private) does not move until the backend layer is callable without AITriad (t/2088, t/2095). A command that starts a child process that spends (`Invoke-AITDebate`, `Resume-AITDebate`, `Invoke-ClaimPilotRun`) says in its slice how the context reaches the child (an argument, never the inherited environment).

## Loading

`AITriad.psm1` loads RosettaStone by PATH like the other companions (dev: `scripts/RosettaStone/`; package: `<module root>/RosettaStone/`), with no `RequiredModules`/`NestedModules` entry, and an import failure THROWS (`Import-AITriadPlatformModule`). It is imported `-Global` and WITHOUT `-Force`: importing AITriad makes the RS commands visible in the caller's session (no re-export), and a RosettaStone instance the caller already loaded, with its session default, is kept in either import order (tested with the real modules). A dev edit to RosettaStone is picked up by `Import-Module RosettaStone -Force`. A context is only what `New-RSTopicContext` built: commands read validity and the manifest from recorded facts, so a look-alike object or an overwritten `IsValid` is refused. `PackRoot` is the directory `topic.json` lives in (the `lib/topic` meaning); the prompts folder is `PromptRoot`. AITriad exports exactly its 246 functions and 6 aliases; no RS name is re-exported.

## Decisions made by the first moved command, `Test-TaxonomyDir` (t/2075 step 2, PA t/2075#7)

- **Pack paths are context facts.** `TaxonomyDir` = `PackRoot` + the manifest's `topic.taxonomyDir` (relative only: a value that does not match the schema's pattern, such as an absolute path, a `..`, a backslash or a drive letter, is refused with an ActionableError naming it; PA t/2075#12), kept in the facts table with `DataRoot`, `SourcesRoot`, `PackRoot`, `PromptRoot`. The wrapper still passes `Get-TaxonomyDir` as `-Path`; a test pins that the two agree for the AI pack.
- **Platform code is found from the module's own location**: `embed_taxonomy.py` is resolved as `<parent of the RosettaStone folder>/embed_taxonomy.py` (dev `scripts/`, package module root), with no environment variable and not from AITriad's `RepoRoot`.
- **A refusal about the wrapper's own input is raised by the wrapper**, with today's text (it names `.aitriad.json` and `$env:AI_TRIAD_DATA_ROOT`, which platform text cannot). The platform command raises its own, generic, not-found refusal for a caller that has none.
- **Warnings keep the AITriad command's name, and the output keeps its object.** The wrapper merges the platform command's warning stream into its pipeline (`3>&1 | ForEach-Object`) and renames each warning IN PLACE (`Write-Warning` with the platform command name replaced by its own); every other record passes through. The capture form (`-WarningVariable`, then re-emit after the call) is refused: it loses a warning when the platform command throws (the variable is never read) and moves the warnings after the report. The platform's `-PassThru` object carries `TopicId`; the wrapper REMOVES that property in place (`$_.PSObject.Properties.Remove('TopicId')`), so the object keeps its type names and format view (`Select-Object -ExcludeProperty` would re-type it as `Selected.*`). Console output (the information stream) passes through unchanged.

