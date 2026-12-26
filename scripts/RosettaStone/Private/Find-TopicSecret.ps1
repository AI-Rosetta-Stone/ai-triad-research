# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;

public sealed class TopicSecretMatch {
    public readonly string Code;
    public readonly int Line;
    public readonly string Message;
    public TopicSecretMatch(string code, int line, string message) { Code = code; Line = line; Message = message; }
}

public static class TopicSecretTextScanner {
    private static readonly Regex PrivateKey = new Regex(@"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex Token = new Regex(@"(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant|proj)-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})", RegexOptions.Compiled);
    private static readonly Regex Assignment = new Regex(@"[""']?(?:api[_-]?key|secret[_-]?(?:key|token)?|access[_-]?token|auth[_-]?token|password|passwd|pwd|client[_-]?secret)[""']?\s*(?:=|:)\s*(?:'([^']+)'|""([^""]+)""|([^\s#;,}]+))", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex SimplePlaceholder = new Regex(@"^(\.\.\.|\*+|x+)$", RegexOptions.Compiled);
    private static readonly Regex EnvironmentPlaceholder = new Regex(@"^(<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|\$env:[A-Z0-9_]+)$", RegexOptions.Compiled);
    private static readonly Regex WordPlaceholder = new Regex(@"^(null|none|not[-_ ]?set|change[-_ ]?me|your[-_ ].*|example|sample|dummy|placeholder|test|fake|redacted|secret)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private static bool IsPlaceholder(string value) {
        var v = (value ?? "").Trim();
        if (v.Length == 0) return true;
        return SimplePlaceholder.IsMatch(v) || EnvironmentPlaceholder.IsMatch(v) || WordPlaceholder.IsMatch(v);
    }

    public static IEnumerable<TopicSecretMatch> Scan(string text) {
        var reader = new StringReader(text ?? "");
        var line = 0;
        string lineText;
        while ((lineText = reader.ReadLine()) != null) {
            line++;
            if (PrivateKey.IsMatch(lineText)) yield return new TopicSecretMatch("private_key", line, "Private key block found; remove it and rotate the key if it is real.");
            foreach (Match token in Token.Matches(lineText)) yield return new TopicSecretMatch("secret_token", line, "Credential-shaped token found; remove it and rotate the credential if it is real.");
            foreach (Match assignment in Assignment.Matches(lineText)) {
                var candidate = assignment.Groups[1].Success ? assignment.Groups[1].Value : assignment.Groups[2].Success ? assignment.Groups[2].Value : assignment.Groups[3].Value;
                if (candidate.Length >= 16 && !IsPlaceholder(candidate)) {
                    yield return new TopicSecretMatch("secret_assignment", line, "Hard-coded credential assignment found; remove it and rotate the credential if it is real.");
                }
            }
        }
    }
}
'@

function Test-TopicSecretPlaceholder {
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$Value)
    Set-StrictMode -Version Latest
    $v = $Value.Trim()
    if (-not $v) { return $true }
    if ($v -match '^(\.\.\.|\*+|x+)$') { return $true }
    if ($v -match '^(<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|\$env:[A-Z0-9_]+)$') { return $true }
    if ($v -match '^(?i)(null|none|not[-_ ]?set|change[-_ ]?me|your[-_ ].*|example|sample|dummy|placeholder|test|fake|redacted|secret)$') { return $true }
    return $false
}

function New-TopicSecretFinding {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$RelativePath,
        [Parameter(Mandatory)][int]$Line,
        [Parameter(Mandatory)][ValidateSet('secret_assignment', 'secret_token', 'private_key', 'secret_read_failed', 'secret_scan_file_too_large')][string]$Code,
        [Parameter(Mandatory)][string]$Message
    )
    Set-StrictMode -Version Latest
    [pscustomobject]@{
        Severity = 'error'
        Code     = $Code
        Path     = if ($Line -gt 0) { "${RelativePath}:$Line" } else { $RelativePath }
        Message  = $Message
    }
}

function Test-TopicSecretText {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param(
        [Parameter(Mandatory)][string]$RelativePath,
        [Parameter(Mandatory)][int]$LineNumber,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text
    )
    Set-StrictMode -Version Latest
    foreach ($match in [TopicSecretTextScanner]::Scan($Text)) {
        New-TopicSecretFinding -RelativePath $RelativePath -Line ($LineNumber + $match.Line - 1) -Code $match.Code -Message $match.Message
    }
}

