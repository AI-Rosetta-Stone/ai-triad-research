# Deployment Facts — Canonical Source of Truth

**Owner:** DevOps. **Last verified:** 2026-07-27 against Azure via `az containerapp list` / `az containerapp env list` (see [Re-verify](#re-verify)).

This is the single source of truth for the deployment's identity facts. The DevOps, Azure, and Docker `AGENTS.md` files **link here — they must not restate these values inline** (inline copies drift out of sync; that drift was the t/1735 bug).

## Production

| Fact | Value |
|---|---|
| Container App | `taxonomy-editor` |
| Resource Group | `ai-triad` |
| Region | East US |
| ACA Environment | `cae-aitriad` (Consumption plan) |
| App URL | https://taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io |
| Env domain suffix | `yellowbush-aeda037d.eastus.azurecontainerapps.io` |
| Container Image | `ghcr.io/ai-rosetta-stone/taxonomy-editor:latest` — **GHCR, not Azure Container Registry** |
| Storage Account / File Share | `staitriadkvwl3nywge4iw` / `taxonomy-data` |
| Scale | 0–1 replicas, 1.5 CPU / 3 GiB RAM (scale-to-zero; t/4263, verified live 2026-10-20) |
| Auth | GitHub + Google OAuth via Azure Easy Auth. Token store **disabled** on both apps (t/4132; enforced by the t/4133 deploy gate). See [Easy Auth limitations](#easy-auth-limitations). |
| API keys | BYOK: users supply their own keys through the app UI (ADR-002). **Exception:** two operator-funded Gemini pool secrets, each optional and enabled only when its `main.bicep` param is set: `free-tier-gemini-key` (`FREE_TIER_GEMINI_KEY`, the anonymous free tier) and `gemini-paid-key` (`GEMINI_PAID_KEY`, a last-resort fallback, t/950, [design](../../../docs/design/paid-gemini-fallback.md)). Both are live in prod (verified 2026-10-12). No other provider key belongs in infra. |
| Cost target | $0–5/month for **Azure** resources. Gemini usage on the two pool keys is billed to the operator's Google account, outside Azure, and is not covered by this target. |

## Staging

| Fact | Value |
|---|---|
| Container App | `taxonomy-editor-staging` |
| Resource Group | `ai-triad` |
| Region | East US |
| App URL | https://taxonomy-editor-staging.yellowbush-aeda037d.eastus.azurecontainerapps.io |

## Which route applies which template

The infra apply (`Invoke-TaxEditorInfraApply`, which dispatches `deploy-infra.yml`) applies `deploy/azure/infra-monitoring.bicep` only: the alert rules and their action group. `deploy/azure/main.bicep`, including the budget, goes live only with a production deploy (`deploy-azure.yml`), or when `deploy/azure/deploy.ps1` is run by hand, which also applies it.

The `deploy-infra.yml` what-if always shows `alert-data-root-boot-warn` as Modify (`criteria.allOf[0].query`): what-if cannot resolve the `reference()` calls that put the two apps' identity IDs into the query. It is not drift by itself (checked 2026-12-28, t/3664), but it would also hide a real change to that query, so compare the query text if you changed it.

## Easy Auth limitations

- **No client-directed GitHub sign-in.** `POST /.auth/login/github` with `{"access_token": …}` returns **500** (sub-status 74) for any token. The ACA Easy Auth middleware (v1.14.4.0) throws `System.NotImplementedException` in `GitHubProvider.HandleClientDirectedLoginAsync`. That's independent of the token store: it reproduced with a blob-backed store on staging (t/4134#25, 2026-10-20). Interactive sign-in (`GET /.auth/login/github` → 302) is unaffected.
- **Consequence:** an automated *signed-in* smoke can't use GitHub. It would need a provider that implements client-directed sign-in (an Entra test identity, which is a PI accounts decision and hasn't been taken). The hosted auth smoke (`auth-smoke.yml`) covers the **anonymous** surface only. The t/4132 class (a token store enabled without storage) is prevented by the t/4133 deploy gate.

## Re-verify

```
az containerapp list --query "[].{name:name, rg:resourceGroup, location:location, fqdn:properties.configuration.ingress.fqdn}" -o table
az containerapp env list --query "[].{name:name, rg:resourceGroup, location:location, defaultDomain:properties.defaultDomain}" -o table
```

Whenever the deployment identity changes, update **this file** — not the AGENTS.md files (which only link here). Related: [operational-commands.md](operational-commands.md), [production-release.md](production-release.md).

## Drift corrected (t/1735, 2026-07-27)

The Azure `AGENTS.md` "Current Deployment" block had drifted on four facts; corrected here against live Azure:

| Fact | Stale (wrong) | Actual |
|---|---|---|
| App name | `ai-triad-taxonomy-editor` | `taxonomy-editor` |
| Region | East US 2 | East US |
| ACA Environment | `ai-triad-prod` | `cae-aitriad` |
| Registry | Azure Container Registry (Basic) | GHCR (`ghcr.io/ai-rosetta-stone/taxonomy-editor`) |

The DevOps `AGENTS.md` "Live Deployment" block was already correct and matched Azure.
