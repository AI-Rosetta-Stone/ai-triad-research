# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# ── Data path resolution ──
# Reads .aitriad.json to determine where data lives.
# Priority: $env:AI_TRIAD_DATA_ROOT > .aitriad.json > platform default

$script:DataConfig = $null
$script:DataConfigDir = $null   # directory where .aitriad.json was found

function Get-PlatformDataDir {
    <#
    .SYNOPSIS
        Returns the platform-appropriate default data directory for AITriad.
    #>
    if ($IsWindows) {
        return Join-Path (Join-Path $env:LOCALAPPDATA 'AITriad') 'data'
    }
    elseif ($IsMacOS) {
        return Join-Path (Join-Path (Join-Path (Join-Path $HOME 'Library') 'Application Support') 'AITriad') 'data'
    }
    else {
        # Linux — XDG Base Directory spec
        $XdgData = $env:XDG_DATA_HOME
        if ([string]::IsNullOrWhiteSpace($XdgData)) {
            $XdgData = Join-Path (Join-Path $HOME '.local') 'share'
        }
        return Join-Path (Join-Path $XdgData 'aitriad') 'data'
    }
}

function Initialize-DataConfig {
    if ($null -ne $script:DataConfig) { return }

    # Try to load .aitriad.json from repo root (dev), module root (PSGallery),
    # or the code repo found by walking up from $PWD
    $CodeRoot = Get-CodeRoot
    $ConfigPaths = @(
        (Join-Path $script:RepoRoot '.aitriad.json')
        (Join-Path $script:ModuleRoot '.aitriad.json')
    )
    if ($CodeRoot) {
        $ConfigPaths += (Join-Path $CodeRoot '.aitriad.json')
    }

    foreach ($ConfigPath in $ConfigPaths) {
        if (Test-Path $ConfigPath) {
            try {
                $script:DataConfig = Get-Content -Raw -Path $ConfigPath | ConvertFrom-Json
                $script:DataConfigDir = Split-Path $ConfigPath -Parent
                # Ensure data_root exists — PSGallery-built configs strip it
                if (-not ($script:DataConfig | Get-Member -Name 'data_root' -MemberType NoteProperty)) {
                    $DefaultRoot = if ($script:IsDevInstall) { '.' } else { Get-PlatformDataDir }
                    $script:DataConfig | Add-Member -NotePropertyName 'data_root' -NotePropertyValue $DefaultRoot
                }
                Write-Verbose "Data config: loaded from $ConfigPath"
                return
            }
            catch {
                Write-Warning "Failed to load .aitriad.json: $($_.Exception.Message)"
            }
        }
    }

    # Fallback defaults — use platform-specific data dir for PSGallery installs
    if ($script:IsDevInstall) { $DefaultRoot = '.' } else { $DefaultRoot = Get-PlatformDataDir }

    $script:DataConfig = [PSCustomObject]@{
        data_root     = $DefaultRoot
        taxonomy_dir  = 'taxonomy/Origin'
        sources_dir   = 'sources'
        summaries_dir = 'summaries'
        conflicts_dir = 'conflicts'
        debates_dir   = 'debates'
        queue_file    = '.summarise-queue.json'
        version_file  = 'TAXONOMY_VERSION'
    }
    Write-Verbose "Data config: using defaults (data_root=$DefaultRoot)"
}

