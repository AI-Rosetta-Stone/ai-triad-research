param([Parameter(Mandatory)][string]$M, [double]$CapUsd = 0.5, [string]$OutFile)
. C:/tmp/cl/pilot/common.ps1
$gold = Get-Content -Raw 'C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/t1409-stance-gold/gold.json' | ConvertFrom-Json
$nodes = @{}
foreach ($f in 'accelerationist','safetyist','skeptic') { foreach ($n in (Get-Content -Raw "C:/Users/jsnov/repos/ai-triad-data/taxonomy/Origin/$f.json" | ConvertFrom-Json).nodes) { $nodes[$n.id] = $n } }
$system = [System.IO.File]::ReadAllText('C:/tmp/cl-pilot/scripts/AITriad/Prompts/claim-stance-v2a.prompt').TrimEnd()
$schema = @{ type = 'object'; properties = @{ stance = @{ type = 'string'; enum = @('supports','disputes','qualifies','mentions','none') }; reason = @{ type = 'string' } }; required = @('stance','reason') }
$mname = $M
$caller = { param($p, $s, $sc) & (Get-Module AITriad) { param($pp, $ss, $cc, $mm) Invoke-ClaimModelCall -Prompt $pp -System $ss -Model $mm -Schema $cc } $p $s $sc $mname }.GetNewClosure()
$b = & (Get-Module AITriad) { param($c, $cap, $m) New-ClaimBudgetedInvoke -Caller $c -MaxCalls 150 -CapUsd $cap -Model $m } $caller $CapUsd $M
$out = @()
foreach ($it in $gold.items) {
    $n = $nodes[$it.node_id]
    $user = "Position: $($n.label)`n$($n.description)`n`nClaim: $($it.claim)"
    try { $r = & $b.Invoke $user $system $schema; $o = $r.Text | ConvertFrom-Json; $out += [pscustomobject]@{ item = $it.item; pair_id = $it.pair_id; gold = $it.gold_label; pred = $o.stance } }
    catch { Write-Warning "$($it.pair_id): $($_.Exception.Message)"; $out += [pscustomobject]@{ item = $it.item; pair_id = $it.pair_id; gold = $it.gold_label; pred = $null }; if ($b.Tally.Aborted) { break } }
}
$res = [ordered]@{ model = $M; usd = [Math]::Round($b.Tally.Usd, 5); calls = $b.Tally.Calls; in_tokens = $b.Tally.InputTokens; out_tokens = $b.Tally.OutputTokens; rows = $out }
$res | ConvertTo-Json -Depth 5 | Set-Content $OutFile -Encoding utf8
"MODEL $M USD $($res.usd) CALLS $($res.calls) ROWS $($out.Count)"
