# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1464 (t/1238 option B): static guards on .github/workflows/whatif-verdict.yml and deploy/azure/verdict-identity.bicep.
# They pin the properties Security's checklist (t/1238#5 B, C) reviews: one environment, main only, the
# minimum permissions, SHA-pinned actions, exactly seven attested fields, no what-if text path, and a role that
# is the Reader set plus whatIf and nothing that writes.

BeforeAll {
    $root = Join-Path $PSScriptRoot '..'
    $script:Wf = Get-Content (Join-Path $root '.github' 'workflows' 'whatif-verdict.yml') -Raw
    $script:Bicep = Get-Content (Join-Path $root 'deploy' 'azure' 'verdict-identity.bicep') -Raw
    $script:WfCode = ($script:Wf -split "`n" | Where-Object { $_ -notmatch '^\s*#' }) -join "`n"
    $script:BicepCode = ($script:Bicep -split "`n" | Where-Object { $_ -notmatch '^\s*//' }) -join "`n"
}

Describe 'whatif-verdict.yml (t/1464)' {
    It 'is workflow_dispatch only' {
        $script:WfCode | Should -Match '(?m)^on:\s*\r?\n\s+workflow_dispatch:'
        $script:WfCode | Should -Not -Match '(?m)^\s+(push|pull_request|pull_request_target|schedule|workflow_run):'
    }
    It 'runs only on main, in the verdict-prod environment' {
        $script:WfCode | Should -Match "if: github\.ref == 'refs/heads/main'"
        $script:WfCode | Should -Match '(?m)^    environment: verdict-prod\s*$'
    }
    It 'holds exactly contents read, id-token write, attestations write' {
        $m = [regex]::Match($script:WfCode, '(?ms)^permissions:\s*\r?\n((?: {2}\S[^\r\n]*\r?\n)+)')
        $m.Success | Should -BeTrue
        $keys = @($m.Groups[1].Value -split "`n" | Where-Object { $_.Trim() } | ForEach-Object { (($_.Trim() -split '\s+')[0..1] -join ' ') })
        ($keys | Sort-Object) -join '|' | Should -Be 'attestations: write|contents: read|id-token: write'
    }
    It 'pins every action by SHA' {
        $uses = [regex]::Matches($script:WfCode, '(?m)uses:\s+(\S+)')
        $uses.Count | Should -BeGreaterThan 2
        foreach ($u in $uses) { $u.Groups[1].Value | Should -Match '@[0-9a-f]{40}$' }
    }
    It 'never writes an input straight into a script' {
        foreach ($l in ($script:WfCode -split "`n")) {
            if ($l -match '^\s+(IN_\w+|FULL|PARAMS_FILE|ACTOR|VERDICT|CLIENT_ID):' ) { continue }
            if ($l -match 'run-name:|name: whatif-verdict-|^\s+(sha|ticket|intended):|description:') { continue }
            $l | Should -Not -Match '\$\{\{\s*inputs\.'
        }
    }
    It 'attests exactly the seven fields' {
        $script:WfCode | Should -Match "'sha,controlSha,mode,verdict,counts,whatIfSha256,time'"
        foreach ($f in 'sha', 'controlSha', 'mode', 'verdict', 'counts', 'whatIfSha256', 'time') { $script:WfCode | Should -Match "(?m)^\s+$f\s+= " }
    }
    It 'validates the payload time as ISO UTC and reads github.ref through env' {
        $script:WfCode | Should -Match 'generatedAt\)" -cnotmatch ''\^\d\{4\}'
        $script:WfCode | Should -Match 'GH_REF: \$\{\{ github\.ref \}\}'
    }
    It 'attests the payload, not the full verdict, and uploads only the payload' {
        $script:WfCode | Should -Match 'subject-path: \$\{\{ steps\.payload\.outputs\.file \}\}'
        $script:WfCode | Should -Match 'path: \$\{\{ steps\.payload\.outputs\.file \}\}'
        $script:WfCode | Should -Match 'retention-days: 3'
    }
    It 'withholds the what-if and the verdict script output' {
        $script:WfCode | Should -Match '(?s)& \./deploy/azure/Invoke-WhatIfVerdict\.ps1.*?\*> \$null'
        $script:WfCode | Should -Not -Match 'what-if[^\r\n]*\| *tee'
        $script:WfCode | Should -Not -Match 'Get-Content[^\r\n]*verdict-full[^\r\n]*Write-Host'
    }
    It 'requires the sha to be an ancestor of main and refuses an unset client id' {
        $script:WfCode | Should -Match 'merge-base --is-ancestor'
        $script:WfCode | Should -Match 'VERDICT_AZURE_CLIENT_ID'
    }
    It 'passes placeholders for every secure parameter (the job holds no credential)' {
        foreach ($s in 'aadClientSecret', 'freeTierGeminiKey', 'geminiPaidKey', 'githubClientSecret', 'googleClientSecret', 'githubToken') { $script:WfCode | Should -Match "'$s'" }
        $script:WfCode | Should -Not -Match 'secrets\.(GOOGLE_CLIENT_SECRET|GH_OAUTH_CLIENT_SECRET|AAD_CLIENT_SECRET|GEMINI_PAID_KEY|FREE_TIER_GEMINI_KEY)'
    }
}

Describe 'verdict-identity.bicep (t/1464)' {
    It 'has exactly the four resources and is not wired into main.bicep' {
        $types = @([regex]::Matches($script:BicepCode, "(?m)^resource \w+ '([^']+)'") | ForEach-Object { $_.Groups[1].Value -replace '@.*$', '' })
        ($types | Sort-Object) -join '|' | Should -Be 'Microsoft.Authorization/roleAssignments|Microsoft.Authorization/roleDefinitions|Microsoft.ManagedIdentity/userAssignedIdentities|Microsoft.ManagedIdentity/userAssignedIdentities/federatedIdentityCredentials'
        (Get-Content (Join-Path $PSScriptRoot '..' 'deploy' 'azure' 'main.bicep') -Raw) | Should -Not -Match 'verdict-identity'
    }
    It 'trusts one subject, the verdict-prod environment of this repository, with the Azure AD audience' {
        $script:BicepCode | Should -Match "param githubRepository string = 'AI-Rosetta-Stone/ai-triad-research'"
        $script:BicepCode | Should -Match "param githubEnvironment string = 'verdict-prod'"
        $script:BicepCode | Should -Match "subject: 'repo:\$\{githubRepository\}:environment:\$\{githubEnvironment\}'"
        $script:BicepCode | Should -Match "issuer: 'https://token\.actions\.githubusercontent\.com'"
        $script:BicepCode | Should -Match "'api://AzureADTokenExchange'"
        ([regex]::Matches($script:BicepCode, 'federatedIdentityCredentials@')).Count | Should -Be 1
    }
    It 'grants only the Reader set plus whatIf and deployments read, no data actions, group scope' {
        $m = [regex]::Match($script:BicepCode, "(?s)actions: \[(.*?)\]")
        $actions = @([regex]::Matches($m.Groups[1].Value, "'([^']+)'") | ForEach-Object { $_.Groups[1].Value })
        ($actions | Sort-Object) -join '|' | Should -Be '*/read|Microsoft.Resources/deployments/read|Microsoft.Resources/deployments/whatIf/action'
        $script:BicepCode | Should -Match '(?s)dataActions: \[\s*\]'
        $script:BicepCode | Should -Match '(?s)assignableScopes: \[\s*resourceGroup\(\)\.id\s*\]'
        $script:BicepCode | Should -Not -Match 'subscription\(\)'
        $script:BicepCode | Should -Not -Match '(?i)contributor'
    }
}
