# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
Writes the what-if verdict file (contract v1, t/947#2 as amended by t/947#4) that Deploy-TaxEditorRelease checks.

.DESCRIPTION
Runs the Bicep what-if of a candidate SHA against live prod twice: once with the candidate's template, once
with the template of what prod runs now (the control, at -ControlSha). It diffs the two results, so the
baseline what-if noise that appears identically in both is not reported, and writes ONE JSON file:

  $env:LOCALAPPDATA\AITriad\deploy-verdicts\whatif-<full sha>.json   (outside every git working tree)

verdict is PASS only when there are no resource deletes, no Key Vault change, and every changed resource
matches an -Intended entry. Otherwise STOP. A Key Vault change always forces STOP.

The file holds resource names, change kinds and property paths only. Parameter values, secret values and
before/after values are never written (values are only hashed to detect a change under the same path).

Container-app env changes show in what-if only as an 'env' leaf (no variable names), so the verdict carries a blindSpots entry
with the size of the source diff, for a human to read. A human still decides -Intended.

This script runs `az deployment group what-if`, which reads live state and writes nothing. It adds two
temporary git worktrees under .worktrees/ and removes them. -WhatIf prints the plan and does neither.

.PARAMETER Sha
Full 40-hex candidate commit.
.PARAMETER ControlSha
Full 40-hex commit prod runs now. Default: prod's /health buildSha (resolved to the full SHA).
.PARAMETER ParamsFile
Path to the what-if parameters JSON (the t/838#28 recipe: live revision pins, the live image digest for both
sides, placeholder secrets). Required to run az.
.PARAMETER ControlParamsFile
Optional what-if parameters JSON for the CONTROL run only. Use it when the candidate adds or removes a template
parameter: the control template (what prod runs now) rejects a parameters file that names a parameter it does not
declare. The file must carry the same values as -ParamsFile for every parameter both templates declare. Default:
-ParamsFile for both runs. The verdict records a hash of each file (paramsFileSha256, controlParamsFileSha256; the latter is null when -ControlParamsFile is not given).
.PARAMETER Intended
Entries @{ Resource = '<wildcard on the resource key>'; Ticket = 't/NNN'; Change = 'Create|Modify|Delete' (optional) }.
A changed resource that matches none is `unintended` and forces STOP.
.PARAMETER Author
Collaborator id of whoever checked the comparison.
.PARAMETER Ticket
The deploy ticket the verdict belongs to.
.PARAMETER ControlWhatIfPath
.PARAMETER CandidateWhatIfPath
Offline mode: use two saved what-if JSON files instead of running az (tests and re-use).
.PARAMETER OutPath
Override the output path. Refused when the folder is inside a git working tree.
.PARAMETER Now
Test seam for generatedAt.
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$Sha,
    [ValidatePattern('^[0-9a-f]{40}$')][string]$ControlSha,
    [string]$ParamsFile,
    [string]$ControlParamsFile,
    [hashtable[]]$Intended = @(),
    [Parameter(Mandatory)][string]$Author,
    [Parameter(Mandatory)][string]$Ticket,
    [string]$ResourceGroup = 'ai-triad',
    [string]$ProdHost = 'taxonomy-editor.yellowbush-aeda037d.eastus.azurecontainerapps.io',
    [string]$ControlWhatIfPath,
    [string]$CandidateWhatIfPath,
    [string]$OutPath,
    [string]$RepoRoot,
    [datetime]$Now = [datetime]::UtcNow
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

# ---- pure functions (dot-sourced by the Pester suite with -Sha etc. unused: see the guard at the bottom) ------

function ConvertTo-WhatIfLeafMap {
    # what-if JSON -> @{ <resource key> = @{ Change = <resource-level change>; Leaves = @{ '<path>|<kind>|<valueHash>' = '<path>' } } }
    # NoChange and Ignore are skipped. The resource key is the text after the FIRST '/providers/', so a role assignment
    # scoped to a vault keeps the vault in its key (the Key Vault check depends on it).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$WhatIf)
    $map = @{}
    $sha1 = [System.Security.Cryptography.SHA1]::Create()
    $hash = { param($v) if ($null -eq $v) { '' } else { ([BitConverter]::ToString($sha1.ComputeHash([Text.Encoding]::UTF8.GetBytes(($v | ConvertTo-Json -Depth 20 -Compress)))) -replace '-', '').Substring(0, 12) } }
    $walk = {
        param($deltas, $prefix, $entry)
        foreach ($d in @($deltas | Where-Object { $null -ne $_ })) {
            # Real what-if deltas omit properties (no path, no before/after on some entries): read them defensively.
            $dp = if ($d.PSObject.Properties['path']) { "$($d.path)" } else { '' }
            $p = if ($prefix -and $dp) { "$prefix.$dp" } elseif ($prefix) { $prefix } else { $dp }
            if ($d.PSObject.Properties['children'] -and @($d.children | Where-Object { $null -ne $_ }).Count -gt 0) { & $walk $d.children $p $entry; continue }
            $coarse = ($p -replace '\.\d+(?=\.|$)', '[]')
            $bv = if ($d.PSObject.Properties['before']) { $d.before } else { $null }
            $av = if ($d.PSObject.Properties['after']) { $d.after } else { $null }
            $pk = if ($d.PSObject.Properties['propertyChangeType']) { "$($d.propertyChangeType)" } else { '' }
            $key = "$p|$pk|$(& $hash $bv)>$(& $hash $av)"
            $entry.Leaves[$key] = $coarse
            # values stay in memory for the exact key-vault exemption check; nothing here is ever written to the verdict
            $entry.Raw += [pscustomobject]@{ Path = $p; Kind = $pk; Before = $bv; After = $av }
        }
    }
    foreach ($c in @($WhatIf.changes)) {
        if ($c.changeType -in 'NoChange', 'Ignore') { continue }
        $id = ($c.resourceId -split '/providers/', 2)[1]
        $entry = @{ Change = [string]$c.changeType; Leaves = @{}; Raw = @() }
        $hasDelta = $c.PSObject.Properties['delta'] -and @($c.delta | Where-Object { $null -ne $_ }).Count -gt 0
        if ($hasDelta) { & $walk $c.delta '' $entry } else { $entry.Leaves["(resource)|$($c.changeType)|"] = '(resource)' }
        $map[$id] = $entry
    }
    return $map
}

function Get-WhatIfCounts {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$WhatIf)
    $n = @{ modify = 0; noChange = 0; ignore = 0; create = 0; delete = 0 }
    foreach ($c in @($WhatIf.changes)) {
        switch ([string]$c.changeType) { 'Modify' { $n.modify++ } 'NoChange' { $n.noChange++ } 'Ignore' { $n.ignore++ } 'Create' { $n.create++ } 'Delete' { $n.delete++ } 'Deploy' { $n.modify++ } }
    }
    return $n
}

