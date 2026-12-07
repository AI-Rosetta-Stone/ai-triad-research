. C:/tmp/cl/pilot/common.ps1
$four = @('algorithmic-accountability-act-2022-2026','dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1')
$docs = $four | ForEach-Object { [pscustomobject]@{ doc_id = $_; run_id = '20261207T050000Z-v5c413' } }
$r = Export-ClaimJudgeItems -Documents $docs -StoreRoot "$Out/v5-claims-v2" -OutFile "$Out/v5-judge/items.json" -SourcesDir $Sources
"ITEMS $($r.Items) SKIPPED $($r.Skipped)"
