# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174: the way this module runs git on data folders. A topic pack can arrive with settings that make git run programs, so in a pack
# git runs only through RosettaStone's policy check. Other folders (the AI topic's data) get plain git.

function Get-AITTopicRepository {
    # $null when the folder is not in a topic pack. Otherwise Pack, and Root: the pack, or its sources/ folder for a file under it
    # ($null when sources/ is not a repository). Chosen from the path, never by asking git.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Directory)
    $Full = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Directory).TrimEnd('\', '/')
    $Opened = @(Get-Variable -Scope Script -Name OpenTopicPacks -ValueOnly -ErrorAction SilentlyContinue)
    $Folder = $Full
    while ($Folder) {
        if ($Opened -contains $Folder) { break }
        $Folder = [System.IO.Path]::GetDirectoryName($Folder)
    }
    # The files decide, not the session: a child process has opened nothing.
    if (-not $Folder) { $Folder = RosettaStone\Get-RSTopicFolder -Path $Full -PlainGitRoot (Get-DataRoot -IgnoreEnvOverride) }
    if (-not $Folder) { return $null }
    $Sources = [System.IO.Path]::Combine($Folder, 'sources')
    $Root = $Folder
    if ($Full -eq $Sources -or $Full.StartsWith($Sources + [System.IO.Path]::DirectorySeparatorChar, [System.StringComparison]::OrdinalIgnoreCase)) {
        $Root = if (Test-Path -LiteralPath (Join-Path $Sources '.git')) { $Sources }
    }
    [pscustomobject]@{ Pack = $Folder; Root = $Root; Directory = $Full }
}

function Invoke-AITDataGit {
    # git -C <Directory> <Arguments>. Returns ExitCode and Output (lines). A refused or unversioned topic folder is skipped with a warning.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Directory, [Parameter(Mandatory)][string[]]$Arguments)
    $Repository = Get-AITTopicRepository -Directory $Directory
    if (-not $Repository) {
        $Lines = & git -C $Directory @Arguments 2>$null
        return [pscustomobject]@{ ExitCode = $LASTEXITCODE; Output = @($Lines); Refused = $false }
    }
    $Skipped = [pscustomobject]@{ ExitCode = 128; Output = @(); Refused = $false }
    if (-not $Repository.Root) {
        Write-Warning "git skipped: the sources folder of '$($Repository.Pack)' is not a git repository."
        return $Skipped
    }
    try { $Run = RosettaStone\Invoke-RSTopicGit -Path $Repository.Root -Arguments (@('-C', $Repository.Directory) + $Arguments) }
    catch {
        Write-Warning "git skipped: $($_.Exception.Message)"
        return [pscustomobject]@{ ExitCode = 128; Output = @(); Refused = $true }
    }
    $Text = ([string]$Run.Output).TrimEnd("`r", "`n")
    [pscustomobject]@{ ExitCode = $Run.ExitCode; Output = @(if ($Text) { $Text -split "`r?`n" }); Refused = $false }
}