function Compare-WhatIfLeafMaps {
    # Candidate-vs-control difference: one record per resource whose leaf set differs.
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$Control, [Parameter(Mandatory)][hashtable]$Candidate)
    $out = @()
    foreach ($id in (@($Control.Keys) + @($Candidate.Keys) | Sort-Object -Unique)) {
        $a = $Control[$id]; $b = $Candidate[$id]
        $aKeys = if ($a) { @($a.Leaves.Keys) } else { @() }
        $bKeys = if ($b) { @($b.Leaves.Keys) } else { @() }
        $added = @($bKeys | Where-Object { $_ -notin $aKeys })
        $removed = @($aKeys | Where-Object { $_ -notin $bKeys })
        if ($added.Count -eq 0 -and $removed.Count -eq 0) { continue }
        $paths = @(@($added | ForEach-Object { $b.Leaves[$_] }) + @($removed | ForEach-Object { $a.Leaves[$_] }) | Sort-Object -Unique | Select-Object -First 20)
        $change = if ($b -and -not $a) { $b.Change } elseif ($a -and -not $b) { 'Modify' } elseif ($b.Change -eq 'Delete') { 'Delete' } else { $b.Change }
        $out += [pscustomobject]@{ Resource = $id; Change = $change; Paths = $paths }
    }
    return $out
}

function Get-WhatIfInputHash {
    # sha256 of the what-if result as compact JSON: the same input gives the same hash whether it was read from a
    # file or came straight from az. Only the hash is recorded (the what-if itself holds resource ids and values).
    [CmdletBinding()]
    param([Parameter(Mandatory)]$WhatIf)
    $bytes = [Text.Encoding]::UTF8.GetBytes(($WhatIf | ConvertTo-Json -Depth 50 -Compress))
    return ([BitConverter]::ToString([System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)) -replace '-', '').ToLowerInvariant()
}

