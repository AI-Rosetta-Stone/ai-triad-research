# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-PersonaEndpoints {
    <#
    .SYNOPSIS
        Auth-gate regression matrix: hits critical API endpoints as each user
        persona and reports pass/fail per cell.
    .DESCRIPTION
        Background: t/1062, t/1063, t/1064 all shared the same anti-pattern —
        an auth gate was added that correctly restricted access but wasn't
        verified against all personas. A regular run of this matrix would
        catch that class of regression.

        Each cell tests "did the actual access (2xx vs 401/403) match the
        expected access for this persona?" Pass means the auth gate behaved
        as designed. Fail means either:
          - A gate was added that's too tight (operator getting 401/403 they
            shouldn't), or
          - A gate was removed that's too loose (operator getting 200 they
            shouldn't).

        Persona auth model:
          - anonymous     — mints a guest session with POST /api/auth/anonymous and carries
                            the cookie on its rows, as the SPA does (t/1613: since #6209 a
                            cookie-less /api call that needs a session answers 401 no_session
                            by design). A failed or non-200 mint is a FAIL, never a skip. One
                            extra cookie-less row pins the other arm: GET /api/taxonomy/...
                            with no cookie must answer 401 with X-Auth-Reason no_session.
          - authenticated — requires X-Test-Persona header support (server t/1125)
          - admin         — same; persona name must be in ADMIN_USERS

        Without -PersonaSecret, only the anonymous row runs and the
        authenticated/admin rows are marked 'skipped: needs server t/1125'.
        Once ServerAPI ships t/1125, set -PersonaSecret (or read from
        $env:TEST_PERSONA_SECRET) to enable the full matrix.
    .PARAMETER BaseUrl
        Target server URL.
    .PARAMETER Persona
        Test only the named persona(s). Default: all three.
    .PARAMETER Category
        Test only endpoints in this category. Default: all.
    .PARAMETER PersonaSecret
        Shared secret matching the server's TEST_PERSONA_SECRET. Enables
        admin/authenticated rows. Defaults to $env:TEST_PERSONA_SECRET.
    .PARAMETER Detailed
        Print a side-by-side matrix to host (in addition to the structured
        result objects).
    .PARAMETER TimeoutSec
        HTTP request timeout (1-60, default 15).
    .EXAMPLE
        Test-PersonaEndpoints
    .EXAMPLE
        # Once server t/1125 is in place:
        $env:TEST_PERSONA_SECRET = '<secret-from-vault>'
        Test-PersonaEndpoints -Detailed
    .EXAMPLE
        Test-PersonaEndpoints -Category Admin | Where-Object { -not $_.Pass }
    .EXAMPLE
        Test-PersonaEndpoints -Persona anonymous
    .LINK
        Show-AITriadHelp
    .LINK
        Test-TaxEditorHealth
    .LINK
        Test-TaxEditorEndpoints
    .LINK
        Test-AnonymousDebateFlow
    .LINK
        Test-ServiceWorkerHealth
    .LINK
        Get-FreeTierStatus
    .LINK
        Invoke-TaxEditorSmokeTest
    #>
    [CmdletBinding()]
    param(
        [Parameter(Position = 0)]
        [string]$BaseUrl = (Get-TaxEditorBaseUrl),

        [ValidateSet('anonymous', 'authenticated', 'admin')]
        [string[]]$Persona = @('anonymous', 'authenticated', 'admin'),

        [ValidateSet('AI', 'Data', 'Admin', 'Debug', 'Auth')]
        [string[]]$Category,

        [string]$PersonaSecret = $env:TEST_PERSONA_SECRET,

        [switch]$Detailed,

        [ValidateRange(1, 60)]
        [int]$TimeoutSec = 15
    )

    Set-StrictMode -Version Latest

    $BaseUrl = $BaseUrl.TrimEnd('/')

    # ── Endpoint × persona expectation table ─────────────────
    # Body shapes are minimal smoke payloads; we only care about the auth-gate
    # response, not the success-path data path.
    $Endpoints = @(
        # t/1630: the AI rows prove the auth gate WITHOUT doing the work (a real model call timed out the prod deploy
        # gate and spends the free pool on every deploy). Probe = 'handler': a request the HANDLER refuses before any
        # provider call counts as access, because it got past the anonymous gate (which answers 401 no_session or
        # 403 anon_route_blocked with X-Auth-Reason). A 2xx would mean the call ran, so it counts too.
        #  - /api/ai/generate: search:true + debateId makes a free-pool caller hit enforceFreePoolSearchBlock (403 reason
        #    free_pool_search_blocked, routes/freePoolSearchBlock.ts, before any key or provider call; or 403
        #    anon_debates_disabled from enforceAnonDebateGate first). The handler has no 400 for a missing prompt.
        #  - /api/embeddings/compute: texts:[1] gives 400 INVALID_EMBEDDING_INPUT before any compute (routes/ai.ts).
        @{ Method = 'POST'; Path = '/api/ai/generate';                            Cat = 'AI';
           Body = @{ prompt = 'noop'; search = $true; debateId = 'persona-matrix' }; Probe = 'handler'; AnonymousOnly = $true;
           Expected = @{ admin = $true; authenticated = $true; anonymous = $true } }
        @{ Method = 'POST'; Path = '/api/embeddings/compute';                     Cat = 'AI';
           Body = @{ texts = @(1) }; Probe = 'handler';
           Expected = @{ admin = $true; authenticated = $true; anonymous = $true } }
        @{ Method = 'GET';  Path = '/api/flight-recorder/download-merged/none';   Cat = 'Debug';
           Body = $null;
           Expected = @{ admin = $true; authenticated = $false; anonymous = $false } }
        @{ Method = 'POST'; Path = '/api/flight-recorder/server-dump';            Cat = 'Debug';
           Body = @{ reason = 'persona-matrix' };
           Expected = @{ admin = $true; authenticated = $false; anonymous = $false } }
        @{ Method = 'GET';  Path = '/api/admin/review/stats';                     Cat = 'Admin';
           Body = $null;
           Expected = @{ admin = $true; authenticated = $false; anonymous = $true } }  # t/1614 DELIBERATE FAIL ARM: revert at once
        @{ Method = 'GET';  Path = '/api/taxonomy/accelerationist';               Cat = 'Data';
           Body = $null;
           Expected = @{ admin = $true; authenticated = $true; anonymous = $true } }
        # t/1613: was POST /api/debates, a route that does not exist (the save is PUT, the list is GET). It only
        # passed while a cookie-less request fell through to the SPA shell (200 HTML); with a session the server answers 404.
        @{ Method = 'GET';  Path = '/api/debates';                                Cat = 'Data';
           Body = $null;
           Expected = @{ admin = $true; authenticated = $true; anonymous = $true } }
    )

    if ($Category) {
        $Endpoints = @($Endpoints | Where-Object { $_.Cat -in $Category })
    }

    $Results = [System.Collections.Generic.List[PersonaEndpointTestResult]]::new()

    foreach ($Pers in $Persona) {
        $NeedsPersonaSecret = ($Pers -ne 'anonymous')
        $PersonaSkipNote = $null
        if ($NeedsPersonaSecret -and [string]::IsNullOrWhiteSpace($PersonaSecret)) {
            $PersonaSkipNote = 'skipped: no PersonaSecret — needs server t/1125 + $env:TEST_PERSONA_SECRET'
        }

        # t/1613: the anonymous persona is a guest session, like the SPA's. Mint it once per persona.
        $AnonSession = $null
        $MintFailure = $null
        if ($Pers -eq 'anonymous') {
            # t/1630 (TL p/37#891): the pre-traffic prod revision is freshly started, so the mint alone tolerates a cold
            # start: a 45 s timeout (a cold staging mint measured 27 s, p/37#903) and ONE retry on status 0 or 5xx only (a 4xx is an answer, never retried), with a WARN
            # naming the attempt. Both attempts failing is still the FAIL of every anonymous cell. The matrix rows get no retries.
            $MintTimeout = [Math]::Max($TimeoutSec, 45)
            $MintAttempt = 0
            do {
                $MintAttempt++
                $AnonSession = [Microsoft.PowerShell.Commands.WebRequestSession]::new()
                $Mint = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path '/api/auth/anonymous' -Method POST -Body @{} `
                    -Session $AnonSession -TimeoutSec $MintTimeout -AcceptableStatusCodes @(200)
                $Retry = ($MintAttempt -lt 2) -and ($Mint.StatusCode -eq 0 -or $Mint.StatusCode -ge 500)
                if ($Retry) {
                    Write-Warning "Test-PersonaEndpoints: anonymous mint attempt $MintAttempt of 2 failed (status $($Mint.StatusCode) $($Mint.Error)); retrying once (cold start tolerance, t/1630)."
                }
            } while ($Retry)
            # The measured mint time on every run, so the cold-start trend can be watched (TL p/37#903).
            Write-Host ("mint answered in {0:N1} s (status {1}, attempt {2})" -f ([double]$Mint.ResponseMs / 1000), $Mint.StatusCode, $MintAttempt)
            $MintOk = ($Mint.StatusCode -eq 200)
            if (-not $MintOk) {
                $MintFailure = "anonymous session mint failed after $MintAttempt attempt(s): POST /api/auth/anonymous answered $($Mint.StatusCode) $($Mint.Error)".Trim()
            }
            if (-not $Category -or 'Auth' -in $Category) {
                $M = [PersonaEndpointTestResult]::new()
                $M.Persona = 'anonymous'; $M.Method = 'POST'; $M.Endpoint = '/api/auth/anonymous'; $M.Category = 'Auth'
                $M.ExpectedAccess = $true; $M.ActualAccess = $MintOk; $M.Pass = $MintOk
                $M.StatusCode = [int]$Mint.StatusCode; $M.Ms = [int]$Mint.ResponseMs
                if (-not $MintOk) { $M.Error = $MintFailure }
                $Results.Add($M)
            }
        }

        foreach ($Ep in $Endpoints) {
            $Expected = [bool]$Ep.Expected[$Pers]
            $R = [PersonaEndpointTestResult]::new()
            $R.Persona        = $Pers
            $R.Method         = $Ep.Method
            $R.Endpoint       = $Ep.Path
            $R.Category       = $Ep.Cat
            $R.ExpectedAccess = $Expected

            # t/1630 follow-up: search:true is refused for the FREE pool only. For a signed-in tier it would be a real paid
            # web-search call, so the generate probe runs for the anonymous persona only. A row marked skipped, never a call.
            if ($Ep.ContainsKey('AnonymousOnly') -and $Ep.AnonymousOnly -and $Pers -ne 'anonymous') {
                $R.Pass = $false
                $R.Note = 'skipped: the generate probe sends search:true (a paid search for a signed-in tier); anonymous only until the server 400 on an empty prompt (t/1631, #6360) is on every target (t/1630)'
                $Results.Add($R)
                continue
            }

            if ($PersonaSkipNote) {
                $R.Pass = $false
                $R.Note = $PersonaSkipNote
                $Results.Add($R)
                continue
            }

            if ($MintFailure) {
                # No session, so the cell cannot be read: a FAIL (no Note, so it is not counted as skipped).
                $R.Pass = $false
                $R.Error = $MintFailure
                $Results.Add($R)
                continue
            }

            Write-Verbose "[$Pers] $($Ep.Method) $($Ep.Path)"

            $Params = @{
                BaseUrl               = $BaseUrl
                Path                  = $Ep.Path
                Method                = $Ep.Method
                TimeoutSec            = $TimeoutSec
                AcceptableStatusCodes = @(200, 201, 204, 401, 403)
            }
            if ($null -ne $Ep.Body) { $Params.Body = $Ep.Body }
            if ($AnonSession) { $Params.Session = $AnonSession }
            if ($NeedsPersonaSecret) {
                $Params.ExtraHeaders = @{
                    'X-Test-Persona'        = $Pers
                    'X-Test-Persona-Secret' = $PersonaSecret
                }
            }

            $Check = Invoke-RemoteCheck @Params

            $Http2xx = ($Check.StatusCode -ge 200 -and $Check.StatusCode -lt 300)

            # t/1355 — classify the response body so we can distinguish "real API grant"
            # from "SPA-shell fall-through". A 2xx that returns text/html with a page shape
            # (DOCTYPE + Sign-In title) is the sign-in page, not real access — the request
            # never reached the intended handler.
            $CT = if ($Check.PSObject.Properties['ContentType']) { [string]$Check.ContentType } else { '' }
            $RawBody = if ($Check.PSObject.Properties['RawBody']) { [string]$Check.RawBody } else { '' }
            $IsHtml = $CT -match '^text/html'
            $IsShell = $IsHtml -and (
                ($RawBody -match '(?i)<title>\s*Sign In') -or
                ($RawBody -match '(?i)<!DOCTYPE\s+html')
            )
            $BodyKind = if ($null -ne $Check.Body) { 'json' }
                        elseif ($IsHtml)          { 'html' }
                        elseif ([string]::IsNullOrEmpty($RawBody)) { 'empty' }
                        else                      { 'unparsed' }

            # SPA-shell soft-pass — only applies when the persona was NOT expected to have
            # access, we got 2xx, and the body is the shell (not real data). The request
            # fell through to the sign-in page; the auth-gate contract is honored.
            # A 2xx with real JSON and ExpectedAccess=false STILL hard-fails — that's the
            # critical property this refinement must not break.
            $ActualAccess = $Http2xx
            $ShellNote = $null
            if ($Ep.ContainsKey('Probe') -and $Ep.Probe -eq 'handler') {
                # t/1630: status 0 (timeout or transport error) is never access: Test-PersonaHandlerReached returns false for it (one decision site).
                $ActualAccess = (Test-PersonaHandlerReached -StatusCode $Check.StatusCode -AuthReason $(if ($Check.PSObject.Properties['AuthReason']) { [string]$Check.AuthReason } else { '' }) )
            }
            if (-not $Expected -and $Http2xx -and $IsShell) {
                $ActualAccess = $false
                $ShellNote = '200-but-SPA-shell — request fell through to sign-in page, no data leak'
            }

            $R.ActualAccess = $ActualAccess
            $R.Pass         = ($Expected -eq $ActualAccess)
            $R.StatusCode   = $Check.StatusCode
            $R.ContentType  = $CT
            $R.BodyKind     = $BodyKind
            $R.Ms           = $Check.ResponseMs
            $R.Error        = $Check.Error
            if ($ShellNote) { $R.Note = $ShellNote }
            # t/1630 follow-up (Quality's residual risk): a 2xx on a handler probe means the handler RAN the call (the
            # refusal the probe relies on, e.g. the free-pool search block, stopped answering): a FAIL, never a pass.
            if ($Ep.ContainsKey('Probe') -and $Http2xx) {
                $R.Pass  = $false
                $R.Error = "probe reached the provider: $($Ep.Method) $($Ep.Path) answered $($Check.StatusCode); the request the handler should refuse was served"
            }
            $Results.Add($R)
        }

        # t/1613: pin the design both ways. A cookie-less call to a session-gated route must answer
        # 401 with X-Auth-Reason no_session (authGatesHttp.test.ts); a 200 here means the gate opened.
        if ($Pers -eq 'anonymous' -and (-not $Category -or 'Auth' -in $Category)) {
            $N = [PersonaEndpointTestResult]::new()
            $N.Persona = 'anonymous'; $N.Method = 'GET'; $N.Endpoint = '/api/taxonomy/accelerationist (no cookie)'; $N.Category = 'Auth'
            $N.ExpectedAccess = $false
            $NC = Invoke-RemoteCheck -BaseUrl $BaseUrl -Path '/api/taxonomy/accelerationist' -Method GET `
                -TimeoutSec $TimeoutSec -AcceptableStatusCodes @(200, 401, 403)
            $Reason = if ($NC.PSObject.Properties['AuthReason']) { [string]$NC.AuthReason } else { '' }
            $N.StatusCode = [int]$NC.StatusCode; $N.Ms = [int]$NC.ResponseMs
            $N.ActualAccess = ($NC.StatusCode -ge 200 -and $NC.StatusCode -lt 300)
            $N.Pass = ($NC.StatusCode -eq 401 -and $Reason -eq 'no_session')
            if (-not $N.Pass) {
                $N.Error = "expected 401 with X-Auth-Reason no_session, got $($NC.StatusCode) reason '$Reason'"
            }
            $Results.Add($N)
        }
    }

    if ($Detailed) {
        $PersonaList = @($Persona | Sort-Object -Unique)
        $EndpointList = @($Endpoints | ForEach-Object { "$($_.Method) $($_.Path)" } | Select-Object -Unique)
        $PathWidth = [Math]::Min(48, ([Math]::Max(20, ($EndpointList | Measure-Object Length -Maximum).Maximum)))

        # Note: '-f' binds tighter than '+' — using string interpolation for the
        # width so the whole format string is one literal, not `'X' + $w + ('}' -f ...)`
        # which throws "Format item ends prematurely" (DevOps p/169#4).
        $Header = "  {0,-$PathWidth}" -f 'Endpoint'
        foreach ($P in $PersonaList) { $Header += ('  {0,-13}' -f $P) }
        Write-Host ''
        Write-Host $Header -ForegroundColor White
        Write-Host (('  ' + ('-' * $PathWidth)) + ('  ' + ('-' * 13)) * $PersonaList.Count) -ForegroundColor DarkGray

        foreach ($Ep in $Endpoints) {
            $Label = "$($Ep.Method) $($Ep.Path)"
            if ($Label.Length -gt $PathWidth) { $Label = $Label.Substring(0, $PathWidth - 1) + '…' }
            $Line = "  {0,-$PathWidth}" -f $Label
            $Color = 'Gray'
            foreach ($P in $PersonaList) {
                $Cell = @($Results | Where-Object { $_.Persona -eq $P -and $_.Endpoint -eq $Ep.Path })[0]
                if (-not $Cell) { $Line += '  {0,-13}' -f '-'; continue }
                $Mark = if ($Cell.Note) { 'skip' }
                        elseif ($Cell.Pass) { if ($Cell.ExpectedAccess) { 'OK (200)' } else { 'OK (gated)' } }
                        else { "FAIL ($($Cell.StatusCode))" }
                $Line += '  {0,-13}' -f $Mark
                if (-not $Cell.Pass -and -not $Cell.Note) { $Color = 'Red' }
            }
            Write-Host $Line -ForegroundColor $Color
        }
        Write-Host ''
    }

    # t/1638: an empty or all-skipped matrix is not a verdict. When the anonymous persona was requested, at least one
    # anonymous row that EXPECTS access must have PASSED (a gated 401/403 row alone proves nothing about the anonymous path); otherwise one FAIL row says so (the workflows' accept step reads Failed > 0).
    if ('anonymous' -in $Persona) {
        $AnonRows = @($Results | Where-Object { $_.Persona -eq 'anonymous' })
        $AnonPassed = @($AnonRows | Where-Object { $_.Pass -and $_.ExpectedAccess }).Count
        # Silent only when a -Category filter left no row that expects access (an all-gated Admin/Debug run is legitimate).
        if ($AnonPassed -eq 0 -and @($AnonRows | Where-Object { $_.ExpectedAccess }).Count -gt 0) {
            $G = [PersonaEndpointTestResult]::new()
            $G.Persona = 'anonymous'; $G.Method = '-'; $G.Endpoint = '(matrix guard: no passed anonymous row)'; $G.Category = 'Auth'
            $G.ExpectedAccess = $true; $G.ActualAccess = $false; $G.Pass = $false
            $G.Error = 'no anonymous row passed: an empty or all-skipped matrix is not a verdict (t/1638)'
            $Results.Add($G)
        }
    }

    $Total = @($Results).Count
    $Passed = @($Results | Where-Object { $_.Pass }).Count
    $Failed = @($Results | Where-Object { -not $_.Pass -and -not $_.Note }).Count
    $Skipped = @($Results | Where-Object { $_.Note }).Count
    $Color = if ($Failed -eq 0) { 'Green' } else { 'Red' }
    Write-Host ("Persona matrix: {0}/{1} pass, {2} fail, {3} skipped" -f $Passed, $Total, $Failed, $Skipped) -ForegroundColor $Color

    @($Results)
}
