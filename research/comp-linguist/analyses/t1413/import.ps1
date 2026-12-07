param([string]$Dir = 'C:/tmp/r5-pilot2/judge/out', [double]$CapUsd = 5.0)
. C:/tmp/cl/pilot/common.ps1
$docs = $Docs | ForEach-Object { [pscustomobject]@{ doc_id = $_; run_id = $RunId } }
$h = (git -C C:/tmp/cl-pilot show HEAD:lib/extraction/claimJudge.ts | pwsh -NoProfile -Command '$input | Out-Null') 
$r = Import-ClaimJudgeVerdicts -Documents $docs -StoreRoot $Store -VerdictsFile "$Dir/verdicts.json" -DetailFile "$Dir/verdicts-detail.json" -JudgeModel 'gemini-3.1-pro-preview' -JudgePromptSha256 '3c02e9ff03fe' -CostFile "$Dir/cost.json" -LedgerPath $Ledger -RunId $RunId -CapUsd $CapUsd -CapCalls 4000 -SourcesDir $Sources
$r | ConvertTo-Json -Depth 6