function Assert-IntendedEntries {
    # An -Intended entry that matches everything would turn every change into 'intended', so a bare wildcard is refused
    # (TL review of #5782, V2). A pattern must keep at least one literal character, and every entry names a ticket.
    [CmdletBinding()]
    param([hashtable[]]$Intended = @())
    foreach ($i in @($Intended)) {
        $r = if ($i.ContainsKey('Resource')) { [string]$i.Resource } else { '' }
        if (-not $r -or -not ($r -replace '[\*\?\[\]]', '').Trim()) {
            New-ActionableError -Goal 'Mark a changed resource as intended' -Problem "An -Intended entry has Resource '$r', which matches every resource" `
                -Location 'Invoke-WhatIfVerdict.ps1 Assert-IntendedEntries' -NextSteps @('Name the resource, with a wildcard only around a literal part (e.g. *managementPolicies/default)') -Throw
        }
        if (-not $i.ContainsKey('Ticket') -or -not [string]$i.Ticket) {
            New-ActionableError -Goal 'Mark a changed resource as intended' -Problem "The -Intended entry for '$r' has no Ticket" `
                -Location 'Invoke-WhatIfVerdict.ps1 Assert-IntendedEntries' -NextSteps @('Add Ticket = ''t/N'' naming why the change is expected') -Throw
        }
    }
}

function Test-KeyVaultBaselineArtifact {
    # The ONE what-if artifact that shows on every prod run (t/861), and nothing wider (TL ruling on V1, p/45#514):
    #  - the role assignment under the PROD vault (not staging's, not any other assignment),
    #  - resource-level change Modify,
    #  - exactly two leaves: properties.principalId (Modify) and properties.principalType (NoEffect),
    #  - principalId qualifies only when its 'after' is the unresolved reference expression to the PROD app's identity
    #    (what-if cannot resolve it), or equals its 'before'. A principalId that changes to a different concrete id is a
    #    principal swap, and a reference to any other app (staging's) is not the artifact either.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Id, [Parameter(Mandatory)]$Entry, [string]$ProdVaultName = 'kv-ait-kvwl3nywge4iw', [string]$ResourceGroup = 'ai-triad')
    if ($Entry.Change -ne 'Modify') { return $false }
    $idPattern = '^Microsoft\.KeyVault/vaults/' + [regex]::Escape($ProdVaultName) + '/providers/Microsoft\.Authorization/roleAssignments/[0-9a-f-]{36}$'
    if ($Id -notmatch $idPattern) { return $false }
    $raw = @($Entry.Raw)
    if ($raw.Count -ne 2) { return $false }
    $pidLeaf = @($raw | Where-Object { $_.Path -eq 'properties.principalId' -and $_.Kind -eq 'Modify' })
    $typeLeaf = @($raw | Where-Object { $_.Path -eq 'properties.principalType' -and $_.Kind -eq 'NoEffect' })
    if ($pidLeaf.Count -ne 1 -or $typeLeaf.Count -ne 1) { return $false }
    $after = $pidLeaf[0].After; $before = $pidLeaf[0].Before
    # Anchored (t/974, SO): the reference must name THIS subscription-shaped path, the prod resource group and exactly the app
    # 'taxonomy-editor' (the closing quote ends the name, so 'taxonomy-editor-staging' fails), not a same-named app elsewhere.
    $unresolvedRef = '^\[reference\(''/subscriptions/[0-9a-fA-F-]{36}/resourceGroups/' + [regex]::Escape($ResourceGroup) + '/providers/Microsoft\.App/containerApps/taxonomy-editor'', [^()]*\)\.identity\.principalId\]$'
    if ($after -is [string] -and $after -cmatch $unresolvedRef) { return $true }
    return ($after -is [string] -and $before -is [string] -and $after -ceq $before)
}

function Get-CandidateKeyVaultAndDeletes {
    # TL review of #5782, V1: keyVaultTouched and deletes come from the CANDIDATE what-if itself, not from the
    # candidate-vs-control diff. A vault change that shows in both runs (live drift) would cancel out of a diff and
    # the verdict would say PASS. The only exemption is Test-KeyVaultBaselineArtifact; it is reported in `baseline`
    # so a human can see it, and is not counted as a change.
    [CmdletBinding()]
    param([Parameter(Mandatory)][hashtable]$CandidateMap, [string]$ResourceGroup = 'ai-triad')
    $kv = @(); $baseline = @(); $deletes = @()
    foreach ($id in ($CandidateMap.Keys | Sort-Object)) {
        $e = $CandidateMap[$id]
        $paths = @($e.Leaves.Values | Sort-Object -Unique)
        if ($e.Change -eq 'Delete') { $deletes += $id }
        if ($id -match 'Microsoft\.KeyVault/') {
            if (Test-KeyVaultBaselineArtifact -Id $id -Entry $e -ResourceGroup $ResourceGroup) { $baseline += [ordered]@{ resource = $id; change = $e.Change; paths = $paths } }
            else { $kv += [ordered]@{ resource = $id; change = $e.Change; paths = $paths } }
        }
    }
    return [pscustomobject]@{ KeyVault = $kv; Baseline = $baseline; Deletes = $deletes }
}

