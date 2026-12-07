# Remote Ollama: server URL, live model list, debate warning (t/1518, parent t/1511)

**Author:** Design. **Status:** ready for Rosetta Stone (C) once Shared Lib (A) and ElectronMain (B) publish names. HLD: `remote-ollama-hld.md` §2.1, §2.4, §2.5. Desktop and PowerShell only (HLD §2.6 option (a)); on hosted none of this appears.

## 1. Settings: the Ollama row

**Where.** `ApiKeyEntrySectionProps` in `SettingsDialog.tsx` already branches on `aiBackend === 'ollama'` and shows only "Ollama runs locally — no API key needed". Replace that branch. Keep the Azure "Endpoint URL" row as the pattern (`settings-label`, then `settings-key-row` holding a `settings-key-input`), so the new row looks like an existing one.

```
Ollama server URL
[ http://localhost:11434                 ] [Test]
  ✓ Connected: 7 models                         (result line, under the row)
Models are read from this server each time you open a model list. No API key is needed.
```

| Part | Spec |
|---|---|
| Label | `Ollama server URL` (`settings-label`) |
| Field | `type="text"`, `inputmode="url"`, `spellcheck=false`, `autocomplete="off"`, placeholder `http://localhost:11434`. Empty means the default. Field is labelled by the label (`htmlFor`), not by the placeholder |
| Test button | `btn btn-sm`, label `Test`; while running `Testing…` and disabled. Enabled with an empty field (tests the default) |
| Save | No Save button. The URL saves on blur and on Enter after a trim and a check that it starts with `http://` or `https://`. A saved URL shows no extra confirmation; the Test result is the confirmation. If it fails the scheme check: inline error `Enter a full address, such as http://192.168.1.20:11434`, and nothing is saved |
| Helper line | `Models are read from this server each time you open a model list. No API key is needed.` Muted (`--text-secondary`), same size as other settings helper lines |
| Reset | A text button `Use default` beside the helper line, only when the value differs from the default |

**Result line** (`role="status"`, `aria-live="polite"`, never clears itself; replaced by the next Test, cleared when the URL is edited). Colour is never the only signal: each state has a leading word.

| State | Copy | Tone |
|---|---|---|
| Idle | none | |
| Testing | `Testing http://host:11434…` | muted |
| OK | `Connected: 7 models.` (`1 model.` for one) | success text token |
| OK, none | `Connected, but no models are installed on this server.` | warning text token |
| Unreachable | `Can't reach Ollama at http://host:11434: <reason>. Check the address, that Ollama is running, and that it listens on the network (OLLAMA_HOST=0.0.0.0).` | danger text token |
| Not Ollama | `http://host:11434 answered, but it doesn't look like Ollama (no model list).` | danger text token |
| Timeout | `No answer from http://host:11434 after 5 s.` | danger text token |

`<reason>` is the short cause from the bridge (`connection refused`, `timed out`, `not found`, `certificate error`), never a stack or raw JSON. Use the existing semantic tint tokens (`semantic-tint-tokens.md`); no new colours. 5 s is a suggested Test timeout; the lib owns the number.

**Where the URL is shown elsewhere.** Show only host and port (`192.168.1.20:11434`), never credentials or a path, in error lines, so a pasted `user:pass@` is not echoed. The bridge should strip userinfo before it returns a message.

**Show Keys list.** `ShowKeysSection` filters Ollama out; leave it. No key means nothing to show.

## 2. ModelPicker states (shared by every picker)

Applies when `family === 'ollama'`; other families are unchanged. The Model `<select>` stays in place so nothing jumps; the state line goes directly under it, in the `model-picker-hint` slot (muted, same size). Layout shifts by at most one line.

| State | Model select | Line under it | Refresh button |
|---|---|---|---|
| Loading | disabled, one option `Loading models…` | `Reading models from <host:port>…` (`role="status"`) | `Refreshing…`, disabled |
| Loaded | the discovered models, sorted by name, each option `name` (plus parameter size when known, `llama3.1:70b · 70B`) | none | `Refresh models` |
| Error | disabled, one option `Ollama isn't reachable` | `Can't reach Ollama at <host:port>: <reason>.` plus a link-style button `Set the server URL` that opens Settings > API Keys with Ollama selected (`role="alert"`) | `Refresh models`, enabled (this is the retry) |
| Empty | disabled, one option `No models installed` | `No models on <host:port>. Pull one with “ollama pull <name>” on that machine, then refresh.` | `Refresh models` |

- **Never leave a stale value selected silently.** If the current `model` is not in the loaded list (server changed, model removed), keep it shown as a first option `<name> (not on this server)` so the control still reflects the saved value, and show the line `That model isn't on <host:port>. Pick another.` Start/Run stays blocked for that choice by the owning dialog.
- **Refresh** re-lists live, and its label stays `Refresh models` in every picker (the existing tests match it). Pressing it on a non-Ollama family keeps today's behaviour.
- **Selecting the family** triggers the first list (HLD §2.2): the state is Loading until it resolves. Cached for the session; Refresh bypasses the cache.
- **Registry models and live models together.** If the registry has static Ollama entries, show them first under no heading; discovered ones follow. Do not label them "live"; users do not need the distinction.
- **a11y.** The state line is the `aria-describedby` target of the Model select. Loading and OK announce politely, errors as alert. Keyboard: Refresh and `Set the server URL` are normal buttons in tab order. A disabled `<select>` is not focusable, so the line carries the meaning; keep it adjacent in DOM order.
- **Layout 390.** The line wraps; the Refresh button stays on the family row as today. No horizontal scroll (check with the shell present, rail 64 px: width 326).

## 3. Debate and op-ed warning (only if D-71 is (a))

Shown when an Ollama model is selected in the debate picker (New Debate, Debate settings, Model & providers) or the op-ed dialog. One line under the model select, below the state line of §2 when both apply:

> `Local models can fail the structured steps. If one does, the debate stops with a clear error.`

Op-ed: replace `debate` with `draft`: `Local models can fail the structured steps. If one does, the draft stops with a clear error.`

- Not an alert (nothing has failed): a muted line with a leading `Note:` in the semantic warning text token, no icon-only meaning. No dismiss, no checkbox, no confirm dialog; it is information, not a gate.
- It disappears when another family is selected. It does not appear in Chat or Ask, which already allow Ollama.
- **The failure itself** (the stop). The error the user sees when a step fails must name the model and the step, not only the validation: `Debate stopped: <model> did not return a valid <step>. Try a larger model or another family.` That is copy for the debate error surface; the owner (DebateWorkspace) uses their existing error card, no new component.
- If D-71 is (b), none of §3 ships and Ollama stays excluded from the debate and op-ed pickers as today.

## 4. Not specified (out of scope, per HLD §5)

Several Ollama hosts, auth tokens, pulling models from the app, pricing (local models stay $0).

## 5. Review at implementation

Check on a desktop build with a reachable and an unreachable URL: Test results for OK, none, unreachable and a non-Ollama address; picker Loading, Loaded, Error and Empty in the debate settings and the op-ed dialog; the saved-model-missing case; 390 and 1280; four themes (text contrast of the three result tones); keyboard and a screen reader pass on the result line and the picker line.