function Get-CodeRoot {
    <#
    .SYNOPSIS
        Returns the resolved absolute path to the code repository root.
    .DESCRIPTION
        Priority: $env:AI_TRIAD_CODE_ROOT > walk up from $PWD for .aitriad.json >
        .aitriad.json code_root (relative to config location) > $script:RepoRoot.
        Needed when the module is installed outside the dev repo (e.g. PSGallery)
        but Electron apps still live in the original repo checkout.
    #>

    # 1. Env var takes highest priority
    if (-not [string]::IsNullOrWhiteSpace($env:AI_TRIAD_CODE_ROOT)) {
        $Resolved = Resolve-Path $env:AI_TRIAD_CODE_ROOT -ErrorAction SilentlyContinue
        if ($Resolved) { return $Resolved.Path }
        return $env:AI_TRIAD_CODE_ROOT
    }

    # 2. If we're in a dev install, RepoRoot is already the code repo
    if ($script:IsDevInstall) {
        return $script:RepoRoot
    }

    # 2b. Check code_root from bundled .aitriad.json (read directly to avoid circular call with Initialize-DataConfig)
    $BundledConfig = Join-Path $script:ModuleRoot '.aitriad.json'
    if (Test-Path $BundledConfig) {
        try {
            $Cfg = Get-Content -Raw -Path $BundledConfig | ConvertFrom-Json
            if ($Cfg.PSObject.Properties['code_root'] -and $Cfg.code_root -and (Test-Path $Cfg.code_root)) {
                return $Cfg.code_root
            }
        } catch { }
    }

    # 3. Walk up from $PWD looking for .aitriad.json (user is likely cd'd into repo)
    $Dir = (Get-Location).Path
    while ($Dir) {
        $Candidate = Join-Path $Dir '.aitriad.json'
        if (Test-Path $Candidate) {
            return $Dir
        }
        $Parent = Split-Path $Dir -Parent
        if ($Parent -eq $Dir) { break }
        $Dir = $Parent
    }

    # 4. For dev installs, the repo root IS the code root
    if ($script:IsDevInstall) {
        return $script:RepoRoot
    }

    # 5. PSGallery install — code root is unknown; return $null so callers
    #    can provide an actionable error instead of a confusing path.
    return $null
}

function Get-DataRoot {
    <#
    .SYNOPSIS
        Returns the resolved absolute path to the data root directory.
    .PARAMETER IgnoreEnvOverride
        Resolve as if $env:AI_TRIAD_DATA_ROOT were unset: the configured (.aitriad.json / fallback)
        root. The test-run write check protects THIS root (t/4454), so a test that points the env
        var at a temp dir writes freely, and one that points it at the real root is still caught.
    #>
    param([switch]$IgnoreEnvOverride)
    Initialize-DataConfig

    # Env var takes highest priority
    if (-not $IgnoreEnvOverride -and -not [string]::IsNullOrWhiteSpace($env:AI_TRIAD_DATA_ROOT)) {
        $Resolved = Resolve-Path $env:AI_TRIAD_DATA_ROOT -ErrorAction SilentlyContinue
        if ($Resolved) { return $Resolved.Path }
        return $env:AI_TRIAD_DATA_ROOT
    }

    $Root = $script:DataConfig.data_root
    if ([System.IO.Path]::IsPathRooted($Root)) {
        return [System.IO.Path]::GetFullPath($Root)
    }
    # Resolve relative to the TRUE main-checkout root (t/3869), not $script:DataConfigDir
    # directly — $script:DataConfigDir is wherever .aitriad.json was found, which for a
    # NESTED worktree (.worktrees/<x>) is the worktree's own directory, one level too deep
    # for a sibling-relative path like "../ai-triad-data" (confirmed empirically: resolved
    # to "<nested-worktree>/../ai-triad-data", which doesn't exist). Get-WorktreeMainRoot
    # uses `git rev-parse --git-common-dir`, correct for nested AND sibling worktrees;
    # falls back to the pre-t/3869 behaviour when unresolvable (non-git / PSGallery installs).
    # Normalize via GetFullPath so the returned path has no embedded '..' segments —
    # fine for file I/O but breaks path-string comparisons (mirrors Get-SourcesDir; t/2007).
    $MainRoot = Get-WorktreeMainRootCached -Path $script:RepoRoot
    if ($MainRoot) { $Anchor = $MainRoot }
    elseif ($script:DataConfigDir) { $Anchor = $script:DataConfigDir }
    else { $Anchor = Get-CodeRoot }
    return [System.IO.Path]::GetFullPath((Join-Path $Anchor $Root))
}

