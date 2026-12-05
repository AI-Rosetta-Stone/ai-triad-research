# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1049 (from t/974): the ONE PowerShell copy of the trusted-CI rule. A ci.yml run counts toward a deploy only when it
# came from a push to main or epic/**, a merge_group or a workflow_dispatch; pull-request runs never count (t/591, t/612).
# Test-ReleaseTrustedEvent (Release.Classify.ps1) and Test-TrustedEvent (deploy/azure/Test-DeployRoute.ps1) both call it.
# The bash copy stays in operations/devops/verify-deploy-ci.sh trusted().

function Test-TrustedCiEvent {
    [CmdletBinding()]
    param([string]$EventName, [string]$HeadBranch)
    switch ($EventName) {
        'merge_group' { return $true }
        'workflow_dispatch' { return $true }
        'push' { return ($HeadBranch -eq 'main' -or $HeadBranch -like 'epic/*') }
        default { return $false }
    }
}
