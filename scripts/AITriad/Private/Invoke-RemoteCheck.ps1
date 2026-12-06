# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# --- Private helpers for Invoke-RemoteCheck -------------------------------
# These are internal (dot-sourced with the module, NOT exported). They exist
# only to keep Invoke-RemoteCheck itself under the McCabe complexity ceiling;
# each one is a behavior-preserving extraction of a self-contained block.

function Get-RemoteCheckWebParams {
    # Builds the Invoke-WebRequest splat, including JSON body encoding, the
    # merged header set, and optional cookie session. Pure function of its args.
    [CmdletBinding()]
    param(
        [string]$Url,
        [string]$Method,
        [int]$TimeoutSec,
        [bool]$HasBody,
        [object]$Body,
        [Microsoft.PowerShell.Commands.WebRequestSession]$Session,
        [hashtable]$ExtraHeaders
    )

    $Headers = @{ 'Accept' = 'application/json' }
    if ($ExtraHeaders) {
        foreach ($K in $ExtraHeaders.Keys) { $Headers[$K] = $ExtraHeaders[$K] }
    }

    $WebParams = @{
        Uri             = $Url
        Method          = $Method
        TimeoutSec      = $TimeoutSec
        UseBasicParsing = $true
        ErrorAction     = 'Stop'
        Headers         = $Headers
    }
    if ($HasBody -and $null -ne $Body) {
        if ($Body -is [string]) {
            $WebParams.Body = $Body
        } else {
            $WebParams.Body = ($Body | ConvertTo-Json -Depth 10 -Compress)
        }
        $WebParams.ContentType = 'application/json'
    }
    if ($Session) {
        $WebParams.WebSession = $Session
    }
    $WebParams
}

function Get-RemoteCheckContentType {
    # Extracts the first Content-Type header value, '' when absent.
    param([object]$Response)

    if ($Response.Headers -and $Response.Headers['Content-Type']) {
        # Headers[key] returns string[] in PS7 — take the first entry.
        return @($Response.Headers['Content-Type'])[0]
    }
    return ''
}

function Get-RemoteCheckRawBody {
    # RawBody is a short slice for shape-matching (SPA-shell detection, etc). t/1355.
    # Bumped 400 → 4096 (t/1500#7): this app's <head> is 464+ chars before
    # Vite's script injection, so `<div id="root">` and `src="...js"` both
    # fall past a 400-char slice → SPA-shell check always fails on `/`.
    # 4096 gives ~10× headroom for future <head> growth without turning
    # RawBody into a full-page buffer.
    param([object]$Content)

    if (-not $Content) { return '' }
    if ($Content.Length -gt 4096) { return $Content.Substring(0, 4096) }
    return $Content
}

function ConvertFrom-RemoteCheckContent {
    # Parses the response body, returning $null only on a genuine parse failure.
    param([object]$Content)

    if (-not $Content) { return $null }

    # -NoEnumerate (t/4913 staging incident, p/169#228): without it, ConvertFrom-Json's
    # own array output gets unrolled onto the pipeline by `|`, and a scalar assignment
    # capturing ZERO unrolled elements (a genuinely empty JSON array, "[]") becomes
    # $null -- indistinguishable from "didn't parse at all". A real `/api/*` endpoint
    # returning an empty list (valid, common) was wrongly flagged as unparseable and
    # failed every check depending on it. -NoEnumerate keeps the parsed array as one
    # object, empty or not, so only a genuine parse failure still produces $null.
    try { return $Content | ConvertFrom-Json -NoEnumerate }
    catch {
        # t/4913 live-staging follow-up (p/169#231): ConvertFrom-Json's default
        # PSCustomObject mode throws on keys that differ only by case ("keys with
        # different casing") -- real production bodies hit this (/api/lineage-
        # categories, verified against staging). -AsHashtable parses the exact same
        # JSON fine (hashtable keys are case-preserving, not case-folded like
        # PSCustomObject's property names), so retry with it before giving up.
        try { return $Content | ConvertFrom-Json -AsHashtable -NoEnumerate }
        catch { return $null }
    }
}

