# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174 (contract t/3149#9): create a topic pack, say what state a folder is in, save a stage's draft, and hold a stage's run lock.
# AITriad's New-TopicPack, Use-TopicPack and Save-TopicDraft are the names people type; they call these.

$script:RSPackFolders = 'setup', 'taxonomy', 'sources', 'summaries', 'conflicts', 'debates', 'personas', 'camps', 'wording'
$script:RSTopicStageLocks = @{}

function New-RSPackReadme {
    # The author's note on wording: every slot a pack may fill, from the registry, without the ones marked never authored.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Name)
    $Candidates = @(
        [System.IO.Path]::Combine($PSScriptRoot, '..', 'schemas', 'wording.slots.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'taxonomy', 'schemas', 'wording.slots.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, 'taxonomy', 'schemas', 'wording.slots.json')
    )
    $File = @($Candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1)
    if (-not $File) {
        Stop-RSTopic -Code 'Internal' -Goal 'Create a topic pack' -Problem 'The wording slot registry (wording.slots.json) is missing from this installation.' -Location 'New-RSTopicPack' -NextSteps @('Reinstall the module')
    }
    $Slots = @((Get-Content -Raw -LiteralPath $File[0] | ConvertFrom-Json -AsHashtable -Depth 20).slots | Where-Object { -not ($_.Contains('neverAuthored') -and $_.neverAuthored) })
    $Lines = @("# $Name", '', 'A topic pack. The setup steps fill it in; `wording/wording.json` may also fill any of these slots:', '') + @($Slots | ForEach-Object { "- ``$($_.id)``" })
    ($Lines -join "`n") + "`n"
}

