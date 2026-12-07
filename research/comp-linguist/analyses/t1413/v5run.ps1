. C:/tmp/cl/pilot/common.ps1
$four = @('algorithmic-accountability-act-2022-2026','dreyfus-revisited-third-wave-artificial-intelligence-2026','ai-regulation-competition-arbitrage-regulatory-capture-2026','epistemic-boundaries-macroeconomic-realities-technical-2026-1')
$store = "$Out/v5-claims-v2"; $led = "$Out/v5-ledger/ledger.jsonl"; $run = '20261207T050000Z-v5c413'
New-Item -ItemType Directory -Force -Path (Split-Path $led) | Out-Null
$res = & (Get-Module AITriad) {
    param($four, $store, $led, $run, $caller, $model, $src, $arch)
    $ledger = New-ClaimLedger -Path $led -RunId $run -CapUsd 0.25 -CapCalls 2000
    foreach ($d in $four) {
        $x = Invoke-ClaimDocumentRun -DocId $d -StoreRoot $store -Ledger $ledger -Caller $caller -Model $model -JudgeRate 1.0 -SourcesDir $src -RunId $run -ArchiveRoot $arch -LedgerTicket 't/1413' -PromptFile 'C:/tmp/cl/pilot/v5-cited-referents.prompt' -MaxOutputTokensPerCall 4096
        "$d halted='$($x.Halted)' claims=$(@($x.Claims).Count)"
    }
    "SPEND $([Math]::Round([double]$ledger.Spent,6)) CALLS $($ledger.Calls)"
} $four $store $led $run $Caller $Model $Sources "$Out/v5-archive"
$res
