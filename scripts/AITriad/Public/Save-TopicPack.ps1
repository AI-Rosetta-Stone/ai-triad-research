# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Save-TopicPack {
    <#
    .SYNOPSIS
        Saves everything changed in a new topic's folder in git: summaries, debates, edited ideas and documents.
    .DESCRIPTION
        For a topic made by setup, never the AI topic (t/3520). It commits the changed files of the topic folder,
        then of its sources/ repository, naming each file, and never pushes.

        A file is left out, and named in LeftOut, when the topic check finds an error in it (a key or password,
        for one), when it is over 100 MB, which GitHub refuses, or when it is a .json file that does not parse,
        as a file being written does not. The rest is saved. Deleted files are recorded and listed; if more
        than 10 are gone, nothing is saved, and nothing is saved if the check finds a key in a file that cannot
        be matched to a changed one.

        It refuses while a setup step is running. With nothing changed it commits nothing and says so.
    .PARAMETER Path
        The topic folder. The default is the open topic.
    .PARAMETER Message
        The commit message.
    .EXAMPLE
        Save-TopicPack -Path 'C:\Users\me\AI Triad topics\Energy policy'
    .OUTPUTS
        PSCustomObject { Path, Saved[], Deleted[], LeftOut[] { Path, Reason }, Commit, SourcesCommit, Note }
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Position = 0)][string]$Path,
        [ValidateNotNullOrEmpty()][string]$Message = 'Save the work in this topic'
    )
    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'
    $maxDeleted = 10
    $maxBytes = 100MB   # GitHub refuses a push holding a bigger file, and every push after it.

    $root = if ($Path) { $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path) } else { [string](Get-DataRoot) }
    $root = [System.IO.Path]::GetFullPath($root).TrimEnd('\', '/')
    $goal = "Save the work in the topic folder '$root'"
    $refuse = {
        param($Problem, $Next)
        New-ActionableError -AsErrorRecord -Goal $goal -Problem $Problem -Location 'Save-TopicPack' -NextSteps @($Next)
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root 'setup' 'flow.json') -PathType Leaf)) {
        throw (& $refuse 'The folder is not a topic made by setup: it has no setup/flow.json.' 'Name the folder of a topic created with New-TopicPack. The AI topic is saved through pull requests, not with this command.')
    }
    $manifest = Join-Path $root 'topic.json'
    $topicId = if (Test-Path -LiteralPath $manifest -PathType Leaf) {
        try { [string](Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json).topic.id } catch { Write-Verbose "Save-TopicPack: topic.json does not parse, so it is left out below: $($_.Exception.Message)"; '' }
    }
    if ($topicId -ceq 'ai-policy') { throw (& $refuse 'This is the AI topic, which this command never saves.' 'Name the folder of a topic created with New-TopicPack.') }

    $repositories = @([pscustomobject]@{ Folder = $root; Prefix = '' })
    $sources = Join-Path $root 'sources'
    if (Test-Path -LiteralPath (Join-Path $sources '.git')) { $repositories += [pscustomobject]@{ Folder = $sources; Prefix = 'sources/' } }
    elseif (Test-Path -LiteralPath $sources -PathType Container) { Write-Warning "Save-TopicPack: '$sources' is not a git repository, so the documents are not saved." }

    $running = [System.Collections.Generic.List[int]]::new()
    try {
        # Holding every stage refuses while one runs, and keeps one from starting while the files are read.
        foreach ($stage in 1..9) { Lock-RSTopicStage -Path $root -Stage $stage; $running.Add($stage) }

        $leftOut = [System.Collections.Generic.List[pscustomobject]]::new()
        $plans = foreach ($repository in $repositories) {
            $status = Invoke-RSTopicGit -Path $repository.Folder -Arguments @('status', '--porcelain', '-z', '--untracked-files=all', '--no-renames')
            if ($status.ExitCode -ne 0) { throw (& $refuse "git status failed in '$($repository.Folder)': $("$($status.Error)".Trim())" 'Fix what git reports, then run the command again.') }
            $changed = [System.Collections.Generic.List[pscustomobject]]::new()
            $deleted = [System.Collections.Generic.List[string]]::new()
            foreach ($entry in "$($status.Output)".Split([char]0, [System.StringSplitOptions]::RemoveEmptyEntries)) {
                $code = $entry.Substring(0, 2)
                $file = $entry.Substring(3)
                $name = "$($repository.Prefix)$file"
                # Local logs and rebuilt files, which topics made before they were ignored still show.
                if ($name -cin 'data-writes.jsonl', 'sources/_index.json') { continue }
                if ($file.EndsWith('/')) { $leftOut.Add([pscustomobject]@{ Path = $name; Reason = 'It is another git repository.' }); continue }
                if ($code -cin 'DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU') { $leftOut.Add([pscustomobject]@{ Path = $name; Reason = 'It has an unresolved merge conflict.' }); continue }
                $full = Join-Path $repository.Folder $file
                $exists = Test-Path -LiteralPath $full -PathType Leaf
                if (-not $exists -and $code[0] -ceq 'A') {
                    if ($WhatIfPreference) { continue }
                    # Staged and then removed: never committed, so unstaging it is all there is to do.
                    $null = Invoke-RSTopicGit -Path $repository.Folder -Arguments @('rm', '--cached', '--quiet', '--', $file)
                    continue
                }
                if (-not $exists) { $deleted.Add($file) }
                elseif ((Get-Item -LiteralPath $full -Force).Length -gt $maxBytes) {
                    $leftOut.Add([pscustomobject]@{ Path = $name; Reason = 'It is over 100 MB, which GitHub refuses to accept.' })
                    continue
                }
                elseif ([System.IO.Path]::GetExtension($file) -eq '.json') {
                    try { [System.Text.Json.JsonDocument]::Parse([System.IO.File]::ReadAllText($full)).Dispose() }
                    catch {
                        $leftOut.Add([pscustomobject]@{ Path = $name; Reason = 'It is not complete JSON. If it is being written, the next run saves it.' })
                        continue
                    }
                }
                $changed.Add([pscustomobject]@{ File = $file; Exists = $exists; Unstaged = $code[1] -cne ' ' })
            }
            # Not ForEach-Object File: that form is itself skipped under -WhatIf.
            $present = @(foreach ($item in $changed) { if ($item.Exists) { $item.File } })
            if ($present.Count) {
                $errors = @((Test-RSTopicChange -Path $repository.Folder -Files $present).Findings | Where-Object Severity -EQ 'error')
                foreach ($finding in $errors) {
                    $file = ([string]$finding.Path) -replace ':\d+$', ''
                    # Ignoring case: the check names a file as it is on disk, git as it was first saved.
                    $hit = @($changed | Where-Object { $_.File -ieq $file })
                    if (-not $hit.Count) {
                        # A key that cannot be tied to a file must not be passed over: that file could be committed.
                        if ($finding.Code -like 'secret_*' -or $finding.Code -eq 'private_key') {
                            throw (& $refuse "The check found a key, or could not read a file, at '$($repository.Prefix)$file', which matches no changed file. Nothing was saved." 'Look at that file, then run the command again. If its name looks right, report this as a fault in Save-TopicPack.')
                        }
                        continue
                    }
                    $leftOut.Add([pscustomobject]@{ Path = "$($repository.Prefix)$($hit[0].File)"; Reason = [string]$finding.Message })
                    foreach ($item in $hit) { $null = $changed.Remove($item) }
                }
            }
            [pscustomobject]@{ Repository = $repository; Changed = $changed; Deleted = $deleted }
        }

        $gone = @($plans | ForEach-Object { $plan = $_; $plan.Deleted | ForEach-Object { "$($plan.Repository.Prefix)$_" } })
        if ($gone.Count -gt $maxDeleted) {
            throw (& $refuse "$($gone.Count) saved files are gone, more than $maxDeleted, which looks like a fault and not an edit. Nothing was saved. The first of them: $(@($gone | Select-Object -First 10) -join ', ')" 'Restore them (git restore <file> in the folder), or, if they were meant to go, commit the removal with git yourself.')
        }

        $saved = [System.Collections.Generic.List[string]]::new()
        $commits = @{ '' = $null; 'sources/' = $null }
        foreach ($plan in $plans) {
            $folder = $plan.Repository.Folder
            $files = @(foreach ($item in $plan.Changed) { $item.File })
            if (-not $files.Count -or -not $PSCmdlet.ShouldProcess($folder, "commit $($files.Count) changed file(s)")) { continue }
            foreach ($setting in 'user.name', 'user.email') {
                if ((Invoke-RSTopicGit -Path $folder -Arguments @('config', '--get', $setting)).ExitCode -ne 0) {
                    throw (& $refuse 'git has no user name or email set on this machine, so nothing can be committed.' "Run: git config --global $setting <value>")
                }
            }
            # Batches, so many files stay under the command-line length limit.
            for ($at = 0; $at -lt $files.Count; $at += 100) {
                $batch = @($files[$at..([Math]::Min($at + 99, $files.Count - 1))])
                $add = @(foreach ($item in $plan.Changed) { if ($item.Unstaged -and $item.File -cin $batch) { $item.File } })
                $run = if ($add.Count) { Invoke-RSTopicGit -Path $folder -Arguments (@('--literal-pathspecs', 'add', '--') + $add) } else { @{ ExitCode = 0 } }
                if ($run.ExitCode -eq 0) {
                    $run = Invoke-RSTopicGit -Path $folder -Arguments (@('--literal-pathspecs', '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', $Message, '--') + $batch)
                }
                if ($run.ExitCode -ne 0) { throw (& $refuse "git could not commit in '$folder': $("$($run.Error)".Trim())" 'Fix what git reports, then run the command again.') }
                foreach ($file in $batch) { $saved.Add("$($plan.Repository.Prefix)$file") }
            }
            $commits[$plan.Repository.Prefix] = "$((Invoke-RSTopicGit -Path $folder -Arguments @('rev-parse', 'HEAD')).Output)".Trim()
        }
    }
    finally {
        foreach ($stage in $running) { Unlock-RSTopicStage -Path $root -Stage $stage }
    }

    foreach ($item in $leftOut) { Write-Warning "Save-TopicPack: left out '$($item.Path)': $($item.Reason)" }
    $note = if ($saved.Count) { "Saved $($saved.Count) file(s). Nothing was pushed." }
    elseif ($leftOut.Count) { 'Nothing was saved: every changed file was left out.' }
    elseif (@($plans | ForEach-Object { $_.Changed }).Count) { 'Nothing was saved.' }
    else { 'Nothing has changed, so there is nothing to save.' }
    Write-Host "  $note"
    [pscustomobject]@{
        Path          = $root
        Saved         = $saved.ToArray()
        Deleted       = @($gone | Where-Object { $_ -cin $saved })
        LeftOut       = $leftOut.ToArray()
        Commit        = $commits['']
        SourcesCommit = $commits['sources/']
        Note          = $note
    }
}
