# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1304: the PowerShell half of `verify.mjs --mutation` (see mutation.mjs / mutation-ps.mjs).
#   -Mode sites    -Path <file.ps1> -StartLine N -EndLine M   -> JSON array of mutant sites { op, start, end, text, replacement, line }
#   -Mode validate -Path <texts.json>                         -> JSON array of parser error counts, one per text (0 = parses)
# Offsets are UTF-16 code-unit offsets into the file's text as .NET reads it from the BYTES (a BOM is kept as one char, CRLF as two), which
# is exactly what Node's Buffer.toString('utf8') gives, so they are string indexes on the JS side. `text` is what the site covers, so the
# JS side can prove the offset is right before it mutates anything.
param(
  [Parameter(Mandatory)][ValidateSet('sites', 'validate')][string]$Mode,
  [Parameter(Mandatory)][string]$Path,
  [int]$StartLine = 0,
  [int]$EndLine = 0
)
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = $utf8   # stdout is read as UTF-8 by Node; the OEM default would turn non-ASCII text into control characters
Add-Type -AssemblyName System.Management.Automation
$L = 'System.Management.Automation.Language'

function Read-Text([string]$p) { $utf8.GetString([IO.File]::ReadAllBytes($p)) }
# The parser rejects a leading U+FEFF; ParseFile strips it, so we do the same and shift the offsets back.
function Split-Bom([string]$s) { if ($s.Length -gt 0 -and $s[0] -eq [char]0xFEFF) { return @(1, $s.Substring(1)) } else { return @(0, $s) } }
function Get-ParseErrors([string]$s) {
  $t = $null; $e = $null
  $ast = [System.Management.Automation.Language.Parser]::ParseInput($s, [ref]$t, [ref]$e)
  return [pscustomobject]@{ Ast = $ast; Errors = @($e) }
}

if ($Mode -eq 'validate') {
  $texts = @((Read-Text $Path) | ConvertFrom-Json)
  $counts = foreach ($t in $texts) { [int](Get-ParseErrors (Split-Bom ([string]$t))[1]).Errors.Count }
  ConvertTo-Json -InputObject @($counts) -Compress
  exit 0
}

$bom, $src = Split-Bom (Read-Text $Path)
$parsed = Get-ParseErrors $src
if ($parsed.Errors.Count -gt 0) { [Console]::Error.WriteLine('PARSE_ERROR: ' + $parsed.Errors[0].Message + ' (line ' + $parsed.Errors[0].Extent.StartLineNumber + ')'); exit 3 }
$ast = $parsed.Ast
$sites = New-Object System.Collections.Generic.List[object]
$LEVEL = @{ warn = 'error'; info = 'error'; error = 'warn' }
$CMP = @{ ilt = 'le'; ile = 'lt'; igt = 'ge'; ige = 'gt'; ieq = 'ne'; ine = 'eq' }

function Test-Inside($n) { $n.Extent.StartLineNumber -ge $StartLine -and $n.Extent.EndLineNumber -le $EndLine }
function Add-Site([string]$op, [int]$s, [int]$e, [string]$rep, [int]$line) {
  $sites.Add([pscustomobject]@{ op = $op; start = $s + $bom; end = $e + $bom; text = $src.Substring($s, $e - $s); replacement = $rep; line = $line })
}
function Add-Node([string]$op, $node, [string]$rep) { Add-Site $op $node.Extent.StartOffset $node.Extent.EndOffset $rep $node.Extent.StartLineNumber }
function Match-Case([string]$orig, [string]$new) { if ($orig -ceq $orig.ToUpperInvariant()) { $new.ToUpperInvariant() } else { $new } }
function Test-Jump($stmt) {
  if ($stmt -is [System.Management.Automation.Language.PipelineAst] -and $stmt.PipelineElements.Count -eq 1 -and $stmt.PipelineElements[0] -is [System.Management.Automation.Language.CommandExpressionAst]) { return $false }
  return ($stmt -is [System.Management.Automation.Language.ReturnStatementAst]) -or ($stmt -is [System.Management.Automation.Language.ThrowStatementAst])
}
function Test-InAttribute($n) { for ($p = $n.Parent; $p; $p = $p.Parent) { if ($p -is [System.Management.Automation.Language.AttributeBaseAst]) { return $true } }; return $false }
function Test-HashKey($n) { $p = $n.Parent; return ($p -is [System.Management.Automation.Language.HashtableAst]) -and ($p.KeyValuePairs | Where-Object { [object]::ReferenceEquals($_.Item1, $n) }) }

