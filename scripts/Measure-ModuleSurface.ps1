# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
<#
.SYNOPSIS
    Snapshots the public SURFACE of the AITriad module: every exported command's syntax, parameters, output types and help.
.DESCRIPTION
    Platform separation phase 7, step 0 (t/2075, t/1948#4 section 2, TL t/1948#5). The phase 0 baselines pin the OUTPUT of 7
    commands and 60 prompts; this pins what a caller sees of ALL exported names, so that when a command moves into the
    RosettaStone module and AITriad keeps a wrapper, "the wrapper is identical" is a diff of this file, not an argument.
    Per exported function: Get-Command -Syntax (one line per parameter set), each parameter (type, aliases, per parameter set:
    mandatory, position, pipeline binding; ValidateSet values and other validation attributes), OutputType names,
    SupportsShouldProcess, and a SHA-256 of the help text (synopsis, description, parameter descriptions, examples, links).
    Also: which of begin/process/end/dynamicparam blocks it has (pipeline semantics), ConfirmImpact, the literal -ErrorType ids it can raise,
    and the classes AITriad.psm1 defines (name, bases, members). Per exported alias: its target. Output is sorted and LF-normalised. Writes tests/baselines/module-surface.json.
.PARAMETER OutputPath
    File to write. Default tests/baselines/module-surface.json under the repo root.
.PARAMETER NoWrite
    Build and return the snapshot object without writing.
.EXAMPLE
    ./scripts/Measure-ModuleSurface.ps1
#>
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot),
    [string]$OutputPath,
    [switch]$NoWrite
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not $OutputPath) { $OutputPath = Join-Path $RepoRoot 'tests/baselines/module-surface.json' }
$ManifestPath = Join-Path $RepoRoot 'scripts/AITriad/AITriad.psd1'

function ConvertTo-LfText([string]$Text) { if ($null -eq $Text) { return '' }; ($Text -replace "`r`n", "`n" -replace "`r", "`n").TrimEnd() }

function Get-ParameterLine {
    param($Meta, [hashtable]$Defaults = @{})
    $sets = foreach ($setName in @($Meta.ParameterSets.Keys | Sort-Object)) {
        $s = $Meta.ParameterSets[$setName]
        "$setName(m=$($s.IsMandatory) p=$($s.Position) pipe=$($s.ValueFromPipeline)/$($s.ValueFromPipelineByPropertyName) rem=$($s.ValueFromRemainingArguments))"
    }
    $checks = foreach ($a in $Meta.Attributes) {
        if ($a -is [System.Management.Automation.ValidateSetAttribute]) { "ValidateSet[$(@($a.ValidValues) -join ',')]" }
        elseif ($a -is [System.Management.Automation.ValidateRangeAttribute]) { "ValidateRange[$($a.MinRange)..$($a.MaxRange)]" }
        elseif ($a -is [System.Management.Automation.ValidateLengthAttribute]) { "ValidateLength[$($a.MinLength)..$($a.MaxLength)]" }
        elseif ($a -is [System.Management.Automation.ValidatePatternAttribute]) { "ValidatePattern[$($a.RegexPattern)]" }
        elseif ($a -is [System.Management.Automation.ValidateCountAttribute]) { "ValidateCount[$($a.MinLength)..$($a.MaxLength)]" }
        elseif ($a -is [System.Management.Automation.ValidateScriptAttribute]) { 'ValidateScript' }
        elseif ($a -is [System.Management.Automation.ValidateNotNullAttribute]) { 'ValidateNotNull' }
        elseif ($a -is [System.Management.Automation.ValidateNotNullOrEmptyAttribute]) { 'ValidateNotNullOrEmpty' }
        elseif ($a -is [System.Management.Automation.AllowNullAttribute]) { 'AllowNull' }
        elseif ($a -is [System.Management.Automation.AllowEmptyStringAttribute]) { 'AllowEmptyString' }
        elseif ($a -is [System.Management.Automation.AllowEmptyCollectionAttribute]) { 'AllowEmptyCollection' }
        elseif ($a -is [System.Management.Automation.ArgumentCompleterAttribute]) { 'ArgumentCompleter' }
    }
    # A generic's FullName embeds the runtime's assembly identity (Nullable<bool> carries System.Private.CoreLib's Version=), which changes with the PowerShell build; the surface is the type, not the build (t/2212).
    $type = $Meta.ParameterType.FullName -replace ', Version=[0-9.]+, Culture=[A-Za-z-]+, PublicKeyToken=(?:[0-9a-f]+|null)', ''
    "$($Meta.Name):$type aliases=[$(@($Meta.Aliases | Sort-Object) -join ',')] sets=[$($sets -join ' ')] checks=[$(@($checks | Sort-Object) -join ' ')]$(if ($Defaults.ContainsKey($Meta.Name)) { " default=<$($Defaults[$Meta.Name])>" })"
}

