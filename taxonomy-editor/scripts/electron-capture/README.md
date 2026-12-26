# Electron capture harness (t/645)

Screenshots of the **real desktop app**, for Design evidence and live checks. The harness launches the app
itself with Playwright's Electron mode, runs a scenario, and writes PNGs to a folder you name.

## Rules

- **It only drives an app it launched.** It never attaches to an app that is already running, which
  is why it was chosen over electron-mcp (TL, t/644). Playwright drives the app it launches over a
  debugging port bound to localhost, which closes when the app does.
- **The app gets an allowlisted environment** (system paths, temp and profile folders, locale), never
  this shell's. AI keys, GitHub tokens and other credentials are withheld (Security, t/644).
- **The app runs on a throwaway profile:** a fresh `--user-data-dir` in the temp folder, deleted after
  the run. The harness checks that the app really uses it and stops if it doesn't.
- **`--data-root` is required and must be a scratch copy.** It is refused if it overlaps the real data
  tree (`.aitriad.json` `data_root` or your `AI_TRIAD_DATA_ROOT`) or sits inside any git checkout,
  because the full-tree push publishes the data tree.
- **`--made-up-topic` (t/3470) lets a throwaway topic made by `New-TopicPack`, which is a git repository, be the
  data root.** Use it only for made-up content; the harness can't tell. It refuses the run unless the folder is under
  the temp folder or `C:\tmp`, its git config names no push destination and no `core.worktree`, and it is the
  top of its own repository with no repository around it, holds no other repository but `sources/`, holds no link,
  has `.git` folders (not pointer files) with no `commondir` or alternates, has no git remote, and overlaps neither
  real tree. It checks again after the run. Everything else above and below still applies.
- **A scenario must not drive the app's data-root controls.** "Set data root" writes `.aitriad.json` in the
  checkout, and "clone-data-repo" clones into the home folder; neither belongs in a capture (Security, t/743).
- **`--out` must be outside any git checkout**, so shots never land in a commit.
- **Stubs stay in the harness.** A scenario may stub `dialog.showOpenDialog` or override an `ipcMain`
  handler at run time (`h.stubOpenDialog`, `h.overrideHandler`). Nothing is added to the product, and
  every shot is labelled with what was stubbed.
- **The app window shows on the PI's screen while it runs.** Keep runs short, and get the TL's go for
  each session of runs.
- **Use fixtures we own**, never real source documents or real user data.

## Run

From `taxonomy-editor/`:

```sh
env -u NoDefaultCurrentDirectoryInExePath npm run pack      # builds release/win-unpacked
mkdir -p /c/tmp/capture-data /c/tmp/capture-sources   # scratch copies, outside any repo (no .git); sources may start empty
cp -r ../../ai-triad-data/taxonomy ../../ai-triad-data/dictionary /c/tmp/capture-data/
CAPTURE_FIXTURES=/c/tmp/capture-fixtures \
  node scripts/electron-capture/capture.mjs \
    --scenario scripts/electron-capture/scenarios/oped-document.mjs \
    --out /c/tmp/capture-shots --data-root /c/tmp/capture-data \
    --sources-root /c/tmp/capture-sources
```

- `--exe <path>`: launch a specific packed exe. The default is `release/win-unpacked/*.exe`.
- `--app-dir <taxonomy-editor|summary-viewer>` (with `--dev` only; t/1541): drive that app of this checkout instead of taxonomy-editor. Only these two names are accepted (the harness runs the app's own code), each with the Vite port its main process hardcodes (5173, 5175); the same port check, isolated profile, data-root guard and env allowlist apply. Build and start that app's own `build:main` and `dev:vite` first.
- `--sources-root <scratch dir>` (**required**; t/1550): sets `AI_TRIAD_SOURCES_ROOT` for the app. Both apps read their sources dir from that variable first, else `.aitriad.json`'s `sources_root` (the real `ai-triad-sources`), and some features write there. It is checked like `--data-root`: it must exist, sit outside any repo, and not overlap the real sources tree named by `.aitriad.json` or your shell.
- `--built` (t/3194): launch this tree's **built** app unpackaged with `--review-mode`, which loads the renderer from
  `dist/`. No dev server and no port. Use it for screens a packaged copy refuses (topic setup, t/3469). Run `npm run build`
  first: it refuses (exit 2) when the main or renderer build is missing, but **can't tell an old build from a new one**, so
  record the head and build time with the evidence. Refused together with `--dev` or `--exe`, and while anything listens on port 5173: the popout windows still load from it
  in review mode (t/3494; that check goes when the app is fixed). Every other guard applies.
- `--dev`: launch the dev build (`electron .`). **Build first**: run `npm run build:main` in the same tree
  (without `dist/`, Electron would show an "Error launching app" dialog; the harness now refuses with exit 2 and starts
  nothing). The app loads http://localhost:5173 (hardcoded), so run `npm run dev:vite` in the same tree. The harness
  compares the server's `App.tsx`, `bridge/web-bridge.ts` and `hooks/useAuthStatus.ts` with this tree's files and refuses
  (exit 2) if they differ or nothing answers, e.g. when another tree's Vite owns the port.
  **Never stop a server you didn't start**: the one on 5173 may be the PI's own Vite. If it isn't yours, use the packed build
  (`npm run pack`, no `--dev`) instead.
- `--timeout-ms <n>` (default 300000): after this long the harness closes the app it launched and exits 1.
  An outer kill (your tool's own timeout, `taskkill` on the harness, closing the terminal) runs no handler in the harness, so the
  app it launched stays open. Set `--timeout-ms` **below** your caller's own timeout so the harness cleans up first.
- `--data-root` (required): the scratch copy. The app won't start without `taxonomy/` and `dictionary/` in it.

Exit 0 means the scenario finished; exit 2 means the arguments or the tree were refused (unbuilt, or the wrong dev server; the reason is printed and no Electron started). The app the harness launched is closed on every way out (finish, error, Ctrl+C/SIGTERM, timeout; if it won't close, its process tree is killed). On failure, `--out` holds `harness.log` and `error.png`.

## Write a scenario

A scenario is a module whose default export takes the helpers:

```js
export default async function (h) {
  await h.win.getByRole('button', { name: 'Chat' }).click();   // h.win is the Playwright Page
  await h.setTheme('dark');
  await h.label('PACKED APP - chat - dark');
  await h.shot('chat_dark_1280');
}
```

Helpers: `h.app` (ElectronApplication), `h.win`, `h.note(msg)`, `h.stubOpenDialog(paths)`,
`h.overrideHandler(channel, value)`, `h.setTheme(theme)`, `h.setWidth(w, h?)`, `h.label(text)`, `h.shot(name)`.

`scenarios/oped-document.mjs` is the t/276 check: Document ready (harvard and dark) and failed (harvard).

## Headless extraction check

To test the packed extractor without a window, run a Node script under the packed binary with
`ELECTRON_RUN_AS_NODE=1` and import `resources/app.asar/dist/main/lib/extraction/extractDocumentText.js`
(how t/631 was verified).