function Invoke-TopicSecretRipgrep {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$Root, [Parameter(Mandatory)][string]$RgPath, [Parameter(Mandatory)][System.IO.FileInfo[]]$Files)
    Set-StrictMode -Version Latest
    $patterns = @(
            @{ Code = 'private_key'; Pattern = '(?i)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----'; Message = 'Private key block found; remove it and rotate the key if it is real.' },
            @{ Code = 'secret_token'; Pattern = '(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant|proj)-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})'; Message = 'Credential-shaped token found; remove it and rotate the credential if it is real.' },
            @{ Code = 'secret_assignment'; Pattern = '(?i)["'']?(?:api[_-]?key|secret[_-]?(?:key|token)?|access[_-]?token|auth[_-]?token|password|passwd|pwd|client[_-]?secret)["'']?\s*(?:=|:)\s*(?:''([^'']+)''|"([^"]+)"|([^\s#;,}]+))'; Message = 'Hard-coded credential assignment found; remove it and rotate the credential if it is real.' }
        )
        foreach ($pattern in $patterns) {
            $lines = & $RgPath '--no-config' '--text' '--json' '--no-ignore' '--hidden' '--max-filesize' '100M' '-g' '!**/.git/**' '-e' $pattern.Pattern $Root 2>$null
            if ($LASTEXITCODE -gt 1) { throw 'ripgrep failed to complete the secret scan' }
            foreach ($line in @($lines)) {
                if (-not $line) { continue }
                $match = $line | ConvertFrom-Json
                if ($match.type -ne 'match') { continue }
                $fullPath = [string]$match.data.path.text
                $relative = $fullPath.Substring($Root.Length).TrimStart([char]92, [char]47) -replace '[\\]', '/'
                foreach ($submatch in @($match.data.submatches)) {
                    if ($pattern.Code -eq 'secret_assignment') {
                        $assignment = [regex]::Match([string]$submatch.match.text, $pattern.Pattern)
                        $candidate = if ($assignment.Groups[1].Success) { $assignment.Groups[1].Value } elseif ($assignment.Groups[2].Success) { $assignment.Groups[2].Value } else { $assignment.Groups[3].Value }
                        if ($candidate.Length -lt 16 -or (Test-TopicSecretPlaceholder -Value $candidate)) { continue }
                    }
                    New-TopicSecretFinding -RelativePath $relative -Line ([int]$match.data.line_number) -Code $pattern.Code -Message $pattern.Message
                }
            }
        }
}

# The largest file the scan reads: GitHub refuses a bigger one. Saved debates are often over 10 MB.
$script:TopicSecretScanLimit = 100MB

function Find-TopicSecret {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$Root, [string[]]$RelativePath)
    Set-StrictMode -Version Latest
    $wanted = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($name in @($RelativePath)) { if ($name) { [void]$wanted.Add(($name -replace '[\\]', '/').TrimStart('/')) } }
    # Every file is read unless its type is known to be binary (t/3522): a list of text types lets a
    # new one (.jsonl, .log) pass unread.
    $binary = @('.pdf', '.doc', '.docx', '.ppt', '.pptx', '.xls', '.xlsx', '.odt', '.epub', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.zip', '.gz', '.tgz', '.7z', '.tar', '.rar', '.mp3', '.mp4', '.wav', '.mov', '.avi', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.exe', '.dll', '.so', '.dylib', '.npy', '.npz', '.parquet', '.pyc')
    $files = [System.Collections.Generic.List[System.IO.FileInfo]]::new()
    $pending = [System.Collections.Generic.Stack[string]]::new()
    $pending.Push($Root)
    while ($pending.Count -gt 0) {
        $folder = $pending.Pop()
        foreach ($name in [System.IO.Directory]::EnumerateFiles($folder)) {
            $extension = [System.IO.Path]::GetExtension($name).ToLowerInvariant()
            if ($binary -notcontains $extension) { $files.Add([System.IO.FileInfo]::new($name)) }
        }
        foreach ($directory in [System.IO.Directory]::EnumerateDirectories($folder)) {
            $name = [System.IO.Path]::GetFileName($directory)
            if ($name -eq '.git') { continue }
            # Never follow a pack link outside the tree being scanned.
            if (([System.IO.File]::GetAttributes($directory) -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            $pending.Push($directory)
        }
    }
    $files = @($files | Sort-Object FullName)
    $rg = @(Get-Command rg -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($wanted.Count -eq 0 -and $rg.Count -gt 0) {
        try {
            $smallFiles = @($files | Where-Object { $_.Length -le $script:TopicSecretScanLimit })
            if ($smallFiles.Count -gt 0) { Invoke-TopicSecretRipgrep -Root $Root -RgPath $rg[0].Source -Files $smallFiles }
            $largeFiles = @($files | Where-Object { $_.Length -gt $script:TopicSecretScanLimit })
            foreach ($file in $largeFiles) {
                $relative = $file.FullName.Substring($Root.Length).TrimStart([char]92, [char]47) -replace '[\\]', '/'
                New-TopicSecretFinding -RelativePath $relative -Line 0 -Code 'secret_scan_file_too_large' -Message 'Text file exceeds the 100 MB secret-scan limit; split it or scan it explicitly before pushing.'
            }
            return
        }
        catch { Write-Warning "Topic secret scan: ripgrep failed ($($_.Exception.Message)); using the built-in scanner." }
    }
    elseif ($wanted.Count -eq 0) { Write-Warning 'Topic secret scan: rg was not found; using the built-in scanner.' }
    foreach ($file in $files) {
        $relative = $file.FullName.Substring($Root.Length).TrimStart([char]92, [char]47) -replace '[\\]', '/'
        if ($wanted.Count -gt 0 -and -not $wanted.Contains($relative)) { continue }
        if ($file.Length -gt $script:TopicSecretScanLimit) {
            New-TopicSecretFinding -RelativePath $relative -Line 0 -Code 'secret_scan_file_too_large' -Message 'Text file exceeds the 100 MB secret-scan limit; split it or scan it explicitly before pushing.'
            continue
        }
        try {
            $text = [System.IO.File]::ReadAllText($file.FullName)
            Test-TopicSecretText -RelativePath $relative -LineNumber 1 -Text $text
        }
        catch {
            New-TopicSecretFinding -RelativePath $relative -Line 0 -Code 'secret_read_failed' -Message 'File could not be read for the secret scan; make it readable and run the check again.'
        }
    }
}