function Compare-WiParamsFiles {
    # Pure (t/2211): key-by-key comparison of the control and candidate what-if parameters files. Values are hashed (sha256 of
    # the key's compressed JSON) and never returned. A control file that differs from the candidate's in a key BOTH name, or that
    # names a key the candidate lacks, could hide a difference between the two runs, so the caller refuses those. Keys only the
    # candidate names (the parameter a release adds) are reported as omittedFromControl.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ControlFile, [Parameter(Mandatory)][string]$CandidateFile)
    function Get-KeyHashes([string]$File) {
        $j = Get-Content -LiteralPath $File -Raw | ConvertFrom-Json -Depth 50
        $h = [ordered]@{}
        foreach ($prop in $j.parameters.PSObject.Properties) {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($prop.Value | ConvertTo-Json -Depth 50 -Compress))
            $h[$prop.Name] = [BitConverter]::ToString([Security.Cryptography.SHA256]::HashData($bytes)).Replace('-', '').ToLowerInvariant()
        }
        return $h
    }
    $c = Get-KeyHashes $ControlFile
    $n = Get-KeyHashes $CandidateFile
    $shared = @($c.Keys | Where-Object { $n.Contains($_) })
    return [ordered]@{
        sharedKeys = $shared.Count
        differingKeys = @($shared | Where-Object { $c[$_] -ne $n[$_] } | Sort-Object)
        omittedFromControl = @($n.Keys | Where-Object { -not $c.Contains($_) } | Sort-Object)
        onlyInControl = @($c.Keys | Where-Object { -not $n.Contains($_) } | Sort-Object)
    }
}

function New-WhatIfVerdict {
    # Pure: builds the contract-v1 object from the two what-if results and the human's -Intended list.
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]$ControlWhatIf, [Parameter(Mandatory)]$CandidateWhatIf,
        [Parameter(Mandatory)][string]$Sha, [Parameter(Mandatory)][string]$ControlSha, [string]$ProdRevision,
        [Parameter(Mandatory)][string]$Author, [Parameter(Mandatory)][string]$Ticket, [Parameter(Mandatory)][string]$ResourceGroup,
        [hashtable[]]$Intended = @(), [object[]]$BlindSpots = @(), [Parameter(Mandatory)][datetime]$Now,
        [ValidateSet('live', 'offline')][string]$Mode = 'live', [string]$ParamsFileSha256, [string]$ControlParamsFileSha256,
        $ParamsComparison = $null, $Validate = $null
    )
    Assert-IntendedEntries -Intended $Intended
    $ctlMap = ConvertTo-WhatIfLeafMap $ControlWhatIf
    $candMap = ConvertTo-WhatIfLeafMap $CandidateWhatIf
    $diff = Compare-WhatIfLeafMaps -Control $ctlMap -Candidate $candMap
    $changed = @()
    foreach ($d in $diff) {
        $hit = $Intended | Where-Object { $d.Resource -like $_.Resource -and (-not $_.ContainsKey('Change') -or $d.Change -eq $_.Change) } | Select-Object -First 1
        $changed += [ordered]@{ resource = $d.Resource; change = $d.Change; paths = @($d.Paths); intended = [bool]$hit; ticket = if ($hit) { [string]$hit.Ticket } else { $null } }
    }
    $fromCandidate = Get-CandidateKeyVaultAndDeletes -CandidateMap $candMap -ResourceGroup $ResourceGroup
    $kv = @($fromCandidate.KeyVault)
    # a vault change the diff found but the candidate-only pass did not (it appears only in the control) is still a vault change
    foreach ($c in @($changed | Where-Object { $_.resource -match 'Microsoft\.KeyVault/' })) {
        if (@($kv | Where-Object { $_.resource -eq $c.resource }).Count -eq 0) { $kv += [ordered]@{ resource = $c.resource; change = $c.change; paths = $c.paths } }
    }
    $deletes = @(@($fromCandidate.Deletes) + @($changed | Where-Object { $_.change -eq 'Delete' } | ForEach-Object { $_.resource }) | Sort-Object -Unique)
    $unintended = @($changed | Where-Object { -not $_.intended } | ForEach-Object { $_.resource })
    # t/2211: what-if does not run the duplicate-resource check that create and validate run (release AK, t/2209), so a live
    # verdict also needs `az deployment group validate` to pass on the candidate; $Validate is $null only in offline mode.
    $validateOk = ($null -eq $Validate) -or [bool]$Validate.ok
    $pass = ($deletes.Count -eq 0 -and $kv.Count -eq 0 -and $unintended.Count -eq 0 -and $validateOk)
    return [ordered]@{
        schemaVersion = 1
        kind = 'bicep-whatif-verdict'
        mode = $Mode
        sha = $Sha
        controlSha = $ControlSha
        prodRevision = $ProdRevision
        generatedAt = $Now.ToUniversalTime().ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
        author = $Author
        ticket = $Ticket
        resourceGroup = $ResourceGroup
        inputs = [ordered]@{
            controlWhatIfSha256 = (Get-WhatIfInputHash $ControlWhatIf)
            candidateWhatIfSha256 = (Get-WhatIfInputHash $CandidateWhatIf)
            paramsFileSha256 = if ($ParamsFileSha256) { $ParamsFileSha256 } else { $null }
            controlParamsFileSha256 = if ($ControlParamsFileSha256) { $ControlParamsFileSha256 } else { $null }
        }
        paramsComparison = $ParamsComparison
        validate = $Validate
        counts = [ordered]@{ control = (Get-WhatIfCounts $ControlWhatIf); candidate = (Get-WhatIfCounts $CandidateWhatIf) }
        changedResources = $changed
        keyVaultTouched = ($kv.Count -gt 0)
        keyVaultChanges = $kv
        keyVaultBaselineArtifacts = @($fromCandidate.Baseline)
        deletes = $deletes
        unintended = $unintended
        blindSpots = @($BlindSpots)
        verdict = if ($pass) { 'PASS' } else { 'STOP' }
    }
}