function Test-RemoteCheckHasField {
    # Does the parsed body carry -ExpectedField? Handles both the PSCustomObject
    # and the -AsHashtable fallback shape.
    param([object]$Body, [string]$ExpectedField)

    # $Body can be a Hashtable (the -AsHashtable fallback above) instead of a
    # PSCustomObject -- .PSObject.Properties[x] reflects the Hashtable TYPE's own
    # .NET members (Keys/Values/Count), never the JSON keys inside it, so it would
    # always miss. Check ContainsKey first for that shape.
    # Quality nit (t/4913, e/437#2): ContainsKey is case-SENSITIVE, while
    # PSCustomObject's .PSObject.Properties[x] lookup is case-INSENSITIVE -- the two
    # branches below don't match -ExpectedField identically for a caller that passes a
    # differently-cased field name than the body actually has. No known caller does
    # this today (every -ExpectedField value in this module matches its JSON exactly),
    # but it's a latent inconsistency worth knowing about, not one to silently paper
    # over by hand-rolling a case-insensitive hashtable lookup here.
    if ($Body -is [hashtable]) { return $Body.ContainsKey($ExpectedField) }
    return ($null -ne $Body -and $null -ne $Body.PSObject.Properties[$ExpectedField])
}

function Test-RemoteCheckSuccess {
    # Computes the Success flag from status code plus the -ExpectJson / -ExpectedField
    # guards. Behavior-preserving extraction of the original inline chain.
    param(
        [int]$StatusCode,
        [int[]]$AcceptableStatusCodes,
        [bool]$ExpectJson,
        [string]$ContentType,
        [object]$Body,
        [string]$ExpectedField
    )

    $Success = $StatusCode -in $AcceptableStatusCodes
    # t/1474 / t/4913 — catch the auth-shell trap AND the broken-path trap: a server
    # returning 200 for an API path with ANY Content-Type other than JSON is wrong.
    # An allowlist (must contain 'application/json') is strictly more correct than a
    # blocklist (must not contain 'text/html') and catches every shape of this bug.
    if ($Success -and $ExpectJson -and $ContentType -notmatch 'application/json') {
        $Success = $false
    }
    # t/4913 — Content-Type claiming JSON is not proof of a usable body: require it to
    # have actually parsed. Folds t/1474's original $Body-null case in as a positive
    # "did this parse" check that applies even when -ExpectedField isn't set.
    if ($Success -and $ExpectJson -and $null -eq $Body) {
        $Success = $false
    }
    # t/1474 — a missing or unparseable body must flip Success when -ExpectedField
    # is set (the old outer `-and $Body` guard short-circuited and left Success=$true).
    if ($Success -and $ExpectedField) {
        if (-not (Test-RemoteCheckHasField -Body $Body -ExpectedField $ExpectedField)) {
            $Success = $false
        }
    }
    return $Success
}

function Get-RemoteCheckErrorContentType {
    # The media type of an error response, '' when it names none or cannot be read.
    param($Response)
    $ContentType = ''
    # Best-effort content-type extraction from the error-response headers
    # (used by the persona-endpoint 401/403 classifier — non-200 with HTML
    # body is a real signal for auth-shell distinguisher).
    try {
        if ($Response.Content -and $Response.Content.Headers.ContentType) {
            $ContentType = $Response.Content.Headers.ContentType.MediaType
        }
    } catch { }
    return $ContentType
}

function Get-RemoteCheckErrorRawBody {
    # The error body text (ErrorDetails.Message), cut to its first 400 characters; '' when there is none.
    param([System.Management.Automation.ErrorRecord]$ErrorRecord)
    $RawBody = ''
    try {
        $ErrResp = $ErrorRecord.ErrorDetails
        if ($ErrResp -and $ErrResp.Message) {
            $ErrText = [string]$ErrResp.Message
            $RawBody = if ($ErrText.Length -gt 400) { $ErrText.Substring(0, 400) } else { $ErrText }
        }
    } catch { }
    return $RawBody
}

function Get-RemoteCheckErrorAuthReason {
    # The first X-Auth-Reason header value of an error response; '' when absent or unreadable.
    param($Response)
    $AuthReason = ''
    # t/737: the server names why it refused a request in X-Auth-Reason (authGates.ts:
    # anon_route_blocked, no_session, ...). Best-effort, like the fields above.
    try {
        $Values = $null
        if ($Response.Headers.TryGetValues('X-Auth-Reason', [ref]$Values)) {
            $AuthReason = [string](@($Values)[0])
        }
    } catch { }
    return $AuthReason
}