function New-RSTopicPack {
    <#
    .SYNOPSIS
        Creates an empty topic pack folder, starts its setup/flow.json and makes it a git repository with a first commit.
    .DESCRIPTION
        The folder must not exist, or be empty. The pack carries no git hooks. When git has no user name the pack is still created and
        the result says it was not committed.
    .PARAMETER Path
        The folder to create.
    .PARAMETER Name
        The topic's working name (up to 80 characters).
    .PARAMETER SyncedFolder
        Cloud-synced folders (OneDrive) a pack must not be made in. Blank entries are ignored.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory)][ValidateLength(1, 80)][ValidatePattern('^[^<>\x00-\x1f\x7f-\x9f\u2028\u2029]+$')][string]$Name,
        [AllowEmptyCollection()][AllowEmptyString()][AllowNull()][string[]]$SyncedFolder = @()
    )
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd('\', '/')
    # t/3467: git is refused in a pack once the sync client marks its folders (reparse points), and the sources would be uploaded.
    $Comparison = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    $RealPack = (Get-RSRealPath -Path $Pack).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
    foreach ($Synced in @($SyncedFolder | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })) {
        $RealSynced = (Get-RSRealPath -Path $Synced).TrimEnd('\', '/') + [System.IO.Path]::DirectorySeparatorChar
        if ($RealPack.StartsWith($RealSynced, $Comparison)) {
            $Suggested = [System.IO.Path]::Combine($HOME, 'AI Triad topics', [System.IO.Path]::GetFileName($Pack))
            Stop-RSTopic -Code 'InvalidInput' -Goal "Create the topic '$Name'" -Problem "That folder is in OneDrive, and a topic can't be kept there. Choose another folder." -Location "New-RSTopicPack ($Pack)" -NextSteps @("Choose a folder outside OneDrive, such as '$Suggested'")
        }
    }
    if ([System.IO.File]::Exists($Pack) -or ([System.IO.Directory]::Exists($Pack) -and @([System.IO.Directory]::EnumerateFileSystemEntries($Pack)).Count -gt 0)) {
        Stop-RSTopic -Code 'InvalidInput' -Goal "Create the topic '$Name'" -Problem "'$Pack' already exists and is not an empty folder." -Location 'New-RSTopicPack' -NextSteps @('Choose a new folder')
    }
    if (-not $PSCmdlet.ShouldProcess($Pack, "create the topic pack '$Name'")) { return }

    $Utf8 = [System.Text.UTF8Encoding]::new($false)
    $Readme = New-RSPackReadme -Name $Name
    foreach ($Folder in $script:RSPackFolders) {
        $Full = [System.IO.Path]::Combine($Pack, $Folder)
        $null = [System.IO.Directory]::CreateDirectory($Full)
        if ($Folder -notin 'setup', 'sources') { [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Full, '.gitkeep'), '', $Utf8) }
    }
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, '.gitignore'), "/sources/`nsetup/flow.lock`nsetup/stage-*.lock`nconflicts/conflicts.lock`n/data-writes.jsonl`n*.tmp`n", $Utf8)
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, '.gitattributes'), "* text=auto eol=lf`n", $Utf8)
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, 'README.md'), $Readme, $Utf8)
    # The summarizers record it with every summary and refuse to run without it (t/3184).
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, 'TAXONOMY_VERSION'), "1.0.0`n", $Utf8)
    $ConflictsFile = New-RSEmptyConflictsFile -Pack $Pack
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, 'wording', 'wording.json'), "{`n  `"wordingFormat`": 1,`n  `"slots`": {}`n}`n", $Utf8)
    # t/3301: the topic's repository checks its own files on GitHub. The shipped copy of operations/devops/topic-pack/topic-check.yml.
    $Workflow = '.github/workflows/topic-check.yml'
    $null = [System.IO.Directory]::CreateDirectory([System.IO.Path]::Combine($Pack, '.github', 'workflows'))
    [System.IO.File]::Copy([System.IO.Path]::Combine($PSScriptRoot, '..', 'templates', 'topic-check.yml'), [System.IO.Path]::Combine($Pack, $Workflow))
    $null = Update-RSSetupFlow -Path $Pack -Create -Change { param($Flow) $Flow['pending'] = [ordered]@{ name = $Name } }

    # sources/ holds other people's documents, so it is its own repository and the pack never tracks a file in it (ADR-0003 section 2).
    $Sources = [System.IO.Path]::Combine($Pack, 'sources')
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Sources, '.gitignore'), "*.tmp`n", $Utf8)
    # _index.json is rebuilt from the documents, so it is not kept in history (t/3231).
    [System.IO.File]::AppendAllText([System.IO.Path]::Combine($Sources, '.gitignore'), "/_index.json`n", $Utf8)
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Sources, '.gitattributes'), "* text=auto eol=lf`n", $Utf8)
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Sources, 'README.md'), "# $Name sources`n`nThis repository holds other people's documents. Keep it private.`n", $Utf8)

    # --template= keeps the user's init.templateDir (hooks, config) out of the pack. From here on every git call checks the pack first.
    foreach ($Repository in $Pack, $Sources) {
        $Init = Invoke-RSGitProcess -Arguments @('init', "--template=$(Get-RSPackGitEmptyDir)", '--initial-branch=main', '--', $Repository)
        if ($Init.ExitCode -ne 0) {
            Stop-RSTopic -Code 'Internal' -Goal "Create the topic '$Name'" -Problem "git init failed: $($Init.Error.Trim())" -Location 'New-RSTopicPack' -NextSteps @("Delete '$Pack' and try again")
        }
    }
    # Paths are named, never '.', so the pack's commit cannot take in the sources repository.
    $PackFiles = @('.gitattributes', '.gitignore', 'README.md', 'TAXONOMY_VERSION', 'setup/flow.json', 'wording/wording.json', $ConflictsFile, $Workflow) +
        @($script:RSPackFolders | Where-Object { $_ -notin 'setup', 'sources' } | ForEach-Object { "$_/.gitkeep" })
    $Commit = Save-RSPackCommit -Path $Pack -Files $PackFiles -Message 'Create the topic pack'
    $SourcesCommit = Save-RSPackCommit -Path $Sources -Files @('.gitattributes', '.gitignore', 'README.md') -Message 'Create the sources repository'
    [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicPack'; Path = $Pack; Name = $Name; Commit = $Commit.Commit; SourcesCommit = $SourcesCommit.Commit; Note = $Commit.Note }
}