# Each parameter's default value AS WRITTEN (the AST text, whitespace folded): a wrapper that forwards @PSBoundParameters passes only what
# the caller typed, so a defaulted parameter takes the platform command's default, and a change of default must show in the surface (PA t/1948#11).
function Get-ParameterDefault {
    param($Ast)
    $map = @{}
    $fn = $Ast
    $params = if ($fn -is [System.Management.Automation.Language.FunctionDefinitionAst]) {
        if ($fn.Parameters) { @($fn.Parameters) } elseif ($fn.Body.ParamBlock) { @($fn.Body.ParamBlock.Parameters) } else { @() }
    } elseif ($fn.ParamBlock) { @($fn.ParamBlock.Parameters) } else { @() }
    foreach ($pa in $params) {
        if ($pa.DefaultValue) { $map[$pa.Name.VariablePath.UserPath] = (($pa.DefaultValue.Extent.Text -replace '\s+', ' ').Trim()) }
    }
    $map
}

function Get-HelpHash {
    param([string]$Name)
    $h = Get-Help -Name $Name -Full -ErrorAction SilentlyContinue
    if (-not $h) { return '' }
    $parts = [System.Collections.Generic.List[string]]::new()
    foreach ($prop in 'Synopsis') { if ($h.PSObject.Properties[$prop]) { $parts.Add("S:" + (ConvertTo-LfText ([string]$h.$prop))) } }
    if ($h.PSObject.Properties['description'] -and $h.description) { $parts.Add('D:' + (ConvertTo-LfText (($h.description | ForEach-Object { $_.Text }) -join "`n"))) }
    if ($h.PSObject.Properties['parameters'] -and $h.parameters -and $h.parameters.PSObject.Properties['parameter']) {
        foreach ($p in @($h.parameters.parameter | Sort-Object name)) {
            $d = if ($p.PSObject.Properties['description'] -and $p.description) { ($p.description | ForEach-Object { $_.Text }) -join "`n" } else { '' }
            $parts.Add("P:$($p.name):" + (ConvertTo-LfText $d))
        }
    }
    if ($h.PSObject.Properties['examples'] -and $h.examples -and $h.examples.PSObject.Properties['example']) {
        foreach ($e in @($h.examples.example)) {
            $remarks = if ($e.PSObject.Properties['remarks'] -and $e.remarks) { ($e.remarks | ForEach-Object { $_.Text }) -join "`n" } else { '' }
            $parts.Add('E:' + (ConvertTo-LfText "$($e.code)`n$remarks"))
        }
    }
    if ($h.PSObject.Properties['relatedLinks'] -and $h.relatedLinks -and $h.relatedLinks.PSObject.Properties['navigationLink']) {
        foreach ($l in @($h.relatedLinks.navigationLink)) { $parts.Add('L:' + [string]$l.linkText) }
    }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes(($parts -join "`n"))
    ([System.BitConverter]::ToString([System.Security.Cryptography.SHA256]::HashData($bytes)) -replace '-', '').ToLowerInvariant()
}

$null = Import-Module $ManifestPath -Force -WarningAction SilentlyContinue
$module = Get-Module AITriad
$common = @([System.Management.Automation.PSCmdlet]::CommonParameters) + @([System.Management.Automation.PSCmdlet]::OptionalCommonParameters)

