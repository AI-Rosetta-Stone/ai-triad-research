# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Local escalation bridge (t/4115): surface stuck-PR SLA breaches and sweep-signature
    escalations. Its caller is stuck-pr-ping.mjs, run by the task 'AITriad stuck-PR ping' (t/523).
.DESCRIPTION
    Impure runner, same shape as Get-CiAlertEscalations.ps1 (t/3912): `pr-triage.yml`
    (operations/devops/stuck-pr-classifier.mjs) is the pure classifier + the impure
    fact-fetch/labelling step, both running IN GitHub Actions, which cannot call Orca MCP
    tools (resolve_owner, send_ping). This script closes that gap: it reads what the
    workflow already labelled, and returns a verdict object. The CALLER (stuck-pr-ping.mjs)
    acts when ShouldAct is true -- it is this script's job to
    surface the facts, never to call send_ping itself (this file has no MCP access either;
    it just runs as a plain script under gh).

    A gh failure is NOT read as "nothing to report" (same rule as t/3912 cond 1): it returns
    ShouldAct=$true with QueryError set.

    OWNER RESOLUTION ORDER (Lead review, PR #3141 item 4; t/4972 step 1a added after the
    second-ticket-series namespace clash found on r/27#560) -- performed by the CALLING AGENT,
    not this script (branch parsing alone mis-routes any PR whose branch lacks a ticket, or
    names a parent ticket, so it is a hint only, never the resolution):
      1. If `.ticketHint` is non-null, call `get_ticket` on it.
      1a. Before trusting that result, call `Test-TicketHintTrustworthy` (StuckPRAlertFilter.ps1)
          with the resolved ticket's status category, closedAt (if completed) and the PR's
          createdAt. A low-numbered ticket (<1000) or one that closed before the PR was opened
          is a second-ticket-series collision (the PI's Interweave tooling shares this repo's
          `t/NNN` ref syntax but not its numbering), NOT the PR's real tracking ticket -- do not
          use its assignee. If it IS trustworthy and has an assignee, ping that role's Main.
      2. Otherwise (no hint, hint untrustworthy, or the trustworthy ticket has no assignee), call
         `resolve_owners_batch` on the PR's changed files (`gh pr view <number> --json files`),
         and ping the owning role's Main.
      3. If neither resolves, escalate to the TL rather than silently dropping the alert.
.EXAMPLE
    ./operations/devops/Get-StuckPRAlerts.ps1
#>
[CmdletBinding()]
param(
    [string] $Repo = 'AI-Rosetta-Stone/ai-triad-research'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'AlertReaderGuardVerdict.ps1')
. (Join-Path $PSScriptRoot 'StuckPRAlertFilter.ps1')

function script:Get-PrsByLabel([string]$Label) {
    $json = gh pr list -R $Repo --state open --label $Label --limit 50 --json number,title,url,headRefName,labels,body,isDraft
    if ($LASTEXITCODE -ne 0) { throw "gh pr list (label=$Label) exited $LASTEXITCODE" }
    # t/4115 noise reduction (TL p/702#59): a T2 PR can clear its SO consult-hold and still
    # sit in the PI's approval queue -- a known wait, not a stuck PR. Skip anything the TL
    # has explicitly marked `awaiting-pi`, at every alert tier.
    # t/4599: `--state open` includes drafts (draft is a separate bool, not a PR state), and
    # GitHub never removes a label when a PR is converted to draft after being labelled --
    # skip it here too, defense in depth alongside the classifier's own isDraft guard.
    @($json | ConvertFrom-Json) | Where-Object { -not (Test-IsAwaitingPi $_.labels) -and -not (Test-IsDraft $_) }
}

function script:Get-TicketHintFromBranch([string]$Ref) {
    # A HINT only -- see the OWNER RESOLUTION ORDER note above. Never treated as resolved.
    if ($Ref -match 't(\d{3,5})') { return "t/$($Matches[1])" }
    return $null
}

try {
    # t/4156: a renamed/unresolvable repo must read as blind, never as a clean zero.
    $fullName = gh api "repos/$Repo" -q .full_name 2>$null
    if ($LASTEXITCODE -ne 0) { $fullName = $null }
    $floorJson = gh pr list -R $Repo --label stuck-pr-alert-owner --state all --limit 1 --json number 2>$null
    $floorCount = if ($LASTEXITCODE -eq 0) { @($floorJson | ConvertFrom-Json).Count } else { 0 }
    $guard = Get-AlertReaderGuardVerdict -Repo $Repo -ResolvedFullName $fullName `
        -FloorLabel 'stuck-pr-alert-owner' -FloorLabelAllStatesCount $floorCount
    if ($guard.IsBlind) { throw $guard.Reason }

    $ownerAlerts = @(Get-PrsByLabel 'stuck-pr-alert-owner' | ForEach-Object {
        [pscustomobject]@{
            number     = $_.number
            title      = $_.title
            url        = $_.url
            ticketHint = Get-TicketHintFromBranch $_.headRefName
            level      = 'owner'
        }
    })
    $tlAlerts = @(Get-PrsByLabel 'stuck-pr-alert-tl' | ForEach-Object {
        [pscustomobject]@{
            number     = $_.number
            title      = $_.title
            url        = $_.url
            ticketHint = Get-TicketHintFromBranch $_.headRefName
            level      = 'tl'
        }
    })
    $sweepAlerts = @(Get-PrsByLabel 'sweep-signature-alert' | ForEach-Object {
        [pscustomobject]@{
            number = $_.number
            title  = $_.title
            url    = $_.url
        }
    })

    [pscustomobject]@{
        OwnerAlerts  = $ownerAlerts
        TLAlerts     = $tlAlerts
        SweepAlerts  = $sweepAlerts
        ShouldAct    = (($ownerAlerts.Count + $tlAlerts.Count + $sweepAlerts.Count) -gt 0)
        QueryError   = $null
    }
}
catch {
    # Fail loud: an unreadable alert state must reach the owner, never read as "all clear".
    Write-Warning "Stuck-PR alert bridge could not query GitHub ($Repo): $($_.Exception.Message) — reporting ShouldAct=true"
    [pscustomobject]@{
        OwnerAlerts = @()
        TLAlerts    = @()
        SweepAlerts = @()
        ShouldAct   = $true
        QueryError  = $_.Exception.Message
    }
}
