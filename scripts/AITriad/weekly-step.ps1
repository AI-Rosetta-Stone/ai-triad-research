# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# One paid step of Invoke-AITWeeklyCuration (t/3905), run in its own session: it imports the module fresh, so the
# taxonomy, summaries and sources come from the work copies named by the environment, and it inherits the spending
# limit (AITRIAD_AI_SPEND_FILE). The last output line is JSON: { ok, docId, refused, error }.

[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Probe', 'Import', 'Summary')][string]$Step,
    [string]$Url,
    [string]$Pov,
    [string]$DocId
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Result = [ordered]@{ ok = $false; docId = $DocId; refused = $false; error = '' }
try {
    Import-Module (Join-Path $PSScriptRoot 'AITriad.psd1') -Force -WarningAction SilentlyContinue
    $Error.Clear()
    switch ($Step) {
        'Probe' {
            # With a limit of 0 the call must be refused before anything is sent. The key is a placeholder.
            $env:GEMINI_API_KEY = 'probe-not-a-key'
            # In the module's own scope: the same Invoke-AIApi, and call logger, that import and summary use.
            $null = & (Get-Module AITriad) { Invoke-AIApi -Prompt 'probe' -Model 'gemini-3.5-flash-lite' -MaxTokens 16 -MaxRetries 1 }
        }
        'Import' {
            $Result.docId = [string](@(Import-AITriadDocument -Url $Url -Pov $Pov -NoSummarize -NoSummaryQueue) | Select-Object -Last 1)
        }
        'Summary' { $null = Invoke-POVSummary -DocId $DocId -Force }
    }
    $Result.ok = $true
}
catch { $Result.error = [string]$_.Exception.Message }
# A refusal a step caught and worked around still counts: its output may be missing parts.
$Result.refused = @($Error | Where-Object {
        $_ -is [System.Management.Automation.ErrorRecord] -and $_.Exception.Data['AISpendRefused'] }).Count -gt 0 -or
    $Result.error -match 'spending limit'
[pscustomobject]$Result | ConvertTo-Json -Compress
