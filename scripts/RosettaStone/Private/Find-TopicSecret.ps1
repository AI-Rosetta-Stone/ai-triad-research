# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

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

    if ($Text -match '(?i)-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----') {
        New-TopicSecretFinding -RelativePath $RelativePath -Line $LineNumber -Code 'private_key' -Message 'Private key block found; remove it and rotate the key if it is real.'
    }
    if ($Text -match '(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:ant|proj)-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})') {
        New-TopicSecretFinding -RelativePath $RelativePath -Line $LineNumber -Code 'secret_token' -Message 'Credential-shaped token found; remove it and rotate the credential if it is real.'
    }
    $assignmentPattern = '(?i)[\"'']?(?:api[_-]?key|secret[_-]?(?:key|token)?|access[_-]?token|auth[_-]?token|password|passwd|pwd|client[_-]?secret)[\"'']?\s*(?:=|:)\s*(?:''([^'']+)''|"([^"]+)"|([^\s#;,}]+))'
    foreach ($assignment in [regex]::Matches($Text, $assignmentPattern)) {
        $candidate = if ($assignment.Groups[1].Success) { $assignment.Groups[1].Value } elseif ($assignment.Groups[2].Success) { $assignment.Groups[2].Value } else { $assignment.Groups[3].Value }
        if ($candidate.Length -ge 16 -and -not (Test-TopicSecretPlaceholder -Value $candidate)) {
            New-TopicSecretFinding -RelativePath $RelativePath -Line $LineNumber -Code 'secret_assignment' -Message 'Hard-coded credential assignment found; remove it and rotate the credential if it is real.'
        }
    }
}

function Find-TopicSecret {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$Root, [string[]]$RelativePath)
    Set-StrictMode -Version Latest
    $wanted = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    foreach ($name in @($RelativePath)) { if ($name) { [void]$wanted.Add(($name -replace '[\\]', '/').TrimStart('/')) } }
    $extensions = @('.json', '.md', '.txt', '.yml', '.yaml', '.ps1', '.psm1', '.psd1', '.js', '.jsx', '.ts', '.tsx', '.cs', '.py', '.xml', '.config', '.env', '.sh', '.toml', '.ini', '.csv', '.html', '.htm', '.properties', '.pem', '.key', '.ppk', '.asc', '.local')
    $files = @(Get-ChildItem -LiteralPath $Root -Recurse -File -Force | Where-Object {
            $_.FullName -notmatch '[\\/]\.git([\\/]|$)' -and
            ($extensions -contains $_.Extension.ToLowerInvariant() -or -not $_.Extension)
        } | Sort-Object FullName)
    foreach ($file in $files) {
        $relative = $file.FullName.Substring($Root.Length).TrimStart([char]92, [char]47) -replace '[\\]', '/'
        if ($wanted.Count -gt 0 -and -not $wanted.Contains($relative)) { continue }
        if ($file.Length -gt 10MB) {
            New-TopicSecretFinding -RelativePath $relative -Line 0 -Code 'secret_scan_file_too_large' -Message 'Text file exceeds the 10 MB secret-scan limit; split it or scan it explicitly before pushing.'
            continue
        }
        try {
            $lines = [System.IO.File]::ReadAllLines($file.FullName)
            for ($i = 0; $i -lt $lines.Count; $i++) {
                Test-TopicSecretText -RelativePath $relative -LineNumber ($i + 1) -Text $lines[$i]
            }
        }
        catch {
            New-TopicSecretFinding -RelativePath $relative -Line 0 -Code 'secret_read_failed' -Message 'File could not be read for the secret scan; make it readable and run the check again.'
        }
    }
}
