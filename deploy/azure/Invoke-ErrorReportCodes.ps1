<#
.SYNOPSIS
One-off (t/2368): count the DISTINCT client error names and triggers in the stored error reports of one 10-minute window of prod,
and which property NAMES the reports carry, without reading anything else. Prints only counts.

.DESCRIPTION
Why: one prod browser sent 265 `POST /api/admin/errors` in 3 s at 17:54:46Z on 2026-12-16; 117 were accepted and stored. The
console log carries no error names, only counts, so Rosetta Stone (t/2368) needs the stored reports' name/code/trigger/component.

Access (PI D-34; TL p/45#1313 option 2): the script grants the CURRENT az sign-in `Storage Blob Data Reader` on the prod
`user-content` container ONLY (never the account), polls until the grant is live, reads, and ALWAYS removes the assignment in a
`finally`, then reads the sign-in's role count back. Hard cap 20 minutes. It needs an Owner login (the DevOps sign-in).

What it reads: ONLY blobs named `admin/errors/error-2026-12-16T17-5*` (the blob name carries the report's timestamp, so the
window is the 17:50 to 17:59 minutes). It downloads each into memory (no file on disk), parses it, and keeps FOUR fields:
error.name, error.code, and trigger and component (from error or context). Each value is kept only if it is a short token
(starts with a letter, then letters, digits, `_ . : -`, 40 characters at most, matched case-sensitively and to the end of the
string) and is not 16 or more hex digits and dashes only (an id shape); anything else is counted as '<not-a-token>', so a
message, a path, a name or an identifier can never be printed. It prints: the number of blobs read, then one line per distinct combination with its count. It never prints
a blob name, id, user id, message, stack, context value, page data or IP, and writes nothing to Azure or to disk.

Run it from a normal terminal: no Start-Transcript, no -Debug.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$Account = 'staitriadkvwl3nywge4iw'
$Container = 'user-content'
$ResourceGroup = 'ai-triad'
$NamePrefix = 'admin/errors/error-2026-12-16T17-5'
$CapMinutes = 20
$clock = [System.Diagnostics.Stopwatch]::StartNew()

function Get-RoleCount([string]$ObjectId) {
    # No JMESPath parentheses in the query: az.cmd under cmd.exe mangles them ('-o was unexpected', first run 12-16 18:14Z).
    $ids = @(az role assignment list --assignee $ObjectId --all --query '[].name' -o tsv --only-show-errors | Where-Object { $_ })
    return $ids.Count
}

$sub = az account show --query id -o tsv --only-show-errors
$me = az ad signed-in-user show --query id -o tsv --only-show-errors
if ([string]::IsNullOrWhiteSpace($sub) -or [string]::IsNullOrWhiteSpace($me)) { Write-Host 'REFUSED: could not resolve the signed-in user or subscription'; exit 2 }
$scope = "/subscriptions/$sub/resourceGroups/$ResourceGroup/providers/Microsoft.Storage/storageAccounts/$Account/blobServices/default/containers/$Container"

Write-Host "BEFORE: role assignments for this sign-in = $(Get-RoleCount $me)"
$granted = $false
$counts = @{}
$keyCounts = @{}
$read = 0
try {
    # Set BEFORE the create: if the create reports an error after the assignment exists, the finally must still remove it
    # (the delete is harmless when nothing exists).
    $granted = $true
    az role assignment create --assignee-object-id $me --assignee-principal-type User --role 'Storage Blob Data Reader' --scope $scope -o none --only-show-errors
    if ($LASTEXITCODE -ne 0) { throw 'grant failed' }
    Write-Host 'GRANTED: Storage Blob Data Reader on the user-content container only'

    $names = $null
    while ($clock.Elapsed.TotalMinutes -lt $CapMinutes -and $null -eq $names) {
        $out = az storage blob list --account-name $Account --container-name $Container --auth-mode login --prefix $NamePrefix --query '[].name' -o json --only-show-errors 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) { $names = @($out | ConvertFrom-Json) } else { Start-Sleep -Seconds 10 }
    }
    if ($null -eq $names) { throw 'the read never became live inside the cap' }
    Write-Host "LISTED: $($names.Count) report blob(s) in the 17:50 to 17:59Z window"
    $token = az account get-access-token --resource 'https://storage.azure.com/' --query accessToken -o tsv --only-show-errors
    if ([string]::IsNullOrWhiteSpace($token)) { throw 'no storage token' }

    function Get-Token($v) {
        if ($null -eq $v) { return '<none>' }
        $s = [string]$v
        # Case-sensitive, starts with a letter, 40 characters at most, \z (not $, which also matches before a trailing newline).
        # A value of 16 or more hex digits and dashes only is an identifier shape (a user id, a session id): never printed.
        if ($s -cmatch '^[0-9A-Fa-f-]{16,}$') { return '<not-a-token>' }
        if ($s -cmatch '^[A-Za-z][A-Za-z0-9_.:-]{0,39}\z') { return $s }
        return '<not-a-token>'
    }
    # ── t/2368 add-on (TL p/45#1317): ONE report, the earliest by blob name (the name carries the timestamp): the first 6 stack
    # frames as file, line, function ONLY, and error.message through a PowerShell port of taxonomy-editor/src/server/reasonScrub.ts
    # scrubReason (same rules, same order), cut to 120 characters. The message is client-supplied text: if Security says it could carry
    # user text, set $ShowMessage to $false in review and only frames print.
    $ShowMessage = $true
    function Invoke-ScrubReason([string]$raw) {
        $t = if ($raw.Length -gt 4096) { $raw.Substring(0, 4096) } else { $raw }
        $t = ($t -split "\r?\n", 2)[0]
        $rules = @(
            @('(?i)\bDefaultEndpointsProtocol=[^\s''"`]*', '<connection-string>'),
            @('(?i)\b(AccountKey|SharedAccessKey|SharedAccessSignature|sig|sas|Password|pwd|Secret|ApiKey|client_secret)=[^;&\s''"`]*', '$1=<redacted>'),
            @('-----BEGIN [A-Z ]+-----[\s\S]*?(-----END [A-Z ]+-----|$)', '<key>'),
            @('(?i)([a-z][a-z0-9+.-]*://)[^\s/@]*@', '$1'),
            @('(?i)(\b[a-z][a-z0-9+.-]*://[^\s?#]*)\?[^\s]*', '$1'),
            @('\b(ghs|ghp|gho|ghu|ghr)_[A-Za-z0-9_]{6,}', '<token>'),
            @('\bgithub_pat_[A-Za-z0-9_]{6,}', '<token>'),
            @('(?i)\bBearer\s+[^\s,;]+', 'Bearer <token>'),
            @('(?i)\bAuthorization:\s*[^\r\n]*', 'Authorization: <redacted>'),
            @('[A-Za-z0-9+/_=-]{40,}', '<token>'),
            @('(?<![A-Za-z0-9])[A-Za-z]:[\\/](?![\\/])[^\s''"`,;)]*', '<path>'),
            @('\\\\[^\s\\]+\\[^\s''"`,;)]*', '<path>'),
            @('(^|[\s''"`(=:])/(home|Users|root|data|state|var|tmp|mnt|opt|etc|srv|app|usr)\b[^\s''"`,;)]*', '$1<path>')
        )
        foreach ($r in $rules) { $t = [regex]::Replace($t, $r[0], $r[1]) }
        $t = (-join ($t.ToCharArray() | Where-Object { [int]$_ -ge 32 -and [int]$_ -ne 127 })).Trim()
        if ($t.Length -gt 120) { $t = $t.Substring(0, 119) + '…' }
        return $t
    }
    function Get-Frames([string]$stack) {
        $out = @()
        foreach ($line in ($stack -split "\r?\n")) {
            if ($out.Count -ge 6) { break }
            # Chrome: "at fn (https://host/a/b.js:12:34)" or "at https://host/a/b.js:12:34"; Firefox/Safari: "fn@https://host/a/b.js:12:34"
            if ($line -match '^\s*at\s+(?:(?<fn>.+?)\s+\()?(?<loc>[^()]+?):(?<ln>\d+):(?<col>\d+)\)?\s*$') { $fn = $Matches['fn']; $loc = $Matches['loc']; $ln = $Matches['ln'] }
            elseif ($line -match '^(?<fn>[^@\s]*)@(?<loc>.+?):(?<ln>\d+):(?<col>\d+)\s*$') { $fn = $Matches['fn']; $loc = $Matches['loc']; $ln = $Matches['ln'] }
            else { continue }
            $file = ($loc -replace '[?#].*$', '') -replace '^.*/', ''
            if ($file -cnotmatch '^[A-Za-z0-9_.-]{1,60}$') { $file = '<file>' }
            if ([string]::IsNullOrEmpty($fn)) { $fn = '<anonymous>' }
            if ($fn -cnotmatch '^[A-Za-z_$<][A-Za-z0-9_.$<>\[\] ]{0,59}$' -or $fn -cmatch '^[0-9A-Fa-f-]{16,}$') { $fn = '<fn>' }
            $out += ('{0}:{1} {2}' -f $file, $ln, $fn)
        }
        return $out
    }
    $earliest = $null

    foreach ($n in $names) {
        if ($clock.Elapsed.TotalMinutes -ge $CapMinutes) { Write-Host 'CAP REACHED: stopping the read'; break }
        # REST read with the signed-in user's token, in memory. (`az storage blob download --file -` does NOT stream to stdout: it writes a
        # file literally named '-' and prints only the blob's properties. The first run of this script used it, so it read no report
        # content and left one report on disk, now deleted; t/2368#10.)
        $segments = ($n -split '/') | ForEach-Object { [uri]::EscapeDataString($_) }
        try {
            $resp = Invoke-WebRequest -Uri ("https://$Account.blob.core.windows.net/$Container/" + ($segments -join '/')) -Headers @{ Authorization = "Bearer $token"; 'x-ms-version' = '2023-11-03' } -Method Get -SkipHttpErrorCheck
        } catch { continue }
        if ([int]$resp.StatusCode -ne 200) { continue }
        try { $doc = $resp.Content | ConvertFrom-Json -Depth 20 } catch { continue }
        $resp = $null
        if ($null -eq $earliest -and $n -eq (@($names | Sort-Object)[0])) { $earliest = $doc }
        $err = if ($doc.PSObject.Properties.Name -contains 'error') { $doc.error } else { $null }
        $ctx = if ($doc.PSObject.Properties.Name -contains 'context') { $doc.context } else { $null }
        function Pick($o, [string]$k) { if ($null -ne $o -and $o -is [psobject] -and $o.PSObject.Properties.Name -contains $k) { return $o.$k } return $null }
        $name = Get-Token (Pick $err 'name')
        $code = Get-Token (Pick $err 'code')
        $trigger = Get-Token $(if ($null -ne (Pick $err 'trigger')) { Pick $err 'trigger' } else { Pick $ctx 'trigger' })
        $component = Get-Token $(if ($null -ne (Pick $err 'component')) { Pick $err 'component' } else { Pick $ctx 'component' })
        $key = "name=$name | code=$code | trigger=$trigger | component=$component"
        $counts[$key] = 1 + $(if ($counts.ContainsKey($key)) { $counts[$key] } else { 0 })
        foreach ($pair in @(@('error', $err), @('context', $ctx))) {
            if ($null -eq $pair[1] -or $pair[1] -isnot [psobject]) { $kk = "$($pair[0]) is not an object"; $keyCounts[$kk] = 1 + $(if ($keyCounts.ContainsKey($kk)) { $keyCounts[$kk] } else { 0 }); continue }
            foreach ($prop in $pair[1].PSObject.Properties.Name) {
                $kk = "$($pair[0]).$(Get-Token $prop)"
                $keyCounts[$kk] = 1 + $(if ($keyCounts.ContainsKey($kk)) { $keyCounts[$kk] } else { 0 })
            }
        }
        $read++
    }
}
finally {
    if ($granted) {
        az role assignment delete --assignee $me --role 'Storage Blob Data Reader' --scope $scope --only-show-errors 2>$null
        $scopes = @(az role assignment list --assignee $me --scope $scope --query '[].scope' -o tsv --only-show-errors | Where-Object { $_ })
        $left = @($scopes | Where-Object { $_ -like "*/containers/$Container" }).Count
        Write-Host "REMOVED: assignments left at the user-content container scope = $left"
    }
    Write-Host "AFTER: role assignments for this sign-in = $(Get-RoleCount $me)"
}

Write-Host "READ: $read report(s) parsed. Distinct combinations (count):"
foreach ($k in ($counts.Keys | Sort-Object { - $counts[$_] })) { Write-Host ("  {0,5}  {1}" -f $counts[$k], $k) }
if ($null -ne $earliest) {
    Write-Host 'EARLIEST REPORT (the first blob by name), first 6 stack frames (file:line function):'
    $stk = if ($earliest.PSObject.Properties.Name -contains 'error' -and $earliest.error -is [psobject] -and $earliest.error.PSObject.Properties.Name -contains 'stack') { [string]$earliest.error.stack } else { '' }
    foreach ($f in (Get-Frames $stk)) { Write-Host "  $f" }
    if ($ShowMessage -and $earliest.error -is [psobject] -and $earliest.error.PSObject.Properties.Name -contains 'message') {
        Write-Host ('  message (scrubReason port, 120 chars): ' + (Invoke-ScrubReason ([string]$earliest.error.message)))
    }
}
Write-Host 'Property NAMES present (keys only, never values), count of reports carrying each:'
foreach ($k in ($keyCounts.Keys | Sort-Object { - $keyCounts[$_] })) { Write-Host ("  {0,5}  {1}" -f $keyCounts[$k], $k) }