$commands = [ordered]@{}
foreach ($name in @($module.ExportedFunctions.Keys | Sort-Object -CaseSensitive)) {
    $cmd = Get-Command -Name $name -Module AITriad -CommandType Function
    $defaults = Get-ParameterDefault $cmd.ScriptBlock.Ast
    $params = foreach ($pn in @($cmd.Parameters.Keys | Where-Object { $_ -notin $common } | Sort-Object -CaseSensitive)) { Get-ParameterLine $cmd.Parameters[$pn] $defaults }
    $syntax = @((Get-Command -Name $name -Module AITriad -Syntax) -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    $binding = $cmd.ScriptBlock.Attributes | Where-Object { $_ -is [System.Management.Automation.CmdletBindingAttribute] } | Select-Object -First 1
    $ast = $cmd.ScriptBlock.Ast
    $body = if ($ast -is [System.Management.Automation.Language.FunctionDefinitionAst]) { $ast.Body } else { $ast }
    $blocks = [System.Collections.Generic.List[string]]::new()
    if ($body.DynamicParamBlock) { $blocks.Add('dynamicparam') }
    if ($body.BeginBlock) { $blocks.Add('begin') }
    if ($body.ProcessBlock) { $blocks.Add('process') }
    if ($body.EndBlock) { $blocks.Add($(if ($body.EndBlock.Unnamed) { 'end(unnamed)' } else { 'end' })) }
    $errTypes = [System.Collections.Generic.SortedSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($c in $body.FindAll({ $args[0] -is [System.Management.Automation.Language.CommandAst] }, $true)) {
        if ($c.GetCommandName() -ne 'New-ActionableError') { continue }
        $els = @($c.CommandElements)
        for ($i = 0; $i -lt $els.Count; $i++) {
            if ($els[$i] -is [System.Management.Automation.Language.CommandParameterAst] -and $els[$i].ParameterName -eq 'ErrorType') {
                $arg = if ($els[$i].Argument) { $els[$i].Argument } elseif ($i + 1 -lt $els.Count) { $els[$i + 1] } else { $null }
                if ($arg -is [System.Management.Automation.Language.StringConstantExpressionAst]) { [void]$errTypes.Add($arg.Value) } else { [void]$errTypes.Add('(dynamic)') }
            }
        }
    }
    $commands[$name] = [ordered]@{
        syntax              = $syntax
        parameters          = @($params)
        output_types        = @($cmd.OutputType | ForEach-Object { $_.Name } | Sort-Object)
        supports_should_process = [bool]($binding -and $binding.SupportsShouldProcess)
        confirm_impact      = $(if ($binding) { [string]$binding.ConfirmImpact } else { '' })
        blocks              = @($blocks)
        error_types         = @($errTypes)
        default_parameter_set   = [string]$cmd.DefaultParameterSet
        help_sha256         = (Get-HelpHash $name)
    }
}
$aliases = [ordered]@{}
# The module sets its aliases with Set-Alias -Scope Global (AITriad.psm1), so they are not in ExportedAliases: read the names the manifest
# promises and look each up in the session.
$manifest = Import-PowerShellDataFile $ManifestPath
foreach ($an in @($manifest.AliasesToExport | Sort-Object -CaseSensitive)) {
    $al = Get-Alias -Name $an -ErrorAction SilentlyContinue
    $aliases[$an] = if ($al) { [string]$al.Definition } else { '(not defined)' }
}

# The classes AITriad.psm1 defines: their identity (name, base, members). A moved command must still emit these types through the wrapper.
$classes = [ordered]@{}
$psmAst = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $RepoRoot 'scripts/AITriad/AITriad.psm1'), [ref]$null, [ref]$null)
foreach ($t in @($psmAst.FindAll({ $args[0] -is [System.Management.Automation.Language.TypeDefinitionAst] }, $false) | Sort-Object Name)) {
    $members = foreach ($m in $t.Members) {
        if ($m -is [System.Management.Automation.Language.PropertyMemberAst]) { "prop $($m.Name):$($m.PropertyType.TypeName.FullName)" }
        elseif ($m -is [System.Management.Automation.Language.FunctionMemberAst]) { "method $($m.Name)($(@($m.Parameters | ForEach-Object { $_.StaticType.Name }) -join ',')):$($m.ReturnType.TypeName.FullName)" }
    }
    $classes[$t.Name] = [ordered]@{ kind = $(if ($t.IsEnum) { 'enum' } else { 'class' }); bases = @($t.BaseTypes | ForEach-Object { $_.TypeName.FullName }); members = @($members | Sort-Object -CaseSensitive) }
}

$snapshot = [ordered]@{
    _doc     = 'Public surface of the AITriad module (t/2075 step 0). Generated by scripts/Measure-ModuleSurface.ps1; refresh with AITRIAD_UPDATE_SNAPSHOTS=1 on tests/ModuleSurface.Tests.ps1 after a deliberate change and review the diff.'
    totals   = [ordered]@{ functions = $commands.Count; aliases = $aliases.Count; names = $commands.Count + $aliases.Count }
    aliases  = $aliases
    classes  = $classes
    commands = $commands
}
if ($NoWrite) { return $snapshot }
$json = ($snapshot | ConvertTo-Json -Depth 8) -replace "`r`n", "`n"
$dir = Split-Path -Parent $OutputPath
if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
[System.IO.File]::WriteAllText($OutputPath, $json + "`n", [System.Text.UTF8Encoding]::new($false))
Write-Host "Wrote $OutputPath ($($snapshot.totals.functions) functions, $($snapshot.totals.aliases) aliases)"
