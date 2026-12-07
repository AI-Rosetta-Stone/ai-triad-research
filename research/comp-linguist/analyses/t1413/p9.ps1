param([Parameter(Mandatory)][string]$Run, [double]$CapUsd = 0.20)
. C:/tmp/cl/pilot/common.ps1
$d3 = @('algorithmic-accountability-act-2022-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1','why-pentagon-wants-destroy-anthropic-2026')
$store = "$Out/p9-claims-v2"; $led = "$Out/p9-ledger/$Run.jsonl"
New-Item -ItemType Directory -Force -Path (Split-Path $led) | Out-Null
$r = Invoke-ClaimPilotRun -DocIds $d3 -StoreRoot $store -LedgerPath $led -RunId $Run -CapUsd $CapUsd -CapCalls 2000 -Caller $Caller -Model $Model `
    -JudgeRate 1.0 -Nodes @([pscustomobject]@{id='x';label='x';description='x'}) -NodeVectors @{x=[double[]]@(1)} -SourcesDir $Sources -ArchiveRoot "$Out/p9-archive" -Passes @() -LedgerTicket 't/1413' -MaxOutputTokensPerCall 4096
"RUN $Run SPEND $($r.SpendUsd) CALLS $($r.Calls) HALTED '$($r.Halted)'"
$r.Documents | ForEach-Object { "$($_.doc_id) $($_.run_id) $($_.extraction) checks=$($_.checks_passed)" }
