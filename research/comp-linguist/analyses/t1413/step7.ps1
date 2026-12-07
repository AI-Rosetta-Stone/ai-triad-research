param([double]$CapUsd = 3.68)
. C:/tmp/cl/pilot/common.ps1
$camp = @{ 'copyright-labeling-ethical-ai-reporting-act-clear-act-2026'='skeptic'; 'algorithmic-accountability-act-2022-2026'='skeptic'; 'artificial-intelligence-human-rights-law-thematic-synthesis-2026'='skeptic'; 'why-pentagon-wants-destroy-anthropic-2026'='safetyist'; 'cognitive-trust-stack-cts-framework-verifiable-ai-2026'='safetyist' }
$r = Invoke-ClaimPilotRun -DocIds @($Docs | Where-Object { $_ -ne "algorithmic-accountability-act-2022-2026" }) -StoreRoot $Store -LedgerPath $Ledger -RunId $RunId -CapUsd $CapUsd -CapCalls 20000 -Caller $Caller -Model $Model -EnrichModel $Model `
    -JudgeRate 1.0 -Nodes @([pscustomobject]@{id='x';label='x';description='x'}) -NodeVectors @{x=[double[]]@(1)} -SourcesDir $Sources -ArchiveRoot "$Out/archive" `
    -Passes @('entities','vocabulary') -EntitiesFile 'C:/Users/jsnov/repos/ai-triad-data/taxonomy/Origin/entities.json' -DictionaryDir 'C:/Users/jsnov/repos/ai-triad-data/dictionary' -CampByDoc $camp `
    -LedgerTicket 't/1413' -MaxOutputTokensPerCall 4096
$r | ConvertTo-Json -Depth 7 | Set-Content "$Out/step7-result.json" -Encoding utf8
"SPEND $($r.SpendUsd) CALLS $($r.Calls) HALTED '$($r.Halted)'"
$r.Documents | ForEach-Object { $p = $_.passes; "$($_.doc_id.Substring(0,[Math]::Min(30,$_.doc_id.Length))) " + (($p.Keys | ForEach-Object { "$_=$($p[$_].rows)" }) -join ' ') }
