# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# ── The factual_claims numeric-token guard, shared by both dedup paths (t/4472, t/1246) ──
# Cosine alone never decides that two factual_claims are the same claim: templated survey statistics
# ("Asian adults (57%)... " vs "(36%)...") score >= 0.95 cosine while stating different facts (CL, 140-pair
# calibration, t/4472). Two claims that carry numbers may fold only when one side's numeric tokens contain the
# other's. Merge-ChunkSummaries (chunked documents) and Remove-DuplicateClaims (pipeline documents) both call
# Test-ClaimNumericAgreement, so the rule has one definition. The cosine cutoffs differ per path and are not
# part of this guard.
# A numeric token is any run of digits, optionally with a decimal point or a trailing '%'.
$script:CmNumericTokenPattern = [regex]'\d+(?:\.\d+)?%?'

function Get-CmNumericTokens {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return @() }
    @($script:CmNumericTokenPattern.Matches($Text) | ForEach-Object { $_.Value })
}

# True iff $A's numeric tokens are a (non-strict) superset of $B's.
function Test-CmNumericSuperset {
    param([string[]]$A, [string[]]$B)
    if ($B.Count -eq 0) { return $true }
    $SetA = [System.Collections.Generic.HashSet[string]]::new([string[]]$A, [System.StringComparer]::Ordinal)
    -not ($B | Where-Object { -not $SetA.Contains($_) })
}

function Test-ClaimNumericAgreement {
    <#
    .SYNOPSIS
        True when two claims' numeric tokens do not contradict each other: neither has a number, or one side's
        tokens are a superset of the other's. False when both carry numbers and neither contains the other.
    .PARAMETER Tokens
        The numeric tokens of one claim (Get-CmNumericTokens).
    .PARAMETER OtherTokens
        The numeric tokens of the other claim.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyCollection()][string[]]$Tokens = @(), [AllowEmptyCollection()][string[]]$OtherTokens = @())
    if (@($Tokens).Count -eq 0 -and @($OtherTokens).Count -eq 0) { return $true }
    [bool]((Test-CmNumericSuperset $Tokens $OtherTokens) -or (Test-CmNumericSuperset $OtherTokens $Tokens))
}
