# Storage roles, step 2: remove the three account-scope data roles (t/2186)

Status: written 2026-12-15 for the T2 PR that removes `blobRoleAssignment` from `main.bicep`. **Nothing is deleted by merging that PR.** ARM incremental deploys do not delete a resource that was removed from the template, so the deletes below are a separate, posted step by the Owner login after the release that carries the PR. Reader: Security.

Account `staitriadkvwl3nywge4iw`. Step 1 (#7190, live since release AK) already added the container-scoped roles: the prod app has Blob Data Contributor on `analytics`, `brief-exports`, `community`, `user-content`; the deploy identity has Blob Data Reader on the eight gate containers.

## The three assignments to remove (account scope)

| Assignment name | Role | Principal (object id) |
|---|---|---|
| `365854b8-23de-5f02-9330-de67cc4ae2c3` | Storage Blob Data Contributor | prod app `taxonomy-editor`, `01784833-070f-4ff8-bf9f-9e52e947b9e5` (in `main.bicep` until this PR) |
| `916db61b-e315-40bf-9cca-7689b607681e` | Storage Blob Data Contributor | deploy identity `github-ai-triad-deploy`, `de5fcc3d-4804-42c7-9569-0b0f59b0439e` (never in the template) |
| `cbd5c00a-c514-458f-b0b6-4719b30013c4` | Storage File Data Privileged Reader | the same deploy identity (never in the template; granted by t/4390; DevOps Lead confirmed on t/2186 that no live CI or scheduled gate reads the share with it) |

The deploy identity's other roles (Contributor and User Access Administrator on the resource group) are not touched. The drift manifest `operations/devops/deploy-identity-rbac-manifest.json` loses the two storage entries in the same change set (DevOps Lead's commit), or the scheduled drift check fires.

## Before (post these on t/2186)

1. The role list of the Owner login: `az role assignment list --assignee <login object id> --all --query "[].[roleDefinitionName,scope]" -o tsv` (expected: the 5 standing roles).
2. The three assignments at account scope: `az role assignment list --scope <account id> --query "[?ends_with(scope,'staitriadkvwl3nywge4iw')].[name,roleDefinitionName,principalId]" -o tsv` (expected: the three above, nothing else for these two principals).
3. The container-scoped assignments exist: 4 for the prod app, 8 for the deploy identity (`az role assignment list --scope <account id>/blobServices/default/containers/<name>`).
4. The 7-day baseline of read errors on the prod app: `ContainerAppConsoleLogs_CL | where ContainerAppName_s == 'taxonomy-editor' and Log_s has 'not authorized to perform this operation'` (expected 0; t/2186#14 shows this is the line a missing role produces) and blob 403s in `StorageBlobLogs` (0; writes and deletes only, PI D-98).

## Remove (Owner login, one command each, nothing else)

```
az role assignment delete --ids <account id>/providers/Microsoft.Authorization/roleAssignments/365854b8-23de-5f02-9330-de67cc4ae2c3
az role assignment delete --ids <account id>/providers/Microsoft.Authorization/roleAssignments/916db61b-e315-40bf-9cca-7689b607681e
az role assignment delete --ids <account id>/providers/Microsoft.Authorization/roleAssignments/cbd5c00a-c514-458f-b0b6-4719b30013c4
```

Order: the prod app first, then watch 15 minutes (smoke through the app: a write and a read on each of the four containers; the error query above), then the deploy identity's two. RBAC changes can take several minutes to take effect; do not judge the smoke before 5 minutes after each delete.

## Rollback (one command per role, Owner login)

```
az role assignment create --assignee-object-id 01784833-070f-4ff8-bf9f-9e52e947b9e5 --assignee-principal-type ServicePrincipal --role "Storage Blob Data Contributor" --scope <account id>
az role assignment create --assignee-object-id de5fcc3d-4804-42c7-9569-0b0f59b0439e --assignee-principal-type ServicePrincipal --role "Storage Blob Data Contributor" --scope <account id>
az role assignment create --assignee-object-id de5fcc3d-4804-42c7-9569-0b0f59b0439e --assignee-principal-type ServicePrincipal --role "Storage File Data Privileged Reader" --scope <account id>
```

(The new assignments get new names; only the role and scope matter.) If the prod app's account-scope assignment is re-created by hand, a later deploy of the template does not remove it (the resource is no longer declared); delete it again by name when the cause is fixed.

## After

Post the role list of the Owner login (expected: still the 5), the three assignments gone, the 8 + 4 container-scoped ones still there, and for 48 hours per day: the error query (expected 0) and the 403 count in `StorageBlobLogs` (expected 0). Security reads each post the same day.
