# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3174: the only way this module runs git in a topic pack. A folder that arrives with its own .git/ can make git run programs, so the pack is
# checked against lib/topic/pack-git-policy.json (t/3156, t/3159) BEFORE any git command runs in it, and every git call takes the policy's
# arguments, the overrides for the user's filter/diff/merge drivers, and an environment without GIT_* variables or secrets.
# How to read the policy: operations/devops/pack-git-policy.md. Nothing here changes a pack's config: a pack is refused, never fixed.

$script:RSPackGitPolicy = $null
$script:RSPackGitEmptyDir = $null

function Get-RSPackGitPolicy {
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param()
    if ($script:RSPackGitPolicy) { return $script:RSPackGitPolicy }
    $Candidates = @(
        [System.IO.Path]::Combine($PSScriptRoot, '..', 'schemas', 'pack-git-policy.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'lib', 'topic', 'pack-git-policy.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, 'lib', 'topic', 'pack-git-policy.json')
    )
    foreach ($Candidate in $Candidates) {
        if (Test-Path -LiteralPath $Candidate -PathType Leaf) {
            $script:RSPackGitPolicy = [System.IO.File]::ReadAllText([System.IO.Path]::GetFullPath($Candidate)) | ConvertFrom-Json -AsHashtable -Depth 20
            return $script:RSPackGitPolicy
        }
    }
    Stop-RSTopic -Code 'InvalidPack' -Goal 'Check a topic pack before running git in it' -Problem 'The git policy file (pack-git-policy.json) is missing from this installation.' `
        -Location 'Get-RSPackGitPolicy' -NextSteps @('Reinstall the module')
}

function Get-RSPackGitEmptyDir {
    # An empty folder this process owns: the hooks path of every git call, and the working directory of the config reads.
    [CmdletBinding()]
    [OutputType([string])]
    param()
    if (-not $script:RSPackGitEmptyDir -or -not [System.IO.Directory]::Exists($script:RSPackGitEmptyDir) -or
        @([System.IO.Directory]::EnumerateFileSystemEntries($script:RSPackGitEmptyDir)).Count -gt 0) {
        $script:RSPackGitEmptyDir = [System.IO.Directory]::CreateTempSubdirectory('rs-empty-').FullName
    }
    $script:RSPackGitEmptyDir
}

function Invoke-RSGitProcess {
    # One git process with the cleared environment. Returns @{ ExitCode; Output; Error }. Never call this on a pack that has not been checked.
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string[]]$Arguments, [string]$WorkingDirectory = (Get-RSPackGitEmptyDir), [int]$TimeoutSeconds = 120)
    $Git = @(Get-Command -Name git -CommandType Application -ErrorAction SilentlyContinue)
    if ($Git.Count -eq 0) {
        Stop-RSTopic -Code 'MissingTool' -Goal 'Run git' -Problem 'git was not found on this machine.' -Location 'Invoke-RSGitProcess' -NextSteps @('Install git and open a new session')
    }
    $Info = [System.Diagnostics.ProcessStartInfo]::new($Git[0].Source)
    foreach ($A in $Arguments) { $Info.ArgumentList.Add($A) }
    $Info.WorkingDirectory = $WorkingDirectory
    $Info.RedirectStandardOutput = $true
    $Info.RedirectStandardError = $true
    $Info.RedirectStandardInput = $true
    $Info.UseShellExecute = $false
    $Info.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $Info.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)
    # No GIT_* variable and no key, token or password the platform holds reaches git (t/3144#17).
    foreach ($Name in @($Info.Environment.Keys)) {
        if ($Name -match '^GIT_' -or $Name -match '(?i)(API_?KEY|_KEY$|TOKEN|SECRET|PASSWORD|CREDENTIAL)') { $null = $Info.Environment.Remove($Name) }
    }
    $Info.Environment['GIT_TERMINAL_PROMPT'] = '0'
    $Process = [System.Diagnostics.Process]::Start($Info)
    $Process.StandardInput.Close()
    $Out = $Process.StandardOutput.ReadToEndAsync()
    $Err = $Process.StandardError.ReadToEndAsync()
    if (-not $Process.WaitForExit($TimeoutSeconds * 1000)) {
        $Process.Kill($true)
        Stop-RSTopic -Code 'GitRefused' -Goal 'Run git' -Problem "git did not finish within $TimeoutSeconds seconds." -Location 'Invoke-RSGitProcess' -NextSteps @('Try again')
    }
    @{ ExitCode = $Process.ExitCode; Output = $Out.GetAwaiter().GetResult(); Error = $Err.GetAwaiter().GetResult() }
}

function Test-RSLink {
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)
    try { ([System.IO.File]::GetAttributes($Path) -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 }
    catch [System.IO.FileNotFoundException], [System.IO.DirectoryNotFoundException] { $false }
}

function Test-RSEntry {
    # True when something is at the path, a broken link included.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)
    [System.IO.File]::Exists($Path) -or [System.IO.Directory]::Exists($Path) -or (Test-RSLink -Path $Path)
}

function Test-RSAttributeFile {
    # $true when a line of an attribute file selects a filter, diff or merge driver.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string[]]$Forbidden)
    foreach ($Line in [System.IO.File]::ReadAllLines($Path)) {
        $Text = $Line.TrimStart()
        if (-not $Text -or $Text.StartsWith('#')) { continue }
        foreach ($Token in $Text -split '\s+') {
            foreach ($Name in $Forbidden) { if ($Token.StartsWith("$Name=", [System.StringComparison]::OrdinalIgnoreCase)) { return $true } }
        }
    }
    $false
}

function New-RSPackRefusal {
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string]$Reason, [string]$Key = '', [string]$Path = '')
    [ordered]@{ Verdict = 'refuse'; Reason = $Reason; Key = $Key; Path = $Path; Overrides = @() }
}

function Read-RSPackGitConfig {
    # The entries of one config file as @{ Key; Value } (Value is $null for a key listed with no value), or $null when git cannot list it.
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string[]]$ReadArguments)
    $Arguments = @($ReadArguments | ForEach-Object { $_.Replace('{file}', $Path) })
    $Run = Invoke-RSGitProcess -Arguments $Arguments
    if ($Run.ExitCode -ne 0) { return $null }
    $Entries = [System.Collections.Generic.List[object]]::new()
    foreach ($Chunk in $Run.Output.Split([char]0, [System.StringSplitOptions]::RemoveEmptyEntries)) {
        $At = $Chunk.IndexOf("`n")
        $Entry = if ($At -lt 0) { @{ Key = $Chunk; Value = $null } } else { @{ Key = $Chunk.Substring(0, $At); Value = $Chunk.Substring($At + 1) } }
        $Entries.Add($Entry)
    }
    , $Entries.ToArray()
}

