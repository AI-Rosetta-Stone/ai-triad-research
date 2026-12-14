# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# One warning per process for each data root and conflicts directory the context cannot hold (PA t/2075#17).
$script:TopicContextConflictsWarned = [System.Collections.Generic.HashSet[string]]::new()

# The last context built, per data root (t/2205). A context is IMMUTABLE (read-only properties, a private manifest copy, facts keyed by the object), so one
# object can be handed to every caller while its inputs are the same. The key is every input the context is built from: the data root, topic.json's
# path, length, write time and SHA-256 (a rewrite within one timestamp tick is still seen), the sources root and the configured conflicts directory.
# Only a context that was BUILT is stored: a failure (a throw, an unreadable file) is never cached.
$script:TopicContextCache = @{}

function Get-TopicJsonFingerprint {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Path)
    # .NET calls, not cmdlets: this runs on every wrapped call (t/2205), and Test-Path / Get-Item / Get-FileHash cost about a millisecond between them.
    $Item = [System.IO.FileInfo]::new($Path)
    if (-not $Item.Exists) { return 'absent' }
    $Hash = [System.Convert]::ToHexString([System.Security.Cryptography.SHA256]::HashData([System.IO.File]::ReadAllBytes($Path)))
    "$($Item.FullName)|$($Item.Length)|$($Item.LastWriteTimeUtc.Ticks)|$Hash"
}

function Get-AITriadTopicContext {
    <#
    .SYNOPSIS
        The AI pack's RosettaStone topic context: the ONLY place AITriad turns its environment (data root, sources root, topic.json) into a context (t/2075, PA t/1948#4).
    .DESCRIPTION
        RosettaStone reads no environment variable and no config file, so the wrapper builds the context and passes it in as -TopicContext.
        The manifest comes from Get-AITriadTopicManifestForRead (never throws; an absent topic.json is the built-in pack with one WARN, a
        present but invalid one is the built-in pack with an ERROR record, TL t/1973#3). Validity is a PROPERTY of the context (IsValid,
        ValidityProblem), never a switch: a context that came from an invalid topic.json is returned INVALID, a platform command that
        writes refuses it, and a read uses the built-in manifest. AITriad never calls Use-RSTopic, so this does not set the session default.
    .PARAMETER DataRoot
        The data root (default: Get-DataRoot).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$DataRoot)
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Path = Join-Path $DataRoot 'topic.json'
    $Sources = try { Get-SourcesDir } catch { Write-Warning "Get-AITriadTopicContext: the sources root could not be resolved ($($_.Exception.Message)); the context has no SourcesRoot."; '' }
    $ConflictsFull = try { [System.IO.Path]::GetFullPath((Get-ConflictsDir)) } catch { $null }
    $CacheKey = "$DataRoot|$(Get-TopicJsonFingerprint -Path $Path)|$Sources|$ConflictsFull|$script:ModuleRoot"
    $Hit = $script:TopicContextCache[$DataRoot]
    if ($Hit -and $Hit.Key -eq $CacheKey) { return $Hit.Context }
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $Problem = ''
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        try { $null = Get-AITriadTopicManifest -DataRoot $DataRoot -WarningAction SilentlyContinue }
        catch {
            $Problem = (($_.Exception.Message -split "`n" | Where-Object { $_ -match 'Error:|Problem' } | Select-Object -First 1) -replace '^\s*', '')
            if (-not $Problem) { $Problem = "topic.json at '$Path' is invalid" }
        }
    }
    # The conflicts directory goes into the context RELATIVE to the data root (PA t/2075#17). .aitriad.json may name one outside the data root, or one the
    # pack pattern refuses: then the context is built without it (reads keep working; a command that needs it refuses), with ONE warning per process and directory.
    $ConflictsRel = ''
    if ($ConflictsFull) {
        $RootFull = [System.IO.Path]::GetFullPath($DataRoot).TrimEnd('\', '/')
        $Cmp = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
        if ($ConflictsFull.StartsWith($RootFull + [System.IO.Path]::DirectorySeparatorChar, $Cmp) -or $ConflictsFull.StartsWith($RootFull + '/', $Cmp)) {
            $ConflictsRel = $ConflictsFull.Substring($RootFull.Length + 1).Replace('\', '/')
        }
    }
    $Params = @{ Manifest = $Manifest; DataRoot = $DataRoot; SourcesRoot = [string]$Sources; PackRoot = $DataRoot; PromptRoot = (Join-Path $script:ModuleRoot 'Prompts'); ValidityProblem = $Problem }
    if ($ConflictsRel) {
        try { $Context = RosettaStone\New-RSTopicContext @Params -ConflictsDir $ConflictsRel; $script:TopicContextCache[$DataRoot] = @{ Key = $CacheKey; Context = $Context }; return $Context }
        catch { $Why = ($_.Exception.Message -split "`n" | Where-Object { $_ -match 'Error:' } | Select-Object -First 1) -replace '^\s*Error:\s*', '' }
    } else { $Why = "it is outside the data root '$DataRoot'" }
    if ($script:TopicContextConflictsWarned.Add("$DataRoot|$ConflictsFull")) {
        Write-Warning "Get-AITriadTopicContext: the conflicts directory '$ConflictsFull' cannot be part of the topic context ($Why); the context has no ConflictsDir, so a command that needs it (Update-TaxEmbeddings) refuses. Set conflicts_dir in .aitriad.json to a directory inside the data root."
    }
    $Context = RosettaStone\New-RSTopicContext @Params
    $script:TopicContextCache[$DataRoot] = @{ Key = $CacheKey; Context = $Context }
    $Context
}
