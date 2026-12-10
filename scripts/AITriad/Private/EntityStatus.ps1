# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1776 (TL ruling t/1775): the status fields of an entity record, PowerShell side of lib/entities/entityStatus.ts. Same rules, same issue codes in the same order, checked
# against the shared vectors lib/entities/__fixtures__/entity-status-cases.json by tests/EntityStatus.Tests.ps1:
#   - status is one of proposed, approved, deprecated, rejected (exact case);
#   - a rejected record has a non-blank string rejected_reason of at most 500 characters, a real YYYY-MM-DD day in rejected_at, and no merged_into (null or '' counts as absent);
#   - any other status carries neither rejected_reason nor rejected_at, not even null.

$script:EntityStatusValues = @('proposed', 'approved', 'deprecated', 'rejected')
$script:RejectedReasonMax = 500

function Test-EntityIsoDay {
    [CmdletBinding()]
    [OutputType([bool])]
    param($Value)
    if ($Value -isnot [string] -or $Value -cnotmatch '^\d{4}-\d{2}-\d{2}$') { return $false }
    $d = [datetime]::MinValue
    [datetime]::TryParseExact($Value, 'yyyy-MM-dd', [System.Globalization.CultureInfo]::InvariantCulture, [System.Globalization.DateTimeStyles]::None, [ref]$d)
}

function Get-EntityStatusIssue {
    <#
    .SYNOPSIS
        The problems with the status fields of one entity record, as issue codes in the order of the shared vectors; @() when valid.
    .PARAMETER Entity
        A record (hashtable or object), or anything else (null, a list): then the status is unknown.
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param($Entity)
    Set-StrictMode -Version Latest
    $get = {
        param($name)
        if ($Entity -is [System.Collections.IDictionary]) { if ($Entity.Contains($name)) { return , @($true, $Entity[$name]) } else { return , @($false, $null) } }
        if ($null -ne $Entity -and $Entity -isnot [System.Collections.IEnumerable] -and $Entity.PSObject.Properties[$name]) { return , @($true, $Entity.PSObject.Properties[$name].Value) }
        return , @($false, $null)
    }
    $st = & $get 'status'
    $status = $st[1]
    if ($status -isnot [string] -or $script:EntityStatusValues -cnotcontains $status) { return 'status_unknown' }
    $issues = [System.Collections.Generic.List[string]]::new()
    if ($status -ceq 'rejected') {
        $reason = (& $get 'rejected_reason')[1]
        if ($reason -isnot [string] -or [string]::IsNullOrWhiteSpace($reason)) { $issues.Add('rejected_reason_missing') }
        elseif ($reason.Length -gt $script:RejectedReasonMax) { $issues.Add('rejected_reason_too_long') }
        if (-not (Test-EntityIsoDay (& $get 'rejected_at')[1])) { $issues.Add('rejected_at_invalid') }
        $mi = (& $get 'merged_into')[1]
        if ($null -ne $mi -and "$mi" -ne '') { $issues.Add('rejected_has_merged_into') }
    }
    else {
        foreach ($f in 'rejected_reason', 'rejected_at') { if ((& $get $f)[0]) { $issues.Add('rejected_fields_on_other_status'); } }
    }
    $issues.ToArray()
}