function ConvertTo-RSConfigPattern {
    # 'remote.Origin.url' -> 'remote.*.url'; 'core.bare' stays. The policy matches section and variable without case, any subsection for '*'.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Key)
    $First = $Key.IndexOf('.')
    $Last = $Key.LastIndexOf('.')
    if ($First -lt 0) { return $Key.ToLowerInvariant() }
    $Section = $Key.Substring(0, $First).ToLowerInvariant()
    $Variable = $Key.Substring($Last + 1).ToLowerInvariant()
    if ($First -eq $Last) { "$Section.$Variable" } else { "$Section.*.$Variable" }
}

function Get-RSConfigSubsection {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Key)
    $First = $Key.IndexOf('.')
    $Last = $Key.LastIndexOf('.')
    if ($First -lt 0 -or $First -eq $Last) { '' } else { $Key.Substring($First + 1, $Last - $First - 1) }
}

function Test-RSPackConfigEntries {
    # The first refused entry as a refusal, or $null.
    [CmdletBinding()]
    param([AllowEmptyCollection()][object[]]$Entries = @(), [Parameter(Mandatory)][System.Collections.IDictionary]$Policy)
    $Allowed = @($Policy.config.allowed) + @($Policy.config.overridden)
    $Remotes = @($Entries | Where-Object { (ConvertTo-RSConfigPattern $_.Key) -ceq 'remote.*.url' } | ForEach-Object { Get-RSConfigSubsection $_.Key })
    foreach ($Entry in $Entries) {
        $Key = [string]$Entry.Key
        $Pattern = ConvertTo-RSConfigPattern $Key
        if ($Allowed -cnotcontains $Pattern) { return New-RSPackRefusal -Reason 'key' -Key $Key }
        if ($Pattern.StartsWith('remote.*.') -and (Get-RSConfigSubsection $Key).StartsWith('-')) { return New-RSPackRefusal -Reason 'key' -Key $Key }
        if (-not $Policy.config.values.Contains($Pattern)) { continue }
        $Value = $Entry.Value
        if ($null -eq $Value -or $Value -cmatch '[\x00-\x1f\x7f]') { return New-RSPackRefusal -Reason 'value' -Key $Key }
        $Kind = [string]$Policy.config.values[$Pattern].kind
        $Ok = if ($Kind -ceq 'listedRemoteOrDot') { $Value -ceq '.' -or $Remotes -ccontains $Value }
        else { @($Policy.config.valueKinds[$Kind].patterns | Where-Object { $Value -cmatch $_ }).Count -gt 0 }
        if (-not $Ok) { return New-RSPackRefusal -Reason 'value' -Key $Key }
    }
    $null
}

