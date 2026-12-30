<#
.SYNOPSIS
    Parses literal-string env entries from the baseEnv block in main.bicep.

.DESCRIPTION
    Extracts entries where the value is a pure single-quoted string literal —
    no Bicep interpolation (`${...}`), no parameter/resource references.
    These are the only entries that can be statically compared against the
    ExpectedEnvVars table in deploy-azure.yml (t/2631).

    Skipped by design (not static-comparable):
      ALLOWED_ORIGINS             — Bicep string interpolation
      AZURE_KEYVAULT_URL          — resource property reference
      AZURE_STORAGE_ACCOUNT_URL   — resource property reference
      AUTH_DISABLED / AUTH_OPTIONAL / ADMIN_USERS
      GIT_SYNC_ENABLED / GITHUB_* — parameter references (overridden by -ForStaging)
      APPLICATIONINSIGHTS_*       — resource property reference

.PARAMETER BicepPath
    Path to deploy/azure/main.bicep. Defaults to the canonical location
    relative to this script's repo root.

.PARAMETER StagingLoadTest
    t/3717: whether staging is load-test sized. Needed to resolve a
    `stagingLoadTestSize ? 'a' : 'b'` override; without it -ForStaging throws on that form.

.PARAMETER ForStaging
    Also parse var stagingEnvOverrides and merge into the result (staging values
    win over baseEnv). Use when syncing or verifying the staging container app.

.OUTPUTS
    [hashtable] mapping env-var name → literal string value.
    Exits non-zero if the baseEnv block is not found.

.EXAMPLE
    $env = . ./operations/devops/Get-BicepBaseEnv.ps1
    $env['NODE_ENV']   # 'production'

.EXAMPLE
    $env = . ./operations/devops/Get-BicepBaseEnv.ps1 -ForStaging
    $env['TAXONOMY_CACHE_DIR']   # '/mnt/staging-state/cache'
