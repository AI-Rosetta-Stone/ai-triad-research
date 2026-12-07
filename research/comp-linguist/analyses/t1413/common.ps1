$ErrorActionPreference = 'Stop'
$env:GEMINI_API_KEY = [Environment]::GetEnvironmentVariable('GEMINI_API_KEY', 'User')
$env:AI_TRIAD_DATA_ROOT = 'C:/Users/jsnov/repos/ai-triad-data'
$env:AI_TRIAD_SOURCES_ROOT = 'C:/Users/jsnov/repos/ai-triad-sources'
$repo = 'C:/tmp/cl-pilot'
Import-Module "$repo/scripts/AITriad/AITriad.psm1" -Force -WarningAction SilentlyContinue
$script:Out = 'C:/tmp/r5-pilot2'
$script:Store = "$Out/claims-v2"
$script:Ledger = "$Out/ledger/ledger.jsonl"
$script:RunId = '20261207T020000Z-c1a413'
$script:Sources = 'C:/Users/jsnov/repos/ai-triad-sources'
$script:Docs = @((Get-Content -Raw 'C:/Users/jsnov/repos/ai-triad-research/research/comp-linguist/analyses/r5-pilot/sample.json' | ConvertFrom-Json).sample | ForEach-Object { $_.doc })
$script:Model = 'gemini-3.5-flash-lite'
$mod = Get-Module AITriad
function Convert-SchemaForGemini($o) {
    if ($o -is [System.Collections.IDictionary]) {
        $h = @{}
        foreach ($k in $o.Keys) { $h[$k] = Convert-SchemaForGemini $o[$k] }
        if ($h.Contains('type') -and $h['type'] -is [System.Collections.IEnumerable] -and $h['type'] -isnot [string]) {
            $ts = @($h['type']); $nn = @($ts | Where-Object { $_ -ne 'null' })
            $h['type'] = $nn[0]; if ($ts -contains 'null') { $h['nullable'] = $true }
        }
        return $h
    }
    if ($o -is [System.Collections.IEnumerable] -and $o -isnot [string]) { return @($o | ForEach-Object { Convert-SchemaForGemini $_ }) }
    return $o
}
$script:Caller = { param($p, $s, $sc) $sc2 = if ($sc) { Convert-SchemaForGemini $sc } else { $sc }; & (Get-Module AITriad) { param($pp, $ss, $cc, $mm) Invoke-ClaimModelCall -Prompt $pp -System $ss -Model $mm -Schema $cc } $p $s $sc2 'gemini-3.5-flash-lite' }