function Get-RSPackGitArguments {
    # The arguments every git call in the pack starts with.
    [CmdletBinding()]
    [OutputType([string[]])]
    param([Parameter(Mandatory)][string]$Pack, [string[]]$Overrides = @())
    $Policy = Get-RSPackGitPolicy
    $Empty = Get-RSPackGitEmptyDir
    $Arguments = @($Policy.git.args | ForEach-Object { $_.Replace('{pack}', $Pack).Replace('{emptyDir}', $Empty) })
    foreach ($Override in $Overrides) { $Arguments += '-c', $Override }
    $Arguments
}

function Test-RSPackGit {
    <#
    .SYNOPSIS
        Checks a pack folder against the git policy. Returns @{ Verdict = 'allow'|'refuse'; Reason; Key; Path; Overrides }.
    .DESCRIPTION
        Order (operations/devops/pack-git-policy.md): the fixed paths from the file system, then the config files read without acting on
        them, then the effective config's driver names (the first git command run against the pack), then the whole-folder walk. Every
        folder is walked: the policy allows, but does not require, skipping another worktree.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string]$Path)

    $Policy = Get-RSPackGitPolicy
    $Pack = [System.IO.Path]::GetFullPath($Path)
    $Layout = $Policy.layout
    $At = { param($Relative) [System.IO.Path]::Combine($Pack, $Relative.Replace('/', [System.IO.Path]::DirectorySeparatorChar)) }

    $GitDir = & $At $Layout.gitDirectory
    if (-not (Test-RSEntry -Path $GitDir)) { return New-RSPackRefusal -Reason 'git_missing' -Path $Layout.gitDirectory }
    foreach ($Relative in $Layout.mustNotBeLink) {
        if (Test-RSLink -Path (& $At $Relative)) { return New-RSPackRefusal -Reason 'link' -Path $Relative }
    }
    if (-not [System.IO.Directory]::Exists($GitDir)) { return New-RSPackRefusal -Reason 'git_not_directory' -Path $Layout.gitDirectory }
    foreach ($Relative in $Layout.forbidden) {
        if (Test-RSEntry -Path (& $At $Relative)) { return New-RSPackRefusal -Reason 'forbidden_file' -Path $Relative }
    }
    foreach ($Relative in $Layout.mustBeEmptyIfPresent) {
        $Full = & $At $Relative
        if (-not (Test-RSEntry -Path $Full)) { continue }
        if ((Test-RSLink -Path $Full) -or -not [System.IO.Directory]::Exists($Full) -or @([System.IO.Directory]::EnumerateFileSystemEntries($Full)).Count -gt 0) {
            return New-RSPackRefusal -Reason 'forbidden_file' -Path $Relative
        }
    }
    foreach ($Relative in $Layout.attributeFiles) {
        $Full = & $At $Relative
        if ([System.IO.File]::Exists($Full) -and (Test-RSAttributeFile -Path $Full -Forbidden $Layout.forbiddenAttributes)) { return New-RSPackRefusal -Reason 'attribute' -Path $Relative }
    }

    $Entries = [System.Collections.Generic.List[object]]::new()
    foreach ($Relative in $Policy.config.files) {
        $Full = & $At $Relative
        if (-not (Test-RSEntry -Path $Full)) { continue }
        $Read = Read-RSPackGitConfig -Path $Full -ReadArguments $Policy.git.readConfigArgs
        if ($null -eq $Read) { return New-RSPackRefusal -Reason 'config_unreadable' -Path $Relative }
        foreach ($Entry in $Read) { $Entries.Add($Entry) }
    }
    $Refused = Test-RSPackConfigEntries -Entries $Entries.ToArray() -Policy $Policy
    if ($Refused) { return $Refused }

    # The user's global or system config can define a program an attribute selects; switch every such driver off for this pack.
    $List = Invoke-RSGitProcess -Arguments (@(Get-RSPackGitArguments -Pack $Pack) + @($Policy.git.drivers.listArgs))
    if ($List.ExitCode -ne 0) { return New-RSPackRefusal -Reason 'config_unreadable' }
    $Drivers = [ordered]@{}
    foreach ($Key in $List.Output.Split([char]0, [System.StringSplitOptions]::RemoveEmptyEntries)) {
        if ($Key.StartsWith('includeif.onbranch:', [System.StringComparison]::OrdinalIgnoreCase)) { return New-RSPackRefusal -Reason 'branch_include' -Key $Key }
        $Section = switch -Regex ($Key) {
            '^filter\..+\.[^.]+$' { 'filter'; break }
            '^diff\..+\.(command|textconv)$' { 'diff'; break }
            '^merge\..+\.driver$' { 'merge'; break }
        }
        if (-not $Section) { continue }
        $Name = Get-RSConfigSubsection $Key
        if ($Name.Contains('=')) { return New-RSPackRefusal -Reason 'driver_name' -Key $Key }
        $Drivers["$Section.$Name"] = @{ Section = $Section; Name = $Name }
    }
    $Overrides = [System.Collections.Generic.List[string]]::new()
    foreach ($Driver in $Drivers.Values) {
        foreach ($Template in $Policy.git.drivers[$Driver.Section]) { $Overrides.Add($Template.Replace('<n>', $Driver.Name)) }
    }

    # The walk: never follow a link, judge the link entry itself; the pack's own .git is not walked.
    $Stack = [System.Collections.Generic.Stack[string]]::new()
    $Stack.Push($Pack)
    while ($Stack.Count -gt 0) {
        $Folder = $Stack.Pop()
        foreach ($Item in [System.IO.Directory]::EnumerateFileSystemEntries($Folder)) {
            $Name = [System.IO.Path]::GetFileName($Item)
            if ($Folder -eq $Pack -and $Name -eq '.git') { continue }
            $Relative = [System.IO.Path]::GetRelativePath($Pack, $Item).Replace('\', '/')
            $Link = Test-RSLink -Path $Item
            if ($Link -and @($Layout.mustNotBeLinkAnywhere) -contains $Name) { return New-RSPackRefusal -Reason 'link' -Path $Relative }
            if (@($Layout.forbiddenAnywhere) -contains $Name) { return New-RSPackRefusal -Reason 'forbidden_file' -Path $Relative }
            if ($Link) { continue }
            if ([System.IO.Directory]::Exists($Item)) { $Stack.Push($Item) }
            elseif (@($Layout.attributeFilesAnywhere) -contains $Name -and (Test-RSAttributeFile -Path $Item -Forbidden $Layout.forbiddenAttributes)) {
                return New-RSPackRefusal -Reason 'attribute' -Path $Relative
            }
        }
    }
    [ordered]@{ Verdict = 'allow'; Reason = ''; Key = ''; Path = ''; Overrides = $Overrides.ToArray() }
}

