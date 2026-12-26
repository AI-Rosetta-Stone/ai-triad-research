# t/1595 (t/1592 item 3, PI: stop running out of disk): scratch auto-expiry. A scratch folder <Root>\<role>\<ticket> (Root is C:\tmp) whose newest file
# is over IdleDays (3) old is deleted, unless a KEEP file protects it. THIS SCRIPT DELETES DIRECTORIES, so it is built to refuse:
#   - REPORT-ONLY BY DEFAULT: without -Remove it lists what it WOULD delete (with sizes) and deletes nothing. -Remove is the explicit live mode.
#   - It only ever looks two levels down: <Root>\<role>\<ticket>. A <role> folder is one that holds a `.scratch-role` marker file, or that has no
#     files of its own and whose child folders ALL look like tickets (t<digits>...). Anything else directly under Root is LEGACY (flat) and is only
#     REPORTED to the TL, with sizes and each folder's owner, when the set changes and at most once every 7 days (t/3018); it is never deleted here.
#   - Never touched: a git worktree (a `.git` entry at its root or anywhere below it, or listed by `git worktree list`), a folder with a file modified
#     inside the idle window, a path that resolves outside Root, and any folder holding a link, junction or symlink (links are never followed; such a
#     folder is skipped with a WARN). When the ticket folder is itself a link, only the link is removed (never its target), and only when idle.
#   - KEEP: a file named KEEP, KEEP.txt, KEEP.md or KEEP.json at the ticket folder's root. Its expiry is a line `until: YYYY-MM-DD` (or a JSON "until").
#     A KEEP with no readable until date is honoured with a WARN (fail closed). A KEEP whose until date has passed is REPORTED (once per state change,
#     to the TL with -Notify) and is NOT deleted on that run; it is deleted from the next run on, so an expired KEEP is never deleted silently.
#   - Every unreadable time, scan failure or hit time budget is a skip with a WARN (fail closed). No -Force on git, no stash, nothing outside Root.
# Run by a Windows scheduled task (the DevOps Lead registers it after the report-only day; this script registers nothing). Own log and state file under
# %LOCALAPPDATA%\aitriad, same pattern as disk-alarm.ps1. Tests dot-source this file (tests/ScratchExpiry.Tests.ps1).
[CmdletBinding()]
param(
    [string]$Root = 'C:\tmp',
    [int]$IdleDays = 3,
    [switch]$Remove,
    [switch]$Notify,
    [string]$Repo = 'C:\Users\jsnov\repos\ai-triad-research',
    [int]$ScanBudgetSeconds = 120,
    [string]$LogPath = '',
    [string]$StatePath = ''
)
$ErrorActionPreference = 'Stop'
# t/2385 step 1: start-of-run marker - a run that dies before its first real log line still leaves a trace.
# Null-safe (t/1593, CI test-powershell #6330): $env:LOCALAPPDATA is null on a Linux CI runner that dot-sources this script; skip the marker then, never throw.
if ($env:LOCALAPPDATA) {
    try {
        $t2385Dir = Join-Path $env:LOCALAPPDATA 'aitriad'
        if (-not (Test-Path $t2385Dir)) { New-Item -ItemType Directory -Path $t2385Dir -Force | Out-Null }
        Add-Content -Path (Join-Path $t2385Dir 'scratch-expiry.log') -Value ("{0} run start (t/2385)" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'))
    } catch { Write-Warning "t/2385: could not write the start-of-run marker for scratch-expiry.ps1: $_" }
}
$script:TechLead = 'ad4e628f-977f-474e-ae78-f0600f1b1066'
$script:Sender = 'd6bbb177-724b-466d-8382-67dd16bb3bb9'   # DevOps Worker (chat refuses a send to yourself)
$script:KeepNames = @('KEEP', 'KEEP.txt', 'KEEP.md', 'KEEP.json')
# t/1819 (TL ruling t/1595, p/143#170): folders this tool NEVER deletes, whatever their age or KEEP file. A NAMED list (leaf folder name, case-insensitive, at ANY depth under the scratch
# root): a ticket folder that IS one, a role folder that IS one, or a ticket folder that CONTAINS one anywhere inside it is skipped with a WARN in every mode. Every run also WARNs, for each
# one it finds near the top of the root (depth 3), its path, size and why. Deleting one is the PI's call, never this tool's.
$script:NeverDelete = @(
    [pscustomobject]@{ Name = 'ai-triad-data-usercontent-backup-20261130'; Why = "the PI's own backup of the app's user content (t/651 untrack procedure): it may be the only local copy" }
    [pscustomobject]@{ Name = 'scratch'; Why = 'an 11-13 copy of ai-triad-data holding analytics, which t/651 took out of the public repo: it may contain user content' }
)
function Get-NeverDeleteEntry { param([string]$Name) $script:NeverDelete | Where-Object { $_.Name -ieq $Name } | Select-Object -First 1 }

# LogPath and StatePath default to '' (a param default of Join-Path $env:LOCALAPPDATA throws on a runner where it is null, t/1593): resolved here.
function Resolve-ScratchPaths {
    [CmdletBinding()]
    param([string]$LogPath, [string]$StatePath)
    $base = $null
    if ($env:LOCALAPPDATA) { $base = Join-Path $env:LOCALAPPDATA 'aitriad' }
    elseif ($LogPath -eq '' -or $StatePath -eq '') {
        $base = Join-Path ([IO.Path]::GetTempPath()) 'aitriad'
        Write-Warning "scratch-expiry: LOCALAPPDATA is not set; using $base for the log and state files"
    }
    [pscustomobject]@{
        LogPath = $(if ($LogPath) { $LogPath } else { Join-Path $base 'scratch-expiry.log' })
        StatePath = $(if ($StatePath) { $StatePath } else { Join-Path $base 'scratch-expiry.state.json' })
    }
}

function Test-IsLink { param([IO.FileSystemInfo]$Item) [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint) }

# Backslashes become '/' BEFORE GetFullPath: on Linux a backslash is an ordinary character, so a Windows-style path with '..' would not collapse and an escape would pass as 'under root'.
function ConvertTo-Canon { param([string]$Path) ([IO.Path]::GetFullPath($Path.Replace('\', '/'))).Replace('\', '/').TrimEnd('/').ToLowerInvariant() }

# A folder is "under" Root only by real path: the canonical form of the folder (not following links) starts with the canonical Root plus a separator.
function Test-UnderRoot { param([string]$Path, [string]$Root) (ConvertTo-Canon $Path).StartsWith((ConvertTo-Canon $Root) + '/') }

# Security's condition for -Remove (t/1595, review 6249289494): a COPIED tree keeps its old write times but gets a new creation time, so idle age uses the
# newer of write and creation time for the folder and every file. Tests replace the reader (a test file cannot be given an old creation time on Linux).
$script:ReadCreationUtc = { param($Info) $Info.CreationTimeUtc }
function Get-NewestUtc { param($Info) $w = $Info.LastWriteTimeUtc; $c = & $script:ReadCreationUtc $Info; if ($c -gt $w) { $c } else { $w } }

# Walks a folder without following links. { NewestUtc, Bytes, Links, NestedGit, Partial, Error }. Bounded by a deadline.
function Get-ScratchFacts {
    param([string]$Path, [datetime]$Deadline)
    $newest = [datetime]::MinValue; $bytes = [long]0; $links = [System.Collections.Generic.List[string]]::new(); $git = [System.Collections.Generic.List[string]]::new()
    $partial = $false; $err = $null; $nev = [System.Collections.Generic.List[string]]::new()
    $stack = [System.Collections.Generic.Stack[string]]::new(); $stack.Push($Path)
    while ($stack.Count -gt 0) {
        if ([datetime]::UtcNow -gt $Deadline) { $partial = $true; break }
        $dir = $stack.Pop()
        try {
            $di = [IO.DirectoryInfo]::new($dir)
            $t0 = Get-NewestUtc $di; if ($t0 -gt $newest) { $newest = $t0 }
            foreach ($f in $di.EnumerateFileSystemInfos()) {
                if (Test-IsLink $f) { $links.Add($f.FullName); continue }
                if ($f.Name -eq '.git') { $git.Add($f.FullName) }
                if ($f -is [IO.DirectoryInfo]) { $stack.Push($f.FullName); if (Get-NeverDeleteEntry $f.Name) { $nev.Add($f.FullName) } }
                else { $bytes += $f.Length; $t1 = Get-NewestUtc $f; if ($t1 -gt $newest) { $newest = $t1 } }
            }
        } catch { $err = "$dir`: $($_.Exception.Message)"; break }
    }
    [pscustomobject]@{ NewestUtc = $(if ($err -or $partial -or $newest -eq [datetime]::MinValue) { $null } else { $newest }); Bytes = $bytes; Links = @($links); NestedGit = @($git); Partial = $partial; Error = $err; NeverDelete = @($nev) }
}

# t/1819: the protected folders that exist near the top of the root (depth <= 3, link folders never followed), with their size, so every run says that they were seen and skipped.
function Find-NeverDeleteFolders {
    param([string]$Root, [int]$MaxDepth = 3, [int]$BudgetSeconds = 30)
    $found = [System.Collections.Generic.List[object]]::new(); $partial = $false
    $deadline = [datetime]::UtcNow.AddSeconds($BudgetSeconds)
    $stack = [System.Collections.Generic.Stack[object]]::new(); $stack.Push(@($Root, 0))
    while ($stack.Count -gt 0) {
        if ([datetime]::UtcNow -gt $deadline) { $partial = $true; break }
        $item = $stack.Pop(); $dir = $item[0]; $depth = [int]$item[1]
        try { $subs = [IO.DirectoryInfo]::new($dir).EnumerateDirectories() } catch { continue }
        foreach ($s in $subs) {
            if (Test-IsLink $s) { continue }
            $e = Get-NeverDeleteEntry $s.Name
            if ($e) { $f = Get-ScratchFacts -Path $s.FullName -Deadline ([datetime]::UtcNow.AddSeconds(20)); $found.Add([pscustomobject]@{ Path = $s.FullName; Bytes = $f.Bytes; Partial = [bool]($f.Partial -or $f.Error); Why = $e.Why }); continue }
            if ($depth + 1 -lt $MaxDepth) { $stack.Push(@($s.FullName, ($depth + 1))) }
        }
    }
    [pscustomobject]@{ Found = @($found); Partial = $partial }
}

# { Present, Until ([datetime] or $null), Problem }. The KEEP file is read as text; JSON {"until": ...} and a line `until: YYYY-MM-DD` both work.
function Read-KeepFile {
    param([string]$Folder)
    foreach ($n in $script:KeepNames) {
        $p = Join-Path $Folder $n
        if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { continue }
        try { $raw = Get-Content -Raw -LiteralPath $p -ErrorAction Stop } catch { return [pscustomobject]@{ Present = $true; Until = $null; Problem = "unreadable ($($_.Exception.Message))" } }
        $m = [regex]::Match([string]$raw, '(?im)(?<![A-Za-z0-9_])"?until"?\s*[:=]\s*"?(\d{4}-\d{2}-\d{2})')
        if ($m.Success) {
            $d = [datetime]::MinValue
            if ([datetime]::TryParseExact($m.Groups[1].Value, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal -bor [Globalization.DateTimeStyles]::AdjustToUniversal, [ref]$d)) { return [pscustomobject]@{ Present = $true; Until = $d; Problem = $null } }
        }
        return [pscustomobject]@{ Present = $true; Until = $null; Problem = 'no readable until date' }
    }
    [pscustomobject]@{ Present = $false; Until = $null; Problem = $null }
}

# PURE. What to do with one ticket folder. $F: { UnderRoot, IsWorktree, NestedGit, TreeError, Partial, Links, NewestUtc, Keep, KeepReportedBefore }.
# Returns { Action: 'delete' | 'keep' | 'report-expired-keep' | 'skip', Reason, Warn }.
function Get-ScratchAction {
    param($F, [datetime]$NowUtc, [int]$IdleDays)
    if (-not $F.UnderRoot) { return @{ Action = 'skip'; Reason = 'resolves outside the scratch root'; Warn = $true } }
    $never = @($F.NeverDelete | Where-Object { $_ })
    if ($never.Count -gt 0) { return @{ Action = 'skip'; Reason = "is or contains a permanently excluded folder, never deleted by this tool ($($never -join '; '))"; Warn = $true } }
    if ($F.IsWorktree) { return @{ Action = 'skip'; Reason = 'is a git worktree'; Warn = $false } }
    if ($F.NestedGit.Count -gt 0) { return @{ Action = 'skip'; Reason = "contains a git repo or worktree ($($F.NestedGit[0]))"; Warn = $true } }
    if ($F.TreeError) { return @{ Action = 'skip'; Reason = "the folder scan failed ($($F.TreeError)); fail closed"; Warn = $true } }
    if ($F.Partial) { return @{ Action = 'skip'; Reason = 'the folder scan hit its time budget; fail closed'; Warn = $true } }
    if ($null -eq $F.NewestUtc) { return @{ Action = 'skip'; Reason = 'the newest file time could not be read; fail closed'; Warn = $true } }
    if ($F.Links.Count -gt 0) { return @{ Action = 'skip'; Reason = "holds a link or junction ($($F.Links[0])); links are never followed"; Warn = $true } }
    $age = $NowUtc - $F.NewestUtc
    if ($age.TotalDays -lt $IdleDays) { return @{ Action = 'keep'; Reason = ('active: newest file {0:N1} days old, under {1}' -f $age.TotalDays, $IdleDays); Warn = $false } }
    if ($F.Keep.Present) {
        if ($null -eq $F.Keep.Until) { return @{ Action = 'keep'; Reason = "KEEP file with $($F.Keep.Problem); honoured (fail closed)"; Warn = $true } }
        if ($F.Keep.Until.Date -ge $NowUtc.Date) { return @{ Action = 'keep'; Reason = "KEEP until $($F.Keep.Until.ToString('yyyy-MM-dd'))"; Warn = $false } }
        if (-not $F.KeepReportedBefore) { return @{ Action = 'report-expired-keep'; Reason = "KEEP expired on $($F.Keep.Until.ToString('yyyy-MM-dd')); reported now, deleted from the next run"; Warn = $true } }
        return @{ Action = 'delete'; Reason = ('idle {0:N1} days, KEEP expired on {1} and was reported' -f $age.TotalDays, $F.Keep.Until.ToString('yyyy-MM-dd')); Warn = $false }
    }
    @{ Action = 'delete'; Reason = ('idle {0:N1} days, no KEEP' -f $age.TotalDays); Warn = $false }
}

# PURE. A first-level folder is a role folder when it has a `.scratch-role` marker, or no files of its own and every child folder is ticket-named.
function Test-RoleFolder {
    param([string[]]$ChildDirNames, [string[]]$FileNames)
    if ($FileNames -contains '.scratch-role') { return $true }
    if (@($FileNames).Count -gt 0) { return $false }
    if (@($ChildDirNames).Count -eq 0) { return $false }
    -not (@($ChildDirNames) | Where-Object { $_ -notmatch '^t\d+([-_.].*)?$' })
}

function Format-Gb { param([long]$Bytes) '{0:N2} GB' -f ($Bytes / 1GB) }

function Invoke-ScratchApp {
    param([string]$App, [string]$Command, [hashtable]$Arguments)
    $a = $Arguments | ConvertTo-Json -Compress
    $rpc = @{ jsonrpc = '2.0'; id = 1; method = 'tools/call'; params = @{ name = 'app_run'; arguments = @{ app = $App; command = $Command; args = @($a) } } } | ConvertTo-Json -Depth 6 -Compress
    $resp = Invoke-RestMethod -Uri 'http://127.0.0.1:7420/api/mcp' -Method Post -ContentType 'application/json' -Headers @{ Accept = 'application/json, text/event-stream' } -Body $rpc -TimeoutSec 30
    [string]$resp.result.structuredContent.result.stdout
}

function Send-ScratchPing {
    param([string]$To, [string]$Body)
    Invoke-ScratchApp -App 'chat' -Command 'send' -Arguments @{ sender = $script:Sender; to = $To; body = $Body }
}

# t/3018: who clears a flat folder. A folder named after a ticket (t1234, sv-t3004, t2581-tabs) belongs to the ticket's assignee; one named after a collaborator (rosetta-stone,
# electron-main) to that collaborator. Anything else is 'owner unknown'. Returns @{ Owners = @{ <path> = <text> }; Problems = @(<why a lookup failed>) }; a failed lookup never stops the report.
$script:LocalTeamId = '832d32a2-720b-4e06-93a7-84a1498143e9'
function Get-ScratchOwners {
    param([string[]]$Paths, [scriptblock]$Call = { param($app, $command, $a) Invoke-ScratchApp -App $app -Command $command -Arguments $a })
    $owners = @{}; $problems = [System.Collections.Generic.List[string]]::new()
    $names = @{}
    try {
        $team = (& $Call 'org-chart' 'collaborators' @{ localTeamId = $script:LocalTeamId }) | ConvertFrom-Json
        foreach ($c in @($team.collaborators | Where-Object { -not $_.archived })) { $names[($c.name.ToLowerInvariant() -replace '[^a-z0-9]', '')] = [string]$c.name }
        if (-not $names.Count) { $problems.Add('the collaborator list came back empty') }
    } catch { $problems.Add("the collaborator list could not be read ($($_.Exception.Message))") }
    foreach ($p in $Paths) {
        $leaf = Split-Path $p -Leaf
        $owners[$p] = 'owner unknown'
        if ($leaf -ieq 'c') { $owners[$p] = 'shared work folder; it stays (t/3018)'; continue }
        if ($leaf -match '(?:^|-)t(\d{3,})(?:$|[-_.])') {
            $id = "t/$($Matches[1])"
            try {
                $t = (& $Call 'tickets' 'get' @{ id = $id }) | ConvertFrom-Json
                # A refusal is a reply, not an exception: without this it would read as 'no assignee' and no problem would be logged.
                if (-not $t) { throw 'the reply was empty' }
                if ($t.PSObject.Properties['error']) { throw "the app refused: $($t.error.message)" }
                if ($t.PSObject.Properties['assignee'] -and $t.assignee) { $owners[$p] = "$($t.assignee.name) ($id)" } else { $owners[$p] = "owner unknown ($id has no assignee)" }
            } catch { $problems.Add("$id could not be read ($($_.Exception.Message))") }
            continue
        }
        $key = $leaf.ToLowerInvariant() -replace '[^a-z0-9]', ''
        if ($names.ContainsKey($key)) { $owners[$p] = $names[$key] }
    }
    @{ Owners = $owners; Problems = @($problems) }
}

function Get-WorktreePaths {
    param([string]$Repo)
    $out = & git -C $Repo worktree list --porcelain 2>$null
    if ($LASTEXITCODE -ne 0) { throw "git worktree list failed in $Repo (exit $LASTEXITCODE)" }
    @($out | Where-Object { $_ -like 'worktree *' } | ForEach-Object { $_.Substring(9) })
}

function Invoke-ScratchExpiry {
    param(
        [string]$Root, [int]$IdleDays = 3, [switch]$Remove, [switch]$Notify, [string]$Repo, [int]$ScanBudgetSeconds = 120, [int]$NeverDeleteSearchSeconds = 30,
        [string]$LogPath, [string]$StatePath,
        [datetime]$NowUtc = [datetime]::UtcNow,
        [scriptblock]$GetWorktrees = { param($r) Get-WorktreePaths -Repo $r },
        [scriptblock]$Send = { param($to, $body) Send-ScratchPing -To $to -Body $body },
        [scriptblock]$GetOwners = { param($paths) Get-ScratchOwners -Paths $paths },
        [scriptblock]$RemoveFolder = { param($p, $isLink) if ($isLink) { [IO.Directory]::Delete($p) } else { Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction Stop } }
    )
    function Log([string]$m) { Add-Content -Path $LogPath -Value ("{0} {1}" -f (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ'), $m) }
    New-Item -ItemType Directory -Force -Path (Split-Path $LogPath -Parent) | Out-Null
    $result = [ordered]@{ Deleted = @(); WouldDelete = @(); ExpiredKeep = @(); Legacy = @(); NeverDelete = @(); Kept = 0; Warns = 0 }
    $warn = { param($m) $result.Warns++; Log "WARN: $m" }
    Log ("start: root={0} idle-days={1} mode={2}" -f $Root, $IdleDays, $(if ($Remove) { 'LIVE (-Remove)' } else { 'report-only' }))
    if (-not (Test-Path -LiteralPath $Root -PathType Container)) { & $warn "scratch root $Root does not exist; nothing to do"; return $result }
    $state = @{}
    if (Test-Path -LiteralPath $StatePath) {
        try { (Get-Content -Raw -LiteralPath $StatePath | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $state[$_.Name] = $_.Value } }
        catch { & $warn "state file $StatePath unreadable ($($_.Exception.Message)); every report will repeat" }
    }
    $next = @{}
    $worktrees = $null
    # t/1819: say, on EVERY run, which protected folders exist and that they are skipped.
    try {
        $nd = Find-NeverDeleteFolders -Root $Root -BudgetSeconds $NeverDeleteSearchSeconds
        foreach ($n in $nd.Found) { & $warn ("permanently excluded folder $($n.Path) ($(Format-Gb $n.Bytes)$(if ($n.Partial) { ', partial size' } else { '' })): $($n.Why); skipped in every mode, never deleted by this tool") }
        if ($nd.Partial) { & $warn 'the search for permanently excluded folders hit its time budget; the per-folder guard below still protects every ticket folder it scans' }
        $result.NeverDelete = @($nd.Found | ForEach-Object { $_.Path })
    } catch { & $warn "the search for permanently excluded folders failed ($($_.Exception.Message)); the per-folder guard below still applies" }
    try { $worktrees = @(& $GetWorktrees $Repo | ForEach-Object { ConvertTo-Canon $_ }) } catch { & $warn "git worktree list could not be read ($($_.Exception.Message)); NO folder is deleted this run (fail closed)" }
    $deadlineAll = [datetime]::UtcNow
    $legacy = [System.Collections.Generic.List[object]]::new()
    $expiredNew = [System.Collections.Generic.List[string]]::new()
    foreach ($roleItem in @(Get-ChildItem -LiteralPath $Root -Force -Directory -ErrorAction SilentlyContinue)) {
        if (Test-IsLink $roleItem) { & $warn "$($roleItem.FullName) is a link; skipped, never followed"; continue }
        if (Get-NeverDeleteEntry $roleItem.Name) { $result.Kept++; continue }   # t/1819: reported by the per-run search above; no ticket folder inside it is a candidate
        $kids = @(Get-ChildItem -LiteralPath $roleItem.FullName -Force -ErrorAction SilentlyContinue)
        $dirNames = @($kids | Where-Object { $_.PSIsContainer } | ForEach-Object { $_.Name })
        $fileNames = @($kids | Where-Object { -not $_.PSIsContainer } | ForEach-Object { $_.Name })
        if (-not (Test-RoleFolder -ChildDirNames $dirNames -FileNames $fileNames)) {
            $f = Get-ScratchFacts -Path $roleItem.FullName -Deadline ([datetime]::UtcNow.AddSeconds($ScanBudgetSeconds))
            $legacy.Add([pscustomobject]@{ Path = $roleItem.FullName; Bytes = $f.Bytes; Partial = [bool]($f.Partial -or $f.Error) })
            continue
        }
        foreach ($t in @($kids | Where-Object { $_.PSIsContainer })) {
            $path = $t.FullName
            $isLink = Test-IsLink $t
            if ($isLink) {
                # The ticket folder IS a link: only the link may go (never its target), and only when the link itself is idle.
                $age = $NowUtc - (Get-NewestUtc $t)
                if ($age.TotalDays -lt $IdleDays) { $result.Kept++; Log "skip ${path}: a link, touched $('{0:N1}' -f $age.TotalDays) days ago, under $IdleDays"; continue }
                if ($null -eq $worktrees) { & $warn "skip ${path}: a link, but the worktree list was unreadable; fail closed"; continue }
                if (-not $Remove) { $result.WouldDelete += $path; Log "WOULD delete the link $path (the target is not touched)"; continue }
                try { & $RemoveFolder $path $true; $result.Deleted += $path; Log "deleted the link $path (the target is not touched)" } catch { & $warn "could not delete the link ${path}: $($_.Exception.Message)" }
                continue
            }
            $canon = ConvertTo-Canon $path
            $facts = Get-ScratchFacts -Path $path -Deadline ([datetime]::UtcNow.AddSeconds($ScanBudgetSeconds))
            $keep = Read-KeepFile -Folder $path
            $isWt = (Test-Path -LiteralPath (Join-Path $path '.git')) -or ($worktrees -and ($worktrees | Where-Object { $_ -eq $canon -or $_.StartsWith($canon + '/') }))
            $keepKey = "keep:$path"
            $in = [pscustomobject]@{
                UnderRoot = (Test-UnderRoot -Path $path -Root $Root); IsWorktree = [bool]$isWt; NestedGit = @($facts.NestedGit); TreeError = $facts.Error; Partial = $facts.Partial;
                Links = @($facts.Links); NeverDelete = @(@($facts.NeverDelete | ForEach-Object { "$_ ($((Get-NeverDeleteEntry (Split-Path $_ -Leaf)).Why))" }) + @($(if (Get-NeverDeleteEntry $t.Name) { "$path ($((Get-NeverDeleteEntry $t.Name).Why))" }))); NewestUtc = $facts.NewestUtc; Keep = $keep; KeepReportedBefore = [bool]($state.ContainsKey($keepKey))
            }
            $act = Get-ScratchAction -F $in -NowUtc $NowUtc -IdleDays $IdleDays
            switch ($act.Action) {
                'delete' {
                    if ($null -eq $worktrees) { & $warn "skip ${path}: it would be deleted, but the worktree list was unreadable; fail closed"; break }
                    $size = Format-Gb $facts.Bytes
                    if (-not $Remove) { $result.WouldDelete += [pscustomobject]@{ Path = $path; Bytes = $facts.Bytes }; Log "WOULD delete $path ($size): $($act.Reason)"; break }
                    try { & $RemoveFolder $path $false; $result.Deleted += [pscustomobject]@{ Path = $path; Bytes = $facts.Bytes }; Log "deleted $path ($size): $($act.Reason)" }
                    catch { & $warn "could not delete ${path}: $($_.Exception.Message); left in place" }
                }
                'report-expired-keep' {
                    $result.ExpiredKeep += $path
                    & $warn "$path`: $($act.Reason)"
                    $expiredNew.Add($path)
                }
                default {
                    $result.Kept++
                    if ($act.Warn) { & $warn "skip ${path}: $($act.Reason)" } else { Log "skip ${path}: $($act.Reason)" }
                    if ($keep.Present -and $state.ContainsKey($keepKey) -and $act.Action -eq 'keep') { $next[$keepKey] = $state[$keepKey] }
                }
            }
            if ($act.Action -eq 'delete') { } elseif ($act.Action -eq 'report-expired-keep') { } elseif ($state.ContainsKey($keepKey) -and $keep.Present -and -not $next.ContainsKey($keepKey)) { $next[$keepKey] = $state[$keepKey] }
        }
    }
    # Expired KEEP reports: once per state change; recorded only when the ping is confirmed (an unconfirmed report is retried and the folder stays).
    if ($expiredNew.Count -gt 0) {
        $confirmed = $false
        if ($Notify) {
            try {
                $out = & $Send $script:TechLead "Scratch expiry (t/1595): $($expiredNew.Count) scratch folder(s) have an EXPIRED KEEP file and are idle over $IdleDays days: $($expiredNew -join '; '). They are NOT deleted this run; from the next run they are. Renew the KEEP file (until: YYYY-MM-DD) to keep one."
                $confirmed = [bool]($out -and $out -match '"ping"')
                if (-not $confirmed) { & $warn "the expired-KEEP report was not confirmed ($out); not recorded, so those folders stay and it retries" }
            } catch { & $warn "the expired-KEEP report failed ($($_.Exception.Message)); not recorded, so those folders stay and it retries" }
        } else { Log "(report only: no -Notify, the TL was not pinged about $($expiredNew.Count) expired KEEP folder(s); they are recorded as reported)"; $confirmed = $true }
        if ($confirmed) { foreach ($p in $expiredNew) { $next["keep:$p"] = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd') } }
    }
    # Legacy flat folders: reported to the TL when the set of names changes, at most once every 7 days (t/3018), with each folder's owner; never deleted.
    $result.Legacy = @($legacy | Sort-Object Bytes -Descending)
    if ($legacy.Count -gt 0) {
        $total = ($legacy | Measure-Object Bytes -Sum).Sum
        $lines = @($result.Legacy | ForEach-Object { '- {0,8} {1}{2}' -f (Format-Gb $_.Bytes), $_.Path, $(if ($_.Partial) { ' (partial: lower bound)' } else { '' }) })
        Log "legacy flat folders under ${Root}: $($legacy.Count), $(Format-Gb $total) in total (reported, never deleted here)"
        foreach ($l in $lines) { Log "  legacy $l" }
        $key = ($result.Legacy | ForEach-Object { $_.Path } | Sort-Object) -join ','
        $sentAt = $null
        if ($state.ContainsKey('legacySentAt')) {
            # ConvertFrom-Json gives a DateTime for an ISO string on some versions and the string on others.
            try { $sentAt = if ($state['legacySentAt'] -is [datetime]) { $state['legacySentAt'].ToUniversalTime() } else { [datetime]::Parse([string]$state['legacySentAt'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind).ToUniversalTime() } }
            catch { & $warn "the last legacy-report time in the state file is unreadable ($($state['legacySentAt'])); the report is treated as due" }
        }
        # What the state already holds is kept until a new report is confirmed.
        if ($state.ContainsKey('legacy')) { $next['legacy'] = $state['legacy'] }
        if ($sentAt) { $next['legacySentAt'] = $sentAt.ToString('o') }
        if ($Notify -and $state['legacy'] -ne $key) {
            if ($sentAt -and ($NowUtc - $sentAt).TotalDays -lt 7) { Log ('the legacy set changed; the last report was {0:N1} days ago, so the next one waits until 7 days' -f ($NowUtc - $sentAt).TotalDays) }
            else {
                try {
                    $who = & $GetOwners @($result.Legacy | ForEach-Object { $_.Path })
                    foreach ($pr in $who.Problems) { & $warn "owner lookup: $pr; those folders are listed as 'owner unknown'" }
                } catch { & $warn "owner lookup failed ($($_.Exception.Message)); every folder is listed as 'owner unknown'"; $who = @{ Owners = @{} } }
                $listed = @(for ($i = 0; $i -lt $lines.Count; $i++) { $o = $who.Owners[$result.Legacy[$i].Path]; '{0} : {1}' -f $lines[$i], $(if ($o) { $o } else { 'owner unknown' }) })
                try {
                    $out = & $Send $script:TechLead "Scratch expiry (t/1595): $($legacy.Count) legacy flat folder(s) under $Root ($(Format-Gb $total) in total) are not in the <role>\<ticket> layout, so they never expire. Each owner clears their own; this job deletes none of them. Sent when the set changes, at most weekly.`n$($listed -join "`n")"
                    if ($out -and $out -match '"ping"') { $next['legacy'] = $key; $next['legacySentAt'] = $NowUtc.ToUniversalTime().ToString('o') } else { & $warn "the legacy-folder report was not confirmed ($out); will retry" }
                } catch { & $warn "the legacy-folder report failed ($($_.Exception.Message)); will retry" }
            }
        }
    } elseif ($state.ContainsKey('legacySentAt')) { $next['legacySentAt'] = $state['legacySentAt'] }
    try { $next | ConvertTo-Json -Compress | Set-Content -LiteralPath $StatePath } catch { & $warn "could not write the state file ($($_.Exception.Message)); reports may repeat" }
    Log ("done: {0} {1}, {2} kept, {3} expired KEEP, {4} legacy, {5} WARN" -f $(if ($Remove) { $result.Deleted.Count } else { $result.WouldDelete.Count }), $(if ($Remove) { 'deleted' } else { 'would be deleted' }), $result.Kept, $result.ExpiredKeep.Count, $legacy.Count, $result.Warns)
    $result
}

# A dead run is not silent: any exception is logged as ERROR and pinged to the TL once per day (a sibling .failure file records the day).
function Invoke-ScratchExpirySafe {
    param(
        [string]$Root, [int]$IdleDays = 3, [switch]$Remove, [switch]$Notify, [string]$Repo, [int]$ScanBudgetSeconds = 120, [string]$LogPath, [string]$StatePath,
        [datetime]$NowUtc = [datetime]::UtcNow, [scriptblock]$GetWorktrees, [scriptblock]$Send, [scriptblock]$RemoveFolder,
        [string]$Today = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd')
    )
    $p = @{}
    foreach ($k in $PSBoundParameters.Keys) { if ($k -ne 'Today') { $p[$k] = $PSBoundParameters[$k] } }
    try { Invoke-ScratchExpiry @p | Out-Null; return 0 }
    catch {
        $msg = $_.Exception.Message
        $stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
        $logIt = { param($m) try { New-Item -ItemType Directory -Force -Path (Split-Path $LogPath -Parent) | Out-Null; Add-Content -Path $LogPath -Value "$stamp $m" } catch { } }
        & $logIt "ERROR: $msg"
        $marker = "$StatePath.failure"
        $last = try { (Get-Content -Raw -LiteralPath $marker -ErrorAction Stop).Trim() } catch { '' }
        if ($last -eq $Today) { & $logIt "WARN: failure already reported today ($Today); not pinging again"; return 1 }
        $send = if ($Send) { $Send } else { { param($to, $body) Send-ScratchPing -To $to -Body $body } }
        try {
            $out = & $send $script:TechLead "Scratch expiry FAILED (automated, t/1595): the daily run could not finish: $msg. Log: $LogPath"
            if ($out -and $out -match '"ping"') { Set-Content -LiteralPath $marker -Value $Today; & $logIt "pinged the TL about the failure: $out" } else { & $logIt "WARN: failure ping not confirmed ($out); will retry next run" }
        } catch { & $logIt "WARN: failure ping failed ($($_.Exception.Message)); will retry next run" }
        return 1
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    $paths = Resolve-ScratchPaths -LogPath $LogPath -StatePath $StatePath
    exit (Invoke-ScratchExpirySafe -Root $Root -IdleDays $IdleDays -Remove:$Remove -Notify:$Notify -Repo $Repo -ScanBudgetSeconds $ScanBudgetSeconds -LogPath $paths.LogPath -StatePath $paths.StatePath)
}
