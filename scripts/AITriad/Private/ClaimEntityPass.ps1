# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1453 E4 (entities), PowerShell side. The alias scan is Shared Lib's lib/entities/cli.ts (the shipped alias policy, t/1411); this pass sends the
# document's canonical.txt once, takes the hits (UTF-16 offsets into canonical.txt), and writes one row per (claim, hit) for every claim whose
# evidence span contains the hit. Recorded deviations (TL, t/1453#8): no embedding step and no model step in v1, so every row is method 'alias',
# candidate false, org_stance null; a mention that matches no entity is not found at all (the CLI only returns registry hits). $0: no ledger.

function Invoke-ClaimEntityPass {
    <#
    .SYNOPSIS
        E4 over one run. Row: { claim_id, mention, start, end, entity_id, entity_type, candidate, org_stance, method, match_mode, resolver_version, config_hash }.
        Refuses a reply whose quote is not exactly canonical.txt at [start, end) (the offset contract), and one with nfc_changed (the offsets would be into
        a different string). A per-line error reply from the bridge stops the pass.
    .PARAMETER Session
        From Start-ClaimNodeCli on lib/entities/cli.ts --entities <registry.json>.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Run, [Parameter(Mandatory)]$Session)
    Set-StrictMode -Version Latest
    $canon = [System.IO.File]::ReadAllText((Join-Path $Run.RunDir 'canonical.txt'))
    if (-not $canon.IsNormalized([System.Text.NormalizationForm]::FormC)) {
        # t/1412 (pilot defect): a canonical.txt that is not NFC cannot share offsets with the bridge (which works on the NFC form). Skip this document, say so, and let the run go on.
        Write-Warning "Invoke-ClaimEntityPass: canonical.txt of $($Run.DocId) is not NFC; the entity pass is SKIPPED for it (no entities file)."
        return [pscustomobject]@{ File = $null; Rows = @(); Halted = ''; Warnings = @{ skipped = 'canonical_not_nfc' }; Hits = 0; SkippedClaims = 0; ConfigSha256 = ''; ResolverVersion = ''; Restarts = $Session.Restarts }
    }
    $reply = @(Invoke-ClaimNodeCli -Session $Session -Requests @(@{ id = [string]$Run.DocId; text = $canon }))[0]
    if ($reply.PSObject.Properties['error']) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the entity pass (E4)' -Problem "The entity bridge refused $($Run.DocId): $($reply.error.code): $($reply.error.message)" -Location 'ClaimEntityPass.ps1: Invoke-ClaimEntityPass' -NextSteps @('Fix the request or the registry and rerun'))
    }
    if ($reply.PSObject.Properties['nfc_changed'] -and $reply.nfc_changed) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the entity pass (E4)' -Problem "canonical.txt of $($Run.DocId) is not NFC; the bridge's offsets are into the NFC form and would not match the stored spans." -Location 'ClaimEntityPass.ps1: Invoke-ClaimEntityPass' -NextSteps @('Normalise the canonical text at ingest (a segment-store fix), not here'))
    }
    if (-not $reply.PSObject.Properties['hits'] -or -not $reply.PSObject.Properties['resolver_version'] -or -not $reply.PSObject.Properties['config_hash']) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Run the entity pass (E4)' -Problem "The bridge reply for $($Run.DocId) has no hits array, resolver_version or config_hash; it is not lib/entities/cli.ts." -Location 'ClaimEntityPass.ps1: Invoke-ClaimEntityPass' -NextSteps @('Start the session with: npx tsx lib/entities/cli.ts --entities <registry.json>'))
    }
    $hits = @($reply.hits)
    foreach ($h in $hits) {
        if ([int]$h.start -lt 0 -or [int]$h.end -gt $canon.Length -or [int]$h.end -lt [int]$h.start -or $canon.Substring([int]$h.start, [int]$h.end - [int]$h.start) -cne [string]$h.quote) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Run the entity pass (E4)' -Problem "Hit '$($h.quote)' [$($h.start), $($h.end)) is not canonical.txt at those offsets (UTF-16 contract broken)." -Location 'ClaimEntityPass.ps1: Invoke-ClaimEntityPass' -NextSteps @('Tell Shared Lib: lib/entities/cli.ts offsets differ from .NET string indices'))
        }
    }
    $rows = [System.Collections.Generic.List[object]]::new(); $skipped = 0
    foreach ($c in @($Run.Claims)) {
        $spans = @($c.evidence | Where-Object { $null -ne $_.start -and $null -ne $_.end })
        if ($spans.Count -eq 0) { $skipped++; continue }
        foreach ($h in $hits) {
            if (@($spans | Where-Object { [long]$_.start -le [int]$h.start -and [int]$h.end -le [long]$_.end }).Count -gt 0) {
                $rows.Add([ordered]@{ claim_id = [string]$c.claim_id; mention = [string]$h.quote; start = [int]$h.start; end = [int]$h.end; entity_id = [string]$h.entity_id
                    entity_type = $(if ($h.PSObject.Properties['entity_type']) { $h.entity_type } else { $null }); candidate = $false; org_stance = $null; method = 'alias'
                    match_mode = [string]$h.match_mode; resolver_version = [string]$reply.resolver_version; config_hash = [string]$reply.config_hash })
            }
        }
    }
    if ($skipped -gt 0) { Write-Warning "Invoke-ClaimEntityPass: $skipped claim(s) have no evidence offsets and got no entity rows." }
    $cfg = Get-ClaimSha256Hex -Text (@('entities', [string]$reply.resolver_version, [string]$reply.config_hash) -join '|')
    $f = Write-ClaimEnrichFile -Run $Run -Pass 'entities' -ConfigSha256 $cfg -Ext 'jsonl' -Text (ConvertTo-ClaimJsonl @($rows)) -Key 'entities'
    [pscustomobject]@{ File = $f.File; Rows = @($rows); Halted = ''; Warnings = @{ skipped_claims = $skipped }; Hits = $hits.Count; SkippedClaims = $skipped; ConfigSha256 = $cfg; ResolverVersion = [string]$reply.resolver_version; Restarts = $Session.Restarts }
}
