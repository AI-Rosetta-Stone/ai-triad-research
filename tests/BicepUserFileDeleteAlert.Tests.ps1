# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3009: alert-data-root-boot-warn also carries the "user files deleted without a user asking" checks.
# The query and taxonomy-editor/src/server/storage/deleteIntent.ts are a contract; these tests pin both sides.

BeforeAll {
    $root = Split-Path $PSScriptRoot -Parent
    $bicep = Get-Content -Raw (Join-Path $root 'deploy/azure/infra-monitoring.bicep')
    $intentTs = Get-Content -Raw (Join-Path $root 'taxonomy-editor/src/server/storage/deleteIntent.ts')
    $script:Query = [regex]::Match($bicep, "(?s)var userFileDeleteQuery = '''\r?\n(.*?)'''").Groups[1].Value
    $script:Rule = [regex]::Match($bicep, "(?s)resource dataRootBootWarn .*?\r?\n}\r?\n").Value
    $script:Maintenance = @([regex]::Matches(
            [regex]::Match($intentTs, 'export type MaintenanceIntent =([^;]+);').Groups[1].Value,
            "'([^']+)'") | ForEach-Object { $_.Groups[1].Value })
    $script:Quiet = @([regex]::Matches(
            [regex]::Match($script:Query, '!in \(("user-delete"[^)]*)\)').Groups[1].Value,
            '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value })
}

Describe 'user file delete alert (t/3009)' {
    It 'keeps quiet for exactly user-delete and the maintenance intents the server declares' {
        $script:Maintenance.Count | Should -BeGreaterThan 0
        ($script:Quiet | Sort-Object) -join ',' | Should -Be ((@('user-delete') + $script:Maintenance | Sort-Object) -join ',')
    }
    It 'matches the component as raw text, because the line carries "component" twice and parse_json reads only the first' {
        $script:Query | Should -Match ([regex]::Escape('where Log_s has ''"component":"user-file-delete"'''))
        $script:Query | Should -Not -Match 'j\.component'
    }
    It 'leaves routine job folders out of the app delete count only' {
        $skip = '/(brief-export-jobs|inquiry-jobs|oped-runs|slots)/'
        [regex]::Matches($script:Query, [regex]::Escape($skip)).Count | Should -Be 1
        $script:Query | Should -Match "(?s)RequesterObjectId in \(appIds\)\s+\| where not\(tostring\(ObjectKey\) matches regex `"$([regex]::Escape($skip))`""
    }
    It 'keeps the boot check, and tolerates a missing table in the other legs' {
        $script:Query | Should -Match 'union isfuzzy=true'
        $script:Query | Should -Match 'contains "Data root validation failed at boot"'
    }
    It 'leaves out lifecycle expiry only when both the sign-in type and the user agent match' {
        $script:Query | Should -Match 'not\(AuthenticationType == "TrustedAccessSas" and UserAgentHeader contains "ObjectLifeCycle"\)'
    }
    It 'is on the unmuted 15 minute, 1 hour rule with its name unchanged' {
        $script:Rule | Should -Match "name: 'alert-data-root-boot-warn'"
        $script:Rule | Should -Match "evaluationFrequency: 'PT15M'"
        $script:Rule | Should -Match "windowSize: 'PT1H'"
        $script:Rule | Should -Not -Match 'muteActionsDuration'
        $script:Rule | Should -Match '(?m)^\s+autoMitigate: false\s*$'
        $script:Rule | Should -Match 'replace\(replace\(userFileDeleteQuery'
    }
}
