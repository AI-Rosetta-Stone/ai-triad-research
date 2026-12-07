. C:/tmp/cl/pilot/common.ps1
$docs = $Docs | ForEach-Object { [pscustomobject]@{ doc_id = $_; run_id = $RunId } }
$r = Export-ClaimJudgeItems -Documents $docs -StoreRoot $Store -OutFile "$Out/judge/items.json" -SourcesDir $Sources
"ITEMS $($r.Items) SKIPPED $($r.Skipped)"
