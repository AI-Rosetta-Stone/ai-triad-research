param([double]$CapUsd = 0.90)
. C:/tmp/cl/pilot/common.ps1
New-Item -ItemType Directory -Force -Path (Split-Path $Ledger) | Out-Null
$r = Invoke-ClaimPilotRun -DocIds $Docs -StoreRoot $Store -LedgerPath $Ledger -RunId $RunId -CapUsd $CapUsd -CapCalls 4000 -Caller $Caller -Model $Model `
    -JudgeRate 1.0 -Nodes @([pscustomobject]@{id='x';label='x';description='x'}) -NodeVectors @{x=[double[]]@(1)} -SourcesDir $Sources -ArchiveRoot "$Out/archive" -Passes @() -LedgerTicket 't/1413' -MaxOutputTokensPerCall 4096
$r | ConvertTo-Json -Depth 6 | Set-Content "$Out/step1-result.json" -Encoding utf8
"SPEND $($r.SpendUsd) CALLS $($r.Calls) HALTED '$($r.Halted)'"
$r.Documents | ForEach-Object { "$($_.doc_id) $($_.run_id) $($_.extraction) checks=$($_.checks_passed)" }