function Test-RSTopicFolder {
    # $true when the folder, or one above it, is a topic pack made here (it has setup/flow.json). The AI topic's data has none.
    [CmdletBinding()]
    [OutputType([bool])]
    param([Parameter(Mandatory)][string]$Path)
    $Folder = [System.IO.Path]::GetFullPath($Path)
    while ($Folder) {
        if ([System.IO.File]::Exists([System.IO.Path]::Combine($Folder, 'setup', 'flow.json'))) { return $true }
        $Folder = [System.IO.Path]::GetDirectoryName($Folder)
    }
    $false
}

function Get-RSPackLinkedFolder {
    # The first template folder of a pack that is a link, or '' (t/3174: a write through it would land outside the topic).
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Pack)
    foreach ($Folder in $script:RSPackFolders) {
        if (Test-RSLink -Path ([System.IO.Path]::Combine($Pack, $Folder))) { return $Folder }
    }
    ''
}

function Format-RSRefusalText {
    # A key or path from the pack is the pack author's text: no control or format characters reach the terminal.
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyString()][string]$Text = '')
    $Text -replace '[\p{Cc}\p{Cf}\u2028\u2029]', ''
}

function Invoke-RSPackGit {
    <#
    .SYNOPSIS
        Checks the pack, then runs one git command in it. A refused pack throws an ActionableError (code GitRefused); no git runs in it.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.IDictionary])]
    param([Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][string[]]$Arguments)
    $Pack = [System.IO.Path]::GetFullPath($Path)
    # Checked again before every operation: a pack can change between two calls.
    # A pack's sources/ is its own repository; neither it nor another template folder may be a link.
    $Linked = Get-RSPackLinkedFolder -Pack $Pack
    if (-not $Linked -and [System.IO.Path]::GetFileName($Pack) -eq 'sources' -and (Test-RSLink -Path $Pack)) { $Linked = 'sources' }
    $Check = if ($Linked) { New-RSPackRefusal -Reason 'link' -Path $Linked } else { Test-RSPackGit -Path $Pack }
    if ($Check.Verdict -ne 'allow') {
        $Key = Format-RSRefusalText -Text $Check.Key
        $Relative = Format-RSRefusalText -Text $Check.Path
        # A command to copy is printed only for a key that cannot hold shell syntax.
        $Plain = $Check.Key -cmatch '^[A-Za-z0-9._/-]+$'
        $What, $Fix = switch ($Check.Reason) {
            'key' { "its git settings hold '$Key', which this platform does not allow.", $(if ($Plain) { "Remove it: git config --file `"$Pack/.git/config`" --unset $Key" } else { "Edit $Pack/.git/config and remove that setting" }) }
            'value' { "its git setting '$Key' has a value that is not allowed.", "Edit $Pack/.git/config and change or remove that setting" }
            'branch_include' { "your git settings hold a branch-conditional include ('$Key').", $(if ($Plain) { "Remove that includeIf from your global or system git config: git config --global --unset $Key" } else { 'Edit your global git config and remove that includeIf' }) }
            'driver_name' { "your git settings name a driver that cannot be switched off ('$Key').", 'Rename or remove that driver in your global or system git config' }
            'attribute' { "the file '$Relative' selects a git filter, diff or merge program.", "Remove the filter=, diff= or merge= entry from '$Relative'" }
            'git_missing' { 'it has no .git folder.', 'Open a topic that was created as a topic pack' }
            default { "'$Relative' is not allowed in a topic pack ($($Check.Reason)).", "Remove '$Relative'" }
        }
        Stop-RSTopic -Code 'GitRefused' -Goal "Use git in the topic folder '$Pack'" -Problem "The folder was refused: $What" -Location 'Invoke-RSPackGit' -NextSteps @($Fix)
    }
    Invoke-RSGitProcess -Arguments (@(Get-RSPackGitArguments -Pack $Pack -Overrides $Check.Overrides) + $Arguments) -WorkingDirectory $Pack
}
