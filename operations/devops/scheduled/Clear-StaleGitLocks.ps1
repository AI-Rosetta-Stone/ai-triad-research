# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2118 (Lead p/233#1257, #1259): a git killed at its time bound leaves its lock files behind. 2026-12-12 12:03:05Z: the drift tick's `git checkout --detach origin/main` was killed at 9 s and left
# .git/worktrees/budget-report/AUTO_MERGE.lock, and the shared repo's .git/packed-refs.lock appeared the same minute; the t/2043 heal knew only index.lock, so its own `checkout -f` failed on AUTO_MERGE.lock
# and every ref-updating git failed for everyone until a person removed packed-refs.lock.
#
# Clear-StaleGitLocks removes, from the git directories of ONE linked worktree (the task's own), every file that looks like a killed git's leftover and nothing else:
#   - the name ends in .lock, the file is ZERO bytes (a real lock being written is not empty for long; a non-empty one is never touched);
#   - it was last written at least MinAgeMinutes (10) ago;
#   - NO git process is alive that STARTED BEFORE it was last written (such a process could still own it; one started later cannot have created it). If the git processes cannot be listed, or a
#     start time is unknown, NOTHING is removed (fail closed);
#   - it sits in the worktree's own git directory (top level) or in the COMMON git directory: top level, refs\**, and other worktrees' git directories (worktrees\<name>\ top level). objects\ and logs\ are never entered.
# Only a LINKED worktree (a .git FILE naming its git directory, which has a commondir) is ever the anchor: a directory .git, as the shared checkout has, is refused. Every removal is logged with its path, size and time.
# The delete (t/2971#17, #19): a lock is removed only through ONE handle that was opened with no sharing and on which its size, age and the live-git rule were judged again; never by path. While it is
# held nobody can delete, rename or replace the file. The listing checks before it only skip locks that are clearly not stale, so that an active lock is never opened. If the helper cannot be
# compiled, or any call fails, nothing is removed. LIMITS: Windows only (elsewhere nothing is removed); the repository is ASSUMED to be on a LOCAL NTFS volume, which is not checked, so anyone who moves it to another filesystem re-checks this first (TL ruling t/2971#24); file and process timestamps are trusted; a program other than git that creates a
# lock, closes it and leaves it empty for 10 minutes is not recognised.
# This file is installed next to the wrappers (Install-ScheduledTaskScripts.ps1) and dot-sourced by their Invoke-StaleLockSweep and Repair-KilledWorktree (Remove-KilledGitLock).

function Get-GitProcessStarts {
    # { Start = <utc datetime>; Line = <command line> } per live git process, or $null when they cannot be listed (non-Windows included: a process start time is not read there, so nothing is removed).
    try {
        if (-not $IsWindows) { return $null }
        return ,@(Get-CimInstance -ClassName Win32_Process -Filter "Name LIKE 'git%'" -ErrorAction Stop | ForEach-Object { [pscustomobject]@{ Start = $_.CreationDate.ToUniversalTime(); Line = [string]$_.CommandLine } })
    } catch { return $null }
}

function Get-StaleLockGitDirs {
    param([string]$Dir)
    $dotGit = [IO.Path]::Combine($Dir, '.git')
    if (-not (Test-Path -LiteralPath $dotGit -PathType Leaf)) { return $null }
    $first = Get-Content -LiteralPath $dotGit -TotalCount 1 -ErrorAction SilentlyContinue
    if ($first -notmatch '^gitdir:\s*(.+?)\s*$') { return $null }
    $p = $Matches[1]
    $gitDir = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($p)) { $p } else { [IO.Path]::Combine($Dir, $p) })).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $gitDir -PathType Container)) { return $null }
    $cdFile = Join-Path $gitDir 'commondir'
    if (-not (Test-Path -LiteralPath $cdFile -PathType Leaf)) { return $null }
    $c = (Get-Content -LiteralPath $cdFile -TotalCount 1 -ErrorAction SilentlyContinue)
    if (-not $c) { return $null }
    $common = [IO.Path]::GetFullPath($(if ([IO.Path]::IsPathRooted($c)) { $c } else { [IO.Path]::Combine($gitDir, $c) })).TrimEnd('\', '/')
    if (-not (Test-Path -LiteralPath $common -PathType Container)) { return $null }
    [pscustomobject]@{ GitDir = $gitDir; Common = $common }
}

