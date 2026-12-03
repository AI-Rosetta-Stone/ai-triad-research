# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    The model launcher for drive.ps1 (t/1081): one headless Refactorer session for one packet, on the local model, with a JSON log.
.DESCRIPTION
    This is what REFACTOR_MODEL_COMMAND points at (drive.ps1 stays pluggable: it only runs whatever command it is given). drive.ps1 runs it
    in the packet worktree with $env:REFACTOR_PACKET and $env:REFACTOR_WORKTREE set. It:

      1. points PI_CODING_AGENT_DIR at Interweave's pi-agent dir (where the local model is defined),
      2. reads the packet,
      3. builds the prompt,
      4. takes the `## Local-model mode` section of refactorer/AGENTS.md AT RUN TIME (never a copy) into a temp file in a private
         directory, and
      5. runs `pi -p --no-session --mode json --model <model> --tools read,bash,edit,write --append-system-prompt <file> <prompt>`,
         then removes the temp file and exits with pi's exit code.

    `--mode json` is what gives the driver's model log liveness: text mode prints nothing until the end.

    refactorer/AGENTS.md is an overlay-only file (never committed to main), so a packet worktree made from origin/main does not have it.
    It is looked for, in order: -AgentsFile, $env:REFACTOR_AGENTS_FILE, the worktree, then the MAIN checkout (the parent of
    `git rev-parse --git-common-dir`), READ ONLY. Missing file or missing section is an ActionableError naming every place looked; there
    is no fallback text. No key is ever read or printed.
.PARAMETER PiCommand
    The pi executable. Default C:\Users\jsnov\.pi\agent\bin\pi.cmd when it exists, else `pi` on PATH (with a WARN).
.PARAMETER AgentDir
    Value of PI_CODING_AGENT_DIR. Default C:\Users\jsnov\.interweave-daemon\app-data\pi\pi-agent.
.PARAMETER Model
    The pi model. Default local-ollama-jpsrtx/qwen3-coder-next:q4_K_M.
.PARAMETER AgentsFile
    Explicit path of the AGENTS.md that holds the Local-model mode section. Default: $env:REFACTOR_AGENTS_FILE, then the search above.
.EXAMPLE
    $env:REFACTOR_MODEL_COMMAND = './operations/devops/refactorer/launch-refactorer.ps1'
#>
[CmdletBinding()]
param(
    [string]$PiCommand = 'C:\Users\jsnov\.pi\agent\bin\pi.cmd',
    [string]$AgentDir = 'C:\Users\jsnov\.interweave-daemon\app-data\pi\pi-agent',
    [string]$Model = 'local-ollama-jpsrtx/qwen3-coder-next:q4_K_M',
    [string]$AgentsFile = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot '..' '..' '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1')

function Get-LauncherEnv {
    param([string]$Name)
    $v = [Environment]::GetEnvironmentVariable($Name)
    if (-not $v) {
        New-ActionableError -Goal 'Launch the Refactorer session' -Problem "`$env:$Name is not set (drive.ps1 sets it for the model command)" -Location 'launch-refactorer.ps1' -NextSteps @('Run this script through drive.ps1 (REFACTOR_MODEL_COMMAND), not by hand', "Or set `$env:REFACTOR_PACKET and `$env:REFACTOR_WORKTREE yourself") -Throw
    }
    $v
}

function Get-AgentsFileCandidate {
    # Where the Local-model mode section may live, in order. The main checkout comes from the worktree's shared .git dir.
    param([string]$Worktree, [string]$Explicit)
    $found = [System.Collections.Generic.List[string]]::new()
    if ($Explicit) { $found.Add($Explicit) }
    elseif ($env:REFACTOR_AGENTS_FILE) { $found.Add($env:REFACTOR_AGENTS_FILE) }
    $found.Add((Join-Path $Worktree 'refactorer' 'AGENTS.md'))
    $common = & git -C $Worktree rev-parse --git-common-dir 2>$null
    if ($LASTEXITCODE -eq 0 -and $common) {
        $commonDir = [System.IO.Path]::GetFullPath($(if ([System.IO.Path]::IsPathRooted([string]$common)) { [string]$common } else { Join-Path $Worktree ([string]$common) }))
        $found.Add((Join-Path (Split-Path -Parent $commonDir) 'refactorer' 'AGENTS.md'))
    }
    @($found)
}

