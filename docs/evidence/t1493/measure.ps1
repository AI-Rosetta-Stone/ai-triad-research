param([string]$Module, [string]$Out)
$ErrorActionPreference='Stop'
Import-Module $Module -Force -WarningAction SilentlyContinue
$docs = @('dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1','artificial-intelligence-civil-liability-european-perspective-2026','magnifica-humanitas-safeguarding-human-person-time-2026','future-online-expression-innovation-depends-robust-section-2026','end-foundation-model-era-open-weight-models-sovereign-ai-2026','navigating-regulatory-storm-acts-moratorium-its-2026')
$res = foreach ($d in $docs) {
  $dir = Get-ChildItem C:/Users/jsnov/repos/ai-triad-sources -Directory | Where-Object { $_.Name -like "$($d.Substring(0,[Math]::Min(40,$d.Length)))*" } | Select-Object -First 1
  if (-not $dir) { [pscustomobject]@{doc=$d; found=$false}; continue }
  $text = [IO.File]::ReadAllText("$($dir.FullName)/snapshot.md")
  $st = & (Get-Module AITriad) { param($t,$n) Convert-SnapshotToSegmentStore -Text $t -Metadata @{ title=$n; source_type='pdf' } -DocId $n } $text $dir.Name
  $segs = @($st.segments | Where-Object { $_.eligible -and $_.kind -eq 'sentence' })
  $mid = @($segs | Where-Object { ($_.text -replace '(?<=[.!?:;"\u201D\u2019)\]])\s*(?:\[\^?\d{1,3}\]|\^?\d{1,3}|[\u00B9\u00B2\u00B3\u2070-\u2079]+)$','') -notmatch '[.!?:;]["\u201D\u2019'')\]]?$' })
  [pscustomobject]@{ doc=$dir.Name; found=$true; segments=$segs.Count; mid_end=$mid.Count; joins=(@($st.log | Where-Object { $_ -like 'hard-wrap joins:*' }) -join '') }
}
$res | ConvertTo-Json -Depth 3 | Set-Content $Out -Encoding utf8
$res | ForEach-Object { "$($_.doc.Substring(0,[Math]::Min(45,$_.doc.Length))) segs=$($_.segments) mid=$($_.mid_end) $($_.joins)" }
