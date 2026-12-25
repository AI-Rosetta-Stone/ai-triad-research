# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-CuiAITopicSkipReason {
    <#
    .SYNOPSIS
        Why a site check that sends writes must not run on this site, or '' when it may (t/3359).
    .DESCRIPTION
        Those checks write to the AI topic's data, so they run only on a site that says it serves the AI topic (GET /api/topic). A site
        that serves another topic, or that doesn't say, is skipped before anything is sent.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][string]$BaseUrl,
        [Parameter()][int]$TimeoutSec = 15
    )

    $r = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path '/api/topic' -TimeoutSec $TimeoutSec -ExpectedField 'id'
    $Id = if ($r.Success -and $r.Body -and $r.Body.PSObject.Properties['id']) { [string]$r.Body.id } else { '' }
    if ($Id -ceq 'ai-policy') { return '' }
    if ($Id) { return "Skipped: this check writes to the AI topic, and the site serves '$Id'. Nothing was sent." }
    "Skipped: this check writes to the AI topic, and the site did not say which topic it serves ($(if ($r.Error) { $r.Error } else { 'no topic id in the answer' })). Nothing was sent."
}