function Invoke-WiNative {
    # Runs a native command and returns its exit code, stdout and stderr separately. Every caller checks Code.
    # A function (not inline `&`) so the Pester suite can mock it.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Exe, [string[]]$Arguments = @())
    # A redirect (2>file) honours $WhatIfPreference, so under -WhatIf stderr would silently not be captured. The callers
    # that reach this under -WhatIf are read-only; the writing steps all come after the ShouldProcess check.
    $WhatIfPreference = $false
    $errFile = [IO.Path]::GetTempFileName()
    try {
        $out = & $Exe @Arguments 2>$errFile
        $code = $LASTEXITCODE
        $err = (Get-Content -LiteralPath $errFile -Raw -ErrorAction SilentlyContinue)
        return [pscustomobject]@{ Code = $code; StdOut = (@($out) -join "`n"); StdErr = "$err".Trim() }
    } finally { Remove-Item -LiteralPath $errFile -Force -ErrorAction SilentlyContinue }
}

function Format-WiStderr { param([string]$Text) $t = "$Text".Trim(); if ($t.Length -gt 600) { $t.Substring(0, 600) + ' ...' } elseif ($t) { $t } else { '(no stderr)' } }

function Resolve-WiControlSha {
    # prod's /health buildSha must be 40-hex, or an abbreviation that git resolves to a commit (TL review, V3).
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$BuildSha, [Parameter(Mandatory)][string]$Root)
    if ($BuildSha -match '^[0-9a-f]{40}$') { return $BuildSha }
    if ($BuildSha -notmatch '^[0-9a-f]{7,39}$') {
        New-ActionableError -Goal "Read prod's buildSha" -Problem "/health returned a buildSha that is not a commit id: '$BuildSha'" `
            -Location 'Invoke-WhatIfVerdict.ps1 Resolve-WiControlSha' -NextSteps @('Check https://<prod>/health by hand', 'Pass -ControlSha with the full 40-hex SHA') -Throw
    }
    $r = Invoke-WiNative -Exe git -Arguments @('-C', $Root, 'rev-parse', '--verify', "$BuildSha^{commit}")
    $full = "$($r.StdOut)".Trim()
    if ($r.Code -ne 0 -or $full -notmatch '^[0-9a-f]{40}$') {
        New-ActionableError -Goal "Resolve prod's buildSha '$BuildSha' to a full commit" -Problem "git rev-parse exited $($r.Code): $(Format-WiStderr $r.StdErr)" `
            -Location 'Invoke-WhatIfVerdict.ps1 Resolve-WiControlSha' -NextSteps @('git fetch origin and retry', 'Pass -ControlSha with the full 40-hex SHA') -Throw
    }
    return $full
}

