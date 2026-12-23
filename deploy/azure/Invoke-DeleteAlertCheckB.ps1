<#
.SYNOPSIS
t/3009 check B: create ONE fake blob under users/ in staging-community and delete it, as the signed-in user (not an app identity),
so that alert-data-root-boot-warn sees a delete by someone other than the app.

.DESCRIPTION
Grants and removes nothing. Run it only while a `Grant-TimedBlobRole.ps1 -Container staging-community -Role 'Storage Blob Data
Contributor'` window is reported LIVE. One blob with a new random name is written (create-only) and deleted; no other blob is read,
listed, changed or deleted. The token stays in memory. Prints the two HTTP statuses, the blob name and the time.
#>
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$account = 'staitriadkvwl3nywge4iw'
$name = "users/t3009-checkb/$([guid]::NewGuid()).txt"
$uri = "https://$account.blob.core.windows.net/staging-community/$name"

$token = & az account get-access-token --resource 'https://storage.azure.com/' --query accessToken -o tsv --only-show-errors
if ($LASTEXITCODE -ne 0 -or -not $token) { throw 'no storage token: sign in with az login, then run again' }
$headers = @{ Authorization = "Bearer $token"; 'x-ms-version' = '2023-11-03' }

$put = Invoke-WebRequest -Uri $uri -Method Put -Headers ($headers + @{ 'x-ms-blob-type' = 'BlockBlob'; 'If-None-Match' = '*' }) -Body 't3009 check B' -SkipHttpErrorCheck
Write-Host "PUT $([int]$put.StatusCode)"
if ([int]$put.StatusCode -ne 201) { Write-Host 't3009-checkb stopped: nothing was created'; exit 1 }

$del = Invoke-WebRequest -Uri $uri -Method Delete -Headers $headers -SkipHttpErrorCheck
Write-Host "DELETE $([int]$del.StatusCode) $name $((Get-Date).ToString('HH:mm:ss'))"
if ([int]$del.StatusCode -ne 202) { Write-Host 't3009-checkb delete failed: the fake blob remains'; exit 1 }
Write-Host 't3009-checkb done deleted'