function Initialize-StaleLockDelete {
    if ('AiTriad.StaleLockFile' -as [type]) { return }
    Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace AiTriad {
    public static class StaleLockFile {
        [StructLayout(LayoutKind.Sequential)]
        public struct Info {
            public uint Attributes; public uint CreatedLow, CreatedHigh, AccessedLow, AccessedHigh, WrittenLow, WrittenHigh;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetFileInformationByHandle(SafeFileHandle handle, int infoClass, ref byte info, uint size);
        // DELETE | GENERIC_READ, share nothing, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT
        public static SafeFileHandle Open(string path) {
            SafeFileHandle h = CreateFileW(path, 0x80010000u, 0, IntPtr.Zero, 3, 0x00200000u, IntPtr.Zero);
            if (h.IsInvalid) throw new Win32Exception(Marshal.GetLastWin32Error());
            return h;
        }
        public static Info Read(SafeFileHandle handle) {
            Info i;
            if (!GetFileInformationByHandle(handle, out i)) throw new Win32Exception(Marshal.GetLastWin32Error());
            return i;
        }
        // FileDispositionInfo: the file goes when the handle is closed
        public static void MarkForDelete(SafeFileHandle handle) {
            byte delete = 1;
            if (!SetFileInformationByHandle(handle, 4, ref delete, 1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        }
    }
}
'@
}

# Deletes the lock through its own exclusive handle and returns @{ Why = $null; Written; AgeMinutes } as read from THAT handle, else @{ Why } naming why it was left. Any failed call throws; nothing
# is removed then. -WhileHeld is for tests.
function Remove-StaleLockFile {
    param([string]$Path, [datetime]$Now, [int]$MinAgeMinutes, [datetime[]]$GitStarts, [scriptblock]$WhileHeld)
    $full = if ($Path -match '^[A-Za-z]:\\') { '\\?\' + $Path } else { $Path }
    $handle = [AiTriad.StaleLockFile]::Open($full)
    try {
        $i = [AiTriad.StaleLockFile]::Read($handle)
        if ($i.Attributes -band 0x410) { return @{ Why = 'it is a directory or a reparse point' } }
        if ($i.SizeHigh -ne 0 -or $i.SizeLow -ne 0) { return @{ Why = ('it is {0} bytes, not empty' -f (([long]$i.SizeHigh -shl 32) + $i.SizeLow)) } }
        $written = [datetime]::FromFileTimeUtc(([long]$i.WrittenHigh -shl 32) -bor [long]$i.WrittenLow)
        $ageMin = ($Now.ToUniversalTime() - $written).TotalMinutes
        if ($ageMin -lt $MinAgeMinutes) { return @{ Why = ('written {0:0.#} min ago (under {1} min, or in the future)' -f $ageMin, $MinAgeMinutes) } }
        $owner = @($GitStarts | Where-Object { $_ -le $written })
        if ($owner.Count) { return @{ Why = ('{0} git process(es) started before it was last written ({1:o}) and may still own it' -f $owner.Count, $written) } }
        if ($WhileHeld) { & $WhileHeld $Path }
        [AiTriad.StaleLockFile]::MarkForDelete($handle)
        return @{ Why = $null; Written = $written; AgeMinutes = $ageMin }
    } finally { $handle.Dispose() }
}

# t/3066: the heal's delete of the index.lock left by a git the wrapper has just killed. The same single exclusive handle as the sweep, but no age or size rule (a git killed mid-write leaves a
# non-empty lock a moment old): the lock goes only if it is a plain file last written NOT AFTER the kill, judged on the handle that deletes it. The caller has already checked that no git names the
# worktree. Returns @{ Why; Newer; Written }. Throws when the file cannot be opened exclusively after -Tries (someone holds it) or a call fails; nothing is removed then.
function Remove-KilledGitLock {
    param([string]$Path, [datetime]$KillTime, [int]$Tries = 3, [int]$WaitMilliseconds = 500, [scriptblock]$WhileHeld)
    $kill = $KillTime.ToUniversalTime()
    # The wrappers are scheduled tasks on Windows. Elsewhere there is no share-mode handle to hold, so nothing is removed.
    if (-not $IsWindows) { return @{ Why = 'not Windows, so it cannot be held while it is checked and removed' } }
    Initialize-StaleLockDelete
    $full = if ($Path -match '^[A-Za-z]:\\') { '\\?\' + $Path } else { $Path }
    for ($try = 1; ; $try++) {
        try { $handle = [AiTriad.StaleLockFile]::Open($full); break }
        catch { if ($try -ge $Tries) { throw }; Start-Sleep -Milliseconds $WaitMilliseconds }   # a process just killed, or a scanner, can hold it for a moment
    }
    try {
        $i = [AiTriad.StaleLockFile]::Read($handle)
        if ($i.Attributes -band 0x410) { return @{ Why = 'it is a directory or a reparse point' } }
        $written = [datetime]::FromFileTimeUtc(([long]$i.WrittenHigh -shl 32) -bor [long]$i.WrittenLow)
        if ($written -gt $kill) { return @{ Why = 'newer than the kill'; Newer = $true; Written = $written } }
        if ($WhileHeld) { & $WhileHeld $Path }
        [AiTriad.StaleLockFile]::MarkForDelete($handle)
        return @{ Why = $null; Written = $written }
    } finally { $handle.Dispose() }
}

function Get-StaleLockCandidates {
    # Every *.lock file in the places a killed git leaves one. Never objects\ or logs\.
    # -Strict (t/2971, the fallback's proof that no lock is present): any directory that cannot be listed throws, and other worktrees' git directories are not listed.
    param([string]$GitDir, [string]$Common, [switch]$Strict)
    $onError = if ($Strict) { 'Stop' } else { 'SilentlyContinue' }
    $found = [System.Collections.Generic.List[IO.FileInfo]]::new()
    foreach ($d in @($GitDir, $Common) | Select-Object -Unique) { foreach ($f in @(Get-ChildItem -LiteralPath $d -Filter '*.lock' -File -Force -ErrorAction $onError)) { $found.Add($f) } }
    $refs = Join-Path $Common 'refs'
    if ($Strict -or (Test-Path -LiteralPath $refs -PathType Container)) { foreach ($f in @(Get-ChildItem -LiteralPath $refs -Filter '*.lock' -File -Force -Recurse -ErrorAction $onError)) { $found.Add($f) } }
    $wts = Join-Path $Common 'worktrees'
    if (-not $Strict -and (Test-Path -LiteralPath $wts -PathType Container)) {
        foreach ($w in @(Get-ChildItem -LiteralPath $wts -Directory -Force -ErrorAction SilentlyContinue)) { foreach ($f in @(Get-ChildItem -LiteralPath $w.FullName -Filter '*.lock' -File -Force -ErrorAction SilentlyContinue)) { $found.Add($f) } }
    }
    @($found | Sort-Object FullName -Unique)
}

function Clear-StaleGitLocks {
    param(
        [string]$Dir,
        [int]$MinAgeMinutes = 10,
        [datetime]$Now = [datetime]::UtcNow,
        [scriptblock]$GitProcesses = { Get-GitProcessStarts },
        [scriptblock]$Log = { param($m) Write-Host $m },
        [scriptblock]$WhileHeld
    )
    $dirs = Get-StaleLockGitDirs $Dir
    if (-not $dirs) { & $Log ('WARN: not sweeping stale git locks: {0} is not a linked worktree with a readable git directory and common directory' -f $Dir); return @() }
    $cands = @(Get-StaleLockCandidates -GitDir $dirs.GitDir -Common $dirs.Common)
    if ($cands.Count -eq 0) { return @() }
    $procs = & $GitProcesses
    if ($null -eq $procs) { & $Log ('WARN: not sweeping {0} lock file(s) under {1}: the git processes (and their start times) could not be listed, so a live git cannot be ruled out' -f $cands.Count, $dirs.Common); return @() }
    $starts = @(@($procs) | ForEach-Object { $_.Start })
    if (@($starts | Where-Object { $null -eq $_ }).Count) { & $Log 'WARN: not sweeping stale git locks: a git process has no readable start time'; return @() }
    try { if (-not $IsWindows) { throw 'not Windows' }; Initialize-StaleLockDelete }
    catch { & $Log ('WARN: not sweeping {0} lock file(s) under {1}: the delete helper is not available ({2})' -f $cands.Count, $dirs.Common, (($_.Exception.Message -split "`n")[0])); return @() }
    $removed = [System.Collections.Generic.List[string]]::new()
    foreach ($f in $cands) {
        $mt = $f.LastWriteTimeUtc
        if ($f.Length -ne 0) { & $Log ('WARN: left {0} alone: it is {1} bytes, not empty' -f $f.FullName, $f.Length); continue }
        $ageMin = ($Now.ToUniversalTime() - $mt).TotalMinutes
        if ($ageMin -lt $MinAgeMinutes) { & $Log ('WARN: left {0} alone: written {1:0.#} min ago (under {2} min)' -f $f.FullName, $ageMin, $MinAgeMinutes); continue }
        $owner = @($starts | Where-Object { $_ -le $mt })
        if ($owner.Count) { & $Log ('WARN: left {0} alone: {1} git process(es) started before it was last written ({2:o}) and may still own it' -f $f.FullName, $owner.Count, $mt); continue }
        try {
            $did = Remove-StaleLockFile -Path $f.FullName -Now $Now -MinAgeMinutes $MinAgeMinutes -GitStarts $starts -WhileHeld $WhileHeld
            if ($did.Why) { & $Log ('WARN: left {0} alone: {1}' -f $f.FullName, $did.Why); continue }
            $removed.Add($f.FullName)
            & $Log ('WARN: removed the stale git lock {0} (0 bytes, last written {1:o}, {2:0} min old; no git process started before it)' -f $f.FullName, $did.Written, $did.AgeMinutes)
        } catch { & $Log ('WARN: could not remove {0}: {1}' -f $f.FullName, (($_.Exception.Message -split "`n")[0])) }
    }
    return @($removed)
}
