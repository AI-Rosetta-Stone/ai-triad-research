# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-PersonaHandlerReached {
    <#
    .SYNOPSIS
        t/1630: did a persona-matrix probe get past the auth gates to the route handler?
    .DESCRIPTION
        The AI rows send a request the handler refuses before any provider call, so the matrix proves the gate without
        generating. Reached = 2xx; or a 4xx other than 401 and 403 (e.g. the 400 INVALID_EMBEDDING_INPUT); or a 403 with
        NO X-Auth-Reason header (the handler's own refusal, e.g. free_pool_search_blocked). A 401, or a 403 carrying X-Auth-Reason (no_session, anon_route_blocked), is the gate
        refusing: NOT reached. Status 0 (timeout, transport error) is never reached.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param(
        [int]$StatusCode,
        [AllowEmptyString()][string]$AuthReason = ''
    )
    Set-StrictMode -Version Latest
    if ($StatusCode -eq 0) { return $false }
    if ($StatusCode -ge 200 -and $StatusCode -lt 300) { return $true }
    if ($StatusCode -eq 401) { return $false }
    # A 403 the HANDLER wrote carries no X-Auth-Reason; the gate's 403 (anon_route_blocked, ...) always does (TL p/37#889).
    if ($StatusCode -eq 403) { return [string]::IsNullOrEmpty($AuthReason) }
    return ($StatusCode -ge 400 -and $StatusCode -lt 500)
}