$all = $ast.FindAll({ param($n) $true }, $true)
foreach ($n in $all) {
  if (-not (Test-Inside $n)) { continue }
  switch ($n.GetType().Name) {
    'StringConstantExpressionAst' {
      if ($n.StringConstantType -notin 'SingleQuoted', 'DoubleQuoted') { break }
      if ((Test-InAttribute $n) -or (Test-HashKey $n)) { break }
      $raw = $n.Extent.Text; $q = $raw[0]; $val = [string]$n.Value
      if ($LEVEL.ContainsKey($val.ToLowerInvariant()) -and $raw.Length -eq $val.Length + 2) { Add-Node 'S2' $n ($q + $LEVEL[$val.ToLowerInvariant()] + $q) }
      elseif ($val.Length -ge 4 -and $raw.Length -eq $val.Length + 2 -and $raw[1] -notin '`', '$', $q) { Add-Site 'S1' ($n.Extent.StartOffset + 1) ($n.Extent.StartOffset + 2) 'zzz' $n.Extent.StartLineNumber }
    }
    'ExpandableStringExpressionAst' {
      $raw = $n.Extent.Text
      if ($raw.Length -ge 6 -and $raw[0] -eq '"' -and $raw[1] -notin '`', '$', '"' -and -not (Test-InAttribute $n)) { Add-Site 'S1' ($n.Extent.StartOffset + 1) ($n.Extent.StartOffset + 2) 'zzz' $n.Extent.StartLineNumber }
    }
    'IfStatementAst' {
      foreach ($c in $n.Clauses) { Add-Node 'C1' $c.Item1 ('-not (' + $c.Item1.Extent.Text + ')') }
      if (-not $n.ElseClause -and $n.Clauses.Count -eq 1) {
        $body = $n.Clauses[0].Item2.Statements
        if ($body.Count -eq 1 -and (Test-Jump $body[0])) { Add-Node 'C2' $n ';' }
      }
    }
    'TernaryExpressionAst' {
      Add-Node 'B1' $n ('(' + $n.IfTrue.Extent.Text + ')')
      Add-Node 'B1' $n ('(' + $n.IfFalse.Extent.Text + ')')
    }
    'ThrowStatementAst' {
      if ($n.Pipeline -is [System.Management.Automation.Language.VariableExpressionAst] -or ($n.Pipeline -and $n.Pipeline.Extent.Text -match '^\$\w+$')) { Add-Node 'T1' $n ';' }
    }
    'CatchClauseAst' {
      foreach ($st in $n.Body.Statements) {
        if ($st -is [System.Management.Automation.Language.AssignmentStatementAst]) { Add-Node 'T1' $st ';'; Add-Node 'T1' $st 'throw $_' }
        elseif ($st -is [System.Management.Automation.Language.PipelineAst] -and $st.PipelineElements.Count -eq 1 -and $st.PipelineElements[0] -is [System.Management.Automation.Language.CommandAst]) { Add-Node 'T1' $st 'throw $_' }
      }
    }
    'ReturnStatementAst' {
      if ($n.Pipeline -and $n.Pipeline.Extent.Text -notmatch '^\$null$') { Add-Node 'R1' $n.Pipeline '$null' }
    }
    'PipelineAst' {
      $inBlock = $n.Parent -is [System.Management.Automation.Language.StatementBlockAst] -or $n.Parent -is [System.Management.Automation.Language.NamedBlockAst]
      $inCatch = $n.Parent -is [System.Management.Automation.Language.StatementBlockAst] -and $n.Parent.Parent -is [System.Management.Automation.Language.CatchClauseAst]
      if ($inBlock -and -not $inCatch -and $n.PipelineElements.Count -eq 1 -and $n.PipelineElements[0] -is [System.Management.Automation.Language.CommandAst]) { Add-Node 'E1' $n ';' }
    }
    'BinaryExpressionAst' {
      $k = [string]$n.Operator
      $tok = $n.ErrorPosition
      if ($null -eq $tok -or $tok.StartLineNumber -lt 0) { break }
      $text = $src.Substring($tok.StartOffset, $tok.EndOffset - $tok.StartOffset)
      if ($k -eq 'And' -or $k -eq 'Or') { break }   # -and / -or: C1 below
      $rep = $null
      if ($k -eq 'Plus') { $rep = '-' } elseif ($k -eq 'Minus') { $rep = '+' }
      elseif ($k -match '^[IC](lt|le|gt|ge|eq|ne)$') { $m = $Matches[1]; $swap = $CMP['i' + $m]; $rep = Match-Case $text ('-' + $(if ($k[0] -eq 'C') { 'c' } else { '' }) + $swap) }
      if ($rep) { Add-Site 'O1' $tok.StartOffset $tok.EndOffset $rep $n.Extent.StartLineNumber }
    }
    default { }
  }
  if ($n -is [System.Management.Automation.Language.BinaryExpressionAst] -and ([string]$n.Operator -in 'And', 'Or')) {
    $tok = $n.ErrorPosition
    $text = $src.Substring($tok.StartOffset, $tok.EndOffset - $tok.StartOffset)
    $new = if ([string]$n.Operator -eq 'And') { '-or' } else { '-and' }
    Add-Site 'C1' $tok.StartOffset $tok.EndOffset (Match-Case $text $new) $n.Extent.StartLineNumber
  }
}
ConvertTo-Json -InputObject ([object[]]$sites.ToArray()) -Compress -Depth 4
