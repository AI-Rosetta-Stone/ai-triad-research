<#
.SYNOPSIS
    t/1409 step 2: label the stance-gold candidate pool (pool.json) with a cross-family judge (claude-sonnet-5-5).
    DRY RUN unless -Live. Needs the runner at origin/main (Invoke-ClaimModelCall, New-ClaimBudgetedInvoke) checked out in -Root.
.DESCRIPTION
    One call per (claim, node) pair. Input: the claim proposition and the node's label and description. The evidence text is NOT sent
    (propositions are self-contained by r5 principle); this deviates from enrichment spec E1 and is reported with the result.
    Hard cap on the run's own tally (-CapUsd); halts on it. Resumable: pairs already in -OutFile are skipped.
#>
param(
    [Parameter(Mandatory)][string]$Root,
    [Parameter(Mandatory)][string]$Pool,
    [Parameter(Mandatory)][string]$OutFile,
    [double]$CapUsd = 0.80,
    [int]$MaxCalls = 260,
    [int]$Limit = 0,
    [switch]$Live
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$env:ANTHROPIC_API_KEY = [Environment]::GetEnvironmentVariable('ANTHROPIC_API_KEY', 'User')
Import-Module (Join-Path $Root 'scripts/AITriad/AITriad.psm1') -Force -WarningAction SilentlyContinue
$poolData = Get-Content -Raw -LiteralPath $Pool | ConvertFrom-Json
$pairs = @($poolData.pairs)
$done = @{}
if (Test-Path -LiteralPath $OutFile) { foreach ($l in Get-Content -LiteralPath $OutFile) { if ($l.Trim()) { $done[($l | ConvertFrom-Json).pair_id] = $true } } }
$todo = @($pairs | Where-Object { -not $done.ContainsKey($_.pair_id) })
if ($Limit -gt 0) { $todo = @($todo | Select-Object -First $Limit) }
$system = @'
You label the stance of one claim toward one position in a taxonomy of AI-policy views.
Labels:
supports: the claim asserts or entails the position, or a part of it.
disputes: the claim asserts something incompatible with the position.
qualifies: the claim accepts the position but limits it by scope, condition or exception.
mentions: the claim concerns the position's topic without taking a position on the position's claim.
none: the claim is unrelated to the position.
A claim that reports someone's view is labelled for what the claim says, not for what the document believes.
Return JSON: {"stance": one label, "reason": at most 25 words}.
'@
$schema = @{ type = 'object'; properties = @{ stance = @{ type = 'string'; enum = @('supports', 'disputes', 'qualifies', 'mentions', 'none') }; reason = @{ type = 'string' } }; required = @('stance', 'reason') }
Write-Host "pool $($pairs.Count) pairs, $($done.Count) already labelled, $($todo.Count) to do, cap $CapUsd USD, max calls $MaxCalls"
if (-not $Live) { Write-Host 'DRY RUN: no model call.'; $todo | Select-Object -First 3 | ForEach-Object { Write-Host "  e.g. $($_.pair_id): $($_.proposition.Substring(0, [Math]::Min(80, $_.proposition.Length)))  ->  $($_.node_id) $($_.node_label)" }; return }
$res = & (Get-Module AITriad) {
    param($todo, $system, $schema, $CapUsd, $MaxCalls, $OutFile)
    $model = 'claude-sonnet-5-5'
    $caller = { param($p, $s, $sc) Invoke-ClaimModelCall -Prompt $p -System $s -Model 'claude-sonnet-5-5' -Schema $sc -MaxTokens 400 }
    $b = New-ClaimBudgetedInvoke -Caller $caller -MaxCalls $MaxCalls -CapUsd $CapUsd -Model $model -MaxOutputTokensPerCall 400
    $n = 0; $stopped = ''
    foreach ($p in $todo) {
        $prompt = "Position: $($p.node_label)`n$($p.node_description)`n`nClaim: $($p.proposition)"
        try { $r = & $b.Invoke $prompt $system $schema } catch { $stopped = "$($_.Exception.Message)"; break }
        $parsed = try { $r.Text | ConvertFrom-Json } catch { $null }
        $row = [ordered]@{ pair_id = $p.pair_id; judge_stance = if ($parsed) { [string]$parsed.stance } else { $null }; judge_reason = if ($parsed) { [string]$parsed.reason } else { $null }; raw = $r.Text; usd_so_far = [math]::Round($b.Tally.Usd, 5) }
        ($row | ConvertTo-Json -Compress) | Add-Content -LiteralPath $OutFile -Encoding utf8
        $n++
    }
    [pscustomobject]@{ Done = $n; Tally = $b.Tally; Stopped = $stopped }
} $todo $system $schema $CapUsd $MaxCalls $OutFile
Write-Host "labelled $($res.Done); calls $($res.Tally.Calls); tokens in $($res.Tally.InputTokens) out $($res.Tally.OutputTokens); usd $([math]::Round($res.Tally.Usd, 5)); stopped: '$($res.Stopped)'"
