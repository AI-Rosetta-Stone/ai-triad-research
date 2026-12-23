# Tag: unit (t/2075 step 1b, the RosettaStone skeleton)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The RosettaStone skeleton: context, session default, resolver, dependency direction, loader failure mode (t/1948#4, #5, #7, #10).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Join-Path $PSScriptRoot '..'
    $script:RsPsd1 = Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1'
    $script:Builtin = Join-Path $script:Repo 'lib' 'topic' 'builtin-ai-manifest.json'
    function script:Get-Manifest([string]$Id = 'ai-policy') {
        $m = Get-Content -Raw $script:Builtin | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        $m['topic']['id'] = $Id
        $m
    }
    Import-Module $script:RsPsd1 -Force
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'RosettaStone: the topic context (t/2075 step 1b)' -Tag 'unit' {
    It 'builds a typed context whose properties are read-only and whose manifest is a fresh copy each read' {
        $c = New-RSTopicContext -Manifest (script:Get-Manifest 'zoo') -DataRoot 'C:/data/zoo' -SourcesRoot 'C:/src/zoo' -PackRoot 'C:/pack/zoo' -PromptRoot 'C:/pack/zoo/prompts'
        'RosettaStone.TopicContext' | Should -BeIn $c.PSObject.TypeNames
        $c.TopicId | Should -Be 'zoo'
        $c.DataRoot | Should -Be 'C:/data/zoo'
        $c.SourcesRoot | Should -Be 'C:/src/zoo'
        $c.PackRoot | Should -Be 'C:/pack/zoo'
        $c.PromptRoot | Should -Be 'C:/pack/zoo/prompts'
        $c.IsValid | Should -BeTrue
        foreach ($name in 'TopicId', 'DataRoot', 'SourcesRoot', 'ConflictsDir', 'PackRoot', 'PromptRoot', 'IsValid', 'ValidityProblem', 'Manifest') {
            { $c.$name = 'changed' } | Should -Throw -Because "$name is read-only"
        }
        $m1 = $c.Manifest
        $m1['camps'][0]['taxonomyFile'] = 'tampered.json'
        $m1['topic']['id'] = 'tampered'
        $c.Manifest['camps'][0]['taxonomyFile'] | Should -Not -Be 'tampered.json'
        $c.Manifest['topic']['id'] | Should -Be 'zoo'
        $c.TopicId | Should -Be 'zoo'
    }

    It 'the manifest copy keeps a date-like value as it was (no JSON round trip)' {
        $m = script:Get-Manifest
        $stamp = [datetime]::new(2026, 12, 12, 10, 0, 0, [System.DateTimeKind]::Utc)
        $m['reviewedAt'] = $stamp
        $m['notes'] = @('2026-12-12', 'plain')
        $c = New-RSTopicContext -Manifest $m -DataRoot 'x'
        $c.Manifest['reviewedAt'] | Should -BeOfType [datetime]
        $c.Manifest['reviewedAt'] | Should -Be $stamp
        $c.Manifest['notes'][0] | Should -BeOfType [string]
    }

    It 'refuses a manifest with topic.id and NO camps key (an absent key is not an empty list)' {
        { New-RSTopicContext -Manifest @{ topic = @{ id = 'z' } } -DataRoot 'x' } | Should -Throw '*not a valid topic manifest*'
    }

    It 'holds its OWN copy: editing the manifest you passed in afterwards does not change the context' {
        $m = script:Get-Manifest 'zoo'
        $c = New-RSTopicContext -Manifest $m -DataRoot 'x'
        $label = $c.Manifest['camps'][0]['name']
        $m['camps'][0]['name'] = 'EDITED AFTER'
        $m['topic']['id'] = 'edited-after'
        $m['topic']['subtopics'] = @('late')
        $c.Manifest['camps'][0]['name'] | Should -Be $label
        $c.Manifest['topic']['id'] | Should -Be 'zoo'
        @($c.Manifest['topic']['subtopics']).Count | Should -Be 0
    }

    It 'a ONE-element list and an EMPTY list stay arrays in the copy, and an ordered manifest stays ordered' {
        $m = script:Get-Manifest 'zoo'
        $m['topic']['subtopics'] = @()
        $m['tags'] = @('only')
        $c = New-RSTopicContext -Manifest $m -DataRoot 'x'
        $out = $c.Manifest
        , $out['topic']['subtopics'] | Should -BeOfType [object[]]
        $out['topic']['subtopics'].Count | Should -Be 0
        , $out['tags'] | Should -BeOfType [object[]]
        $out['tags'].Count | Should -Be 1
        $o = [ordered]@{}
        foreach ($k in (script:Get-Manifest 'zoo').Keys) { $o[$k] = (script:Get-Manifest 'zoo')[$k] }
        $o['zeta'] = 1; $o['alpha'] = 2
        $oc = New-RSTopicContext -Manifest $o -DataRoot 'x'
        $oc.Manifest | Should -BeOfType [System.Collections.Specialized.OrderedDictionary]
        @($oc.Manifest.Keys)[-2..-1] | Should -Be @('zeta', 'alpha')
    }

    It 'a context needs a data root' {
        { New-RSTopicContext -Manifest (script:Get-Manifest) -DataRoot '' } | Should -Throw
        { New-RSTopicContext -Manifest (script:Get-Manifest) -DataRoot $null } | Should -Throw
    }

    It 'refuses a manifest with no topic id or no camps' {
        { New-RSTopicContext -Manifest @{ camps = @(@{ id = 'a' }) } -DataRoot 'x' } | Should -Throw '*not a valid topic manifest*'
        { New-RSTopicContext -Manifest @{ topic = @{ id = 'z' }; camps = @() } -DataRoot 'x' } | Should -Throw '*not a valid topic manifest*'
    }

    It 'validity is a property of the context: a context with a problem is INVALID, and a write refuses it while a read can still use it' {
        $bad = New-RSTopicContext -Manifest (script:Get-Manifest) -DataRoot 'x' -ValidityProblem 'a camp has no id'
        $bad.IsValid | Should -BeFalse
        $bad.ValidityProblem | Should -Be 'a camp has no id'
        $bad.Manifest['topic']['id'] | Should -Be 'ai-policy'
        { & (Get-Module RosettaStone) { param($C) Assert-RSTopicContextValid -TopicContext $C -Command 'Set-RSThing' } $bad } |
            Should -Throw '*invalid manifest, so a write is refused: a camp has no id*'
        $ok = New-RSTopicContext -Manifest (script:Get-Manifest) -DataRoot 'x'
        { & (Get-Module RosettaStone) { param($C) Assert-RSTopicContextValid -TopicContext $C -Command 'Set-RSThing' } $ok } | Should -Not -Throw
    }
}

