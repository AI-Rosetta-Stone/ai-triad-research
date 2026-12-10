# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1696 (t/1692 D): the `external_refs` of an entity, PowerShell side of lib/entities/externalRefs.ts. Same rules, same issue codes in the same order, checked against
# the shared vectors lib/entities/__fixtures__/external-refs-cases.json by tests/EntityExternalRefs.Tests.ps1:
#   - the list is an array of at most 5 { label, url }; an absent list is valid;
#   - label: a non-blank string of at most 120 characters (trimmed); url: a string of at most 2048 characters (trimmed) that parses, is http or https, starts with
#     "http://" or "https://" (so it cannot resolve relative on an https page), and has no user name or password;
#   - a second ref with the same parsed address (scheme and host lowercased, a bare host gets '/') is a duplicate_url on the later one.

$script:ExternalRefsMax = 5
$script:ExternalRefLabelMax = 120
$script:ExternalRefUrlMax = 2048

function Test-EntityExternalRefUrl {
    # One url: $null when acceptable (the normalised address is returned through -Href), else the issue code that refuses it.
    [CmdletBinding()]
    [OutputType([string])]
    param($Url, [ref]$Href)
    if ($Url -isnot [string] -or [string]::IsNullOrWhiteSpace($Url)) { return 'url_missing' }
    $text = $Url.Trim()
    if ($text.Length -gt $script:ExternalRefUrlMax) { return 'url_too_long' }
    $u = $null
    if (-not [uri]::TryCreate($text, [System.UriKind]::Absolute, [ref]$u)) { return 'url_invalid' }
    if ($u.Scheme -cne 'http' -and $u.Scheme -cne 'https') { return 'url_scheme' }
    if ($text -cnotmatch '^(?i:https?)://') { return 'url_invalid' }
    if ($u.UserInfo -ne '') { return 'url_credentials' }
    $Href.Value = $u.AbsoluteUri
    return $null
}

function Get-EntityExternalRefIssue {
    <#
    .SYNOPSIS
        The problems with an entity's external_refs, as { Index; Code } records in the order of the shared vectors (list-level first, then by position); @() when valid.
    .PARAMETER Refs
        The list as written (an array of hashtables or objects). Pass -Absent when the field is not there at all (valid).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param($Refs, [switch]$Absent)
    Set-StrictMode -Version Latest
    $out = [System.Collections.Generic.List[object]]::new()
    $add = { param($i, $c) $out.Add([pscustomobject]@{ Index = $i; Code = $c }) }
    if ($Absent) { return @() }
    if ($Refs -is [string] -or $Refs -is [System.Collections.IDictionary] -or $null -eq $Refs -or $Refs -isnot [System.Collections.IEnumerable]) { & $add -1 'not_array'; return $out.ToArray() }
    $list = @($Refs)
    if ($list.Count -gt $script:ExternalRefsMax) { & $add -1 'too_many' }
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    for ($i = 0; $i -lt $list.Count; $i++) {
        $r = $list[$i]
        if ($null -eq $r -or $r -is [string] -or ($r -isnot [System.Collections.IDictionary] -and $r -isnot [pscustomobject]) -or ($r -is [System.Collections.IEnumerable] -and $r -isnot [System.Collections.IDictionary])) { & $add $i 'not_object'; continue }
        $label = if ($r -is [System.Collections.IDictionary]) { if ($r.Contains('label')) { $r['label'] } else { $null } } elseif ($r.PSObject.Properties['label']) { $r.PSObject.Properties['label'].Value } else { $null }
        $url = if ($r -is [System.Collections.IDictionary]) { if ($r.Contains('url')) { $r['url'] } else { $null } } elseif ($r.PSObject.Properties['url']) { $r.PSObject.Properties['url'].Value } else { $null }
        $trimmed = if ($label -is [string]) { $label.Trim() } else { '' }
        if ($trimmed -eq '') { & $add $i 'label_missing'; continue }
        if ($trimmed.Length -gt $script:ExternalRefLabelMax) { & $add $i 'label_too_long'; continue }
        $href = ''
        $code = Test-EntityExternalRefUrl -Url $url -Href ([ref]$href)
        if ($code) { & $add $i $code; continue }
        if (-not $seen.Add($href)) { & $add $i 'duplicate_url' }
    }
    $out.ToArray()
}
