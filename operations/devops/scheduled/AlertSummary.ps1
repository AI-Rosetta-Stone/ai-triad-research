# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3313 (ruling t/2954#4): one summary per owner per run of the alerts that are open, shared by the alert routes that replace dead reminders.
# An owner is sent a summary when something NEW appears in their list, and otherwise at most once a day while anything stays open. Never one
# message per item. An item that leaves the list (closed, acknowledged) is forgotten, so it counts as new if it comes back, and leaving sends
# nothing. An owner's summary is recorded only after chat reports it DELIVERED (DataComplianceChat.ps1), so a failed send is due again.
# The caller sets $ChatUri and $sender, and dot-sources DataComplianceChat.ps1.

function ConvertTo-AlertUtc([string]$Value) {
    [datetime]::Parse($Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime()
}

# PURE. $true only when opening a lock failed because another process holds it: Windows' sharing violation, or EWOULDBLOCK on Linux (11)
# and macOS (35). Any other I/O error means the check cannot run, which must not read as success (t/3312#5).
function Test-LockContention([Parameter(Mandatory)][Exception]$Exception) {
    $e = $Exception.GetBaseException()
    $e -is [IO.IOException] -and $e.HResult -in -2147024864, 11, 35
}

# PURE. $Items: @{ Owner; Key; Line }. $State: owner id -> @{ sentAt; keys; pending; pendingKeys }. Returns one plan per owner that has an item
# or a state entry: @{ Owner; Send; Items; NewKeys; Entry } where Entry is the state to keep if nothing is sent ($null: drop the owner).
function Get-AlertSummaryPlan {
    [CmdletBinding()]
    param(
        [AllowEmptyCollection()][object[]]$Items = @(),
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.IDictionary]$State,
        [Parameter(Mandatory)][datetime]$Now,
        [int]$ResendHours = 24
    )
    $owners = @(@($Items | ForEach-Object { [string]$_.Owner }) + @($State.Keys) | Sort-Object -Unique)
    foreach ($owner in $owners) {
        $mine = @($Items | Where-Object { [string]$_.Owner -ceq $owner })
        if (-not $mine.Count) { [pscustomobject]@{ Owner = $owner; Send = $false; Items = @(); NewKeys = @(); Entry = $null }; continue }
        $old = if ($State[$owner] -is [System.Collections.IDictionary]) { $State[$owner] } else { @{} }
        if ($State[$owner] -and $State[$owner] -isnot [System.Collections.IDictionary]) { Write-Warning "alert summary: unreadable record for $owner; sending again" }
        $known = @($old['keys'] | ForEach-Object { [string]$_ })
        $keys = @($mine | ForEach-Object { [string]$_.Key })
        $newKeys = @($keys | Where-Object { $_ -cnotin $known })
        $last = $null
        if ($old['sentAt']) {
            try { $last = ConvertTo-AlertUtc ([string]$old['sentAt']) } catch { Write-Warning "alert summary: unreadable send time for $owner; sending again" }
        }
        $due = -not $last -or ($Now.ToUniversalTime() - $last).TotalHours -ge $ResendHours
        $entry = @{ keys = @($known | Where-Object { $_ -cin $keys }) }
        foreach ($name in 'sentAt', 'pending', 'pendingKeys') { if ($old[$name]) { $entry[$name] = $old[$name] } }
        [pscustomobject]@{ Owner = $owner; Send = [bool]($newKeys.Count -or $due); Items = $mine; NewKeys = $newKeys; Entry = $entry }
    }
}

function Format-AlertSummary {
    param([Parameter(Mandatory)][string]$Header, [Parameter(Mandatory)]$Plan, [Parameter(Mandatory)][string]$Footer)
    $lines = @($Plan.Items | ForEach-Object { "- $(if ([string]$_.Key -cin $Plan.NewKeys) { '**new** ' })$($_.Line)" })
    "${Header}: $($Plan.Items.Count) open, $($Plan.NewKeys.Count) new.`n`n$($lines -join "`n")`n`n$Footer"
}

# Sends what is due and returns @{ State; Sent; Failed; Errors }. $Save is called after every send, so a run killed half way
# does not send an accepted summary again.
function Send-AlertSummary {
    param(
        [AllowEmptyCollection()][object[]]$Plans = @(),
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.IDictionary]$State,
        [Parameter(Mandatory)][string]$Header,
        [Parameter(Mandatory)][string]$Footer,
        [Parameter(Mandatory)][datetime]$Now,
        [Parameter(Mandatory)][scriptblock]$Save
    )
    $sent = 0; $errors = @()
    foreach ($plan in $Plans) {
        if ($null -eq $plan.Entry) { $State.Remove($plan.Owner); continue }
        $State[$plan.Owner] = $plan.Entry
        if (-not $plan.Send) { continue }
        $keys = @($plan.Items | ForEach-Object { [string]$_.Key } | Sort-Object)
        # A ping that was written but not delivered is redelivered only while it still says the same thing.
        $pending = if ($plan.Entry['pending'] -and (@($plan.Entry['pendingKeys']) -join "`n") -ceq ($keys -join "`n")) { [string]$plan.Entry['pending'] } else { '' }
        $r = Send-DeliveredChat -To $plan.Owner -Body (Format-AlertSummary -Header $Header -Plan $plan -Footer $Footer) -PendingPing $pending
        if ($r.Delivered) {
            $State[$plan.Owner] = @{ sentAt = $Now.ToUniversalTime().ToString('o'); keys = $keys }
            $sent++
        }
        else {
            if ($r.Ping) { $plan.Entry['pending'] = $r.Ping; $plan.Entry['pendingKeys'] = $keys }
            $errors += "not delivered to $($plan.Owner): $($r.Detail)"
        }
        & $Save
    }
    & $Save
    @{ State = $State; Sent = $sent; Failed = $errors.Count; Errors = $errors }
}
