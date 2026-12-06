# Tag: health (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization tests (t/587) for New-RemoteCheckErrorResult, the failure-result builder behind Invoke-RemoteCheck's
    catch block, written against the pre-refactor behaviour. Real HttpResponseMessage objects, no network.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue

    # Builds an ErrorRecord the way Invoke-WebRequest does for a refused request, then runs New-RemoteCheckErrorResult on it.
    function script:ErrResult {
        param([int]$Status = 403, [string]$MediaType = '', [string]$Details = $null, [string[]]$AuthReason = @(), [long]$Ms = 12, [string]$Message = 'refused')
        InModuleScope AITriad -Parameters @{ S = $Status; M = $MediaType; D = $Details; A = $AuthReason; Ms = $Ms; Msg = $Message } {
            param($S, $M, $D, $A, $Ms, $Msg)
            $resp = [System.Net.Http.HttpResponseMessage]::new([System.Net.HttpStatusCode]$S)
            if ($M) { $resp.Content = [System.Net.Http.StringContent]::new('x', [System.Text.Encoding]::UTF8, $M) }
            foreach ($v in $A) { $resp.Headers.Add('X-Auth-Reason', $v) }
            $ex = [Microsoft.PowerShell.Commands.HttpResponseException]::new($Msg, $resp)
            $er = [System.Management.Automation.ErrorRecord]::new($ex, 'WebCmdletWebResponseException', [System.Management.Automation.ErrorCategory]::InvalidOperation, $null)
            if ($null -ne $D) { $er.ErrorDetails = [System.Management.Automation.ErrorDetails]::new($D) }
            New-RemoteCheckErrorResult -ErrorRecord $er -ResponseMs $Ms
        }
    }
}

Describe 'New-RemoteCheckErrorResult' {
    It 'reports the status code, the exception message and the elapsed time of a refused request' {
        $r = script:ErrResult -Status 500 -Ms 321 -Message 'server said no'
        $r.Success | Should -BeFalse
        $r.StatusCode | Should -Be 500
        $r.ResponseMs | Should -Be 321
        $r.Error | Should -BeExactly 'server said no'
        $r.Body | Should -BeNullOrEmpty
    }

    It 'returns the documented set of properties' {
        $r = script:ErrResult
        ($r.PSObject.Properties.Name -join ',') | Should -Be 'Success,StatusCode,ResponseMs,Body,ContentType,RawBody,Error,AuthReason'
    }

    It 'returns zeros and empty strings when the exception carries no response' {
        $r = InModuleScope AITriad {
            $er = [System.Management.Automation.ErrorRecord]::new([System.Net.Http.HttpRequestException]::new('No connection could be made'), 'id', [System.Management.Automation.ErrorCategory]::ConnectionError, $null)
            New-RemoteCheckErrorResult -ErrorRecord $er -ResponseMs 5
        }
        $r.StatusCode | Should -Be 0
        $r.ContentType | Should -BeExactly ''
        $r.RawBody | Should -BeExactly ''
        $r.AuthReason | Should -BeExactly ''
        $r.Error | Should -BeExactly 'No connection could be made'
        $r.ResponseMs | Should -Be 5
    }

    It 'reads the media type of the error response' {
        (script:ErrResult -MediaType 'text/html').ContentType | Should -BeExactly 'text/html'
        (script:ErrResult -MediaType 'application/json').ContentType | Should -BeExactly 'application/json'
    }

    It 'leaves the content type an empty string, not null, when the response names none' {
        $r = script:ErrResult
        ($r.ContentType -is [string]) | Should -BeTrue
        $r.ContentType.Length | Should -Be 0
    }

    It 'returns the error details message as the raw body' {
        (script:ErrResult -Details 'plain error body').RawBody | Should -BeExactly 'plain error body'
    }

    It 'leaves the raw body an empty string, not null, without error details or with an empty message' {
        foreach ($r in @((script:ErrResult), (script:ErrResult -Details ''))) {
            ($r.RawBody -is [string]) | Should -BeTrue
            $r.RawBody.Length | Should -Be 0
        }
    }

    It 'keeps a raw body of exactly 400 characters whole' {
        $text = 'a' * 400
        (script:ErrResult -Details $text).RawBody | Should -BeExactly $text
    }

    It 'cuts a raw body longer than 400 characters to its first 400' {
        $text = ('b' * 400) + 'TAIL'
        $r = script:ErrResult -Details $text
        $r.RawBody.Length | Should -Be 400
        $r.RawBody | Should -BeExactly ('b' * 400)
    }

    It 'cuts a raw body of 401 characters to its first 400 (the boundary is above 400, not above 401)' {
        $text = ('c' * 400) + 'Z'
        $r = script:ErrResult -Details $text
        $r.RawBody.Length | Should -Be 400
        $r.RawBody | Should -BeExactly ('c' * 400)
    }

    It 'returns the X-Auth-Reason header, the first value when there are several' {
        (script:ErrResult -AuthReason @('anon_route_blocked')).AuthReason | Should -BeExactly 'anon_route_blocked'
        (script:ErrResult -AuthReason @('first', 'second')).AuthReason | Should -BeExactly 'first'
    }

    It 'leaves AuthReason empty without that header' {
        (script:ErrResult).AuthReason | Should -BeExactly ''
    }

    It 'fills every field of a fully described refusal at once' {
        $r = script:ErrResult -Status 401 -MediaType 'text/html' -Details '<html>login</html>' -AuthReason @('no_session') -Ms 77 -Message 'unauthorized'
        $r.StatusCode | Should -Be 401
        $r.ContentType | Should -BeExactly 'text/html'
        $r.RawBody | Should -BeExactly '<html>login</html>'
        $r.AuthReason | Should -BeExactly 'no_session'
        $r.ResponseMs | Should -Be 77
        $r.Error | Should -BeExactly 'unauthorized'
        $r.Success | Should -BeFalse
    }

    It 'is what Invoke-RemoteCheck returns through its catch path' {
        InModuleScope AITriad {
            Mock Invoke-WebRequest -MockWith {
                $Resp = [System.Net.Http.HttpResponseMessage]::new([System.Net.HttpStatusCode]::Forbidden)
                $Resp.Content = [System.Net.Http.StringContent]::new('x', [System.Text.Encoding]::UTF8, 'text/html')
                $Resp.Headers.Add('X-Auth-Reason', 'no_session')
                throw [Microsoft.PowerShell.Commands.HttpResponseException]::new('Response status code does not indicate success: 403 (Forbidden).', $Resp)
            }
            $r = Invoke-RemoteCheck -BaseUrl 'https://stub' -Path '/x'
            $r.Success | Should -BeFalse
            $r.StatusCode | Should -Be 403
            $r.ContentType | Should -BeExactly 'text/html'
            $r.AuthReason | Should -BeExactly 'no_session'
            $r.Error | Should -BeExactly 'Response status code does not indicate success: 403 (Forbidden).'
        }
    }
}
