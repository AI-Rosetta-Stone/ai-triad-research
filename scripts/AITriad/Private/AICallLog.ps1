# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# AI Call Log — core (t/3241; epic t/3235, TL design t/3235#1). A per-call audit log behind the
# default-off AI_CALL_LOG_ENABLED flag. Storage: append-only JSONL under the resolved data root
# (mirrors the flight-recorder file pattern; Get-/Show-AICallLog run in a SEPARATE process from the
# debate that writes, so an on-disk file — not an in-memory session — is what survives). These are
# dot-sourced Private helpers: the capture hook (t/3242) calls Write-AICallLogEntry; Get-/Show-
# AICallLog (t/3243/3244) read the same file; Clear-AICallLog (Public) rotates it.
#
# Record schema (10 fields, in order): ID, Datetime, Scenario, PromptID, PromptStart, RetryCount, Status,
# Model, Backend, KeySource. The last three were added by t/4088 (TL t/4088#3). The contract artifact,
# including the closed KeySource vocabulary, is tests/fixtures/ai-call-log/README.md, shared with the
# TS writers (taxonomy-editor/src/server/ai/aiCallLog.ts and taxonomy-editor/src/main/aiCallLog.ts).
#
# t/2095: the WRITER (key-source vocabulary, enabled flag, next id, entry, entry-from-context) lives in AIEnrich.psm1, once. This file keeps the AI pack's
# log PATH (the data root) and thin functions of the same names that pass it, so every AITriad caller and test is unchanged.

function Test-AICallLogKeySource {
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Value)
    Test-AIEnrichCallLogKeySource -Value $Value
}

function Test-AICallLogEnabled {
    [CmdletBinding()]
    [OutputType([bool])]
    param()
    Test-AIEnrichCallLogEnabled
}

function Get-AICallLogPath {
    <#
    .SYNOPSIS
        Absolute path to ai-call-log.jsonl under the resolved data root.
    .DESCRIPTION
        Storage-path resolution per t/3235#1: env AI_TRIAD_DATA_ROOT > .aitriad.json > platform
        default (via the shared Get-DataRoot resolver). Not guaranteed to exist — the writer
        creates the parent dir on first append.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param()
    return (Join-Path (Get-DataRoot) 'ai-call-log.jsonl')
}

function Get-AICallLogNextId {
    [CmdletBinding()]
    [OutputType([int])]
    param([Parameter(Mandatory)][string]$Path)
    Get-AIEnrichCallLogNextId -Path $Path
}

function Write-AICallLogEntry {
    <#
    .SYNOPSIS
        Appends one record to the AI pack's call log (AIEnrich's writer, with the AI pack's file; -Path overrides it for fixtures and tests).
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [AllowEmptyString()][string]$Scenario = '', [AllowEmptyString()][string]$PromptID = '', [AllowEmptyString()][string]$PromptStart = '',
        [int]$RetryCount = 0, [AllowEmptyString()][string]$Status = '', [AllowEmptyString()][string]$Model = '', [AllowEmptyString()][string]$Backend = '',
        [AllowEmptyString()][string]$KeySource = '', [Nullable[int]]$InputTokens, [Nullable[int]]$OutputTokens, [Nullable[int]]$CachedInputTokens,
        [Nullable[int]]$CacheCreationInputTokens, [string]$Path
    )
    $a = @{} + $PSBoundParameters
    if (-not ($a.ContainsKey('Path') -and $a['Path'])) { $a['Path'] = Get-AICallLogPath }
    Write-AIEnrichCallLogEntry @a
}

function Write-AICallLogFromContext {
    <#
    .SYNOPSIS
        Writes one record from an Invoke-AIApi call-logger invocation to the AI pack's call log (AIEnrich's mapping, with the AI pack's file).
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [int]$RetryCount = 0, [AllowEmptyString()][string]$Status = '', [AllowNull()]$Context,
        [AllowEmptyString()][string]$Scenario = '', [AllowEmptyString()][string]$PromptID = '', [AllowNull()][object]$PromptStart = $null
    )
    $a = @{} + $PSBoundParameters
    $a['Path'] = Get-AICallLogPath
    Write-AIEnrichCallLogFromContext @a
}
function Get-AIPackCallLogger {
    <#
    .SYNOPSIS
        The AI pack's call logger: the block AITriad registers with Set-AIDefaultCallLogger, at import and in every parallel worker that imports AITriad (t/2217).
    .DESCRIPTION
        One definition instead of a copy per site. The block is made in AITriad's scope, so it finds Write-AICallLogFromContext (the AI pack's log file)
        whichever module calls it. A worker gets it as (& (Get-Module AITriad) { Get-AIPackCallLogger }) and registers it in its own scope, after its
        Import-Module AIEnrich -Force, exactly as before.
    #>
    [CmdletBinding()]
    [OutputType([scriptblock])]
    param()
    { param($RetryCount, $Status, $Context) Write-AICallLogFromContext -RetryCount $RetryCount -Status $Status -Context $Context }
}