function New-RemoteCheckErrorResult {
    # Builds the failure result object from a caught exception: best-effort status
    # code, content-type, and truncated error body. Behavior-preserving extraction
    # of the original catch block.
    param(
        [System.Management.Automation.ErrorRecord]$ErrorRecord,
        [long]$ResponseMs
    )

    $StatusCode = 0
    $ContentType = ''
    $RawBody = ''
    $AuthReason = ''
    if ($ErrorRecord.Exception.PSObject.Properties['Response'] -and $ErrorRecord.Exception.Response) {
        $StatusCode = [int]$ErrorRecord.Exception.Response.StatusCode
        $ContentType = Get-RemoteCheckErrorContentType -Response $ErrorRecord.Exception.Response
        $RawBody = Get-RemoteCheckErrorRawBody -ErrorRecord $ErrorRecord
        $AuthReason = Get-RemoteCheckErrorAuthReason -Response $ErrorRecord.Exception.Response
    }
    [PSCustomObject]@{
        Success     = $false
        StatusCode  = $StatusCode
        ResponseMs  = $ResponseMs
        Body        = $null
        ContentType = $ContentType
        RawBody     = $RawBody
        Error       = $ErrorRecord.Exception.Message
        AuthReason  = $AuthReason
    }
}

function Invoke-RemoteCheck {
    <#
    .SYNOPSIS
        Makes an HTTP request to a remote endpoint and returns a structured result.
    .DESCRIPTION
        Default-GET smoke-check helper used by Test-TaxEditorEndpoints and
        Test-AnonymousDebateFlow. Optional -Body, -Session, and -ExtraHeaders
        allow POST/PUT flows with cookie persistence across calls (anonymous
        session smoke test, etc).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)]
        [string]$BaseUrl,

        [Parameter(Mandatory)]
        [string]$Path,

        [Parameter()]
        [ValidateSet('GET', 'POST', 'PUT', 'DELETE')]
        [string]$Method = 'GET',

        [Parameter()]
        [int]$TimeoutSec = 10,

        [Parameter()]
        [string]$ExpectedField,

        [Parameter()]
        [int[]]$AcceptableStatusCodes = @(200),

        # Optional request body. Hashtables/objects are JSON-encoded automatically
        # and Content-Type is set to application/json.
        [Parameter()]
        [object]$Body,

        # Optional shared WebRequestSession for cookie persistence across calls.
        [Parameter()]
        [Microsoft.PowerShell.Commands.WebRequestSession]$Session,

        # Optional extra headers merged on top of the default Accept: application/json.
        [Parameter()]
        [hashtable]$ExtraHeaders,

        # t/1474: when set, Success is $false if the response Content-Type is text/html.
        # Opt-in so callers that expect non-JSON responses (third-party-notices) are unaffected.
        [Parameter()]
        [switch]$ExpectJson
    )

    $Url = "$BaseUrl$Path"
    $Sw = [System.Diagnostics.Stopwatch]::StartNew()

    $WebParams = Get-RemoteCheckWebParams `
        -Url $Url -Method $Method -TimeoutSec $TimeoutSec `
        -HasBody $PSBoundParameters.ContainsKey('Body') -Body $Body `
        -Session $Session -ExtraHeaders $ExtraHeaders

    try {
        $Response = Invoke-WebRequest @WebParams
        $Sw.Stop()

        $StatusCode = $Response.StatusCode
        $ContentType = Get-RemoteCheckContentType -Response $Response
        $RawBody = Get-RemoteCheckRawBody -Content $Response.Content
        $Body = ConvertFrom-RemoteCheckContent -Content $Response.Content

        $Success = Test-RemoteCheckSuccess `
            -StatusCode $StatusCode -AcceptableStatusCodes $AcceptableStatusCodes `
            -ExpectJson:$ExpectJson -ContentType $ContentType `
            -Body $Body -ExpectedField $ExpectedField

        [PSCustomObject]@{
            Success     = $Success
            StatusCode  = $StatusCode
            ResponseMs  = $Sw.ElapsedMilliseconds
            Body        = $Body
            ContentType = $ContentType
            RawBody     = $RawBody
            Error       = $null
            AuthReason  = ''
        }
    }
    catch {
        $Sw.Stop()
        New-RemoteCheckErrorResult -ErrorRecord $_ -ResponseMs $Sw.ElapsedMilliseconds
    }
}
