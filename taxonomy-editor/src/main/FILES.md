# ElectronMain — File Inventory

Reference inventory of the Electron main-process files in `taxonomy-editor/src/main/`.
Behavioral norms live in `AGENTS.md`; this file is discovery only.

| File | Purpose |
|------|---------|
| `main.ts` | Electron app entry point, window creation, lifecycle |
| `ipcHandlers.ts` | IPC registrar — installs the per-domain handler groups in `ipc/` |
| `ipc/` | Per-domain IPC handler modules (taxonomy, source, ai, debate, chat, apiKey, dataRepo, organization, flightRecorder, community, system) |
| `preload.cts` | Preload script — exposes safe APIs to renderer |
| `fileIO.ts` | File system read/write operations |
| `loadedFiles.ts` | What each window read for editing, so a save over a file changed on disk is refused (t/3558) |
| `reflectionReviewStore.ts` | Past-edit review: list, read, keep/skip, accept, recover, undo (t/3564); files supplied by `ipc/reflectionReviewHandlers.ts` |
| `reflectionReviewMenu.ts` | File menu item for the past-edit screen, only when a run exists (t/3581) |
| `debateIO.ts` | Debate save/load to disk |
| `debateExport.ts` | Debate export (Markdown, JSON) |
| `chatIO.ts` | Chat history persistence |
| `apiKeyStore.ts` | Secure API key storage |
| `modelDiscovery.ts` | LLM model enumeration from backends |
| `embeddings.ts` | Local embedding model management |
| `embeddingModel.ts` | The local model in its worker thread: one request at a time, waits out a restart (t/3713) |
| `ollamaOnDemand.ts` | Lists the saved Ollama server's models when a call names one not listed since the app started (t/3760) |
| `dataUpdateChecker.ts` | Data repo sync detection |
| `terminal.ts` | Terminal/PTY integration |
| `diagnosePython.ts` | Python environment diagnostics |
| `pty-broker.py` | Python PTY broker script |