function Get-RSTopicFolder {
    <#
    .SYNOPSIS
        The topic pack a folder is in, or ''. Git in a topic pack runs only through Invoke-RSTopicGit.
    .DESCRIPTION
        A topic pack is a folder with setup/flow.json or topic.json. Whoever sends a folder chooses its files, so either one is
        enough. -PlainGitRoot names the one exception, the configured AI topic data root (and its git worktrees).
    .PARAMETER Path
        A folder inside or at the pack.
    .PARAMETER PlainGitRoot
        The data root whose git is run as it is.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path, [AllowEmptyString()][string]$PlainGitRoot = '')
    Set-StrictMode -Version Latest
    $Trim = { param($Value) [System.IO.Path]::GetFullPath($Value).TrimEnd('\', '/') }
    $Plain = if ($PlainGitRoot) { & $Trim $PlainGitRoot } else { '' }
    $Folder = & $Trim $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    while ($Folder) {
        if ([System.IO.File]::Exists([System.IO.Path]::Combine($Folder, 'topic.json')) -or [System.IO.File]::Exists([System.IO.Path]::Combine($Folder, 'setup', 'flow.json'))) {
            if ($Plain -and (Test-RSSameRepository -Folder $Folder -Root $Plain)) { return '' }
            return $Folder
        }
        $Folder = [System.IO.Path]::GetDirectoryName($Folder)
    }
    ''
}

function Test-RSSameRepository {
    # $true when Folder is Root, or a git worktree Root's repository itself lists. A .git file alone proves nothing: its author
    # writes it, so the entry inside Root's .git must point back.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Folder, [Parameter(Mandatory)][string]$Root)
    $Compare = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    if ($Folder.Equals($Root, $Compare)) { return $true }
    $Link = [System.IO.Path]::Combine($Folder, '.git')
    if (-not [System.IO.File]::Exists($Link)) { return $false }
    if ([System.IO.File]::ReadAllText($Link) -notmatch '^gitdir:\s*([^\r\n]+)') { return $false }
    $Entry = [System.IO.Path]::GetFullPath($Matches[1].Trim(), $Folder)
    $Listed = [System.IO.Path]::Combine($Root, '.git', 'worktrees') + [System.IO.Path]::DirectorySeparatorChar
    $Back = [System.IO.Path]::Combine($Entry, 'gitdir')
    $Entry.StartsWith($Listed, $Compare) -and [System.IO.File]::Exists($Back) -and
        [System.IO.Path]::GetFullPath([System.IO.File]::ReadAllText($Back).Trim()).Equals([System.IO.Path]::GetFullPath($Link), $Compare)
}

function Invoke-RSTopicGit {
    <#
    .SYNOPSIS
        Runs one git command in a topic repository (the pack, or its sources/ folder), after checking it against the git policy.
    .DESCRIPTION
        A refused folder throws (GitRefused) and no git runs in it. Returns ExitCode, Output and Error.
    .PARAMETER Path
        The repository's root folder.
    .PARAMETER Arguments
        The git arguments.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string[]]$Arguments)
    Set-StrictMode -Version Latest
    Invoke-RSPackGit -Path $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path) -Arguments $Arguments
}

