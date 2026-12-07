# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Export-ClaimJudgeItems {
    <#
    .SYNOPSIS
        Writes the items file for Shared Lib's judge CLI (lib/extraction/claimJudgeCli.ts --items): the judge sample (D-40, B8) of each document,
        sample ids only, one file for the run. Makes no model call.
    .DESCRIPTION
        Items go under "paraphrases" (production items have no mutation and no 'expected'); "mutations" is an empty array so the CLI's file check passes.
        Each item: id = the claim id, claim = the proposition, evidence = [{ id = segment id; text = the cited span of canonical.txt }], window = the claim's window id.
        A claim with an unplaced span (no offsets) cannot be judged against its text: it is listed under "skipped" and stays unjudged.
        Already-judged claims are left out. -Remaining exports EVERY not-yet-judged claim of the given documents (the full-judge fallback when a
        document's audit lower bound is under 0.80); without it only the seeded sample is exported. judge_rate 1.0 samples every claim, so both agree.
    .PARAMETER Documents
        Objects with doc_id and run_id, such as the Documents of Invoke-ClaimPilotRun's result.
    .OUTPUTS
        { File; Items; Skipped; Documents (doc_id -> count) }
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][object[]]$Documents,
        [Parameter(Mandatory)][string]$StoreRoot,
        [Parameter(Mandatory)][string]$OutFile,
        [string]$SourcesDir,
        [switch]$Remaining
    )
    Set-StrictMode -Version Latest
    $mod = $ExecutionContext.SessionState.Module
    $items = [System.Collections.Generic.List[object]]::new(); $skipped = [System.Collections.Generic.List[object]]::new(); $per = [ordered]@{}
    foreach ($d in $Documents) {
        $r = & $mod {
            param($Store, $Doc, $Run, $Src, $Rem)
            $run = Get-ClaimEnrichRun -StoreRoot $Store -DocId $Doc -RunId $Run
            $canon = [System.IO.File]::ReadAllText((Join-Path $run.RunDir 'canonical.txt'))
            $pick = if ($Rem) { $null } else { Get-ClaimJudgeRunSample -Run $run -SourcesDir $Src }
            $out = [System.Collections.Generic.List[object]]::new(); $skip = [System.Collections.Generic.List[object]]::new()
            foreach ($c in @($run.Claims)) {
                if ($null -ne $c.judge) { continue }
                if ($null -ne $pick -and -not $pick.Contains([string]$c.claim_id)) { continue }
                $ev = [System.Collections.Generic.List[object]]::new(); $bad = $false
                foreach ($e in @($c.evidence)) {
                    if ($null -eq $e.start -or $null -eq $e.end -or [long]$e.end -gt $canon.Length -or [long]$e.end -lt [long]$e.start) { $bad = $true; break }
                    $ev.Add([ordered]@{ id = [string]$e.segment_id; text = $canon.Substring([int]$e.start, [int]($e.end - $e.start)) })
                }
                if ($bad -or $ev.Count -eq 0) { $skip.Add([ordered]@{ id = [string]$c.claim_id; reason = 'evidence span has no offsets' }); continue }
                $win = if ($c.provenance -and $c.provenance.window_id) { [string]$c.provenance.window_id } else { 'w0' }
                $out.Add([ordered]@{ id = [string]$c.claim_id; claim = [string]$c.proposition; evidence = @($ev); window = $win })
            }
            [pscustomobject]@{ Items = @($out); Skipped = @($skip) }
        } $StoreRoot ([string]$d.doc_id) ([string]$d.run_id) $SourcesDir ([bool]$Remaining)
        foreach ($i in $r.Items) { $items.Add($i) }; foreach ($s in $r.Skipped) { $skipped.Add($s) }
        $per[[string]$d.doc_id] = @($r.Items).Count
    }
    $dir = Split-Path -Parent ([System.IO.Path]::GetFullPath($OutFile)); if ($dir) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $body = [ordered]@{ mutations = @(); paraphrases = @($items); skipped = @($skipped) } | ConvertTo-Json -Depth 8
    [System.IO.File]::WriteAllText([System.IO.Path]::GetFullPath($OutFile), $body, [System.Text.UTF8Encoding]::new($false))
    if ($skipped.Count -gt 0) { Write-Warning "Export-ClaimJudgeItems: $($skipped.Count) claim(s) skipped (no evidence offsets); they stay unjudged." }
    [pscustomobject]@{ File = $OutFile; Items = $items.Count; Skipped = $skipped.Count; Documents = $per }
}