Describe 'RosettaStone: the session default and the one resolver (PA t/1948#7 point 6)' -Tag 'unit' {
    BeforeEach { Use-RSTopic -Clear }
    AfterAll { Use-RSTopic -Clear }

    It 'with no explicit context and no session default it REFUSES, and never falls back to the AI pack' {
        { Resolve-RSTopicContext } | Should -Throw '*No topic was given and no session topic is set*'
    }

    It 'order: explicit -TopicContext beats the session default; the session default beats nothing' {
        $a = New-RSTopicContext -Manifest (script:Get-Manifest 'topic-a') -DataRoot 'a'
        $b = New-RSTopicContext -Manifest (script:Get-Manifest 'topic-b') -DataRoot 'b'
        Use-RSTopic -TopicContext $a
        (Resolve-RSTopicContext).TopicId | Should -Be 'topic-a'
        (Resolve-RSTopicContext -TopicContext $b).TopicId | Should -Be 'topic-b'
        (Resolve-RSTopicContext).TopicId | Should -Be 'topic-a' -Because 'an explicit context does not change the default'
        Use-RSTopic -Clear
        { Resolve-RSTopicContext } | Should -Throw
    }

    It 'two contexts in one session do not see each other''s camps or manifests' {
        $mA = script:Get-Manifest 'topic-a'; $mA['topic']['name'] = 'Red'
        $mB = script:Get-Manifest 'topic-b'; $mB['topic']['name'] = 'Blue'
        $a = New-RSTopicContext -Manifest $mA -DataRoot 'a'
        $b = New-RSTopicContext -Manifest $mB -DataRoot 'b'
        $a.Manifest['topic']['name'] | Should -Be 'Red'
        $b.Manifest['topic']['name'] | Should -Be 'Blue'
        Use-RSTopic -TopicContext $a
        (Resolve-RSTopicContext -TopicContext $b).Manifest['topic']['name'] | Should -Be 'Blue'
        (Resolve-RSTopicContext).Manifest['topic']['name'] | Should -Be 'Red'
    }

    It 'Use-RSTopic -PassThru returns the context it set, and a null context is refused with the ActionableError' {
        $a = New-RSTopicContext -Manifest (script:Get-Manifest 'topic-a') -DataRoot 'a'
        (Use-RSTopic -TopicContext $a -PassThru).TopicId | Should -Be 'topic-a'
        Use-RSTopic -TopicContext $a | Should -BeNullOrEmpty
        { & (Get-Module RosettaStone) { Get-RSTopicContextFact -TopicContext $null -Command 'X' } } | Should -Throw '*not a topic context that New-RSTopicContext built*'
    }

    It 'refuses anything New-RSTopicContext did not build: a look-alike with the type name, and an Add-Member -Force over IsValid' {
        $fake = [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicContext'; TopicId = 'fake'; IsValid = $true }
        { Use-RSTopic -TopicContext $fake } | Should -Throw '*not a topic context that New-RSTopicContext built*'
        { Resolve-RSTopicContext -TopicContext $fake } | Should -Throw '*not a topic context that New-RSTopicContext built*'
        { & (Get-Module RosettaStone) { param($C) Assert-RSTopicContextValid -TopicContext $C -Command 'Set-RSThing' } $fake } | Should -Throw '*not a topic context*'
        $bad = New-RSTopicContext -Manifest (script:Get-Manifest) -DataRoot 'x' -ValidityProblem 'a camp has no id'
        Add-Member -InputObject $bad -MemberType NoteProperty -Name IsValid -Value $true -Force
        $bad.IsValid | Should -BeTrue -Because 'the view was overwritten'
        { & (Get-Module RosettaStone) { param($C) Assert-RSTopicContextValid -TopicContext $C -Command 'Set-RSThing' } $bad } | Should -Throw '*a write is refused: a camp has no id*'
        { Use-RSTopic -TopicContext ([pscustomobject]@{ TopicId = 'fake' }) } | Should -Throw
    }

    It 'the session pointer is referenced only by Use-RSTopic and Resolve-RSTopicContext (and the module''s own initialisation)' {
        $hits = foreach ($f in Get-ChildItem (Join-Path $script:Repo 'scripts' 'RosettaStone') -Recurse -Filter *.ps*1 -File) {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$null)
            foreach ($v in $ast.FindAll({ $args[0] -is [System.Management.Automation.Language.VariableExpressionAst] -and $args[0].VariablePath.UserPath -eq 'script:ActiveTopicContext' }, $true)) {
                $fn = $v.Parent; while ($fn -and $fn -isnot [System.Management.Automation.Language.FunctionDefinitionAst]) { $fn = $fn.Parent }
                if ($fn) { $fn.Name } else { "$($f.Name):module-level" }
            }
        }
        @($hits | Sort-Object -Unique) | Should -Be @('Resolve-RSTopicContext', 'RosettaStone.psm1:module-level', 'Use-RSTopic')
    }
}

