# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2833 (Security ruling t/2827, p/249#396): the runner Function's Key Vault Secrets User role is assigned at SECRET scope, never at
# vault scope. The function is public (HMAC-only); a vault-scope Secrets User role would let it read every secret in the shared vault.
# Static parse of runner/runner.bicep, same pattern as BicepSiteStatePhases.Tests.ps1. It does not deploy anything.

BeforeAll {
    $script:Root = Split-Path $PSScriptRoot -Parent
    $script:Bicep = Get-Content -LiteralPath (Join-Path $script:Root 'deploy' 'azure' 'runner' 'runner.bicep') -Raw
    $script:Roles = [regex]::Matches($script:Bicep, "(?s)resource (?<name>\w+) 'Microsoft\.Authorization/roleAssignments@[^']+' = (?:if \([^)]*\) )?\{(?<body>.*?)\r?\n\}")
}

Describe 'runner.bicep Key Vault role scope (t/2833)' {
    It 'finds the role assignments it checks' {
        $script:Roles.Count | Should -BeGreaterThan 0
    }

    It 'assigns no role at the shared vault (scope: keyVault)' {
        $script:Bicep | Should -Not -Match '(?m)^\s*scope:\s*keyVault\s*$'
    }

    It 'assigns Key Vault Secrets User to the function at the scope of each of the two secrets it reads' {
        $script:Bicep | Should -Match '(?s)resource kvPatRoleAssignment .*?scope:\s*patSecret\b'
        $script:Bicep | Should -Match '(?s)resource kvWebhookRoleAssignment .*?scope:\s*webhookSecretKv\b'
    }

    It 'reads exactly the two secrets the app settings reference, and no other secret' {
        $refs = [regex]::Matches($script:Bicep, '@Microsoft\.KeyVault\(SecretUri=\$\{(?<s>\w+)!') | ForEach-Object { $_.Groups['s'].Value } | Sort-Object -Unique
        $refs | Should -Be @('patSecret', 'webhookSecretKv')
    }
}

Describe 'runner.bicep refuses a missing credential (t/2997)' {
    It 'stores no placeholder text in either secret' {
        $script:Bicep | Should -Not -Match "value:.*'not-configured'"
        $script:Bicep | Should -Match '(?s)resource patSecret .*?value: patChecked\b'
        $script:Bicep | Should -Match '(?s)resource webhookSecretKv .*?value: webhookSecretChecked\b'
    }

    It 'fails the deploy, only when the runner is enabled, on a webhook secret under 32 characters' {
        $script:Bicep | Should -Match '(?m)^var webhookSecretChecked = enabled && length\(githubRunnerWebhookSecret\) < 32 \? fail\('
    }

    It 'fails the deploy, only when the runner is enabled, on an empty or placeholder PAT' {
        $script:Bicep | Should -Match "(?m)^var patChecked = enabled && \(empty\(githubRunnerPat\) \|\| githubRunnerPat == 'not-configured'\) \? fail\("
    }
}
