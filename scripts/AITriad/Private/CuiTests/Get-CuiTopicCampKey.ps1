# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-CuiTopicCampKey {
    <#
    .SYNOPSIS
        The camp keys of the topic the site under test serves, in the topic's order (t/3359).
    .DESCRIPTION
        Asks the site itself (GET /api/topic), because it can serve another topic than the one open on this machine. When the site does not
        answer with camps, the camps of the topic open here are used, with a WARN.
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param(
        [Parameter(Mandatory)][string]$BaseUrl,
        [Parameter()][int]$TimeoutSec = 15
    )

    $r = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path '/api/topic' -TimeoutSec $TimeoutSec -ExpectedField 'manifest'
    $Manifest = if ($r.Success -and $r.Body -and $r.Body.PSObject.Properties['manifest']) { $r.Body.manifest }
    if ($Manifest -and $Manifest.PSObject.Properties['camps']) {
        $Keys = @($Manifest.camps | ForEach-Object { if ($_.PSObject.Properties['key'] -and $_.key) { [string]$_.key } })
        if ($Keys.Count) { return $Keys }
    }
    $Keys = @((Get-TopicNodePrefixMap).CampKeys)
    Write-Warning "$BaseUrl/api/topic gave no camps ($(if ($r.Error) { $r.Error } else { 'no camp list in the answer' })); checking the camps of the topic open on this machine: $($Keys -join ', ')."
    $Keys
}