Describe 'RosettaStone: dependency direction and names (TL t/1948#5, #8)' -Tag 'unit' {
    It 'every export has the RS noun prefix and none matches Triad or AIT (case-sensitive)' {
        $names = @((Get-Module RosettaStone).ExportedFunctions.Keys)
        $names.Count | Should -BeGreaterThan 0
        foreach ($n in $names) {
            ($n -split '-', 2)[1] | Should -Match '^RS' -Because "$n"
            $n | Should -Not -MatchExactly 'Triad|AIT' -Because "$n names the topic"
        }
        (Import-PowerShellDataFile $script:RsPsd1).FunctionsToExport | Sort-Object | Should -Be @($names | Sort-Object)
    }

    It 'RosettaStone names no AITriad command or variable, reads no environment variable and no data-root helper' {
        $banned = 'Get-DataRoot', 'Get-TaxonomyDir', 'Get-SourcesDir', 'Get-CodeRoot', 'Get-AITriadTopicManifest', 'New-ActionableError', 'Invoke-AIApi', 'Invoke-AIByUsage'
        foreach ($f in Get-ChildItem (Join-Path $script:Repo 'scripts' 'RosettaStone') -Recurse -Filter *.ps*1 -File) {
            $ast = [System.Management.Automation.Language.Parser]::ParseFile($f.FullName, [ref]$null, [ref]$null)
            $cmds = @($ast.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true) | ForEach-Object { $_.GetCommandName() } | Where-Object { $_ })
            @($cmds | Where-Object { $_ -in $banned -or $_ -match 'AITriad|AIT[A-Z]|Triad' }) | Should -BeNullOrEmpty -Because "$($f.Name) calls only module-local and engine commands"
            $vars = @($ast.FindAll({ $args[0] -is [System.Management.Automation.Language.VariableExpressionAst] }, $true) | ForEach-Object { $_.VariablePath.UserPath })
            @($vars | Where-Object { $_ -like 'env:*' }) | Should -BeNullOrEmpty -Because "$($f.Name) reads no environment variable"
            (Get-Content -Raw $f.FullName) | Should -Not -Match '\.aitriad\.json|AI_TRIAD_' -Because "$($f.Name) reads no config file"
        }
    }

    It 'a clean session imports RosettaStone ALONE, builds a context from a fixture manifest and resolves it, with AITriad never loaded' {
        $script = @'
Import-Module $env:RS_TEST_PSD1 -Force -ErrorAction Stop
$m = Get-Content -Raw $env:RS_TEST_BUILTIN | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
$c = New-RSTopicContext -Manifest $m -DataRoot 'C:/fixture'
Use-RSTopic -TopicContext $c
[pscustomobject]@{ Id = (Resolve-RSTopicContext).TopicId; AITriad = [bool](Get-Module AITriad); AIEnrich = [bool](Get-Module AIEnrich); Exports = @((Get-Module RosettaStone).ExportedFunctions.Keys | Sort-Object) } | ConvertTo-Json -Compress
'@
        $env:RS_TEST_PSD1 = $script:RsPsd1; $env:RS_TEST_BUILTIN = $script:Builtin
        try { $out = & pwsh -NoProfile -NonInteractive -Command $script 2>&1 } finally { Remove-Item Env:RS_TEST_PSD1, Env:RS_TEST_BUILTIN -ErrorAction SilentlyContinue }
        $r = ($out | Select-Object -Last 1) | ConvertFrom-Json
        $r.Id | Should -Be 'ai-policy'
        $r.AITriad | Should -BeFalse
        $r.AIEnrich | Should -BeFalse
        @($r.Exports) | Should -Be @('Expand-RSTopicPrompt', 'Get-RSCampDocumentPath', 'Invoke-RSProposalApply', 'New-RSTopicContext', 'Read-RSCampRecord', 'Resolve-RSTopicContext', 'Save-RSCampDocument', 'Save-RSProposalFile', 'Set-RSProposalDecision', 'Test-RSTaxonomyDir', 'Test-RSTopicManifest', 'Update-RSTaxEmbeddings', 'Use-RSTopic', 'Write-RSCampRecord')
    }
}

