<#
.SYNOPSIS
Read-only count of blobs under three dot-shaped user prefixes of the prod `user-content` container: `users/_dot/`, `users/./` and `users/.` (t/2564 condition 1, TL p/45#1471).

.DESCRIPTION
Why: #7865 maps a lone '.' principal to the fixed id `_dot`. Before it deploys, production must have no `users/_dot` or `users/.` directory, so nothing already stored there is aliased or hidden (Second Opinion, t/2564#3).

What it prints: THREE COUNTS, nothing else. No blob name, no user id, no content is printed, logged or returned (D-34 storage rules: names under `users/` are never printed). It lists with `prefix=` as a query parameter (so the `.` is not collapsed as a URL dot-segment) and counts the `<Name>` elements; the names are discarded in the same expression.
  users/_dot/   how many blobs
  users/./      how many blobs
  users/.       how many blobs (this prefix also matches `users/..`, `users/.x` and anything else starting with a dot)
Pages are followed with the marker until the listing ends; a page limit stops a runaway loop and says so.

How it reads: ONE REST GET per page with the signed-in user's storage token (`az account get-access-token --resource https://storage.azure.com/`), header `x-ms-version`. NEVER `az storage blob download --file -` (it writes a file named `-`). The token is never printed. It needs a named, time-boxed Storage Blob Data Reader grant on the `user-content` container (D-34): posted on t/2564 BEFORE it is made, scoped to that ONE container, removed the same day with a role-list read-back. This script does not make or remove the grant; run it inside a window held by Grant-TimedBlobRole.ps1.

Read by Security before it runs (AGENTS.md, deploy/azure).
#>
[CmdletBinding()]
param(
    [string] $Account = 'staitriadkvwl3nywge4iw',
    [string] $Container = 'user-content',
    [int] $MaxPages = 200
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-PrefixCount {
    param([string] $Prefix, [string] $Token)
    $headers = @{ Authorization = "Bearer $Token"; 'x-ms-version' = '2023-11-03' }
    $count = 0
    $marker = ''
    for ($page = 1; $page -le $MaxPages; $page++) {
        $uri = "https://$Account.blob.core.windows.net/${Container}?restype=container&comp=list&maxresults=5000&prefix=" + [uri]::EscapeDataString($Prefix)
        if ($marker) { $uri += '&marker=' + [uri]::EscapeDataString($marker) }
        $resp = Invoke-WebRequest -Uri $uri -Headers $headers -Method Get -UseBasicParsing
        $xml = [xml]($resp.Content -replace '^﻿', '')
        # SelectNodes, not property access: with no blobs the <Blobs/> element is empty and `.Blob` on it throws under StrictMode (found on the first run, 2026-12-18; nothing was printed).
        $count += $xml.SelectNodes('//Blobs/Blob').Count
        $marker = [string]$xml.EnumerationResults.NextMarker
        if (-not $marker) { return [pscustomobject]@{ Count = $count; Complete = $true } }
    }
    return [pscustomobject]@{ Count = $count; Complete = $false }
}

$token = (& az account get-access-token --resource https://storage.azure.com/ --query accessToken -o tsv --only-show-errors)
if (-not $token) { throw 'No storage token from az (is the sign-in current?). Nothing was read.' }

foreach ($prefix in 'users/_dot/', 'users/./', 'users/.') {
    $r = Get-PrefixCount -Prefix $prefix -Token $token
    $note = if ($r.Complete) { '' } else { " (STOPPED at $MaxPages pages: count is a lower bound)" }
    Write-Output ("prefix '{0}': {1} blob(s){2}" -f $prefix, $r.Count, $note)
}
