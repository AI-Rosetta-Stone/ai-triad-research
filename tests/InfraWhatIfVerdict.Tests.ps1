# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    t/75: Get-InfraWhatIfVerdict, the fail-closed gate on the infra-only apply path. Both arms for each
    rule, and a fixture for each of Second Opinion's binding conditions (t/75#3).
#>

BeforeAll {
    . "$PSScriptRoot/../operations/devops/azure/Get-InfraWhatIfVerdict.ps1"

    $script:Rg = '/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/ai-triad'
    $script:Ag = "$script:Rg/providers/Microsoft.Insights/actionGroups/ag-aitriad-restart-alert"

    # Fixtures are built as hashtables and round-tripped through JSON, so the function sees exactly
    # what ConvertFrom-Json gives it for a real `az deployment group what-if --no-pretty-print`.
    function Get-WhatIfFixture([object[]] $Changes, [string] $Status = 'Succeeded') {
        @{ status = $Status; error = $null; changes = @($Changes) } | ConvertTo-Json -Depth 20 | ConvertFrom-Json
    }
    function Get-ChangeFixture([string] $Type, [string] $Name, [string] $Kind, $Before = $null, $After = $null) {
        @{ resourceId = "$script:Rg/providers/$Type/$Name"; changeType = $Kind; before = $Before; after = $After }
    }
    function Get-QueryAlertFixture([object[]] $Groups = @($script:Ag), [bool] $Enabled = $true, [int] $Threshold = 0) {
        @{ properties = @{ enabled = $Enabled; severity = 1; criteria = @{ allOf = @(@{ threshold = $Threshold }) }; actions = @{ actionGroups = @($Groups) } } }
    }
    function Get-MetricAlertFixture([object[]] $Groups = @($script:Ag), [bool] $Enabled = $true) {
        @{ properties = @{ enabled = $Enabled; actions = @($Groups | ForEach-Object { @{ actionGroupId = $_ } }) } }
    }
    function Get-ActionGroupFixture([string[]] $Emails = @('owner@example.org'), [bool] $Enabled = $true, [hashtable] $Extra = @{}) {
        $props = @{ enabled = $Enabled; groupShortName = 'RestartLoop'; emailReceivers = @($Emails | ForEach-Object { @{ name = 'owner'; emailAddress = $_ } }) }
        foreach ($k in $Extra.Keys) { $props[$k] = $Extra[$k] }
        @{ properties = $props }
    }
    $script:Quiet = { Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-quiet' 'NoChange' (Get-QueryAlertFixture) (Get-QueryAlertFixture) }
}

Describe 'Get-InfraWhatIfVerdict (t/75)' -Tag 'devops' {

    Context 'passes' {
        It 'a what-if with nothing to change passes' {
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @((& $script:Quiet), (Get-ChangeFixture 'Microsoft.App/containerApps' 'taxonomy-editor' 'Ignore')))
            $v.Pass | Should -BeTrue
            $v.Reasons | Should -BeNullOrEmpty
            $v.Changed | Should -BeNullOrEmpty
            $v.Counts['NoChange'] | Should -Be 1
            $v.Counts['Ignore'] | Should -Be 1
        }

        It 'a threshold change on an alert that keeps its action group passes, and is reported as changed' {
            $c = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-restart-loop' 'Modify' (Get-QueryAlertFixture -Threshold 0) (Get-QueryAlertFixture -Threshold 5)
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeTrue
            $v.Changed | Should -HaveCount 1
            $v.Changed[0] | Should -Match '^Modify .*alert-restart-loop$'
        }

        It 'a new alert with an action group, a new metric alert with one, and an edit to an action group that keeps its address set all pass' {
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @(
                    (Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-new' 'Create' $null (Get-QueryAlertFixture)),
                    (Get-ChangeFixture 'Microsoft.Insights/metricAlerts' 'alert-5xx' 'Create' $null (Get-MetricAlertFixture)),
                    (Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag-aitriad-restart-alert' 'Modify' (Get-ActionGroupFixture) (Get-ActionGroupFixture -Emails 'OWNER@example.org'))))
            $v.Pass | Should -BeTrue -Because ($v.Reasons -join '; ')
        }

        It 'an alert that was already disabled and stays disabled does not block an unrelated edit to it' {
            $c = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-parked' 'Modify' (Get-QueryAlertFixture -Enabled $false) (Get-QueryAlertFixture -Enabled $false -Threshold 3)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))).Pass | Should -BeTrue
        }
    }

    Context 'an unreadable result is a refusal, never a pass' {
        It 'null' {
            $v = Get-InfraWhatIfVerdict -Result $null
            $v.Pass | Should -BeFalse
            $v.Reasons[0] | Should -Match 'could not be read'
        }
        It 'a failed what-if' {
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @((& $script:Quiet)) -Status 'Failed')
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match "status is 'Failed'"
        }
        It 'no changes list, and an empty one (empty is a failed read, not "nothing to change")' {
            (Get-InfraWhatIfVerdict -Result ('{"status":"Succeeded"}' | ConvertFrom-Json)).Reasons -join "`n" | Should -Match 'no changes list'
            $empty = Get-InfraWhatIfVerdict -Result ('{"status":"Succeeded","changes":[]}' | ConvertFrom-Json)
            $empty.Pass | Should -BeFalse
            $empty.Reasons -join "`n" | Should -Match 'lists no resources at all'
        }
        It 'something that is not a what-if result at all' {
            (Get-InfraWhatIfVerdict -Result 'az: error').Pass | Should -BeFalse
            (Get-InfraWhatIfVerdict -Result ('[]' | ConvertFrom-Json -NoEnumerate)).Pass | Should -BeFalse
        }
        It 'a Create or Modify with no after state, a Modify with no before state, and an id with no type' {
            $noAfter = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' (Get-QueryAlertFixture) $null
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($noAfter))).Reasons -join "`n" | Should -Match "no 'after' state"
            $noBefore = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' $null (Get-QueryAlertFixture)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($noBefore))).Reasons -join "`n" | Should -Match "no 'before' state"
            $noType = @{ resourceId = "$script:Rg"; changeType = 'Modify'; before = (Get-QueryAlertFixture); after = (Get-QueryAlertFixture) }
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($noType))).Reasons -join "`n" | Should -Match 'type cannot be read'
        }
    }

    Context 'change types' {
        It 'refuses <Kind>, even on an allow-listed alert' -ForEach @(
            @{ Kind = 'Delete' }, @{ Kind = 'Deploy' }, @{ Kind = 'Unsupported' }, @{ Kind = 'SomethingNew' }, @{ Kind = '' }
        ) {
            $c = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-restart-loop' $Kind (Get-QueryAlertFixture) (Get-QueryAlertFixture)
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @((& $script:Quiet), $c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match 'only Create and Modify'
        }
    }

    Context 'the allow-list: nothing but monitoring resources may change' {
        It 'refuses a <Kind> of <Type>' -ForEach @(
            @{ Type = 'Microsoft.App/containerApps'; Name = 'taxonomy-editor'; Kind = 'Modify' }
            @{ Type = 'Microsoft.App/containerApps'; Name = 'taxonomy-editor-staging'; Kind = 'Modify' }
            @{ Type = 'Microsoft.App/containerApps/authConfigs'; Name = 'taxonomy-editor/current'; Kind = 'Modify' }
            @{ Type = 'Microsoft.Storage/storageAccounts'; Name = 'staitriad'; Kind = 'Modify' }
            @{ Type = 'Microsoft.KeyVault/vaults'; Name = 'kv-ait'; Kind = 'Modify' }
            @{ Type = 'Microsoft.Authorization/roleAssignments'; Name = '11111111-1111-1111-1111-111111111111'; Kind = 'Create' }
            @{ Type = 'Microsoft.Consumption/budgets'; Name = 'budget-aitriad'; Kind = 'Modify' }
            @{ Type = 'Microsoft.OperationalInsights/workspaces'; Name = 'log-aitriad'; Kind = 'Modify' }
        ) {
            $c = Get-ChangeFixture $Type $Name $Kind @{ properties = @{} } @{ properties = @{} }
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @((& $script:Quiet), $c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match 'is not on the allow-list'
        }

        It 'refuses the Key Vault audit log (a diagnostic setting), which is typed by its own provider, not the vault''s (SO condition 3)' {
            $c = @{ resourceId = "$script:Rg/providers/Microsoft.KeyVault/vaults/kv-ait/providers/Microsoft.Insights/diagnosticSettings/kv-audit"; changeType = 'Modify'; before = @{ properties = @{} }; after = @{ properties = @{} } }
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match 'type Microsoft\.Insights/diagnosticSettings is not on the allow-list'
        }

        It 'refuses a role assignment or a diagnostic setting hung on an allow-listed alert (typed as the extension, not the alert)' {
            $c = @{ resourceId = "$script:Rg/providers/Microsoft.Insights/scheduledQueryRules/alert-x/providers/Microsoft.Authorization/roleAssignments/22222222-2222-2222-2222-222222222222"; changeType = 'Create'; before = $null; after = @{ properties = @{} } }
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))).Reasons -join "`n" | Should -Match 'type Microsoft\.Authorization/roleAssignments is not on the allow-list'
        }

        It 'one refused resource refuses the whole result, and the allowed change beside it is still listed' {
            $ok = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-restart-loop' 'Modify' (Get-QueryAlertFixture) (Get-QueryAlertFixture -Threshold 5)
            $bad = Get-ChangeFixture 'Microsoft.App/containerApps' 'taxonomy-editor' 'Modify' @{ properties = @{} } @{ properties = @{} }
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($ok, $bad))
            $v.Pass | Should -BeFalse
            $v.Reasons | Should -HaveCount 1
            $v.Changed | Should -HaveCount 2
        }
    }

    Context 'no alert may lose its recipients (SO condition 2)' {
        It 'refuses the empty-email case: every alert''s action groups emptied as an allow-listed Modify' {
            $changes = 1..22 | ForEach-Object { Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' "alert-$_" 'Modify' (Get-QueryAlertFixture) (Get-QueryAlertFixture -Groups @()) }
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture $changes)
            $v.Pass | Should -BeFalse
            $v.Reasons | Should -HaveCount 22
            $v.Reasons[0] | Should -Match 'would have no action group, so it would fire to nobody'
        }

        It 'refuses an alert whose actions are removed altogether, or reduced from two groups to one' {
            $removed = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' (Get-QueryAlertFixture) @{ properties = @{ enabled = $true } }
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($removed))).Reasons -join "`n" | Should -Match 'fire to nobody'
            $reduced = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' (Get-QueryAlertFixture -Groups $script:Ag, "$script:Ag-2") (Get-QueryAlertFixture)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($reduced))).Reasons -join "`n" | Should -Match 'would lose an action group \(2 before, 1 after\)'
        }

        It 'refuses a new alert created with no action group, and a metric alert that loses its own' {
            $create = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-new' 'Create' $null (Get-QueryAlertFixture -Groups @())
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($create))).Pass | Should -BeFalse
            $metric = Get-ChangeFixture 'Microsoft.Insights/metricAlerts' 'alert-5xx' 'Modify' (Get-MetricAlertFixture) (Get-MetricAlertFixture -Groups @())
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($metric))).Reasons -join "`n" | Should -Match 'fire to nobody'
        }

        It 'refuses action groups the what-if could not evaluate: one expression string is not one recipient' {
            $expr = "[if(variables('budgetAlertConfigured'), createArray(resourceId('Microsoft.Insights/actionGroups', 'ag')), createArray())]"
            $after = @{ properties = @{ enabled = $true; actions = @{ actionGroups = $expr } } }
            $c = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' (Get-QueryAlertFixture) $after
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match 'not a list in the what-if'
        }
    }

    Context 'no alert may be disabled (SO condition 2)' {
        It 'refuses enabled: false on a modified alert, on a created one, and on a metric alert' {
            $modify = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'a' 'Modify' (Get-QueryAlertFixture) (Get-QueryAlertFixture -Enabled $false)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($modify))).Reasons -join "`n" | Should -Match 'would be disabled'
            $create = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'b' 'Create' $null (Get-QueryAlertFixture -Enabled $false)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($create))).Pass | Should -BeFalse
            $metric = Get-ChangeFixture 'Microsoft.Insights/metricAlerts' 'c' 'Modify' (Get-MetricAlertFixture) (Get-MetricAlertFixture -Enabled $false)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($metric))).Reasons -join "`n" | Should -Match 'would be disabled'
        }
    }

    Context 'the action group itself' {
        It 'refuses an action group that is disabled, emptied of receivers, or loses one of two' {
            $disabled = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) (Get-ActionGroupFixture -Enabled $false)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($disabled))).Reasons -join "`n" | Should -Match 'would be disabled'
            $emptied = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) (Get-ActionGroupFixture -Emails @())
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($emptied))).Reasons -join "`n" | Should -Match 'no email receiver'
            $fewer = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture -Emails 'a@example.org', 'b@example.org') (Get-ActionGroupFixture)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($fewer))).Reasons -join "`n" | Should -Match 'would lose an email receiver \(2 before, 1 after\)'
        }
    }

    # SO on PR #5675 (p/44#144), gap 1: recipients are compared as SETS. A count check passes a wrong but
    # non-empty address, a swapped group id, or one added next to one removed.
    Context 'recipients are compared as sets, not counts (SO #5675 gap 1)' {
        It 'refuses an action group whose email address is replaced by another one (same count)' {
            $c = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) (Get-ActionGroupFixture -Emails 'typo@example.org')
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match 'email address set would change'
        }
        It 'refuses an address ADDED next to the old one (the set changed)' {
            $c = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) (Get-ActionGroupFixture -Emails 'owner@example.org', 'extra@example.org')
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))).Pass | Should -BeFalse
        }
        It 'refuses a scheduled query alert and a metric alert whose action group id is swapped (same count)' {
            $other = "$script:Rg/providers/Microsoft.Insights/actionGroups/some-other-group"
            $q = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-q' 'Modify' (Get-QueryAlertFixture) (Get-QueryAlertFixture -Groups @($other))
            $m = Get-ChangeFixture 'Microsoft.Insights/metricAlerts' 'alert-m' 'Modify' (Get-MetricAlertFixture) (Get-MetricAlertFixture -Groups @($other))
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($q, $m))
            $v.Pass | Should -BeFalse
            ($v.Reasons | Where-Object { $_ -match 'action-group id set would change' }) | Should -HaveCount 2
        }
        It 'passes the same ids in a different letter case, and the same addresses in another order' {
            $ag = $script:Ag.ToUpperInvariant()
            $q = Get-ChangeFixture 'Microsoft.Insights/scheduledQueryRules' 'alert-q' 'Modify' (Get-QueryAlertFixture) (Get-QueryAlertFixture -Groups @($ag) -Threshold 9)
            $g = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture -Emails 'a@example.org', 'b@example.org') (Get-ActionGroupFixture -Emails 'b@example.org', 'a@example.org')
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($q, $g))
            $v.Pass | Should -BeTrue -Because ($v.Reasons -join '; ')
        }
    }

    # SO on PR #5675 (p/44#144), gap 2: only email receivers may be applied by this path.
    Context 'the action group may carry email receivers only (SO #5675 gap 2)' {
        It 'refuses a <Kind> receiver added to the action group' -ForEach @(
            @{ Kind = 'webhookReceivers' }, @{ Kind = 'automationRunbookReceivers' }, @{ Kind = 'logicAppReceivers' },
            @{ Kind = 'azureFunctionReceivers' }, @{ Kind = 'armRoleReceivers' }, @{ Kind = 'eventHubReceivers' },
            @{ Kind = 'smsReceivers' }, @{ Kind = 'voiceReceivers' }
        ) {
            $after = Get-ActionGroupFixture -Extra @{ $Kind = @(@{ name = 'x' }) }
            $c = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) $after
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeFalse
            $v.Reasons -join "`n" | Should -Match "non-email receivers \($Kind\)"
        }
        It 'refuses a non-email receiver that is being REMOVED, and one on a created action group' {
            $rm = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture -Extra @{ webhookReceivers = @(@{ name = 'w' }) }) (Get-ActionGroupFixture)
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($rm))).Pass | Should -BeFalse
            $new = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Create' $null (Get-ActionGroupFixture -Extra @{ logicAppReceivers = @(@{ name = 'l' }) })
            (Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($new))).Pass | Should -BeFalse
        }
        It 'passes empty non-email receiver lists (what-if prints them as [])' {
            $after = Get-ActionGroupFixture -Extra @{ webhookReceivers = @(); smsReceivers = @() }
            $c = Get-ChangeFixture 'Microsoft.Insights/actionGroups' 'ag' 'Modify' (Get-ActionGroupFixture) $after
            $v = Get-InfraWhatIfVerdict -Result (Get-WhatIfFixture @($c))
            $v.Pass | Should -BeTrue -Because ($v.Reasons -join '; ')
        }
    }
}
