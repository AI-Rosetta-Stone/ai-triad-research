# t/1251 M1 scorer (CL). Runs the existing quote guard (Resolve-VerbatimQuote) on each stored key-point quote
# against the baseline text and the candidate text. A quote is the verbatim string, or the spans of an array joined by one space.
param([string]$Candidate = 'docling-out', [string]$Out = 'C:/tmp/cl/m1-docling.jsonl')
$ErrorActionPreference = 'Stop'
$repo = 'C:/Users/jsnov/repos/ai-triad-research'
Import-Module "$repo/scripts/AITriad/AITriad.psm1" -Force -WarningAction SilentlyContinue 3>$null 6>$null
$sample = (Get-Content -Raw "$repo/research/comp-linguist/analyses/t1251-converter-bakeoff/sample.json" | ConvertFrom-Json).sample
$mod = Get-Module AITriad
Remove-Item $Out -ErrorAction SilentlyContinue
foreach ($s in $sample) {
    $doc = $s.doc
    $sumPath = "C:/Users/jsnov/repos/ai-triad-data/summaries/$doc.json"
    $sum = Get-Content -Raw $sumPath | ConvertFrom-Json
    $bText = Get-Content -Raw -Encoding utf8 "C:/tmp/t1251/baseline-out/sample/$doc.md"
    $cText = Get-Content -Raw -Encoding utf8 "C:/tmp/t1251/$Candidate/sample/$doc.md"
    $quotes = @()
    foreach ($camp in 'accelerationist','safetyist','skeptic') {
        $kps = $sum.pov_summaries.$camp.key_points
        foreach ($kp in @($kps)) {
            if ($null -eq $kp -or $null -eq $kp.verbatim) { continue }
            $v = $kp.verbatim
            $isArr = $v -is [System.Collections.IList]
            $q = if ($isArr) { (@($v | Where-Object { $_ -is [string] -and $_.Trim() }) -join ' ') } else { [string]$v }
            if ([string]::IsNullOrWhiteSpace($q)) { continue }
            $quotes += [pscustomobject]@{ camp = $camp; isArray = $isArr; q = $q }
        }
    }
    $res = & $mod {
        param($bText, $cText, $quotes)
        $WarningPreference = 'SilentlyContinue'
        $sb = Get-VerbatimSource -Text $bText
        $sc = Get-VerbatimSource -Text $cText
        foreach ($x in $quotes) {
            $rb = try { (Resolve-VerbatimQuote -Source $sb -Quote $x.q).Decision } catch { 'error' }
            $rc = try { (Resolve-VerbatimQuote -Source $sc -Quote $x.q).Decision } catch { 'error' }
            [pscustomobject]@{ camp = $x.camp; isArray = $x.isArray; base = $rb; cand = $rc }
        }
    } $bText $cText $quotes
    foreach ($r in @($res)) {
        ([pscustomobject]@{ doc = $doc; group = $s.stratum; camp = $r.camp; isArray = $r.isArray; base = $r.base; cand = $r.cand } | ConvertTo-Json -Compress) | Add-Content -Encoding utf8 $Out
    }
    Write-Host "$doc quotes=$(@($res).Count)"
}
