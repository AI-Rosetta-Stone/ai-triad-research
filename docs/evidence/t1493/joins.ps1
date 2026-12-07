param([string]$Out)
Import-Module C:/Users/jsnov/repos/ai-triad-research/.worktrees/ps-aph/scripts/AITriad/AITriad.psm1 -Force -WarningAction SilentlyContinue
$m = Get-Module AITriad
$docs = @('dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1','artificial-intelligence-civil-liability-european-perspective-2026','magnifica-humanitas-safeguarding-human-person-time-2026','future-online-expression-innovation-depends-robust-section-2026','end-foundation-model-era-open-weight-models-sovereign-ai-2026','navigating-regulatory-storm-acts-moratorium-its-2026')
$rows = [System.Collections.Generic.List[string]]::new()
$sum = foreach ($d in $docs) {
  $dir = Get-ChildItem C:/Users/jsnov/repos/ai-triad-sources -Directory | Where-Object { $_.Name -like "$($d.Substring(0,[Math]::Min(40,$d.Length)))*" } | Select-Object -First 1
  $text = [IO.File]::ReadAllText("$($dir.FullName)/snapshot.md")
  $ev = & $m { param($t,$n) $script:ClaimSegWrapCapture = $true; try { $st = Convert-SnapshotToSegmentStore -Text $t -Metadata @{ title=$n; source_type='pdf' } -DocId $n; [pscustomobject]@{ canon = $st.canonical_text; ev = @($script:ClaimSegWrapEvents) } } finally { $script:ClaimSegWrapCapture = $false } } $text $dir.Name
  $canon = $ev.canon; $ptr = 0; $found = 0
  foreach ($e in $ev.ev) {
    $b = $e.before.Substring([Math]::Max(0, $e.before.Length - 60)); $a = $e.after.Substring(0, [Math]::Min(60, $e.after.Length))
    $needle = $b + ' ' + $a
    $o = $canon.IndexOf($needle, $ptr, [StringComparison]::Ordinal)
    if ($o -ge 0) { $found++; $off = $o + $b.Length; $ptr = $off } else { $off = -1 }
    $rows.Add(("{0}`t{1}`t{2}`t{3}" -f $dir.Name, $off, ($b -replace "`t",' '), ($a -replace "`t",' ')))
  }
  [pscustomobject]@{ doc = $dir.Name; joins = @($ev.ev).Count; located = $found }
}
$sum | ForEach-Object { "$($_.doc.Substring(0,40)) joins=$($_.joins) located=$($_.located)" }
[IO.File]::WriteAllText($Out, ("doc`toffset_in_canonical_text`ttext_before (last 60)`ttext_after (first 60)`n" + ($rows -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
