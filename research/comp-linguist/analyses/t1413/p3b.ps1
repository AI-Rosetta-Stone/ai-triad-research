param([double]$CapUsd = 0.05)
. C:/tmp/cl/pilot/common.ps1
$pool = (Get-Content -Raw 'C:/tmp/r5-pilot2/p3-pool.json' | ConvertFrom-Json).pairs
$system = [System.IO.File]::ReadAllText('C:/tmp/cl/pilot/stance-v2b.prompt').TrimEnd()
$schema = @{ type = 'object'; properties = @{ stance = @{ type = 'string'; enum = @('supports','disputes','qualifies','mentions','none') }; reason = @{ type = 'string' } }; required = @('stance','reason') }
$mname = $Model
$caller = { param($p, $s, $sc) & (Get-Module AITriad) { param($pp, $ss, $cc, $mm) Invoke-ClaimModelCall -Prompt $pp -System $ss -Model $mm -Schema $cc } $p $s $sc $mname }.GetNewClosure()
$b = & (Get-Module AITriad) { param($c, $cap, $m) New-ClaimBudgetedInvoke -Caller $c -MaxCalls 140 -CapUsd $cap -Model $m } $caller $CapUsd $Model
$out = @()
foreach ($p in $pool) {
    $user = "Position: $($p.node_label)`n$($p.node_description)`n`nClaim: $($p.proposition)"
    try { $r = & $b.Invoke $user $system $schema; $o = $r.Text | ConvertFrom-Json; $out += [pscustomobject]@{ pair_id = $p.pair_id; v2b = $o.stance } }
    catch { Write-Warning "$($p.pair_id): $($_.Exception.Message)"; $out += [pscustomobject]@{ pair_id = $p.pair_id; v2b = $null }; if ($b.Tally.Aborted) { break } }
}
[ordered]@{ usd = [Math]::Round($b.Tally.Usd, 5); calls = $b.Tally.Calls; rows = $out } | ConvertTo-Json -Depth 5 | Set-Content 'C:/tmp/r5-pilot2/p3b-v2b.json' -Encoding utf8
"USD $([Math]::Round($b.Tally.Usd,5)) CALLS $($b.Tally.Calls) ROWS $($out.Count)"
