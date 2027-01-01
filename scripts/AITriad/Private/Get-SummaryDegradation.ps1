# t/2947: ai-triad-data f8d25607 put back 25 degraded summaries and nothing reported it for six days.
# The data repo's push check applies the same rule to what was pushed; this stops it at the writer.

function Get-SummaryContentCount {
    <#
    .SYNOPSIS
        @{ KeyPoints; Claims } for a parsed summary: key points summed over every camp, and factual claims.
    #>
    param([AllowNull()][object]$Summary)
    $KeyPoints = 0
    $Claims = 0
    if ($null -ne $Summary) {
        $Camps = $Summary.PSObject.Properties['pov_summaries']
        if ($Camps -and $null -ne $Camps.Value) {
            foreach ($Camp in $Camps.Value.PSObject.Properties) {
                if ($null -eq $Camp.Value) { continue }
                $Points = $Camp.Value.PSObject.Properties['key_points']
                if ($Points) { $KeyPoints += @($Points.Value | Where-Object { $null -ne $_ }).Count }
            }
        }
        $Facts = $Summary.PSObject.Properties['factual_claims']
        if ($Facts) { $Claims = @($Facts.Value | Where-Object { $null -ne $_ }).Count }
    }
    @{ KeyPoints = $KeyPoints; Claims = $Claims }
}

function Get-SummaryDegradation {
    <#
    .SYNOPSIS
        Why writing $Json over $Path would lose content, or $null when it would not: the file on disk has
        key points (or factual claims) and the new summary has none. A missing or unreadable old file
        is not a loss this can judge (the unreadable case is WARNed).
    #>
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Json
    )
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
    try { $Old = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json }
    catch {
        Write-Warning "Get-SummaryDegradation: cannot read the existing $Path ($($_.Exception.Message)); it will be replaced without the lost-content check."
        return $null
    }
    $Before = Get-SummaryContentCount -Summary $Old
    $New = $Json | ConvertFrom-Json
    $After = Get-SummaryContentCount -Summary $New
    # t/3960: points the fidelity check took out were written by the model, so their removal is not lost content.
    if ($New.PSObject.Properties['fidelity'] -and $New.fidelity) {
        $After.KeyPoints += @($New.fidelity.removed | Where-Object { $_ -and $_.action -eq 'point' }).Count
    }
    $Lost = @(
        if ($Before.KeyPoints -gt 0 -and $After.KeyPoints -eq 0) { "$($Before.KeyPoints) key point(s)" }
        if ($Before.Claims -gt 0 -and $After.Claims -eq 0) { "$($Before.Claims) factual claim(s)" }
    )
    if ($Lost.Count -eq 0) { return $null }
    "the existing summary has $($Lost -join ' and ') and the new one has none"
}