function Get-WiProdRevision {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ResourceGroup)
    $r = Invoke-WiNative -Exe az -Arguments @('containerapp', 'show', '-n', 'taxonomy-editor', '-g', $ResourceGroup, '--query', 'properties.latestRevisionName', '-o', 'tsv')
    $rev = "$($r.StdOut)".Trim()
    if ($r.Code -ne 0 -or -not $rev) {
        New-ActionableError -Goal "Read prod's latest revision" -Problem "az containerapp show exited $($r.Code): $(Format-WiStderr $r.StdErr)" `
            -Location 'Invoke-WhatIfVerdict.ps1 Get-WiProdRevision' -NextSteps @('Run az login and retry', 'Check the resource group name') -Throw
    }
    return $rev
}

function New-WiWorktree {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Root, [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string]$Commit)
    $r = Invoke-WiNative -Exe git -Arguments @('-C', $Root, 'worktree', 'add', '--detach', $Path, $Commit)
    if ($r.Code -ne 0) {
        New-ActionableError -Goal "Check out $Commit for the what-if" -Problem "git worktree add exited $($r.Code): $(Format-WiStderr $r.StdErr)" `
            -Location 'Invoke-WhatIfVerdict.ps1 New-WiWorktree' -NextSteps @('git fetch origin so the commit exists locally', "Remove a stale folder at $Path if one is left over") -Throw
    }
}

