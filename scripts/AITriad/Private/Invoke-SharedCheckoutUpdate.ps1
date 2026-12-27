# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3045 step 2: `Show-TaxonomyEditor -Dev -UpdateCode`, the one asked-for way a launch updates a guarded checkout. All the safety is in
# operations/devops/shared-checkout-ff.mjs (notice, wait, hold, re-checks, hooks-off merge); this file only decides WHO is asking and reports
# what happened. It never sets the fast-forward token, never retries and never touches the tree itself.

$script:SharedCheckoutLeadId = 'cad2074a-520d-414b-a665-d505a9d24de5'   # DevOps Lead (t/3045#5)

function Invoke-SharedCheckoutUpdate {
    <#
    .SYNOPSIS
        Ask the guarded-checkout update tool to fast-forward $CodeRoot. Never throws; the launch goes on with whatever is on disk.
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param([Parameter(Mandatory)][string]$CodeRoot)

    # A non-zero exit from git or the tool is an answer here, not an error: with this preference on, the caller's 'Stop' would abort the launch.
    $PSNativeCommandUseErrorActionPreference = $false
    $stale = "The launch continues with the files on disk, which may be behind GitHub."
    Push-Location $CodeRoot
    try {
        if (-not (Test-GuardedCheckout)) {
            Write-Info 'This checkout is updated on every launch, so -UpdateCode changes nothing here.'
            return
        }
        $null = git fetch origin 2>&1
        if ($LASTEXITCODE -ne 0) { Write-Warn "Could not fetch from GitHub, so the code was not updated. $stale"; return }
        $behind = git rev-list --count HEAD..origin/main 2>$null
        if ($LASTEXITCODE -eq 0 -and [int]$behind -eq 0) { Write-OK 'Nothing to update: the code has everything on GitHub''s main'; return }
    }
    finally {
        Pop-Location
    }

    $sender = Get-SharedCheckoutSender
    if (-not $sender) {
        Write-Warn "-UpdateCode needs a person at an interactive prompt, or an agent session with INTERWEAVE_COLLABORATOR set; this is neither, so the code was not updated. $stale"
        return
    }
    $tool = Join-Path $CodeRoot 'operations' 'devops' 'shared-checkout-ff.mjs'
    if (-not (Test-Path -LiteralPath $tool) -or -not (Get-Command node -ErrorAction SilentlyContinue)) {
        Write-Warn "The update needs node and $tool, and one is missing, so the code was not updated. $stale"
        return
    }

    # The session checks cannot tell a hidden, unattended script from a person (t/3045#22), so 'human' must also answer. Agents are not asked.
    if ($sender -eq 'human' -and -not (Confirm-SharedCheckoutUpdate)) {
        Write-Info "Not updating. $stale"
        return
    }

    Write-Info 'Updating the code. This takes over 5 minutes: the agents working in this folder get a notice first, the tool then waits 5 minutes, and any of them can stop it. The editor starts afterwards.'
    $result = Invoke-SharedCheckoutFfTool -Tool $tool -CodeRoot $CodeRoot -Sender $sender -Lead $script:SharedCheckoutLeadId
    if ($result.ExitCode -eq 0) {
        Write-OK 'The code was updated from GitHub. Open a new PowerShell window later to load the new module.'
        return
    }
    $why = @($result.Action) + @($result.Reasons) | Where-Object { $_ }
    Write-Warn "The code update did not complete (exit $($result.ExitCode)$(if ($why) { ': ' + ($why -join '; ') })). $stale Run it again when the reason is cleared."
}

function Get-SharedCheckoutSender {
    # The identity the tool posts its notice as: an agent's own id, else 'human' only for a person at an interactive prompt (t/3045#6), else nothing.
    # A set variable means an agent session: it must be an id, so it can never name 'human' and skip the check below.
    if ($env:INTERWEAVE_COLLABORATOR) {
        if ([guid]::TryParse($env:INTERWEAVE_COLLABORATOR, [ref][guid]::Empty)) { return $env:INTERWEAVE_COLLABORATOR }
        return $null
    }
    if (Test-InteractiveSession) { return 'human' }
    return $null
}

function Confirm-SharedCheckoutUpdate {
    # Default No. Anything but an explicit Yes, including a prompt that fails, is No.
    try {
        $answer = $Host.UI.PromptForChoice(
            'Update the code',
            'This sends a notice to the agents and takes over 5 minutes. Update now?',
            @('&Yes', '&No'),
            1)
        return $answer -eq 0
    }
    catch {
        Write-Warn "Could not ask whether to update, so the answer is No: $($_.Exception.Message)"
        return $false
    }
}

function Test-InteractiveSession {
    if (-not [Environment]::UserInteractive -or [Console]::IsInputRedirected) { return $false }
    return -not (Test-NonInteractiveArgument -Argument ([Environment]::GetCommandLineArgs()))
}

function Test-NonInteractiveArgument {
    # -NonInteractive in any form pwsh accepts: -noni or longer, with -, -- or /.
    param([string[]]$Argument)
    return [bool](@($Argument) -match '^(--?|/)noni').Count
}

function Invoke-SharedCheckoutFfTool {
    # Runs the tool, showing its progress lines as they come; its last JSON line is the result.
    param([string]$Tool, [string]$CodeRoot, [string]$Sender, [string]$Lead)
    $last = $null
    # Every other line goes to the window, replies from agents included (t/3572).
    & node $Tool --repo $CodeRoot --sender $Sender --lead $Lead | ForEach-Object {
        if ("$_".StartsWith('{')) {
            if ($last) { Write-Host "         $last" }
            $last = "$_"
        }
        else { Write-Host "         $_" }
    }
    $exit = $LASTEXITCODE
    $out = $null
    if ($last) {
        try { $out = $last | ConvertFrom-Json } catch { Write-Warn "The update tool's result line could not be read: $($_.Exception.Message)" }
    }
    [pscustomobject]@{
        ExitCode = $exit
        Action   = if ($out -and $out.PSObject.Properties['action']) { $out.action } else { $null }
        Reasons  = @(if ($out) { foreach ($n in 'reasons', 'holds', 'error') { if ($out.PSObject.Properties[$n]) { $out.$n } } })
    }
}