# Get-WorktreeMainRoot runs `git rev-parse` (about 30 ms), and Get-DataRoot / Get-SourcesDir call it on every call. The main checkout of a path does not move
# during a session, so a found answer is kept per path for the life of the module (t/2205: a wrapped command asks for the topic context on each call).
$script:WorktreeMainRootCache = @{}
function Get-WorktreeMainRootCached {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path)
    if ($script:WorktreeMainRootCache.ContainsKey($Path)) { return $script:WorktreeMainRootCache[$Path] }
    $Root = Get-WorktreeMainRoot -Path $Path
    # Only a FOUND root is kept: 'unresolvable' (git missing, a transient failure) is asked again next time, as before (PA t/2205 note).
    if ($Root) { $script:WorktreeMainRootCache[$Path] = $Root }
    $Root
}

function Get-TaxonomyDir {
    <#
    .SYNOPSIS
        Returns the absolute path to the taxonomy directory (e.g. taxonomy/Origin).
    .PARAMETER ChildPath
        Optional child path to append (e.g. 'embeddings.json').
    .PARAMETER DataRoot
        Optional explicit data copy. The configured default remains Get-DataRoot.
    #>
    param([string]$ChildPath, [string]$DataRoot)
    Initialize-DataConfig
    $Dir = $script:DataConfig.taxonomy_dir
    $Root = if ($DataRoot) { [System.IO.Path]::GetFullPath($DataRoot) } else { Get-DataRoot }
    if ([System.IO.Path]::IsPathRooted($Dir) -and $DataRoot) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read a self-contained data copy' `
            -Problem "The configured taxonomy_dir '$Dir' is absolute and would bypass -DataRoot $DataRoot." `
            -Location 'Get-TaxonomyDir' -NextSteps @('Use a data copy with a relative taxonomy_dir, or read the configured data root without -DataRoot.'))
    }
    if ([System.IO.Path]::IsPathRooted($Dir)) { $Result = $Dir } else { $Result = Join-Path $Root $Dir }
    if ($ChildPath) { return Join-Path $Result $ChildPath }
    return $Result
}

function Get-ConfiguredSourcesRoot {
    <#
    .SYNOPSIS
        The separate sources checkout .aitriad.json names ("sources_root"), ignoring AI_TRIAD_SOURCES_ROOT; $null when it names none.
    #>
    Initialize-DataConfig
    if (-not $script:DataConfig.PSObject.Properties['sources_root'] -or [string]::IsNullOrWhiteSpace($script:DataConfig.sources_root)) { return $null }
    $Root = $script:DataConfig.sources_root
    if ([System.IO.Path]::IsPathRooted($Root)) { return $Root }
    # t/3869: same anchor fix as Get-DataRoot — see its comment for why
    # $script:DataConfigDir/$script:RepoRoot is the wrong depth from a nested worktree.
    $MainRoot = Get-WorktreeMainRootCached -Path $script:RepoRoot
    if ($MainRoot) { return [System.IO.Path]::GetFullPath((Join-Path $MainRoot $Root)) }
    if ($script:DataConfigDir) { return [System.IO.Path]::GetFullPath((Join-Path $script:DataConfigDir $Root)) }
    return [System.IO.Path]::GetFullPath((Join-Path $script:RepoRoot $Root))
}

function Get-SourcesDir {
    <#
    .SYNOPSIS
        Returns the absolute path to the sources directory.
    .PARAMETER DataRoot
        Optional explicit data copy for the legacy in-pack sources layout. When supplied,
        ambient AI_TRIAD_SOURCES_ROOT and sources_root are deliberately bypassed so the
        read cannot mix the copy with the configured source corpus.
    .DESCRIPTION
        Supports the sources repo separation (ai-triad-sources). Resolution order:
          1. $env:AI_TRIAD_SOURCES_ROOT (explicit override)
          2. .aitriad.json "sources_root" (separate sources repo path)
          3. .aitriad.json "sources_dir" relative to data_root (legacy: sources inside data repo)
    #>
    param([string]$DataRoot)
    Initialize-DataConfig

    if ($DataRoot) {
        $Dir = $script:DataConfig.sources_dir
        if ([System.IO.Path]::IsPathRooted($Dir)) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Read a self-contained data copy' `
                -Problem "The configured sources_dir '$Dir' is absolute and would bypass -DataRoot $DataRoot." `
                -Location 'Get-SourcesDir' -NextSteps @('Pass the separate source copy explicitly to the caller, or use a relative sources_dir.'))
        }
        return Join-Path ([System.IO.Path]::GetFullPath($DataRoot)) $Dir
    }

    # Priority 1: env var override
    $EnvRoot = [Environment]::GetEnvironmentVariable('AI_TRIAD_SOURCES_ROOT')
    if (-not [string]::IsNullOrWhiteSpace($EnvRoot)) {
        $Full = [System.IO.Path]::GetFullPath($EnvRoot)
        Assert-AITSourcesNotLinked -Path $Full
        return $Full
    }

    # Priority 2: sources_root in config (separate repo)
    $Configured = Get-ConfiguredSourcesRoot
    if ($Configured) { return $Configured }

    # Priority 3: legacy — sources_dir relative to data_root
    $Dir = $script:DataConfig.sources_dir
    if ([System.IO.Path]::IsPathRooted($Dir)) { return $Dir }
    $Root = if ($DataRoot) { [System.IO.Path]::GetFullPath($DataRoot) } else { Get-DataRoot }
    return Join-Path $Root $Dir
}

function Assert-AITSourcesNotLinked {
    # t/3174: a topic pack's sources/ that is a link would take document writes outside the topic.
    param([Parameter(Mandatory)][string]$Path)
    $Item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $Item -or -not $Item.LinkType) { return }
    $Parent = Split-Path -Parent $Path
    if ((RosettaStone\Get-RSTopicFolder -Path $Parent -PlainGitRoot (Get-DataRoot -IgnoreEnvOverride)) -ne $Parent.TrimEnd('\', '/')) { return }
    throw (New-ActionableError -AsErrorRecord -Goal 'Use the topic''s sources folder' -Problem "'$Path' is a link, so documents written to it would land outside the topic." `
        -Location 'Get-SourcesDir' -NextSteps @('Replace the link with a real folder'))
}

