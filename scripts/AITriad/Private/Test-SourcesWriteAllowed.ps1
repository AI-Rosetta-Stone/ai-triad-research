# t/2967: two summary runs redirected the data root (AI_TRIAD_DATA_ROOT) and left the sources root at its default, so summaries went to the scratch tree and
# the sources' metadata.json went into the real checkout; a test run rebuilt the real _index.json the same way.

function Test-SourcesWriteAllowed {
    <#
    .SYNOPSIS
        Whether a metadata.json or _index.json write under the sources tree may happen; $false (with a WARN naming
        the file) for the CONFIGURED sources checkout in a test run, or in a run whose data root is redirected
        while the sources root is not.
    .DESCRIPTION
        Reading that tree stays allowed. Setting AI_TRIAD_SOURCES_ROOT is the explicit opt-in (not for test runs).
        Anything outside the configured sources checkout (a temp copy, a pack's own tree) is always allowed.
    #>
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)

    $configured = Get-ConfiguredSourcesRoot
    if (-not $configured) { return $true }
    if (-not (Test-PathUnderRoot -RealPath ([System.IO.Path]::GetFullPath($Path)) -RealRoot ([System.IO.Path]::GetFullPath($configured)))) { return $true }

    if (Test-IsPesterRun) {
        Write-Warning "Test-SourcesWriteAllowed: not writing $Path, a test run may not write the real sources checkout (t/2967)."
        return $false
    }
    if (-not [string]::IsNullOrWhiteSpace($env:AI_TRIAD_SOURCES_ROOT)) { return $true }
    $data = [System.IO.Path]::GetFullPath((Get-DataRoot)).TrimEnd('\', '/')
    $configuredData = [System.IO.Path]::GetFullPath((Get-DataRoot -IgnoreEnvOverride)).TrimEnd('\', '/')
    if ($data -ieq $configuredData) { return $true }
    Write-Warning "Test-SourcesWriteAllowed: not writing $Path, the data root is redirected to '$data' but the sources root is not (t/2967). Set AI_TRIAD_SOURCES_ROOT to the sources tree this run should write."
    return $false
}
