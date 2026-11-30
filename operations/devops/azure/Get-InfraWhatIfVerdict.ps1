# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    Pure predicate for the infra-only apply path (t/75, PI decision "t/75 C", t/75#4): may this
    what-if result be applied by deploy-infra.yml?
.DESCRIPTION
    deploy-infra.yml applies ONLY the monitoring module (alert rules and their action group). It must
    never change an app, and it must never leave an alert firing to nobody. This function reads the
    JSON of `az deployment group what-if --no-pretty-print` and answers Pass or not, with reasons.

    It is an ALLOW-LIST and it fails closed. Pass requires every one of:
      1. The result is readable: status Succeeded, and a non-empty `changes` array. An empty list is
         not "nothing to do": a what-if of this module always lists its resources, so empty means the
         read failed (the "empty means safe" trap).
      2. Every change is NoChange or Ignore, or it is a Create or Modify of an allow-listed type
         (scheduled query alerts, metric alerts, action groups). Delete, Deploy, Unsupported and any
         change type this function does not know are refused, whatever the resource.
      3. No app, storage, Key Vault, role-assignment, budget or diagnostic-settings resource changes.
         That follows from rule 2 (none is on the allow-list); they are named in the reason so the
         log says what was touched. Key Vault diagnostics and the budget are kept out on purpose
         (Second Opinion's binding conditions 3 and 4, t/75#3).
      4. No alert loses its recipients: an alert's action groups may not be removed, emptied or
         reduced, and a created alert must have at least one (condition 2). One empty parameter
         (budgetAlertEmail) used to turn all 22 alerts' action groups into [] as allow-listed Modifies.
      5. No alert is disabled, and none is created disabled (condition 2).
      6. The action group is not disabled and does not lose a receiver.
      7. (SO t/75, PR #5675) Recipients are compared as SETS, not counts: on a Modify the alert's
         action-group id set and the action group's email-address set must be unchanged, so a wrong
         but non-empty alertEmail or a swapped action-group id is refused. Changing the address or the
         group an alert uses rides the full deploy.
      8. (SO t/75, PR #5675) The action group may carry email receivers ONLY: a webhook, runbook, logic
         app, function, ARM role, event hub, SMS, voice, ITSM or push receiver (any `*Receivers`
         property but emailReceivers) that is non-empty before or after is refused.

    The function never throws on bad input: unreadable input is a refusal with a reason, so the
    caller's only decision is `if (-not $verdict.Pass) { stop }`.
.PARAMETER Result
    The parsed what-if JSON (ConvertFrom-Json), or $null when the caller could not read it.
.PARAMETER AllowedTypes
    Resource types that may be created or modified. The default is the monitoring module's content.
.OUTPUTS
    [pscustomobject] Pass (bool), Reasons (string[]), Changed (string[]: "<changeType> <resourceId>"),
    Counts (hashtable of change type to count).
#>

function Get-InfraWhatIfVerdict {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowNull()] $Result,
        [string[]] $AllowedTypes = @(
            'Microsoft.Insights/scheduledQueryRules',
            'Microsoft.Insights/metricAlerts',
            'Microsoft.Insights/actionGroups'
        )
    )

    $reasons = [System.Collections.Generic.List[string]]::new()
    $changed = [System.Collections.Generic.List[string]]::new()
    $counts = @{}

    # A property of a parsed JSON object, or $null when the object or the property is absent.
    function Get-Prop($Object, [string[]] $Path) {
        $cur = $Object
        foreach ($name in $Path) {
            if ($null -eq $cur -or $cur -isnot [psobject]) { return $null }
            $p = $cur.PSObject.Properties[$name]
            if ($null -eq $p) { return $null }
            $cur = $p.Value
        }
        # The comma keeps a list a list: a bare `return $cur` would turn [] into $null and a one-item
        # list into its item, and "is this a list, and how long" is exactly what the checks ask.
        return , $cur
    }
    # 'Microsoft.Insights/scheduledQueryRules' from '/subscriptions/.../providers/Microsoft.Insights/scheduledQueryRules/name'.
    # Uses the LAST providers segment, so an extension resource (a role assignment or a diagnostic
    # setting on an alert) is typed as the extension, not as the alert it hangs off.
    function Get-ResourceType([string] $ResourceId) {
        $i = $ResourceId.LastIndexOf('/providers/', [StringComparison]::OrdinalIgnoreCase)
        if ($i -lt 0) { return $null }
        $parts = @($ResourceId.Substring($i + 11).Split('/') | Where-Object { $_ })
        if ($parts.Count -lt 3 -or $parts.Count % 2 -eq 0) { return $null }
        $typeParts = @($parts[0]) + @(for ($k = 1; $k -lt $parts.Count; $k += 2) { $parts[$k] })
        return ($typeParts -join '/')
    }
    # How many recipients an alert state has: scheduledQueryRules keep them in
    # properties.actions.actionGroups (ids), metricAlerts in properties.actions ([{ actionGroupId }]).
    # Absent means zero. -1 means "present but not a list": what-if printed an expression it could not
    # evaluate (a string such as "[if(...)]"), and one string must never be counted as one recipient.
    function Get-ListCount($Value) {
        if ($null -eq $Value) { return 0 }
        if ($Value -isnot [array]) { return -1 }
        return @($Value | Where-Object { $_ }).Count
    }
    # The set of action-group ids an alert names (lower-cased, sorted, joined), or $null if unreadable.
    function Get-GroupIdSet($State, [string] $Type) {
        $actions = Get-Prop $State @('properties', 'actions')
        $items = if ($Type -ieq 'Microsoft.Insights/metricAlerts') { @($actions | ForEach-Object { Get-Prop $_ @('actionGroupId') }) }
                 else { @(Get-Prop $actions @('actionGroups')) }
        $ids = @($items | Where-Object { $_ } | ForEach-Object { ([string]$_).ToLowerInvariant() } | Sort-Object -Unique)
        return ($ids -join '|')
    }
    function Get-EmailSet($State) {
        $r = Get-Prop $State @('properties', 'emailReceivers')
        $addr = @(@($r) | Where-Object { $_ } | ForEach-Object { [string](Get-Prop $_ @('emailAddress')) } | Where-Object { $_ } | ForEach-Object { $_.ToLowerInvariant() } | Sort-Object -Unique)
        return ($addr -join '|')
    }
    # Names of receiver lists other than emailReceivers that are present and not an empty list.
    function Get-NonEmailReceivers($State) {
        $props = Get-Prop $State @('properties')
        if ($null -eq $props -or $props -isnot [psobject]) { return @() }
        @($props.PSObject.Properties | Where-Object { $_.Name -like '*Receivers' -and $_.Name -ine 'emailReceivers' } |
            Where-Object { $null -ne $_.Value -and -not ($_.Value -is [array] -and @($_.Value | Where-Object { $null -ne $_ }).Count -eq 0) } |
            ForEach-Object { $_.Name })
    }
    function Get-RecipientCount($State, [string] $Type) {
        $actions = Get-Prop $State @('properties', 'actions')
        if ($Type -ieq 'Microsoft.Insights/metricAlerts') { return Get-ListCount $actions }
        if ($null -eq $actions) { return 0 }
        return Get-ListCount (Get-Prop $actions @('actionGroups'))
    }

    if ($null -eq $Result) {
        $reasons.Add('the what-if result could not be read (null): no result is not a clean result')
        return [pscustomobject]@{ Pass = $false; Reasons = @($reasons); Changed = @(); Counts = $counts }
    }
    $status = Get-Prop $Result @('status')
    if ($status -ne 'Succeeded') { $reasons.Add("the what-if status is '$status', not 'Succeeded'") }
    $changesProp = if ($Result -is [psobject]) { $Result.PSObject.Properties['changes'] } else { $null }
    $changes = @(if ($null -ne $changesProp) { $changesProp.Value | Where-Object { $null -ne $_ } })
    if ($null -eq $changesProp) { $reasons.Add('the what-if result has no changes list') }
    elseif ($changes.Count -eq 0) { $reasons.Add('the what-if result lists no resources at all; a what-if of this module always lists its resources, so this is a failed read, not "nothing to change"') }

    $allowed = @($AllowedTypes | ForEach-Object { $_.ToLowerInvariant() })
    $alertTypes = @('microsoft.insights/scheduledqueryrules', 'microsoft.insights/metricalerts')

    foreach ($change in $changes) {
        $id = [string](Get-Prop $change @('resourceId'))
        $kind = [string](Get-Prop $change @('changeType'))
        $counts[$kind] = 1 + [int]$counts[$kind]
        if ($kind -in @('NoChange', 'Ignore')) { continue }
        $changed.Add("$kind $id")

        if ($kind -notin @('Create', 'Modify')) {
            $reasons.Add("$kind on $id`: only Create and Modify of allow-listed monitoring resources may be applied by this path")
            continue
        }
        $type = Get-ResourceType $id
        if (-not $type) { $reasons.Add("$kind on a resource whose type cannot be read from its id: '$id'"); continue }
        $typeKey = $type.ToLowerInvariant()
        if ($typeKey -notin $allowed) {
            $reasons.Add("$kind on $id`: type $type is not on the allow-list (apps, storage, Key Vault, role assignments, the budget and diagnostic settings ride the full deploy)")
            continue
        }

        $after = Get-Prop $change @('after')
        $before = Get-Prop $change @('before')
        if ($null -eq $after) { $reasons.Add("$kind on $id`: the what-if gives no 'after' state, so what it would become cannot be checked"); continue }
        if ($kind -eq 'Modify' -and $null -eq $before) { $reasons.Add("Modify on $id`: the what-if gives no 'before' state, so what it would lose cannot be checked"); continue }

        $enabledAfter = Get-Prop $after @('properties', 'enabled')
        $enabledBefore = Get-Prop $before @('properties', 'enabled')
        if ($enabledAfter -eq $false -and ($kind -eq 'Create' -or $enabledBefore -ne $false)) {
            $reasons.Add("$kind on $id`: it would be disabled (enabled: false)")
        }

        if ($typeKey -in $alertTypes) {
            $nAfter = Get-RecipientCount $after $type
            $nBefore = if ($kind -eq 'Modify') { Get-RecipientCount $before $type } else { 0 }
            if ($nAfter -lt 0 -or $nBefore -lt 0) { $reasons.Add("$kind on $id`: the alert's action groups are not a list in the what-if (an unevaluated expression), so its recipients cannot be checked") }
            elseif ($nAfter -eq 0) { $reasons.Add("$kind on $id`: the alert would have no action group, so it would fire to nobody") }
            elseif ($nAfter -lt $nBefore) { $reasons.Add("Modify on $id`: the alert would lose an action group ($nBefore before, $nAfter after)") }
            elseif ($kind -eq 'Modify' -and (Get-GroupIdSet $before $type) -ne (Get-GroupIdSet $after $type)) {
                $reasons.Add("Modify on $id`: the alert's action-group id set would change ('$(Get-GroupIdSet $before $type)' to '$(Get-GroupIdSet $after $type)'); a swapped or replaced group rides the full deploy")
            }
        }
        elseif ($typeKey -eq 'microsoft.insights/actiongroups') {
            $rAfter = Get-ListCount (Get-Prop $after @('properties', 'emailReceivers'))
            $rBefore = if ($kind -eq 'Modify') { Get-ListCount (Get-Prop $before @('properties', 'emailReceivers')) } else { 0 }
            if ($rAfter -lt 0 -or $rBefore -lt 0) { $reasons.Add("$kind on $id`: the action group's email receivers are not a list in the what-if (an unevaluated expression), so they cannot be checked") }
            elseif ($rAfter -eq 0) { $reasons.Add("$kind on $id`: the action group would have no email receiver, so every alert that uses it would reach nobody") }
            elseif ($rAfter -lt $rBefore) { $reasons.Add("Modify on $id`: the action group would lose an email receiver ($rBefore before, $rAfter after)") }
            elseif ($kind -eq 'Modify' -and (Get-EmailSet $before) -ne (Get-EmailSet $after)) {
                $reasons.Add("Modify on $id`: the action group's email address set would change; changing who is alerted rides the full deploy")
            }
            $other = @(Get-NonEmailReceivers $after) + @(if ($kind -eq 'Modify') { Get-NonEmailReceivers $before })
            if ($other.Count -gt 0) { $reasons.Add("$kind on $id`: the action group carries non-email receivers ($((@($other) | Sort-Object -Unique) -join ', ')); only email receivers may be applied by this path") }
        }
    }

    [pscustomobject]@{ Pass = ($reasons.Count -eq 0); Reasons = @($reasons); Changed = @($changed); Counts = $counts }
}