#>
[CmdletBinding()]
param(
    [string]$BicepPath,
    [switch]$ForStaging,
    [Nullable[bool]]$StagingLoadTest,   # t/3717: no default, so a caller can't get a size it did not state
    # t/77 Option B: the staging SYNC must refuse to run without the staging App id. Checkers that only
    # read the names or the isolation shape leave it unset, as before.
    [switch]$RequireStagingAppId,
    [switch]$NamesOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# t/4794 TL follow-up 2: a local minimal helper, not a hard dependency on AITriad.psm1 -- this
# script is invoked from many other scripts/CI steps that may not have imported that module
# (same convention as Rotate-SignInSecret.ps1's own local New-ActionableError).
function New-ActionableError {
    param([string]$Goal, [string]$Problem, [string]$Location, [string]$NextSteps)
    "Goal: $Goal`nProblem: $Problem`nLocation: $Location`nResolve: $NextSteps"
}

if (-not $BicepPath) {
    $repoRoot = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    $BicepPath = Join-Path $repoRoot 'deploy/azure/main.bicep'
}

if (-not (Test-Path $BicepPath)) {
    throw "main.bicep not found at: $BicepPath"
}

$content = Get-Content $BicepPath -Raw

# Locate the baseEnv block: var baseEnv = [ ... ]
# Capture everything between the opening '[' and the matching ']'
if ($content -notmatch '(?s)var baseEnv\s*=\s*\[(.*?)\]') {
    Write-Error "baseEnv block not found in $BicepPath"
    exit 1
}
$block = $Matches[1]

# Match entries where the value is a pure single-quoted string literal.
# Excludes: values with ${...} (interpolation), or values without quotes (param refs).
$literalPattern = @"
\{\s*name:\s*'([^']+)',\s*value:\s*'([^'\$\{\}]*)'\s*\}
"@.Trim()

if ($NamesOnly) {
    # Return all key names from baseEnv (and stagingEnvOverrides if ForStaging),
    # regardless of value type (literal, interpolated, param-ref). Used by
    # Sync-StagingEnv.ps1 to scope its orphan-removal reconcile safely (t/3345).
    $namePattern = "\{\s*name:\s*'([^']+)'"
    $allNames    = [System.Collections.Generic.List[string]]::new()
    foreach ($src in @($block)) {
        $src | Select-String -Pattern $namePattern -AllMatches | ForEach-Object {
            foreach ($m in $_.Matches) {
                $n = $m.Groups[1].Value
                if ($n -notin $allNames) { $allNames.Add($n) }
            }
        }
    }
    if ($ForStaging -and $content -match '(?s)var stagingEnvOverrides\s*=\s*\[(.*?)\]') {
        $stagingBlock = $Matches[1]
        $stagingBlock | Select-String -Pattern $namePattern -AllMatches | ForEach-Object {
            foreach ($m in $_.Matches) {
                $n = $m.Groups[1].Value
                if ($n -notin $allNames) { $allNames.Add($n) }
            }
        }
    }
    # t/1472: the staging container's env is `var stagingContainerEnv = concat(stagingBaseEnv, <extra vars>...)`. The extras
    # (stagingExtraFreeTier, stagingExtraFreePoolTokensCap, and any added later) declare entries OUTSIDE baseEnv and
    # stagingEnvOverrides. Left out of the managed set, Sync-StagingEnv would class them orphans and remove them at every
    # deploy-staging run. So derive the set from the concat: for every var it names (other than the ones already read above), read
    # ALL its `name: 'X'` keys, including the `cond ? [ { ... } ] : []` form. A key counts as managed even when the conditional
    # is empty today, so the entry is not pruned while its param is ''. Fail closed: a named var with no parseable block (not
    # found, or no name keys) throws, rather than returning a short set that would prune its entries.
    if ($ForStaging) {
        if ($content -match '(?s)var stagingContainerEnv\s*=\s*concat\((.*?)\)') {
            $covered = @('baseEnv', 'stagingEnvOverrides', 'stagingBaseEnv')   # stagingBaseEnv = filter(baseEnv) + stagingEnvOverrides, both read above
            $named = @($Matches[1] -split ',' | ForEach-Object { ($_ -replace '//.*$', '').Trim() } | Where-Object { $_ })
            $declStart = '(?m)^(?:var|param|resource|output|module|func|type|targetScope|metadata)\b'
            foreach ($id in $named) {
                if ($id -in $covered) { continue }
                if ($id -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
                    throw (New-ActionableError -Goal 'Derive the managed staging env names from stagingContainerEnv' `
                        -Problem "stagingContainerEnv names '$id', which is not a plain var name this parser can follow" `
                        -Location 'Get-BicepBaseEnv.ps1, -NamesOnly -ForStaging (t/1472)' `
                        -NextSteps 'Name only plain vars in the concat(...) in main.bicep, or extend the parser deliberately. Never return a short set: Sync-StagingEnv would remove the entries it did not read.')
                }
                $start = [regex]::Match($content, "(?m)^var\s+$([regex]::Escape($id))\s*=")
                $body = $null
                if ($start.Success) {
                    $rest = $content.Substring($start.Index + $start.Length)
                    $next = [regex]::Match($rest, $declStart)
                    $body = if ($next.Success) { $rest.Substring(0, $next.Index) } else { $rest }
                    $body = ($body -split "`n" | ForEach-Object { $_ -replace '//.*$', '' }) -join "`n"   # a comment may mention name: 'X'
                }
                $found = @()
                if ($body) { $found = @([regex]::Matches($body, $namePattern) | ForEach-Object { $_.Groups[1].Value }) }
                if ($found.Count -eq 0) {
                    throw (New-ActionableError -Goal 'Derive the managed staging env names from stagingContainerEnv' `
                        -Problem "stagingContainerEnv names '$id' but no parseable `{ name: 'X', ... }` block was found for it ($(if ($start.Success) { 'declared, but it has no name keys' } else { 'no `var` declaration found' }))" `
                        -Location 'Get-BicepBaseEnv.ps1, -NamesOnly -ForStaging (t/1472)' `
                        -NextSteps "Declare var $id as an array of { name: 'X', ... } entries (a conditional `cond ? [ {...} ] : []` is fine), or extend the parser. Sync-StagingEnv would otherwise treat its entries as orphans and remove them (t/1472).")
                }
                foreach ($n in $found) { if ($n -notin $allNames) { $allNames.Add($n) } }
            }
        } else {
            # Fail closed (TL p/9#1457): this set decides which live env vars Sync-StagingEnv deletes, so a short set is fail-open.
            throw (New-ActionableError -Goal 'Derive the managed staging env names from stagingContainerEnv' `
                -Problem "'var stagingContainerEnv = concat(...)' was not found in $BicepPath (renamed, or built another way), so the extras it names cannot be read" `
                -Location 'Get-BicepBaseEnv.ps1, -NamesOnly -ForStaging (t/1472)' `
                -NextSteps 'Keep the staging container env as var stagingContainerEnv = concat(stagingBaseEnv, <extra vars>), or update this parser deliberately. Never return a short set: Sync-StagingEnv would remove the live env vars it did not read.')
        }
    }
    return [string[]]$allNames
}

$result = @{}
$block | Select-String -Pattern $literalPattern -AllMatches | ForEach-Object {
    foreach ($m in $_.Matches) {
        $name  = $m.Groups[1].Value
        $value = $m.Groups[2].Value
        $result[$name] = $value
    }
}

if ($ForStaging) {
    if ($content -match '(?s)var stagingEnvOverrides\s*=\s*\[(.*?)\]') {
        $stagingBlock = $Matches[1]

        # Param literal defaults, needed to resolve a bare-identifier override value (below).
        $paramLiteralPattern = "param\s+([A-Za-z_][A-Za-z0-9_]*)\s+string\s*=\s*'([^'\$\{\}]*)'"
        $paramDefaults = @{}
        $content | Select-String -Pattern $paramLiteralPattern -AllMatches | ForEach-Object {
            foreach ($m in $_.Matches) { $paramDefaults[$m.Groups[1].Value] = $m.Groups[2].Value }
        }

        # t/4794 incident, fail-closed per t/4794#4 (TL): walk EVERY override entry (not just the
        # ones a pattern happens to match), one per line -- every real stagingEnvOverrides entry in
        # this file is single-line `{ name: 'X', value: <expr> }`. An entry whose <expr> can't be
        # resolved to a literal (not a quoted non-interpolated string, not a bare identifier naming
        # a param with a literal default) is fine to leave unmanaged IF baseEnv never exposed that
        # key as a literal either (e.g. ALLOWED_ORIGINS -- interpolated on both sides, by design,
        # t/4794#4 scoping). But if baseEnv DID supply a literal for that key, an unresolvable
        # override can never shadow it -- silently leaving baseEnv's (prod) value in place is
        # exactly the incident. THROW, naming the key and the unresolved expression, rather than
        # repeat the silent skip for the next shape of this bug.
        $entryLinePattern = "^\{\s*name:\s*'([^']+)',\s*value:\s*(.+?)\s*\}$"
        foreach ($rawLine in ($stagingBlock -split "`n")) {
            $line = $rawLine.Trim()
            if ($line -eq '' -or $line.StartsWith('//')) { continue }  # blank line or comment -- always safe to skip

            if ($line -notmatch $entryLinePattern) {
                # t/4794 TL follow-up 1: a line that LOOKS like an override entry (has a quoted
                # `name:`) but doesn't match the single-line shape -- e.g. it spans multiple lines
                # -- must THROW, not silently skip. Silently skipping an entry we can't even parse
                # the shape of is the same mechanism as the incident, just a different trigger.
                if ($line -match "name:\s*'([^']+)'") {
                    throw (New-ActionableError -Goal 'Resolve stagingEnvOverrides for the staging reconcile' `
                        -Problem "an entry near `"$line`" does not match the expected single-line { name: 'X', value: <expr> } shape (it may span multiple lines)" `
                        -Location 'Get-BicepBaseEnv.ps1, -ForStaging override walk' `
                        -NextSteps 'Rewrite the entry in main.bicep as a single line, or extend the parser deliberately -- never let an unparseable entry silently fall through (t/4794).')
                }
                continue
            }
            $name = $Matches[1]
            $rawValue = $Matches[2]

            # t/3717: the one conditional form resolved, and only with the flag stated by the caller.
            if ($rawValue -cmatch "^stagingLoadTestSize \? '([^'\$\{\}]*)' : '([^'\$\{\}]*)'$") {
                if ($null -eq $StagingLoadTest) {
                    throw (New-ActionableError -Goal 'Resolve stagingEnvOverrides for the staging reconcile' `
                        -Problem "entry '$name' depends on stagingLoadTestSize, and no -StagingLoadTest was given" `
                        -Location 'Get-BicepBaseEnv.ps1, -ForStaging override walk' `
                        -NextSteps 'Pass -StagingLoadTest $true or $false, from the size the live staging app has (t/3717).')
                }
                $result[$name] = if ($StagingLoadTest) { $Matches[1] } else { $Matches[2] }
                continue
            }
            if ($rawValue -match "^'([^'\$\{\}]*)'$") {
                $result[$name] = $Matches[1]
                continue
            }
            # t/2036 (D-146): staging's read-only sources App ids and key-secret NAME are deploy-time repo variables
            # (the bicep param default is empty), so the expectation comes from the step's env, like the staging App id.
            # Unset = expectation stays empty, which matches a deploy made before the Apps exist.
            $sourcesStagingEnv = @{ sourcesAppIdStaging = 'SYNC_SOURCES_APP_ID_STAGING'; sourcesAppInstallationIdStaging = 'SYNC_SOURCES_APP_INSTALLATION_ID_STAGING'; sourcesAppPrivateKeySecretNameStaging = 'SYNC_SOURCES_APP_PRIVATE_KEY_SECRET_NAME_STAGING' }
            if ($sourcesStagingEnv.ContainsKey($rawValue)) {
                $result[$name] = [string][Environment]::GetEnvironmentVariable($sourcesStagingEnv[$rawValue])
                continue
            }
            if ($rawValue -match '^[A-Za-z_][A-Za-z0-9_]*$' -and $paramDefaults.ContainsKey($rawValue)) {
                $result[$name] = $paramDefaults[$rawValue]
                continue
            }
            # t/77 Option B (PI decision, 2026-11-15): the staging App id is a deploy-time value, not a literal,
            # so it cannot be resolved statically. Take it from SYNC_GITHUB_APP_ID_STAGING, which the calling
            # workflow step passes in, and fail closed when that is empty. STAGING_APP_ID must never be left unset.
            # STAGING_APP_ID and GITHUB_APP_ID both take the staging App id (t/77 Option B, SO t/77#13).
            if ($name -in @('STAGING_APP_ID','GITHUB_APP_ID') -and $rawValue -eq 'stagingGithubAppId') {
                if (-not $env:SYNC_GITHUB_APP_ID_STAGING -and -not $RequireStagingAppId) { continue }  # unresolved, as before
                if (-not $env:SYNC_GITHUB_APP_ID_STAGING) {
                    throw (New-ActionableError -Goal 'Resolve stagingEnvOverrides for the staging reconcile' `
                        -Problem "entry '$name' = stagingGithubAppId, but SYNC_GITHUB_APP_ID_STAGING is empty in this step" `
                        -Location 'Get-BicepBaseEnv.ps1, -ForStaging override walk' `
                        -NextSteps 'Set the repo variable SYNC_GITHUB_APP_ID_STAGING and pass it to the sync step in deploy-staging.yml. Staging must not run without its App id.')
                }
                $result[$name] = $env:SYNC_GITHUB_APP_ID_STAGING
                continue
            }
            if ($result.ContainsKey($name)) {
                throw (New-ActionableError -Goal 'Resolve stagingEnvOverrides for the staging reconcile' `
                    -Problem "entry '$name' = $rawValue cannot be resolved to a literal value, but baseEnv already supplies a literal for this key" `
                    -Location 'Get-BicepBaseEnv.ps1, -ForStaging override walk' `
                    -NextSteps 'The override would silently fail to apply and baseEnv (prod)''s value would ship to staging unchanged -- give the param a literal default, or make the override a quoted literal (t/4794).')
            }
        }
    } else {
        Write-Warning "stagingEnvOverrides block not found in $BicepPath — only baseEnv entries returned"
    }
}

return $result
