# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Update-RSTaxEmbeddings {
    <#
    .SYNOPSIS
        Regenerates the topic's taxonomy/embeddings.json from all its POV JSON files (t/2075; the platform command behind AITriad's Update-TaxEmbeddings).
    .DESCRIPTION
        Calls embed_taxonomy.py generate (found beside this module's folder: dev scripts/, package module root) to rebuild the semantic
        embeddings. Requires Python with sentence-transformers. This command WRITES, so it refuses a context whose manifest was invalid
        (Assert-RSTopicContextValid): an invalid topic.json stops it before the Python script runs.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted (the session default from Use-RSTopic, else an error).
    .PARAMETER AutoCommit
        On success, git-add + commit <TaxonomyDir>/embeddings.json to the DATA repo with a machine-attributed message, so a run never leaves
        unattributed churn in the shared data checkout (t/2753). Default $true. Pipeline callers that own the broader commit pass
        -AutoCommit:$false. No-op when the file is unchanged, git is absent, or the data root is not a git work tree (warns, never throws).
    .EXAMPLE
        Update-RSTaxEmbeddings -TopicContext $ctx
    .EXAMPLE
        Update-RSTaxEmbeddings -TopicContext $ctx -AutoCommit:$false   # pipeline owns the commit
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [psobject]$TopicContext,
        [switch]$AutoCommit = $true,
        # The data root whose git is run as it is; any other topic folder goes through the pack's policy check (t/3174).
        [AllowEmptyString()][string]$PlainGitRoot = ''
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    $TopicContext = Resolve-RSTopicContext -TopicContext $TopicContext
    # A write: an invalid manifest stops the command here, before the Python script runs and before anything in the taxonomy directory can change.
    Assert-RSTopicContextValid -TopicContext $TopicContext -Command 'Update-RSTaxEmbeddings'
    $Fact = Get-RSTopicContextFact -TopicContext $TopicContext -Command 'Update-RSTaxEmbeddings'

    # The loader takes its directories from OUR context, never from its own environment or config file (PA t/2075#15): refuse a context that has none before it runs.
    foreach ($Pair in @(@('TaxonomyDir', $Fact.TaxonomyDir), @('ConflictsDir', $Fact.ConflictsDir))) {
        if ([string]::IsNullOrWhiteSpace($Pair[1])) {
            throw (New-RSActionableError -Goal 'Regenerate taxonomy/embeddings.json from the POV JSON files' `
                -Problem "The topic context has no $($Pair[0]), so the embedding loader would have to guess which directory to read and write." `
                -Location 'Update-RSTaxEmbeddings' `
                -NextSteps @("Build the context with a $($Pair[0]) (New-RSTopicContext -PackRoot / -ConflictsDir), or use the context your application's wrapper builds"))
        }
    }

    # Platform code: the loader script sits next to this module's folder in both layouts (dev: scripts/, package: the module root); no environment variable.
    $EmbedScript = Join-Path $script:ModuleParent 'embed_taxonomy.py'
    if (-not (Test-Path $EmbedScript)) {
        Write-Error "embed_taxonomy.py not found at $EmbedScript"
        return
    }

    # The files the loader reads come from THIS context's manifest, each value after an option name, never from a glob of the directory (t/2223, PA t/2223#6):
    # a camp's nodes are recorded under its manifest key, the situations file's under 'situations'; the policy file is the manifest's and is not read when the policy module is off.
    $FileArgs = @(Get-RSEmbeddingFileArgument -Manifest $Fact.Manifest)

    Write-Host "Generating taxonomy embeddings..." -ForegroundColor Cyan
    if (Get-Command python -ErrorAction SilentlyContinue) { $PythonCmd = 'python' } else { $PythonCmd = 'python3' }

    # Let a non-zero exit be handled by our own check below rather than a
    # terminating NativeCommandError (PS 7.4+ default under -ErrorActionPreference Stop),
    # so the real stderr can be captured and surfaced (t/1653).
    $PSNativeCommandUseErrorActionPreference = $false

    # Capture the Python subprocess stderr verbatim. A bare exit-code message
    # masked the real traceback (e.g. an AttributeError at embed_taxonomy.py:204
    # was misdiagnosed as a missing sentence-transformers install — t/1653).
    # stdout still streams to the host so live progress remains visible.
    $StderrFile = [System.IO.Path]::GetTempFileName()
    try {
        & $PythonCmd $EmbedScript --taxonomy-dir $Fact.TaxonomyDir @FileArgs generate --conflicts-dir $Fact.ConflictsDir 2> $StderrFile
        $ExitCode = $LASTEXITCODE
        $StderrText = if (Test-Path $StderrFile) { Get-Content -Raw -Path $StderrFile } else { '' }
    }
    finally {
        Remove-Item -Path $StderrFile -Force -ErrorAction SilentlyContinue
    }

    if ($ExitCode -ne 0) {
        if ([string]::IsNullOrWhiteSpace($StderrText)) {
            $Problem = "embed_taxonomy.py generate exited with code $ExitCode (no stderr was captured from the Python subprocess)."
        } else {
            $Problem = "embed_taxonomy.py generate exited with code $ExitCode. Python stderr (verbatim):`n$($StderrText.TrimEnd())"
        }
        throw (New-RSActionableError `
            -Goal 'Regenerate taxonomy/embeddings.json from the POV JSON files' `
            -Problem $Problem `
            -Location "Update-RSTaxEmbeddings -> $EmbedScript generate" `
            -NextSteps @(
                'Read the Python traceback above — it names the failing file, line, and exception.',
                'If it is a ModuleNotFoundError/ImportError, install the dependencies (sentence-transformers and the rest): pip install -r scripts/requirements.txt',
                "To see full unbuffered output, run the script directly: $PythonCmd `"$EmbedScript`" --taxonomy-dir `"$($Fact.TaxonomyDir)`" $($FileArgs -join ' ') generate --conflicts-dir `"$($Fact.ConflictsDir)`""
            ))
    }
    Write-Host "Embeddings updated successfully." -ForegroundColor Green

    # ── Auto-commit to the DATA repo (t/2753) ────────────────────────────────
    # Prevent shared-data-checkout drift: a regen must never leave unattributed
    # embeddings.json churn in the shared data tree (the t/2750 incident). Commit it
    # here with machine attribution unless the pipeline owns the broader commit
    # (-AutoCommit:$false). Narrow staging (embeddings.json only), no-change guard,
    # and graceful degradation (warn, never throw — the embeddings are already written).
    if ($AutoCommit) {
        $DataRoot = $Fact.DataRoot
        $EmbFile  = Join-Path $Fact.TaxonomyDir 'embeddings.json'
        $GitCmd   = Get-Command git -ErrorAction SilentlyContinue

        if ($GitCmd -and $DataRoot -and (Get-RSTopicFolder -Path $DataRoot -PlainGitRoot $PlainGitRoot)) {
            # A topic pack's git runs only through the policy check.
            try { $null = Save-RSPackCommit -Path $DataRoot -Files @([System.IO.Path]::GetRelativePath($DataRoot, $EmbFile).Replace('\', '/')) -Message 'chore(embed): auto-commit embeddings [Update-TaxEmbeddings]' }
            catch { Write-Warning "Update-RSTaxEmbeddings: -AutoCommit skipped. $($_.Exception.Message)" }
        }
        elseif (-not $GitCmd) {
            Write-Warning "Update-RSTaxEmbeddings: -AutoCommit skipped — git not found on PATH. Commit embeddings.json manually to avoid shared-checkout drift (t/2753)."
        }
        elseif (-not $DataRoot -or ((& git -C $DataRoot rev-parse --is-inside-work-tree 2>$null) -ne 'true')) {
            Write-Warning "Update-RSTaxEmbeddings: -AutoCommit skipped — data root '$DataRoot' is not a git work tree. Commit embeddings.json manually (t/2753)."
        }
        elseif (-not (Test-Path $EmbFile)) {
            Write-Warning "Update-RSTaxEmbeddings: -AutoCommit skipped — embeddings.json not found at '$EmbFile'."
        }
        else {
            $Status = (& git -C $DataRoot status --porcelain -- $EmbFile 2>$null) -join "`n"
            if ([string]::IsNullOrWhiteSpace($Status)) {
                Write-Host "AutoCommit: embeddings.json unchanged — nothing to commit." -ForegroundColor DarkGray
            }
            else {
                & git -C $DataRoot add -- $EmbFile 2>&1 | Out-Null
                $CommitMsg = "chore(embed): auto-commit embeddings [Update-TaxEmbeddings]`n`nCo-Authored-By: PowerShell (Orca) <main.scripts@ai-triad-research.orca.local>"
                & git -C $DataRoot commit -m $CommitMsg 2>&1 | Out-Null
                if ($LASTEXITCODE -eq 0) {
                    Write-Host "AutoCommit: committed embeddings.json to '$DataRoot'." -ForegroundColor Green
                }
                else {
                    Write-Warning "Update-RSTaxEmbeddings: -AutoCommit commit failed (git exit $LASTEXITCODE) — embeddings.json is staged but uncommitted. Finish manually: git -C `"$DataRoot`" commit (t/2753)."
                }
            }
        }
    }
}