function Save-RSPackCommit {
    # Commits the named paths. No git user name: nothing is committed and Note says so.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string[]]$Files, [Parameter(Mandatory)][string]$Message)
    $User = Invoke-RSPackGit -Path $Path -Arguments @('config', '--get', 'user.name')
    $Email = Invoke-RSPackGit -Path $Path -Arguments @('config', '--get', 'user.email')
    if ($User.ExitCode -ne 0 -or $Email.ExitCode -ne 0) {
        Write-Warning "RosettaStone: git has no user name or email set, so '$Message' was saved but not committed."
        return @{ Commit = $null; Note = 'Saved, but not committed: git has no user name or email set on this machine.' }
    }
    $changeCheck = Test-RSTopicChange -Path $Path -Files $Files
    # A commit is refused only for an error in a file it saves (the secret scan reads only those, and adds ':<line>' to the path).
    # An error elsewhere in the pack must not block this save; warnings never block one.
    $saved = @($Files | ForEach-Object { $_ -replace '[\\]', '/' })
    $errors = @($changeCheck.Findings | Where-Object Severity -EQ 'error')
    $refusing = @($errors | Where-Object { ($_.Path -replace ':\d+$', '') -in $saved })
    $noted = @($errors | Where-Object { $_ -notin $refusing })
    if ($noted.Count -gt 0) {
        Write-Warning "RosettaStone: the pack has $($noted.Count) problem(s) that did not stop this save. Run Test-RSTopicChange -Path '$Path' to list them."
    }
    if ($refusing.Count -gt 0) {
        $quoted = @($saved | ForEach-Object { "'$($_ -replace "'", "''")'" })
        $safeFindings = @($refusing | ForEach-Object { "$($_.Path): $($_.Message)" }) -join '; '
        throw (New-RSActionableError -Goal "Commit the topic change '$Message'" `
            -Problem "The topic change check found $($refusing.Count) problem(s): $safeFindings" `
            -Location 'Save-RSPackCommit' `
            -NextSteps @(
                'What you approved is saved in the files but not committed. Fix the listed files.',
                "Check them: Test-RSTopicChange -Path '$Path'",
                "Then commit them: git -c core.hooksPath=/dev/null -c core.fsmonitor=false -C '$Path' add -- $($quoted -join ' ')",
                "git -c core.hooksPath=/dev/null -c core.fsmonitor=false -C '$Path' commit -m '$($Message -replace "'", "''")' -- $($quoted -join ' ')"))
    }
    $Add = Invoke-RSPackGit -Path $Path -Arguments (@('add', '--') + $Files)
    $Run = if ($Add.ExitCode -eq 0) { Invoke-RSPackGit -Path $Path -Arguments (@('-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', $Message, '--') + $Files) } else { $Add }
    if ($Run.ExitCode -ne 0) {
        Write-Warning "RosettaStone: git could not commit '$Message': $($Run.Error.Trim())"
        return @{ Commit = $null; Note = 'Saved, but not committed: git reported an error.' }
    }
    $Head = Invoke-RSPackGit -Path $Path -Arguments @('rev-parse', 'HEAD')
    @{ Commit = $Head.Output.Trim(); Note = '' }
}

function Get-RSTopicPack {
    <#
    .SYNOPSIS
        Says what a folder is: a topic still being set up (InSetup), a finished topic pack (Ready), broken, or not a pack. Writes nothing.
    .PARAMETER Path
        The folder.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path)
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path).TrimEnd('\', '/')
    $State = { param($Kind, $TopicId, $Name, $TaxonomyDir, $Reason)
        [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicPackState'; Path = $Pack; State = $Kind; TopicId = $TopicId; Name = $Name; TaxonomyDir = $TaxonomyDir; Reason = $Reason } }

    $Flow = $null
    $FlowProblem = ''
    try { $Flow = Read-RSSetupFlow -Path $Pack }
    catch { $FlowProblem = ($_.Exception.Message -split "`n" | Where-Object { $_ -match 'Error:' } | Select-Object -First 1) -replace '^\s*Error:\s*', '' }

    $Linked = Get-RSPackLinkedFolder -Pack $Pack
    if ($Linked) { return (& $State 'Broken' '' '' 'taxonomy' "Its '$Linked' folder is a link, so writes to it would land outside the topic.") }

    $ManifestFile = [System.IO.Path]::Combine($Pack, 'topic.json')
    if (-not [System.IO.File]::Exists($ManifestFile)) {
        if ($FlowProblem) { return (& $State 'Broken' '' '' 'taxonomy' $FlowProblem) }
        if ($null -eq $Flow) { return (& $State 'NotAPack' '' '' 'taxonomy' 'The folder has neither topic.json nor setup/flow.json.') }
        # Stage 3 writes topic.json before it marks itself approved, so an approved stage 3 without one is damage.
        if ($Flow['stages'].Contains('3') -and $Flow['stages']['3']['state'] -ceq 'approved') { return (& $State 'Broken' '' '' 'taxonomy' 'Stage 3 is approved but topic.json is absent.') }
        $Pending = if ($Flow.Contains('pending')) { $Flow['pending'] } else { @{} }
        return (& $State 'InSetup' ([string]$Pending['topicId']) ([string]$Pending['name']) 'taxonomy' '')
    }
    try {
        $Manifest = ConvertFrom-RSTopicJson -Json ([System.IO.File]::ReadAllText($ManifestFile))
        $Check = Test-RSTopicManifest -Manifest $Manifest
    }
    catch { return (& $State 'Broken' '' '' 'taxonomy' "topic.json cannot be read: $($_.Exception.Message)") }
    if (-not $Check.Ok) { return (& $State 'Broken' '' '' 'taxonomy' "topic.json is not valid: $(@($Check.Issues | Select-Object -First 3 | ForEach-Object { $_.Message }) -join '; ')") }
    # A bad progress file never locks a person out of a finished topic.
    if ($FlowProblem) { Write-Warning "RosettaStone: the setup progress of '$Pack' cannot be read, so it is not shown: $FlowProblem" }
    & $State 'Ready' ([string]$Manifest['topic']['id']) ([string]$Manifest['topic']['name']) (Get-RSTaxonomyRelativeDir -Manifest $Manifest) ''
}

function Lock-RSTopicStage {
    <#
    .SYNOPSIS
        Holds a stage for a paid run, so a second run of it, and edits of its draft, are refused (Busy) until Unlock-RSTopicStage.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage)
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    $File = Get-RSStageLockPath -Path $Pack -Stage $Stage
    if (-not (Lock-RSFile -File $File)) {
        Stop-RSTopic -Code 'Busy' -Goal "Run stage $Stage" -Problem "Stage $Stage of this topic is already running in another window." -Location 'Lock-RSTopicStage' -NextSteps @('Wait for that run to finish')
    }
    $script:RSTopicStageLocks[$File] = $true
}

function Unlock-RSTopicStage {
    <#
    .SYNOPSIS
        Releases a stage this session holds. A stage this session does not hold is left alone.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage)
    Set-StrictMode -Version Latest
    $File = Get-RSStageLockPath -Path $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path) -Stage $Stage
    if ($script:RSTopicStageLocks.ContainsKey($File)) {
        Remove-RSFileLock -File $File
        $script:RSTopicStageLocks.Remove($File)
    }
}

function Get-RSTopicFlow {
    <#
    .SYNOPSIS
        Reads a pack's setup/flow.json as a hashtable; $null when the pack has none. An invalid file throws (InvalidPack).
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)
    Set-StrictMode -Version Latest
    Read-RSSetupFlow -Path $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
}

