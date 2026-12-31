# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3836: the red/green decision for the nightly new-topic rehearsal (.github/workflows/new-topic-rehearsal.yml). Green only when
# every test ran and passed: Pester's own exit would call a skipped or empty run a pass.
function Get-RehearsalVerdict {
    <# .SYNOPSIS
        The reasons a Pester run is not a pass. Nothing is returned for a pass.
    #>
    param([AllowNull()]$Result)
    if ($null -eq $Result) { return 'Pester returned no result' }
    if ($Result.Result -ne 'Passed') { "the run's result is '$($Result.Result)'" }
    if ($Result.FailedCount) { "$($Result.FailedCount) test(s) failed" }
    if ($Result.FailedBlocksCount) { "$($Result.FailedBlocksCount) block(s) failed" }
    if ($Result.FailedContainersCount) { "$($Result.FailedContainersCount) test file(s) failed" }
    if ($Result.SkippedCount) { "$($Result.SkippedCount) test(s) were skipped" }
    if ($Result.NotRunCount) { "$($Result.NotRunCount) test(s) did not run" }
    if ($Result.InconclusiveCount) { "$($Result.InconclusiveCount) test(s) were inconclusive" }
    if (-not $Result.TotalCount) { 'no tests were found' }
    elseif ($Result.PassedCount -ne $Result.TotalCount) { "only $($Result.PassedCount) of $($Result.TotalCount) tests passed" }
}
