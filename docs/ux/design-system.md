# Design System — Taxonomy Editor

**Author:** Design (Orca)
**Last updated:** 2026-12-07
**Status:** Living document — update as patterns evolve

## Themes

Five themes via `[data-theme="xxx"]` on `<html>`. Default: `harvard`.

| Theme | Token | Audience |
|---|---|---|
| Light | `light` | General use, high contrast |
| Dark | `dark` | Low-light environments |
| BKC | `bkc` | Alternate dark palette |
| Harvard | `harvard` | Harvard library aesthetic (default) |
| System | `system` | Follows OS preference (resolves to light or dark) |

Managed in `settingsSlice.ts`. Type: `ColorScheme = 'light' | 'dark' | 'bkc' | 'harvard' | 'system'`. Stored in `localStorage` as `taxonomy-editor-theme`.

## Color Tokens

All colors are CSS custom properties on `:root` scoped by `data-theme`.

### POV Colors

| Token | Light | Dark | BKC | Harvard | Usage |
|---|---|---|---|---|---|
| `--color-acc` | #b84e13 | #e89450 | #cc7e45 | #a35012 | Accelerationist (orange/rust) |
| `--color-saf` | #2b5fad | #7da3d6 | #6d94c2 | #275498 | Safetyist (blue) |
| `--color-skp` | #7b4fa6 | #b69bd1 | #b18fc5 | #6d4595 | Skeptic (purple). Dark and bkc lifted in t/48 (were #a888c8 / #a882be) to pass AA on `--bg-hover` and `--bg-tertiary` |
| `--color-acc-bg` / `-saf-bg` / `-skp-bg` | see `semantic-tint-tokens.md` | | | | Tint behind camp-coloured text (chips, badges). The camp colour on its own `--color-X-bg` token is ≥ 4.6:1 in every theme (4.62 to 6.09; Design, p/311#37). Use it instead of `color-mix(camp n%)` (t/124) |
| `--color-sit` | #7c3aed | #9b59b6 | #09465b | #5B2C87 | Situations |
| `--color-conflicts` | #64748b | #95a5a6 | #7a6a82 | #6B705C | Conflicts |

**Home-only camp label tokens (t/1491).** `--home-camp-label-acc`, `--home-camp-label-saf` and `--home-camp-label-skp` are defined on `.rosetta-tab` in `components/RosettaStoneTab.css`, each `color-mix(in srgb, var(--color-<camp>) 70%, var(--text-primary))`. Reason (Rosetta Stone's measurement): the bare camp tokens measured 4.40-4.42:1 on their tints in light and bkc; the mix is 5.8:1 or higher in all four themes. They are derived, not theme-level tokens, and are for the Meet the perspectives cards on Home only. The camp colour on the translucent `--tint-X` laid over the page (what Home's cards use) is not guaranteed 4.5:1: as low as 4.24 in light and bkc (4.40 to 4.42 on `--bg-primary`; Design and Rosetta Stone, p/311#37, p/328#23). Use `--color-X-bg`, or the Home-only `--home-camp-label-*` derived values. Elsewhere, use the camp token as the table above says.

**Source of truth:** POV values above are transcribed from `taxonomy-editor/src/renderer/styles.css` (`:root` = light, then `[data-theme="dark"|"bkc"|"harvard"]`). The POV palette was revamped from the original green/red/gold to orange/blue/purple; this table was corrected to match on 2026-08-08 (t/2293 review, verified live + against source). If you change a POV token, update this row in the same PR.

### BDI Category Colors

| Token | Usage |
|---|---|
| `--cat-desires` | Desires category accent |
| `--cat-beliefs` | Beliefs category accent |
| `--cat-intentions` | Intentions category accent |

### Surfaces

| Token | Usage |
|---|---|
| `--bg-primary` | Main content background |
| `--bg-secondary` | Alternate rows, subtle sections |
| `--bg-tertiary` | Neutral chip/inset surface, one step past `--bg-secondary` toward `--border-color` (midpoint: light #edf1f6, dark #2b3544, bkc #3b2d3c, harvard #e5e0d8; ~40 sites; defined t/2261, e/70 Finding 3) |
| `--bg-panel` | Panel backgrounds, dividers |
| `--bg-input` | Input field backgrounds |
| `--bg-hover` | Hover states (dark `#313b4c` since t/123, so `--text-muted` passes AA on it) |

### Text

| Token | Usage |
|---|---|
| `--text-primary` | Body text, headings |
| `--text-secondary` | Supporting text, labels |
| `--text-muted` | Deemphasized text, placeholders. AA (≥ 4.5:1) on `--bg-primary`, `--bg-secondary`, `--bg-tertiary` and `--bg-hover` in every theme (light #5f6e84, dark #a0a7b3, bkc #a196a7, harvard #68625b; t/123). In bkc it's nearly `--text-secondary` (1.06:1 apart), so carry hierarchy with size and weight, never with a fainter colour. Don't dim it further with opacity. |
| `--border-color` | Borders, dividers. **Not for form fields:** it's 1.2–1.7:1 against the page, under the 3:1 a field boundary needs |
| `--input-border` | 1px border of text inputs, selects and textareas: ≥ 3:1 on `--bg-primary` and `--bg-secondary` (light #85909f, dark #6a7381, bkc #78677c, harvard #8d8780; t/66). `--lib-border-control` points at it |

### Semantic

| Token | Usage |
|---|---|
| `--danger` | Destructive actions, errors (#ef4444 / #C53B4A) |
| `--success` | **Fill** color — button/badge/checkmark backgrounds (#22c55e / #2D6A4F). Do NOT use as text on `--bg-primary`: ~1.8:1 in light, fails AA. Use `--success-text` for foreground green. |
| `--success-text` | **Foreground** success green — AA-safe as text on `--bg-primary` per theme (light #15803d ~5:1; dark #22c55e; bkc #00ff4c; harvard #2D6A4F). Only light needed a new value; dark/bkc reuse their bright fill (dark bg), harvard its forest green. Mirrors the `--warning` per-theme precedent. Added t/2260 (e/70 Finding 2). |
| `--warning` | Flag verdicts, mid-range score bands (light #a16207, dark #f59e0b, bkc #d9a441, harvard #8B6508 — all ≥4.5:1 vs `--bg-secondary`; added t/1386) |
| `--focus-ring` | Focus indicators, and the fill for selected/active states (light #2563eb, dark #60a5fa, bkc #4d7a8b, harvard #A51C30; light darkened from #3b82f6 in t/123) |
| `--text-on-focus-ring` | **Text on a `--focus-ring` fill.** Never hard-code `#fff` there (white is 2.54:1 on dark's ring). Light/bkc/harvard `#ffffff`, dark `#111827`; ≥ 4.70:1 everywhere. Use `var(--text-on-focus-ring, #fff)`. Sub-text inside a selected row uses it at full strength, with no opacity or `rgba` dimming (t/123, t/139). |

**Tinted badges, pills and banners** use one solid `-bg`/`-text` pair per tone, never a hand-rolled `rgba(...)` or `color-mix(... n%, transparent)` tint. Every `-text` is ≥ 4.5:1 on its own `-bg`, on `--bg-primary` and on `--bg-secondary`, so it also works as plain coloured text. Values, the migration map and the rationale are in **`semantic-tint-tokens.md`** (t/124).

| Tone | Background | Text |
|---|---|---|
| danger | `--error-bg` | `--error-text` |
| warning | `--warning-bg` | `--warning-text` |
| success | `--success-bg` | `--success-text` |
| info | `--info-bg` | `--info-text` |
| accent | `--accent-bg` | `--accent-text` |
| violet (non-camp purple badges) | `--violet-bg` | `--violet-text` |

### Detail Backgrounds

Category-tinted backgrounds for detail panels: `--bg-detail-desires`, `--bg-detail-beliefs`, `--bg-detail-intentions`.

## Typography

### Font Stacks

| Use | Stack |
|---|---|
| Body | `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif` |
| Monospace | `'Cascadia Code', 'Fira Code', Consolas, monospace` |
| Headlines | `Georgia, 'Times New Roman', serif` (node detail headers only) |

### Font Sizes

Use `rem` units. Common sizes in order of frequency:

| Size | Typical use |
|---|---|
| `0.72rem` | Badges, fine print, secondary metadata |
| `0.75rem` | Button labels (sm), muted annotations |
| `0.78rem` | Category headers, section labels |
| `0.8rem` | Default body text, table cells, buttons |
| `0.85rem` | Help dialog text, descriptions |
| `0.9rem` | Node detail headline |
| `1.1rem` | Section headings |

### Font Weights

| Weight | Use |
|---|---|
| 400 | Body text |
| 500 | Emphasized text |
| 600 | Labels, headers, button text |
| 700 | Strong emphasis, headings |

## Spacing

No formal spacing scale — values are applied contextually. Common values:

| Range | Values | Use |
|---|---|---|
| Micro | 2px, 3px, 4px | Gaps between tightly packed elements, badge padding |
| Small | 6px, 8px | Component internal padding, icon gaps |
| Base | 10px, 12px | Standard padding, form element padding |
| Medium | 16px, 20px | Section padding, card padding |
| Large | 24px, 32px | Dialog padding, major section gaps |

## Breakpoints

Defined in `useBreakpoint.ts`. CSS media queries and JS hook.

| Name | Range | Layout |
|---|---|---|
| `phone` | 0–479px | Single column, push navigation |
| `phone-lg` | 480–767px | Single column, wider cards |
| `tablet` | 768–1023px | Two column (list + detail) |
| `tablet-lg` | 1024–1199px | Near-desktop, narrower panes |
| `desktop` | 1200px+ | Full multi-pane layout |

Set `data-breakpoint` on `<html>` (mirrors `data-theme` pattern).

Additional queries: `(pointer: coarse)` for touch devices, `(prefers-reduced-motion: reduce)` for animation.

## Buttons

| Class | Background | Color | Padding | Font Size |
|---|---|---|---|---|
| `.btn` | `var(--bg-panel)` | `var(--text-primary)` | `6px 14px` | `0.8rem` |
| `.btn-primary` | `var(--success)` | `#fff` | inherited | inherited |
| `.btn-danger` | `var(--danger)` | `#fff` | inherited | inherited |
| `.btn-ghost` | transparent | `var(--text-secondary)` | inherited | inherited |
| `.btn-sm` | inherited | inherited | `4px 10px` | `0.75rem` |
| `.btn-refine` | `#7c3aed` | `#fff` | inherited | inherited |

**States:** Hover uses `var(--bg-hover)`. Disabled: `opacity: 0.35; filter: grayscale(40%)`.

## Component Patterns

### Modal Dialog

Full-screen `.dialog-overlay` backdrop + centered `.dialog` card. Click overlay to close (with `stopPropagation` on dialog). Used by: SettingsDialog, HelpDialog, FirstRunDialog, DeleteConfirmDialog.

### Toast Notification

Fixed position, bottom-right. Auto-dismiss (typically 4–8 seconds). Max stack of 4. Slide-in animation. Used for: save confirmations, collaboration updates, precache status.

### Dismissible Banner

Full-width bar above content. Colored left border or background tint. Optional dismiss button. Used for: anonymous warning, data updates, validation errors, resilience status, background loading.

### Popover / Dropdown

Absolute-positioned relative to trigger element. Click-outside to close. Used for: toolbar menus, auth popover, search dropdown, typeahead, comment creation, feedback widget.

### Collapsible Section

Two patterns:
1. **HTML `<details>`/`<summary>`** — native, used for simple accordions
2. **Custom toggle** — button with `aria-expanded`, used for category groups, pane collapse

### Inline Confirmation

Replaces the triggering element's content with a Cancel/Confirm choice. No modal. Used for: row-level delete, destructive actions within a list. Returns to normal state on Cancel or Escape.

### Bottom Sheet (mobile)

Full-width panel sliding up from bottom of viewport. Semi-transparent backdrop. Touch-dismiss via swipe-down. Replaces popovers on phone viewports. Used for: feedback widget, confirmation dialogs on mobile.

## Disclosure Rule

*Source: Design, t/1182 item 4 (usability proposal, PI-approved; t/1178). Documentation edited the wording.*

Three levels, applied the same way on every page.

1. **The answer is always visible.** What a reader came for is on screen without a click. That means a debate's Bottom line, a page's main action with its one-line promise, and a node's description. Never put it in a tab, a menu or a collapsed section.
2. **Detail is one click away and closed by default.** Supporting detail sits in a tab, an expandable row or a disclosure button. Examples are each perspective's position, the transcript, "Who it's for", evidence and extra columns. Use a real button with `aria-expanded`. The closed state shows what is inside, with a label plus a count or a one-line summary. Test for level 2: would a first-time reader miss it if it were closed? If so, it is level 1.
3. **Tools and diagnostics live in Advanced.** Anything for researchers or developers (Setup, Other Tools, the Model column) shows only in the Advanced view. It is not rendered in Simple view (not merely disabled) and stays reachable by link. Exception (PI, t/1319): Diagnostics is also in the debate More menu in Simple view; it stays out of the main row. A column that is the same on every row is hidden in both views.

**Not hidden by this rule:** documentation links (a text link with a visible label, shown in both views; `doc-links.md`, t/2152, PI), Help (always on the left rail, and a visible icon in the phone header), the page's single main action, and anything the reader needs to avoid being misled, such as the "no web sources" notice (t/1170) and data-use notices.

**Checks for a PR that follows the rule:**
- The PR states which sections are closed by default.
- Every disclosure has `aria-expanded`.
- No information exists only inside a closed section without a visible pointer to it.
- A screenshot shows the page in its closed state at 1280 px and at 390 px.

## Icons

The app uses **[lucide-react](https://lucide.dev)** for UI/nav/toolbar glyphs, plus hand-authored inline SVGs for domain glyphs (camp glyphs, the TheoryLink book, status dots). Stroke-based: `stroke="currentColor"`, `strokeWidth="2"`, `strokeLinecap="round"`; color inherits via `currentColor`.

**Sizing is em-based so icons track adjacent text and the zoom control (t/2416).** Tokens on `:root`:

| Token | value | use (former px) |
|---|---|---|
| `--icon-sm` | `1em` | inline-with-text glyphs (~14px) |
| `--icon-md` | `1.25em` | default UI / nav / toolbar (~18–20px) |
| `--icon-lg` | `1.5em` | emphasis (~22px) |

lucide call sites pass the em value to `size` (e.g. `size="1.25em"`). Components with a numeric `size` prop (`TheoryLink`, `CampGlyph`, `OrgLogo`) keep the numeric API but render `${size/16}em` internally, so they scale too. Raster favicons (org logos, app favicon) stay fixed-px. Base root font-size is **112.5% (18px)**; the zoom control multiplies against it (see `App.tsx`).

Unicode symbols used for lightweight indicators: `▸`/`▾` (collapse arrows), `✕` (close/reject), `●` (colored dots for strength/confidence).

## Node Detail Tabs

Current tab set (from `NodeDetail.tsx`). Simple view shows only Content and Related; the rest are Advanced-only. Content is labelled **Analysis** (t/4574). **Pending t/4826:** `[What | Why | How]` groups replace Simple/Advanced, and Analysis splits into `steelman` + `lineage`; see `node-detail-tab-groups.md`.

| ID | Label | Notes |
|---|---|---|
| `content` | Content | Default. Label + description editing |
| `related` | Related | Edge browser |
| `attributes` | Attributes | Graph attributes panel |
| `conflicts` | Conflicts | Conflicts involving the node; count in the label |
| `cruxes` | Cruxes | Cruxes involving the node; count in the label |
| `phrases` | Phrases | Synthetic phrases |
| `sources` | Sources | Source documents |
| `facts` | Facts | Extracted facts with viewer |
| `research` | Research | Generated research prompt |
| `history` | History | Edit history timeline |

## Situation Detail Tabs

Current tab set (from `SituationDetail.tsx`):

| ID | Label | Color |
|---|---|---|
| `overview` | Overview | default |
| `attributes` | Attributes | default |
| `accelerationist` | Accelerationist | `--color-acc` |
| `safetyist` | Safetyist | `--color-saf` |
| `skeptic` | Skeptic | `--color-skp` |
| `debate` | Debate | `--color-sit` |
| `sources` | Sources | default |
| `research` | Research | default |

## Help Dialog Tabs

| ID | Label |
|---|---|
| `overview` | Overview (default) |
| `documentation` | Documentation |
| `methods` | Methods |
| `shortcuts` | Shortcuts |
| `changelog` | What's New |
| `sbom` | SBOM |
| `licenses` | Licenses |
| `about` | About |
| `my-cases` | My Cases (web build only) |

Order per the PI (t/4829). The dialog opens on the first tab, Overview, unless a caller passes `initialTab`.

The Welcome Tour tab is retired. Its content moved to the Rosetta Stone home page (see `onboarding.md`).

## LocalStorage Keys

Prefix: `taxonomy-editor-`. Common keys:

| Key | Purpose |
|---|---|
| `taxonomy-editor-theme` | Color scheme |
| `taxonomy-editor-ai-backend` | Selected AI backend |
| `taxonomy-editor-gemini-model` | Selected model |
| `taxonomy-editor-pane-spacing` | Normal / Concise |
| `taxonomy-editor-qbaf` | QBAF toggle |
| `taxonomy-editor-onboarding-dismissed` | Onboarding tour seen |
| `taxonomy-editor-last-debate-model` | Last debate model |
| `debate-panel-width` | Resizable panel state |

## Accessibility Minimums

- Touch targets: 44x44px minimum on `(pointer: coarse)` devices
- Focus indicators: `box-shadow: 0 0 0 2px var(--focus-ring)`
- Focus indicators, outline variant (accepted, t/1351): `outline: 2px solid var(--focus-ring); outline-offset: 2px`. Use it where the focus ring must follow rounded corners or survive forced-colours mode, where a `box-shadow` is dropped. The debate workspace claim cards use it (`StatementHowLayout.css`).
- Modals: focus trap, Escape to close
- Collapsible sections: `aria-expanded` on trigger button
- Decorative icons: `aria-hidden="true"`
- Animations: honor `prefers-reduced-motion`
- Color contrast: all theme combinations meet WCAG AA (4.5:1 text, 3:1 UI)