function Add-RSTopicStageCost {
    <#
    .SYNOPSIS
        Adds a model call's count and cost to a stage's totals. Call it after every call, failed ones too.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [ValidateRange(0, [int]::MaxValue)][int]$Calls = 1, [Parameter(Mandatory)][ValidateRange(0, [double]::MaxValue)][double]$CostUsd
    )
    Set-StrictMode -Version Latest
    $null = Update-RSSetupFlow -Path $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path) -Change {
        param($Flow)
        $Entry = Get-RSSetupStage -Flow $Flow -Stage $Stage
        $Entry['calls'] = [long]$Entry['calls'] + $Calls
        $Entry['costUsd'] = [double]$Entry['costUsd'] + $CostUsd
    }
}

function Save-RSTopicDraft {
    <#
    .SYNOPSIS
        Saves a person's working draft of one stage into setup/flow.json.
    .DESCRIPTION
        Refused with Busy while a run holds the stage, and with Changed when the stored draft was saved after the one -DraftUpdatedAt
        names (the app and a terminal both had the stage open).
    .PARAMETER Path
        The topic pack.
    .PARAMETER Stage
        The stage, 1 to 9.
    .PARAMETER Draft
        The draft. It carries its own schemaVersion.
    .PARAMETER DraftUpdatedAt
        The draftUpdatedAt the caller started from; empty when the stage had no draft.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Draft,
        [AllowEmptyString()][string]$DraftUpdatedAt = ''
    )
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    if (-not $Draft.Contains('schemaVersion')) {
        Stop-RSTopic -Code 'InvalidInput' -Goal "Save the stage $Stage draft" -Problem 'The draft has no schemaVersion.' -Location 'Save-RSTopicDraft' -NextSteps @('Add schemaVersion = 1 to the draft')
    }
    if (-not $PSCmdlet.ShouldProcess($Pack, "save the stage $Stage draft")) { return }
    if (Test-RSStageRunning -Path $Pack -Stage $Stage) {
        Stop-RSTopic -Code 'Busy' -Goal "Save the stage $Stage draft" -Problem "Stage $Stage is running, so its draft can't be edited now." -Location 'Save-RSTopicDraft' -NextSteps @('Wait for the run to finish')
    }
    # The caller's time and the stored one are compared as instants, so 'Z' and fraction spellings of one time are equal.
    $Instant = { param($Value) if ($null -eq $Value -or "$Value" -eq '') { $null } elseif ($Value -is [datetime]) { $Value.ToUniversalTime() } else { [datetimeoffset]::Parse("$Value", [cultureinfo]::InvariantCulture).UtcDateTime } }
    $Started = & $Instant $DraftUpdatedAt
    $Stamp = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
    $Flow = Update-RSSetupFlow -Path $Pack -Change {
        param($Flow)
        $Entry = Get-RSSetupStage -Flow $Flow -Stage $Stage
        $Stored = & $Instant $(if ($Entry.Contains('draftUpdatedAt')) { $Entry['draftUpdatedAt'] })
        if ($null -ne $Stored -and ($null -eq $Started -or $Stored -ne $Started)) {
            Stop-RSTopic -Code 'Changed' -Goal "Save the stage $Stage draft" -Problem 'This draft was saved from somewhere else after you opened it, so yours was not saved over it.' -Location 'Save-RSTopicDraft' -NextSteps @('Open the stage again and redo your change')
        }
        $Entry['draft'] = $Draft
        $Entry['draftUpdatedAt'] = $Stamp
        if ($Entry['state'] -ceq 'not_started') { $Entry['state'] = 'in_progress' }
    }
    [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicDraftSaved'; Path = $Pack; Stage = $Stage; Revision = [long]$Flow['revision']; DraftUpdatedAt = $Stamp }
}
