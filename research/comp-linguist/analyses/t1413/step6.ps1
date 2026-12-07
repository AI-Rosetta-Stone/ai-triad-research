param([double]$CapUsd = 3.39, [string[]]$Passes = @('relations','doc_analysis','keypoints'))
. C:/tmp/cl/pilot/common.ps1
$py = @'
import json
R='C:/Users/jsnov/repos/ai-triad-data/taxonomy/Origin/'
e=json.load(open(R+'embeddings.json',encoding='utf-8'))['nodes']
out=[]
for f in ('accelerationist','safetyist','skeptic'):
    for n in json.load(open(R+f+'.json',encoding='utf-8'))['nodes']:
        v=e.get(n['id'],{}).get('vector')
        if v: out.append({'id':n['id'],'label':n['label'],'description':n.get('description',''),'vector':v})
json.dump(out,open('C:/tmp/r5-pilot2/nodes.json','w',encoding='utf-8'))
print(len(out))
'@
$py | Set-Content C:/tmp/cl/pilot/mknodes.py -Encoding utf8
python -I C:/tmp/cl/pilot/mknodes.py
$nodes = Get-Content -Raw C:/tmp/r5-pilot2/nodes.json | ConvertFrom-Json
$vec = @{}; foreach ($n in $nodes) { $vec[[string]$n.id] = [double[]]$n.vector }
$nl = @($nodes | ForEach-Object { [pscustomobject]@{ id = $_.id; label = $_.label; description = $_.description } })
$r = Invoke-ClaimPilotRun -DocIds $Docs -StoreRoot $Store -LedgerPath $Ledger -RunId $RunId -CapUsd $CapUsd -CapCalls 20000 -Caller $Caller -Model $Model -EnrichModel $Model `
    -JudgeRate 1.0 -Nodes $nl -NodeVectors $vec -SourcesDir $Sources -ArchiveRoot "$Out/archive" -Passes $Passes -LedgerTicket 't/1413' -MaxOutputTokensPerCall 4096
$r | ConvertTo-Json -Depth 7 | Set-Content "$Out/step6-result.json" -Encoding utf8
"SPEND $($r.SpendUsd) CALLS $($r.Calls) HALTED '$($r.Halted)'"