function Get-SummariesDir {
    param([string]$DataRoot)
    Initialize-DataConfig
    $Dir = $script:DataConfig.summaries_dir
    if ([System.IO.Path]::IsPathRooted($Dir) -and $DataRoot) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read a self-contained data copy' `
            -Problem "The configured summaries_dir '$Dir' is absolute and would bypass -DataRoot $DataRoot." `
            -Location 'Get-SummariesDir' -NextSteps @('Use a data copy with a relative summaries_dir, or read the configured data root without -DataRoot.'))
    }
    if ([System.IO.Path]::IsPathRooted($Dir)) { return $Dir }
    $Root = if ($DataRoot) { [System.IO.Path]::GetFullPath($DataRoot) } else { Get-DataRoot }
    return Join-Path $Root $Dir
}

function Get-ConflictsDir {
    Initialize-DataConfig
    $Dir = $script:DataConfig.conflicts_dir
    if ([System.IO.Path]::IsPathRooted($Dir)) { return $Dir }
    return Join-Path (Get-DataRoot) $Dir
}

function Get-DebatesDir {
    Initialize-DataConfig
    $Dir = $script:DataConfig.debates_dir
    if ([System.IO.Path]::IsPathRooted($Dir)) { return $Dir }
    return Join-Path (Get-DataRoot) $Dir
}

function Get-QueueFile {
    Initialize-DataConfig
    $File = $script:DataConfig.queue_file
    if ([System.IO.Path]::IsPathRooted($File)) { return $File }
    return Join-Path (Get-DataRoot) $File
}

function Get-VersionFile {
    Initialize-DataConfig
    $File = $script:DataConfig.version_file
    if ([System.IO.Path]::IsPathRooted($File)) { return $File }
    return Join-Path (Get-DataRoot) $File
}
