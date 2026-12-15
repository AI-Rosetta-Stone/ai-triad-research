# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The one resolver for a FILE inside a pack that a command reads or writes (t/2220; Security t/2130#7 finding 2 and #10, PA t/1947#7): the manifest
# names the file, this decides which real file that is. Reads resolve every link on the way and must end inside the pack's real root; writes refuse
# any link or reparse point below the pack root and go through a temporary file and a rename (Write-RSPackTextFile).

function Get-RSRealPath {
    <#
    .SYNOPSIS
        The path with every symbolic link, junction and mount point on it resolved, component by component (the path need not exist beyond its last existing part).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path, [int]$Depth = 0)
    Set-StrictMode -Version Latest
    if ($Depth -gt 20) {
        throw (New-RSActionableError -Goal 'Resolve a pack path' -Problem "More than 20 links were followed resolving '$Path' (a link loop?)." -Location 'Get-RSRealPath' `
            -NextSteps @('Remove the link loop from the pack folder'))
    }
    $Full = [System.IO.Path]::GetFullPath($Path)
    $Cur = [System.IO.Path]::GetPathRoot($Full)
    foreach ($Seg in @($Full.Substring($Cur.Length).Split([char[]]@('\', '/'), [System.StringSplitOptions]::RemoveEmptyEntries))) {
        $Next = [System.IO.Path]::Combine($Cur, $Seg)
        # Get-Item -Force sees a DANGLING link too (Test-Path says False for it): a link whose target is missing still leads somewhere, and a write would create the target.
        $Item = Get-Item -LiteralPath $Next -Force -ErrorAction Ignore
        if ($Item -and $Item.LinkTarget) {
            $Target = $null
            try { $Target = $Item.ResolveLinkTarget($true) } catch { $Target = $null }
            $TargetPath = if ($Target) { $Target.FullName } else { [System.IO.Path]::GetFullPath([string]$Item.LinkTarget, $Cur) }
            $Next = Get-RSRealPath -Path $TargetPath -Depth ($Depth + 1)
        }
        $Cur = $Next
    }
    $Cur
}

function Resolve-RSPackPath {
    <#
    .SYNOPSIS
        The real path of a pack-relative file for a read or a write, or an ActionableError naming why the path is refused.
    .DESCRIPTION
        RelativePath is the manifest's value: up to eight '/'-separated segments, each starting with a letter, digit or '_' (so no '..', no '.' and no leading dot), with no backslash,
        no drive letter, no '.git' segment and no Windows device name. PackRoot is resolved to its real path first (the operator may link the pack folder itself).
        Intent Read: every link on the way is followed and the result must lie inside the real pack root; a link that stays inside is allowed.
        Intent Write: any symbolic link, junction or other reparse point below the pack root, including the file itself, is REFUSED, so a save can never write through a link.
        A file that does not exist yet resolves to its place under the real root. A DANGLING link (its target is missing) counts as a link: a write refuses it and a read is root-checked on where it points.
        A cloud-sync folder (OneDrive and similar placeholders are reparse points) is therefore REFUSED on a write; keep a pack outside one, rather than loosening the check.
        Returns the path to open; it never opens or creates anything, so a link made between this check and the open is not seen (the same window every check-then-open has); callers keep the pack folder to the operator.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][string]$PackRoot,
        [Parameter(Mandatory)][AllowEmptyString()][string]$RelativePath,
        [Parameter(Mandatory)][ValidateSet('Read', 'Write')][string]$Intent,
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$Location
    )
    Set-StrictMode -Version Latest
    $Goal = if ($Intent -eq 'Write') { 'Write a pack file' } else { 'Read a pack file' }
    $Refuse = {
        param([string]$Problem, [string[]]$Next)
        throw (New-RSActionableError -Goal $Goal -Problem $Problem -Location $Location -NextSteps $Next)
    }
    $Segments = @($RelativePath.Split('/'))
    if (@($Segments | Where-Object { $_ -like '.git*' }).Count -gt 0) {
        & $Refuse "$Label '$RelativePath' has a .git segment; a pack file inside a repository's own folder is never read or written." @('Name a file outside .git')
    }
    if ([string]::IsNullOrEmpty($RelativePath) -or $RelativePath -cnotmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]{0,59}(/[A-Za-z0-9_][A-Za-z0-9_.-]{0,59}){0,7}(?![\s\S])') {
        & $Refuse "$Label '$RelativePath' is not a relative file path inside the pack (up to eight '/'-separated segments of letters, digits, '_', '.' or '-', each starting with a letter, digit or '_', with no '..', no drive letter and no backslash)." @('Name the file relative to the pack root, for example taxonomy/Origin/accelerationist.json')
    }
    if (Test-RSTopicReservedDeviceName $RelativePath) {
        & $Refuse "$Label '$RelativePath' has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a segment." @('Rename the file')
    }
    if (-not (Test-Path -LiteralPath $PackRoot -PathType Container)) {
        & $Refuse "The pack root '$PackRoot' is not a folder that exists." @('Check the pack folder the context was built from')
    }
    $Comparison = if ($IsWindows -or $IsMacOS) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    $RootReal = (Get-RSRealPath -Path $PackRoot).TrimEnd([char[]]@('\', '/'))
    $Cur = $RootReal
    foreach ($Seg in $Segments) {
        $Cur = [System.IO.Path]::Combine($Cur, $Seg)
        # Not Test-Path: it is False for a dangling link, which must be seen (a write would create its target, a read must be root-checked).
        $Item = Get-Item -LiteralPath $Cur -Force -ErrorAction Ignore
        if (-not $Item) { continue }
        if ($Intent -eq 'Write') {
            if ($Item.LinkTarget -or ($Item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
                & $Refuse "$Label '$RelativePath' passes through a link ('$Cur' is a symbolic link, junction or reparse point), and a save would write through it." @('Replace the link with a real folder or file inside the pack', 'Or name a path that has no link on it')
            }
        } else {
            $Cur = Get-RSRealPath -Path $Cur
            $Inside = $Cur.StartsWith($RootReal + [System.IO.Path]::DirectorySeparatorChar, $Comparison) -or $Cur.Equals($RootReal, $Comparison)
            if (-not $Inside) {
                & $Refuse "$Label '$RelativePath' resolves to '$Cur', which is outside the pack ('$RootReal'): a link on the path leads out of it." @('Replace the link with a real file inside the pack')
            }
        }
    }
    $Cur
}

function Write-RSPackTextFile {
    <#
    .SYNOPSIS
        Writes a text file inside a pack through Resolve-RSPackPath (Intent Write): a temporary file in the same folder, then a rename over the target (UTF-8, no BOM).
    .DESCRIPTION
        Refuses a path with a link on it before anything is created. Missing folders are created. A failed write removes its temporary file and leaves the target as it was.
        Returns the path written. The data-tree sweep guard (AITriad's Assert-DataWriteAllowed) is the CALLER's: this module never calls AITriad, so a wrapper that writes a data-of-record file asserts it before calling this.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][string]$PackRoot,
        [Parameter(Mandatory)][string]$RelativePath,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$Location
    )
    Set-StrictMode -Version Latest
    $Dest = Resolve-RSPackPath -PackRoot $PackRoot -RelativePath $RelativePath -Intent Write -Label $Label -Location $Location
    $Dir = [System.IO.Path]::GetDirectoryName($Dest)
    [void][System.IO.Directory]::CreateDirectory($Dir)
    $Temp = Join-Path $Dir ('.' + [System.IO.Path]::GetFileName($Dest) + '.' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [System.IO.File]::WriteAllText($Temp, $Text, [System.Text.UTF8Encoding]::new($false))  # sink-guard-allow: the platform's pack writer; RosettaStone never calls AITriad, so the AITriad wrapper that calls this asserts Assert-DataWriteAllowed first (t/2902)
        [System.IO.File]::Move($Temp, $Dest, $true)  # sink-guard-allow: the platform's pack writer; RosettaStone never calls AITriad, so the AITriad wrapper that calls this asserts Assert-DataWriteAllowed first (t/2902)
    } finally {
        if (Test-Path -LiteralPath $Temp) { Remove-Item -LiteralPath $Temp -Force -ErrorAction SilentlyContinue }
    }
    $Dest
}
