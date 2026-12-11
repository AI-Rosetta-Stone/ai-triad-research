# Read-only sources GitHub App, one per environment (t/2036, PI D-146)

The hosted evidence reader reads `canonical.txt` from the private `AI-Rosetta-Stone/ai-triad-sources` repository. It does that through its own **read-only** GitHub App, never through the read-write data-sync App (`docs/sync-github-app-setup.md`). A leak of this key exposes read access to one repository and nothing else.

Prod and staging each have their own App, installation and key. Staging never falls back to prod's values.

## What the PI creates (org owner, in the browser)

Create two Apps on the organization `AI-Rosetta-Stone`: `ai-triad-sources-reader-prod` and `ai-triad-sources-reader-staging`. (The older App `ai-triad-sources-reader` is not used here.) For each:

| Setting | Value |
|---|---|
| Webhook | off |
| Callback URL / user authorisation | none |
| Repository permissions | Contents: Read-only. Metadata: Read-only (automatic). Everything else: No access |
| Organization and account permissions | none |
| Where can this App be installed | Only on this account |
| Install | Only select repositories: `ai-triad-sources` |
| Private key | Generate one (.pem) |

Note the App ID (the App's settings page) and the Installation ID (the number at the end of the installation URL).

## Key custody

DevOps never handles the key value. The PI loads each key straight into its vault:

```
az keyvault secret set --vault-name <prod vault>    --name github-sources-app-private-key-prod    --file <prod .pem>
az keyvault secret set --vault-name <staging vault> --name github-sources-app-private-key-staging --file <staging .pem>
```

Then delete the local `.pem` files.

## Repository variables (names, not secrets)

| Variable | Value |
|---|---|
| `SYNC_SOURCES_APP_ID` | prod App ID |
| `SYNC_SOURCES_APP_INSTALLATION_ID` | prod installation ID |
| `SYNC_SOURCES_APP_PRIVATE_KEY_SECRET_NAME` | `github-sources-app-private-key-prod` |
| `SYNC_SOURCES_APP_ID_STAGING` | staging App ID |
| `SYNC_SOURCES_APP_INSTALLATION_ID_STAGING` | staging installation ID |
| `SYNC_SOURCES_APP_PRIVATE_KEY_SECRET_NAME_STAGING` | `github-sources-app-private-key-staging` |

All six are optional. While they are unset, the container env entries are empty and the server reads no sources repository.

## What the template sets

`main.bicep` passes `SOURCES_APP_ID`, `SOURCES_APP_INSTALLATION_ID` and `SOURCES_APP_PRIVATE_KEY_SECRET_NAME` to each container app (prod from `sourcesApp*`, staging from `sourcesApp*Staging`). `SOURCES_REPO` is a plain constant (`AI-Rosetta-Stone/ai-triad-sources`) on both apps, not a secret and not a PI step. The server defaults it to the same value and treats a malformed value as "not configured". `AI_TRIAD_SOURCES_ROOT` stays unset. The reader that uses them is t/2038.

## Runbook notes (from Second Opinion on the reader)

- The reader's repo-reachability probe (`GET /repos/<repo>`) is cached for 5 minutes. After an App uninstall or a wrong repo, reads show `repo_unreachable` only after up to 5 minutes.
- The token minter caches the private key. After a Key Vault key rotation, restart the replica (through the release route) for the new key to be read.
- The App must be installed on `ai-triad-sources` only, with Contents:read; the minter refuses a token wider than asked. Confirm this on the App's settings page; the template cannot.
- Apply staging first, and confirm staging's identity can read its secret in the staging vault before prod.
