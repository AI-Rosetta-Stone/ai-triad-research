# Tag: unit (t/3391)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Every site check that sends a POST, PUT, PATCH or DELETE asks first which topic the site serves (Get-CuiAITopicSkipReason), and stops when it is another one.
.DESCRIPTION
    Four checks did, and five more were missed until a reviewer looked (t/3140#4). This reads the code, so the next one can't be missed the same way.
#>

BeforeAll {
    # Writes that reach no topic's data. A new entry needs a reason.
    $script:NotTopicData = @{
        '/api/ai/generate'          = 'asks a model for text and saves nothing'
        '/api/keys'                 = 'the user''s own API keys'
        '/api/keys/delete'          = 'the user''s own API keys'
        '/api/admin/errors'         = 'the site''s error log'
        '/api/admin/rotate-keys'    = 'the check passes when the site refuses it'
        '/api/flight-recorder/dump' = 'the site''s diagnostics'
    }

    # The writes in one script that are sent before the topic is asked for, as 'METHOD target'.
    function script:Find-UnguardedWrite([string]$Text) {
        $errors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($Text, [ref]$null, [ref]$errors)
        if ($errors) { throw "The script does not parse: $($errors[0].Message)" }
        $guard = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.IfStatementAst] -and $n.Clauses[0].Item1.Extent.Text -eq '$SkipReason' -and $n.Clauses[0].Item2.Extent.Text -match '^\{\s*return\b' }, $true) | Select-Object -First 1
        $asked = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$SkipReason' -and $n.Right.Extent.Text -match '^Get-CuiAITopicSkipReason\b' }, $true) | Select-Object -First 1
        $safeFrom = if ($guard -and $asked -and $asked.Extent.EndOffset -lt $guard.Extent.StartOffset) { $guard.Extent.EndOffset } else { [int]::MaxValue }
        foreach ($c in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.CommandAst] }, $true)) {
            if ($c.GetCommandName() -notin 'Invoke-WebRequest', 'Invoke-RestMethod', 'Invoke-RemoteCheck', 'iwr', 'irm') { continue }
            # A splatted variable may carry the method: it is fine only when the script fills it and never mentions a method there.
            $hidden = foreach ($s in $c.CommandElements | Where-Object { $_ -is [System.Management.Automation.Language.VariableExpressionAst] -and $_.Splatted }) {
                $name = [regex]::Escape($s.VariablePath.UserPath)
                $fills = @($ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -match "^\`$$name\b" }, $true).Extent.Text)
                if (-not $fills -or $fills -match 'Method') { $s.Extent.Text }
            }
            if ($hidden) { "a method that may be in $($hidden -join ', ')"; continue }
            $named = @{}
            for ($i = 1; $i -lt $c.CommandElements.Count; $i++) {
                $p = $c.CommandElements[$i]
                if ($p -isnot [System.Management.Automation.Language.CommandParameterAst]) { continue }
                $value = if ($p.Argument) { $p.Argument } elseif ($i + 1 -lt $c.CommandElements.Count) { $c.CommandElements[$i + 1] } else { continue }   # -Method:PUT or -Method PUT
                $named[$p.ParameterName] = $value.Extent.Text.Trim('"', "'")
            }
            $method = if ($named['Method']) { $named['Method'] } else { 'GET' }
            if ($method -in 'GET', 'HEAD', 'OPTIONS') { continue }
            $target = "$($named['Uri'])$($named['Path'])" -replace '^.*?(?=/api/)', ''
            if ($script:NotTopicData.ContainsKey($target)) { continue }
            if ($c.Extent.StartOffset -lt $safeFrom) { "$method $target" }
        }
    }
    $script:Files = Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'CuiTests') -Filter '*.ps1' -File
}

Describe 'Site checks that write ask for the topic first (t/3391)' -Tag 'unit' {
    It 'no site check sends a write to a topic it did not ask about' {
        $bad = foreach ($f in $script:Files) { foreach ($w in script:Find-UnguardedWrite ([System.IO.File]::ReadAllText($f.FullName))) { "$($f.Name): $w" } }
        $bad | Should -BeNullOrEmpty -Because 'each of these must call Get-CuiAITopicSkipReason and return before it writes (see Test-CuiDeb004.ps1)'
    }
    It 'sees the nine checks that write' {
        $guarded = @($script:Files | Where-Object { [System.IO.File]::ReadAllText($_.FullName) -match '= Get-CuiAITopicSkipReason' } | ForEach-Object { $_.BaseName -replace '^Test-Cui', '' } | Sort-Object)
        $guarded | Should -Be @('Auth001', 'Auth002', 'Com002', 'Deb001', 'Deb002', 'Deb004', 'Deb005', 'Tax010', 'Tax011')
        foreach ($f in $script:Files | Where-Object { ($_.BaseName -replace '^Test-Cui', '') -in $guarded }) {
            $bare = [System.IO.File]::ReadAllText($f.FullName) -replace '(?m)^\s*\$SkipReason = .*$', ''
            @(script:Find-UnguardedWrite $bare).Count | Should -BeGreaterThan 0 -Because "$($f.Name) writes, so it must be reported when the question is taken out"
        }
    }
    It 'reports <Case>' -ForEach @(
        @{ Case = 'a write with no question'; Text = 'Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method PUT'; Want = 'PUT /api/debates' }
        @{ Case = 'a write before the question'; Text = 'Invoke-WebRequest -Uri "$BaseUrl/api/debates/$Id" -Method DELETE; $SkipReason = Get-CuiAITopicSkipReason; if ($SkipReason) { return 1 }'; Want = 'DELETE /api/debates/$Id' }
        @{ Case = 'a question whose answer is not used'; Text = '$SkipReason = Get-CuiAITopicSkipReason; Invoke-RestMethod -Uri "$BaseUrl/api/sync/commit" -Method POST'; Want = 'POST /api/sync/commit' }
        @{ Case = 'a method that is only known when it runs'; Text = 'Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method $How'; Want = '$How /api/debates' }
        @{ Case = 'a write sent through Invoke-RemoteCheck'; Text = 'Invoke-RemoteCheck -BaseUrl $BaseUrl -Path "/api/debates" -Method PUT'; Want = 'PUT /api/debates' }
        @{ Case = 'a method joined with a colon'; Text = 'Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method:PUT'; Want = 'PUT /api/debates' }
        @{ Case = 'a splatted method'; Text = '$Request = @{ Uri = "$BaseUrl/api/debates" }; $Request["Method"] = "PUT"; Invoke-WebRequest @Request'; Want = 'a method that may be in @Request' }
        @{ Case = 'a splatted variable the script never fills'; Text = 'Invoke-WebRequest @Request'; Want = 'a method that may be in @Request' }
        @{ Case = 'nothing for a read with splatted headers'; Text = '$Auth = @{}; $Auth["ExtraHeaders"] = $H; Invoke-RemoteCheck -Path "/api/debates" @Auth'; Want = $null }
        @{ Case = 'nothing for a write after the question'; Text = '$SkipReason = Get-CuiAITopicSkipReason; if ($SkipReason) { return 1 }; Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method PUT'; Want = $null }
        @{ Case = 'nothing for a read, or for a write to no topic'; Text = 'Invoke-WebRequest -Uri "$BaseUrl/api/debates"; Invoke-WebRequest -Uri "$BaseUrl/api/debates" -Method GET; Invoke-WebRequest -Uri "$BaseUrl/api/keys" -Method POST'; Want = $null }
    ) {
        script:Find-UnguardedWrite $Text | Should -Be $Want
    }
}