Describe 'AITriad binds the AI pack to RosettaStone (t/2075 step 1b)' -Tag 'unit' {
    BeforeAll {
        Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot   # AITriad is first imported here; the RosettaStone part above does not load it
        function script:New-Root { $d = Join-Path ([System.IO.Path]::GetTempPath()) "rsctx-$([guid]::NewGuid().ToString('N').Substring(0,8))"; New-Item -ItemType Directory $d -Force | Out-Null; $d }
    }

    It 'loading AITriad does NOT set the RosettaStone session default, and exports no RS name' {
        (& (Get-Module RosettaStone) { $script:ActiveTopicContext }) | Should -BeNullOrEmpty
        @((Get-Module AITriad).ExportedFunctions.Keys | Where-Object { $_ -match '-RS' }) | Should -BeNullOrEmpty
        @((Get-Module AITriad).ExportedFunctions.Keys).Count | Should -Be 247
    }

    It 'BOTH import orders with the REAL modules keep the RS commands callable, one instance, and the session default intact (PA t/1948#14)' {
        $aitriad = Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1'
        $body = @'
$ErrorActionPreference = 'Stop'
$m = Get-Content -Raw $env:RS_TEST_BUILTIN | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
function Probe($Label) {
    $rs = @(Get-Module RosettaStone)
    [pscustomobject]@{ Label = $Label; Instances = $rs.Count; Commands = [bool](Get-Command Use-RSTopic -ErrorAction SilentlyContinue) -and [bool](Get-Command Resolve-RSTopicContext -ErrorAction SilentlyContinue)
        Default = $(try { (Resolve-RSTopicContext).TopicId } catch { '' }) }
}
$out = @()
if ($env:RS_TEST_ORDER -eq 'rs-first') {
    Import-Module $env:RS_TEST_PSD1 -Force
    Use-RSTopic -TopicContext (New-RSTopicContext -Manifest $m -DataRoot 'C:/x')
    $out += Probe 'before-aitriad'
    Import-Module $env:RS_TEST_AITRIAD -Force -WarningAction SilentlyContinue
    $out += Probe 'after-aitriad'
    Import-Module $env:RS_TEST_AITRIAD -Force -WarningAction SilentlyContinue
    $out += Probe 'after-aitriad-again'
} else {
    Import-Module $env:RS_TEST_AITRIAD -Force -WarningAction SilentlyContinue
    $out += Probe 'aitriad-alone'
    Use-RSTopic -TopicContext (New-RSTopicContext -Manifest $m -DataRoot 'C:/x')
    Import-Module $env:RS_TEST_AITRIAD -Force -WarningAction SilentlyContinue
    $out += Probe 'after-reimport'
}
$out | ConvertTo-Json -Compress
'@
        $env:RS_TEST_PSD1 = $script:RsPsd1; $env:RS_TEST_BUILTIN = $script:Builtin; $env:RS_TEST_AITRIAD = $aitriad
        try {
            foreach ($order in 'rs-first', 'aitriad-first') {
                $env:RS_TEST_ORDER = $order
                $raw = & pwsh -NoProfile -NonInteractive -Command $body 2>&1
                $rows = @(($raw | Select-Object -Last 1) | ConvertFrom-Json)
                $rows.Count | Should -BeGreaterThan 0
                foreach ($r in $rows) {
                    $r.Instances | Should -Be 1 -Because "$order/$($r.Label): one RosettaStone instance"
                    $r.Commands | Should -BeTrue -Because "$order/$($r.Label): the RS commands are callable in the user's session"
                    if ($r.Label -ne 'aitriad-alone') { $r.Default | Should -Be 'ai-policy' -Because "$order/$($r.Label): the session default survives" }
                }
            }
        } finally { Remove-Item Env:RS_TEST_PSD1, Env:RS_TEST_BUILTIN, Env:RS_TEST_AITRIAD, Env:RS_TEST_ORDER -ErrorAction SilentlyContinue }
    }

    It 'Get-AITriadTopicContext builds the AI pack context from the data root: absent topic.json is the built-in pack and valid' {
        $root = script:New-Root
        $c = InModuleScope AITriad -Parameters @{ R = $root } { param($R) Get-AITriadTopicContext -DataRoot $R 3>$null }
        'RosettaStone.TopicContext' | Should -BeIn $c.PSObject.TypeNames
        $c.TopicId | Should -Be 'ai-policy'
        $c.DataRoot | Should -Be $root
        $c.PackRoot | Should -Be $root -Because 'PackRoot is the directory topic.json lives in'
        $c.PromptRoot | Should -BeLike '*Prompts'
        $c.IsValid | Should -BeTrue
        @($c.Manifest['camps'] | ForEach-Object { $_['id'] }).Count | Should -BeGreaterThan 0
    }

    It 'with no -DataRoot the context uses Get-DataRoot' {
        $root = script:New-Root
        $c = InModuleScope AITriad -Parameters @{ R = $root } { param($R) Mock Get-DataRoot { $R }; Get-AITriadTopicContext 3>$null }
        $c.DataRoot | Should -Be $root
    }

    It 'a present but INVALID topic.json gives an INVALID context that serves the built-in pack to a read' {
        $root = script:New-Root
        [System.IO.File]::WriteAllText((Join-Path $root 'topic.json'), '{ "packFormat": 1', [System.Text.UTF8Encoding]::new($false))
        $c = InModuleScope AITriad -Parameters @{ R = $root } { param($R) Get-AITriadTopicContext -DataRoot $R 3>$null }
        $c.IsValid | Should -BeFalse
        $c.ValidityProblem | Should -Not -BeNullOrEmpty
        $c.TopicId | Should -Be 'ai-policy' -Because 'a read uses the built-in manifest'
    }

    It 'the platform loader THROWS when RosettaStone is missing or broken (a wrapper without it would fail at call time)' {
        $empty = script:New-Root
        { InModuleScope AITriad -Parameters @{ D = $empty } { param($D) Import-AITriadPlatformModule -SearchDir @($D) } } | Should -Throw '*RosettaStone/RosettaStone.psd1 was not found*'
        $broken = script:New-Root
        New-Item -ItemType Directory (Join-Path $broken 'RosettaStone') -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $broken 'RosettaStone' 'RosettaStone.psd1'), '@{ RootModule = ''missing.psm1''; ModuleVersion = ''1.0'' }')
        { InModuleScope AITriad -Parameters @{ D = $broken } { param($D) Import-AITriadPlatformModule -SearchDir @($D) } } | Should -Throw '*Importing*failed*'
        # The real one still loads afterwards.
        { InModuleScope AITriad -Parameters @{ D = (Join-Path $script:Repo 'scripts') } { param($D) Import-AITriadPlatformModule -SearchDir @($D) } } | Should -Not -Throw
    }
}