function Test-InsideGitTree {
    # 0 = inside a work tree, 128 = not a repository. Any other exit code (git missing or broken) is an error, not 'outside'.
    param([Parameter(Mandatory)][string]$Path)
    $dir = Split-Path -Parent ([IO.Path]::GetFullPath($Path))
    while ($dir -and -not (Test-Path -LiteralPath $dir)) { $dir = Split-Path -Parent $dir }
    if (-not $dir) { return $false }
    $r = Invoke-WiNative -Exe git -Arguments @('-C', $dir, 'rev-parse', '--show-toplevel')
    if ($r.Code -eq 0) { return $true }
    if ($r.Code -eq 128 -and "$($r.StdErr)" -match 'not a git repository') { return $false }
    New-ActionableError -Goal 'Check that the verdict folder is outside every git tree' -Problem "git rev-parse exited $($r.Code): $(Format-WiStderr $r.StdErr)" `
        -Location 'Invoke-WhatIfVerdict.ps1 Test-InsideGitTree' -NextSteps @('Check that git is installed and on PATH') -Throw
}

function Resolve-VerdictOutPath {
    param([Parameter(Mandatory)][string]$Sha, [string]$OutPath)
    if ($OutPath) { return [IO.Path]::GetFullPath($OutPath) }
    $base = [Environment]::GetFolderPath('LocalApplicationData')
    if (-not $base) { $base = Join-Path $HOME '.local' 'state' }
    return (Join-Path $base 'AITriad' 'deploy-verdicts' "whatif-$Sha.json")
}

# Pester dot-sources this file with AITRIAD_WHATIF_VERDICT_LIB=1 to load the functions without running.
if ($env:AITRIAD_WHATIF_VERDICT_LIB -eq '1') { return }

# ---- run --------------------------------------------------------------------------------------------------------

Assert-IntendedEntries -Intended $Intended
if ($RepoRoot) { $root = $RepoRoot } else {
    $rr = Invoke-WiNative -Exe git -Arguments @('-C', $PSScriptRoot, 'rev-parse', '--show-toplevel')   # the repo this script lives in, not the process directory
    if ($rr.Code -ne 0 -or -not "$($rr.StdOut)".Trim()) {
        New-ActionableError -Goal 'Find the repository to build the what-if from' -Problem "git rev-parse --show-toplevel exited $($rr.Code): $(Format-WiStderr $rr.StdErr)" `
            -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Run the copy of this script that lives in the ai-triad-research checkout, or pass -RepoRoot') -Throw
    }
    $root = "$($rr.StdOut)".Trim()
}
# Relative paths mean relative to the PowerShell location, not the process directory (TL review of #5782), so the
# git-tree refusal below checks the folder the file would really land in.
if ($OutPath) { $OutPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($OutPath) }
if ($ParamsFile) { $ParamsFile = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($ParamsFile) }
if ($ControlParamsFile) { $ControlParamsFile = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($ControlParamsFile) }
if ($ControlWhatIfPath) { $ControlWhatIfPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($ControlWhatIfPath) }
if ($CandidateWhatIfPath) { $CandidateWhatIfPath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($CandidateWhatIfPath) }
$out = Resolve-VerdictOutPath -Sha $Sha -OutPath $OutPath
if (Test-InsideGitTree -Path $out) {
    New-ActionableError -Goal 'Write the what-if verdict' -Problem "The output folder is inside a git working tree, and a verdict names resource ids and principals" `
        -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Use the default under $env:LOCALAPPDATA\AITriad\deploy-verdicts', 'Or pass an -OutPath outside every repo') -Throw
}

$offline = $ControlWhatIfPath -and $CandidateWhatIfPath
if (-not $offline -and -not $ParamsFile) {
    New-ActionableError -Goal 'Run the Bicep what-if' -Problem '-ParamsFile is required unless both -ControlWhatIfPath and -CandidateWhatIfPath are given' `
        -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Pass the what-if parameters file (t/838#28 recipe)') -Throw
}

$prodRevision = $null
if (-not $ControlSha) {
    $h = Invoke-RestMethod -Uri "https://$ProdHost/health" -TimeoutSec 30
    $bs = if ($h -and $h.PSObject.Properties['buildSha']) { [string]$h.buildSha } else { '' }
    $ControlSha = Resolve-WiControlSha -BuildSha $bs -Root $root
}
if (-not $offline) { $prodRevision = Get-WiProdRevision -ResourceGroup $ResourceGroup }

if (-not $PSCmdlet.ShouldProcess("what-if of $Sha against prod (control $ControlSha)", "write $out")) { return }

function Invoke-OneWhatIf {
    param([string]$Commit, [string]$Tag, [string]$Params, [switch]$Validate)
    $wt = Join-Path $root '.worktrees' "whatif-$($Commit.Substring(0, 8))-$Tag"
    $json = Join-Path ([IO.Path]::GetTempPath()) "whatif-$($Commit.Substring(0, 8))-$Tag.json"
    $priorEncoding = $env:PYTHONIOENCODING
    New-WiWorktree -Root $root -Path $wt -Commit $Commit
    try {
        $env:PYTHONIOENCODING = 'utf-8'   # restored in finally
        $r = Invoke-WiNative -Exe az -Arguments @('deployment', 'group', 'what-if', '-g', $ResourceGroup, '-f', (Join-Path $wt 'deploy' 'azure' 'main.bicep'), '-p', "@$Params", '--no-pretty-print', '-o', 'json')
        if ($r.Code -ne 0) {
            New-ActionableError -Goal "Run the Bicep what-if for $Commit" -Problem "az exited $($r.Code): $(Format-WiStderr $r.StdErr)" -Location 'Invoke-WhatIfVerdict.ps1' `
                -NextSteps @('Run az login and retry', 'Check the params file against the template parameters') -Throw
        }
        $parsed = $null
        try { $parsed = $r.StdOut | ConvertFrom-Json -Depth 50 } catch { $parsed = $null }
        if (-not $parsed -or -not $parsed.PSObject.Properties['changes']) {
            New-ActionableError -Goal "Run the Bicep what-if for $Commit" -Problem "az exited 0 but its output is not a what-if result: $(Format-WiStderr $r.StdErr)" -Location 'Invoke-WhatIfVerdict.ps1' `
                -NextSteps @('Re-run; check the az version and that the output was not cut off') -Throw
        }
        if ($Validate) {
            $v = Invoke-WiNative -Exe az -Arguments @('deployment', 'group', 'validate', '-g', $ResourceGroup, '-f', (Join-Path $wt 'deploy' 'azure' 'main.bicep'), '-p', "@$Params", '-o', 'json')
            $script:ValidateResult = [ordered]@{ ran = $true; ok = ($v.Code -eq 0); exitCode = $v.Code; error = if ($v.Code -eq 0) { $null } else { Format-WiStderr $v.StdErr } }
        }
        return $parsed
    } finally {
        if ($null -eq $priorEncoding) { Remove-Item Env:PYTHONIOENCODING -ErrorAction SilentlyContinue } else { $env:PYTHONIOENCODING = $priorEncoding }
        $rm = Invoke-WiNative -Exe git -Arguments @('-C', $root, 'worktree', 'remove', '--force', $wt)
        if ($rm.Code -ne 0) {
            # a LOCKED worktree survives one --force (Second Opinion, t/2211): never leave it registered, and say so
            Write-Warning "WARN t/2211: git worktree remove --force exited $($rm.Code) for $wt ($(Format-WiStderr $rm.StdErr)); retrying with a second --force"
            $rm2 = Invoke-WiNative -Exe git -Arguments @('-C', $root, 'worktree', 'remove', '--force', '--force', $wt)
            if ($rm2.Code -ne 0) { Write-Warning "WARN t/2211: the whatif worktree $wt is still registered (git exited $($rm2.Code)); remove it by hand: git worktree remove --force --force $wt" }
        }
        Remove-Item -LiteralPath $json -Force -ErrorAction SilentlyContinue
    }
}

if ($offline) {
    $ctl = Get-Content -LiteralPath $ControlWhatIfPath -Raw | ConvertFrom-Json -Depth 50
    $new = Get-Content -LiteralPath $CandidateWhatIfPath -Raw | ConvertFrom-Json -Depth 50
    $mode = 'offline'; $paramsSha = $null; $ctlParamsSha = $null; $paramsComparison = $null; $script:ValidateResult = $null
} else {
    $script:ValidateResult = $null
    $paramsComparison = $null
    if ($ControlParamsFile) {
        $paramsComparison = Compare-WiParamsFiles -ControlFile $ControlParamsFile -CandidateFile $ParamsFile
        if ($paramsComparison.differingKeys.Count -gt 0 -or $paramsComparison.onlyInControl.Count -gt 0) {
            New-ActionableError -Goal 'Compare the control and candidate parameters files' `
                -Problem "-ControlParamsFile must differ from -ParamsFile only by parameters the candidate adds; keys with a different value: $($paramsComparison.differingKeys -join ', '); keys only in the control file: $($paramsComparison.onlyInControl -join ', ')" `
                -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Make every shared key identical in both files', 'Remove from the control file any key the candidate does not name') -Throw
        }
    }
    $ctl = Invoke-OneWhatIf -Commit $ControlSha -Tag 'ctl' -Params $(if ($ControlParamsFile) { $ControlParamsFile } else { $ParamsFile })
    $new = Invoke-OneWhatIf -Commit $Sha -Tag 'new' -Params $ParamsFile -Validate
    $mode = 'live'
    if (-not $script:ValidateResult -or -not $script:ValidateResult.ran) {
        # fail closed (Second Opinion p/299#105): a live verdict without a validate result would pass without the check that stops a template ARM rejects
        New-ActionableError -Goal 'Validate the candidate template' -Problem 'a live run finished without an az deployment group validate result' `
            -Location 'Invoke-WhatIfVerdict.ps1' -NextSteps @('Re-run; if it repeats, the validate step in Invoke-OneWhatIf was removed or skipped') -Throw
    }
    $paramsSha = (Get-FileHash -LiteralPath $ParamsFile -Algorithm SHA256).Hash.ToLowerInvariant()
    $ctlParamsSha = if ($ControlParamsFile) { (Get-FileHash -LiteralPath $ControlParamsFile -Algorithm SHA256).Hash.ToLowerInvariant() } else { $null }
}

$blind = @()
$st = Invoke-WiNative -Exe git -Arguments @('-C', $root, 'diff', '--numstat', $ControlSha, $Sha, '--', 'deploy/azure')
if ($st.Code -ne 0) {
    # not fatal for the verdict, but never silent: a human reads blindSpots
    $blind += [ordered]@{ area = 'containerApp env/template'; coveredBy = 'NONE'; note = "the source diff could not be read (git exited $($st.Code): $(Format-WiStderr $st.StdErr)); read it by hand before trusting this verdict" }
} elseif ("$($st.StdOut)".Trim()) {
    $files = @("$($st.StdOut)" -split "`n" | Where-Object { $_ } | ForEach-Object { ($_ -split "`t")[2] })
    $blind += [ordered]@{ area = 'containerApp env/template'; coveredBy = 'source diff'; note = "what-if shows a container-app env change only as an 'env' leaf, with no variable names; read the source diff of: $($files -join ', ')" }
}

$verdict = New-WhatIfVerdict -ControlWhatIf $ctl -CandidateWhatIf $new -Sha $Sha -ControlSha $ControlSha -ProdRevision $prodRevision `
    -Author $Author -Ticket $Ticket -ResourceGroup $ResourceGroup -Intended $Intended -BlindSpots $blind -Now $Now -Mode $mode -ParamsFileSha256 $paramsSha -ControlParamsFileSha256 $ctlParamsSha -ParamsComparison $paramsComparison -Validate $script:ValidateResult
$null = New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out)
($verdict | ConvertTo-Json -Depth 20) | Set-Content -LiteralPath $out -Encoding utf8
Write-Host "verdict $($verdict.verdict): $($verdict.changedResources.Count) changed resource(s), $($verdict.unintended.Count) unintended, $($verdict.deletes.Count) delete(s), key vault touched: $($verdict.keyVaultTouched). Written to $out"
[pscustomobject]@{ Path = $out; Verdict = $verdict.verdict; Unintended = $verdict.unintended; Deletes = $verdict.deletes; KeyVaultTouched = $verdict.keyVaultTouched }