function Get-LocalModeSection {
    # The `## Local-model mode` heading through the line before the next `## ` heading. Returns text, or $null when there is no such heading.
    param([string]$Text)
    $lines = $Text -split "`r?`n"
    $start = -1
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^##\s+Local-model mode\s*$') { $start = $i; break } }
    if ($start -lt 0) { return $null }
    $end = $lines.Count
    for ($i = $start + 1; $i -lt $lines.Count; $i++) { if ($lines[$i] -match '^##\s') { $end = $i; break } }
    (($lines[$start..($end - 1)]) -join "`n").TrimEnd() + "`n"
}

$packetPath = Get-LauncherEnv 'REFACTOR_PACKET'
$worktree = Get-LauncherEnv 'REFACTOR_WORKTREE'
if (-not (Test-Path -LiteralPath $packetPath)) {
    New-ActionableError -Goal 'Launch the Refactorer session' -Problem 'the packet file does not exist' -Location $packetPath -NextSteps @('Run this script through drive.ps1') -Throw
}
$packet = Get-Content -Raw -LiteralPath $packetPath

# The system-prompt text: read at run time from the first AGENTS.md that exists AND has the section.
$looked = @(Get-AgentsFileCandidate -Worktree $worktree -Explicit $AgentsFile)
$section = $null
$source = $null
foreach ($c in $looked) {
    if (-not (Test-Path -LiteralPath $c)) { continue }
    $section = Get-LocalModeSection -Text (Get-Content -Raw -LiteralPath $c)
    if ($section) { $source = $c; break }
}
if (-not $section) {
    New-ActionableError -Goal 'Load the Local-model mode instructions' -Problem "no '## Local-model mode' section was found in any of: $($looked -join '; ')" -Location 'refactorer/AGENTS.md (an overlay-only file, absent from a worktree made from origin/main)' -NextSteps @('Pass -AgentsFile or set $env:REFACTOR_AGENTS_FILE to the file that holds the section', 'Check that the main checkout has refactorer/AGENTS.md with a "## Local-model mode" heading') -Throw
}

# pi: the TL's install path, else PATH (WARN).
$pi = $PiCommand
if (-not (Test-Path -LiteralPath $pi)) {
    $onPath = Get-Command pi -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $onPath) {
        New-ActionableError -Goal 'Launch the Refactorer session' -Problem "pi was not found at $PiCommand or on PATH" -Location 'launch-refactorer.ps1 -PiCommand' -NextSteps @('Pass -PiCommand with the path of pi(.cmd)') -Throw
    }
    Write-Warning "launch-refactorer.ps1: $PiCommand does not exist; using $($onPath.Source) from PATH."
    $pi = $onPath.Source
}

$prompt = @"
You are Refactorer, started by the driver in Local-model mode. Follow ONLY the Local-model mode section in your system prompt.
Working directory (the worktree): $worktree
Packet file: $packetPath
Packet:
$packet
Reduce the named function's cyclomatic complexity to targetCc or below, behaviour identical. After each edit run:
node operations/devops/refactorer/verify.mjs "$packetPath" --repo "$worktree"
Stop at PASS. Do not run git. Finish with exactly one line: PASS <id> or FAIL <id>: <reason>.
"@

# A private directory (mkdtemp-style: unique, owner-only on POSIX): no predictable temp path.
$tmpDir = Join-Path ([IO.Path]::GetTempPath()) "refactor-launch-$([guid]::NewGuid().ToString('N'))"
$null = New-Item -ItemType Directory -Path $tmpDir
if (-not $IsWindows) { & chmod 700 $tmpDir }
$promptFile = Join-Path $tmpDir 'local-model-mode.md'
$savedDir = $env:PI_CODING_AGENT_DIR
$code = 2
try {
    Set-Content -LiteralPath $promptFile -Value $section -Encoding utf8 -NoNewline
    $env:PI_CODING_AGENT_DIR = $AgentDir
    Write-Verbose "launch-refactorer.ps1: Local-model mode section from $source"
    & $pi -p --no-session --mode json --model $Model --tools 'read,bash,edit,write' --append-system-prompt $promptFile $prompt
    $code = $LASTEXITCODE
}
finally {
    $env:PI_CODING_AGENT_DIR = $savedDir
    Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
