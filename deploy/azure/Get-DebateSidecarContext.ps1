# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
INCIDENT t/2970: metadata-only context for the lost debate comments files in ONE user-content container (TL t/2970#9).

.DESCRIPTION
Answers, for each user who has a comments file with no current blob (and prints no name or id):
  1. how many live files the user has under users/<them>/, how many of those are debates, and when the newest was written;
  2. for each lost comments file, whether its parent debate-<id>.json in the same folder is live, only deleted, or not listed;
  3. the size in bytes of each lost comments file and of each debate-undefined.json (newest listed copy);
  4. whether each debate-undefined.json belongs to one of those users.
"User 1", "file 1" are positions in this run's output only.

How it reads: REST GET `comp=list&include=versions,deleted&prefix=users/` with the signed-in user's storage token. It lists; it
never downloads a blob and writes nothing. Sizes come from the listing's Content-Length. It needs a named, time-boxed Storage
Blob Data Reader grant on that ONE container (posted on t/2970 BEFORE it is made); run it inside a Grant-TimedBlobRole.ps1 window.

-SelfTest runs on a built-in synthetic listing and reads nothing.

Read by Security before it runs (AGENTS.md, deploy/azure).
#>
[CmdletBinding()]
param(
    [ValidateSet('user-content', 'staging-user-content')] [string] $Container = 'user-content',
    [ValidatePattern('^[a-z0-9]{3,24}$')] [string] $Account = 'staitriadkvwl3nywge4iw',
    [int] $MaxPages = 1000,
    [switch] $SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-ChildText {
    param($Node, [string] $XPath)
    $n = $Node.SelectSingleNode($XPath)
    if ($n) { return [string]$n.InnerText }
    return ''
}

function ConvertTo-Utc {
    param([string] $Text)
    if (-not $Text) { return $null }
    return [datetimeoffset]::Parse($Text, [cultureinfo]::InvariantCulture).UtcDateTime
}

# Adds one page to $State: blob name -> user, whether a current blob exists, its date and size, and the listed older copies.
function Add-ListingPage {
    param([xml] $Xml, [hashtable] $State)
    foreach ($b in $Xml.SelectNodes('//Blobs/Blob')) {
        $name = Get-ChildText $b 'Name'
        if ($name -notmatch '^users/([^/]+)/') { continue }
        $user = $Matches[1]
        if (-not $State.ContainsKey($name)) { $State[$name] = @{ User = $user; Live = $false; Written = $null; Size = $null; Copies = [System.Collections.Generic.List[object]]::new() } }
        $s = $State[$name]
        $deleted = (Get-ChildText $b 'Deleted') -eq 'true'
        $versionId = Get-ChildText $b 'VersionId'
        $isCurrent = (Get-ChildText $b 'IsCurrentVersion') -eq 'true'
        $len = Get-ChildText $b 'Properties/Content-Length'
        $size = if ($len) { [long]$len } else { $null }
        if (-not $deleted -and ($isCurrent -or -not $versionId)) {
            $s.Live = $true
            $s.Written = ConvertTo-Utc (Get-ChildText $b 'Properties/Last-Modified')
            $s.Size = $size
            continue
        }
        $written = ConvertTo-Utc $(if ($versionId) { $versionId } else { Get-ChildText $b 'Properties/Last-Modified' })
        $s.Copies.Add([pscustomobject]@{ Written = $written; Size = $size; DeletedOn = ConvertTo-Utc (Get-ChildText $b 'Properties/DeletedTime') })
    }
}

# Size and date of the live blob, else of the newest listed copy.
function Get-Newest {
    param($Entry)
    if ($Entry.Live) { return [pscustomobject]@{ Written = $Entry.Written; Size = $Entry.Size; DeletedOn = $null } }
    $c = @($Entry.Copies | Sort-Object Written)
    return $(if ($c.Count) { $c[-1] } else { [pscustomobject]@{ Written = $null; Size = $null; DeletedOn = $null } })
}

function Format-Date {
    param($Date)
    if ($null -eq $Date) { return 'not recorded' }
    return '{0:yyyy-MM-dd HH:mm}Z' -f $Date
}

function Get-Report {
    param([hashtable] $State, [string] $Label)
    $lines = @("container $Label")
    $lost = @($State.Keys | Where-Object { $_ -match '/debate-[^/]+-comments\.json$' -and -not $State[$_].Live } | Sort-Object)
    $users = @($lost | ForEach-Object { $State[$_].User } | Sort-Object -Unique)
    $lines += "users with a lost comments file: $($users.Count); lost comments files: $($lost.Count)"
    $u = 0
    foreach ($user in $users) {
        $u++
        $mine = @($State.Keys | Where-Object { $State[$_].User -eq $user })
        $live = @($mine | Where-Object { $State[$_].Live })
        $debates = @($live | Where-Object { $_ -match '/debate-[^/]+\.json$' -and $_ -notmatch '(-comments|-glossary|/debate-undefined)\.json$' })
        $inDebates = @($live | Where-Object { $_ -match '^users/[^/]+/debates/' })
        $newest = @($live | ForEach-Object { $State[$_].Written } | Where-Object { $null -ne $_ } | Sort-Object)
        $lines += "user ${u}: live files = $($live.Count) (in debates/ = $($inDebates.Count)); live debates = $($debates.Count); newest live file written $(Format-Date $(if ($newest.Count) { $newest[-1] } else { $null }))"
        $f = 0
        foreach ($name in @($lost | Where-Object { $State[$_].User -eq $user })) {
            $f++
            $parent = $name -replace '-comments\.json$', '.json'
            $where = 'not listed'
            $gone = $null
            if ($State.ContainsKey($parent)) {
                if ($State[$parent].Live) { $where = 'live' }
                else { $where = 'deleted only'; $gone = (Get-Newest $State[$parent]).DeletedOn }
            }
            $c = Get-Newest $State[$name]
            $extra = if ($where -eq 'deleted only') { ", parent copy soft-deleted on $(Format-Date $gone)" } else { '' }
            $lines += "  file ${f}: size $($c.Size) bytes, written $(Format-Date $c.Written); parent debate: $where$extra"
        }
    }
    $undef = @($State.Keys | Where-Object { $_ -match '/debate-undefined\.json$' } | Sort-Object)
    $n = 0
    foreach ($name in $undef) {
        $n++
        $c = Get-Newest $State[$name]
        $idx = [array]::IndexOf([object[]]$users, $State[$name].User)
        $owner = if ($idx -ge 0) { "user $($idx + 1)" } else { 'a different user' }
        $lines += "debate-undefined ${n}: $(if ($State[$name].Live) { 'live' } else { 'deleted' }), size $($c.Size) bytes, written $(Format-Date $c.Written); belongs to $owner"
    }
    return $lines
}

if ($SelfTest) {
    $xml = [xml]@'
<EnumerationResults><Blobs>
<Blob><Name>users/a/debates/debate-1.json</Name><Properties><Last-Modified>Tue, 01 Dec 2026 10:00:00 GMT</Last-Modified><Content-Length>5000</Content-Length></Properties></Blob>
<Blob><Name>users/a/debates/debate-1-comments.json</Name><VersionId>2026-10-01T10:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><Content-Length>900</Content-Length></Properties></Blob>
<Blob><Name>users/a/debates/debate-2-comments.json</Name><VersionId>2026-10-02T10:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><Content-Length>100</Content-Length></Properties></Blob>
<Blob><Name>users/a/debates/debate-2.json</Name><VersionId>2026-10-02T09:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><Content-Length>4000</Content-Length><DeletedTime>Thu, 10 Dec 2026 10:00:00 GMT</DeletedTime></Properties></Blob>
<Blob><Name>users/a/debates/debate-3-comments.json</Name><VersionId>2026-10-03T10:00:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><Content-Length>300</Content-Length></Properties></Blob>
<Blob><Name>users/b/debates/debate-undefined.json</Name><Properties><Last-Modified>Sat, 20 Jun 2026 17:06:00 GMT</Last-Modified><Content-Length>700</Content-Length></Properties></Blob>
<Blob><Name>users/a/debates/debate-undefined.json</Name><VersionId>2026-10-24T09:40:00.0000000Z</VersionId><Deleted>true</Deleted><Properties><Content-Length>800</Content-Length></Properties></Blob>
</Blobs><NextMarker /></EnumerationResults>
'@
    $state = @{}
    Add-ListingPage -Xml $xml -State $state
    Get-Report -State $state -Label 'SELFTEST'
    Get-Report -State @{} -Label 'SELFTEST-EMPTY'
    return
}

$token = (& az account get-access-token --resource https://storage.azure.com/ --query accessToken -o tsv --only-show-errors)
if (-not $token) { throw 'No storage token from az (is the sign-in current?). Nothing was read.' }
$headers = @{ Authorization = "Bearer $token"; 'x-ms-version' = '2023-11-03' }

$state = @{}
$marker = ''
$complete = $false
for ($page = 1; $page -le $MaxPages; $page++) {
    $uri = "https://$Account.blob.core.windows.net/${Container}?restype=container&comp=list&maxresults=5000&include=versions,deleted&prefix=users%2F"
    if ($marker) { $uri += '&marker=' + [uri]::EscapeDataString($marker) }
    try { $resp = Invoke-WebRequest -Uri $uri -Headers $headers -Method Get -UseBasicParsing }
    catch {
        # The error text could carry the request URI (a marker is a blob name): print the status only.
        $status = if ($_.Exception.PSObject.Properties['Response'] -and $_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 'no response' }
        throw "listing $Container failed on page $page (HTTP $status). Check the grant is live. Nothing was printed from the listing."
    }
    try { $xml = [xml]($resp.Content -replace '^\W+<\?', '<?') }
    catch { throw "page $page of $Container did not parse as XML. Nothing was printed from the listing." }
    Add-ListingPage -Xml $xml -State $state
    $next = $xml.SelectSingleNode('//NextMarker')
    $marker = if ($next) { [string]$next.InnerText } else { '' }
    if (-not $marker) { $complete = $true; break }
}

# A partial listing would answer "parent debate not listed" wrongly: report nothing unless the listing is complete.
if (-not $complete) { throw "STOPPED at $MaxPages pages: the listing is incomplete, so no answer is given" }
Get-Report -State $state -Label $Container
