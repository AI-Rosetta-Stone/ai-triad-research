# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/957 (t/75 step 4): .github/workflows/deploy-infra.yml, the manual infra-only apply of the monitoring
# module. Static checks on the workflow text, written as ONE function over the text so the second Describe
# can edit a copy and assert each guard is caught when it is removed (the failing arm of every rule).
# The verdict itself is tested in tests/InfraWhatIfVerdict.Tests.ps1; this file pins that the workflow
# cannot skip it, cannot apply without it, and cannot widen past the module.

BeforeAll {
    $script:Root = Join-Path $PSScriptRoot '..'
    $script:Wf = Get-Content (Join-Path $script:Root '.github' 'workflows' 'deploy-infra.yml') -Raw
    $script:Main = Get-Content (Join-Path $script:Root 'deploy' 'azure' 'main.bicep') -Raw

    # The text of one step, from its `- name:` line to the next step (or the end).
    function Get-Step([string]$Text, [string]$NamePattern) {
        $m = [regex]::Match($Text, "(?s)(?m)^      - (?:name: )?[^\r\n]*$NamePattern[^\r\n]*\r?\n.*?(?=^      - |\z)")
        if (-not $m.Success) { return $null }
        $m.Value
    }
    # Every way the workflow breaks one of its guards. Empty means every guard holds.
    function Get-DeployInfraFindings([string]$Text) {
        $f = [System.Collections.Generic.List[string]]::new()
        $stripped = ($Text -split "`n" | Where-Object { $_ -notmatch '^\s*#' }) -join "`n"

        if ($stripped -notmatch '(?m)^on:\s*\r?\n\s+workflow_dispatch:') { $f.Add('not workflow_dispatch') }
        if ($stripped -match '(?m)^\s+(push|pull_request|pull_request_target|schedule|workflow_run):') { $f.Add('has an automatic trigger') }
        if ($stripped -notmatch "(?s)apply:.*?default: 'false'") { $f.Add("apply does not default to 'false'") }
        if ($stripped -notmatch '(?m)^    environment: production\s*$') { $f.Add('not on the production environment') }
        if ($stripped -notmatch 'refs/heads/main') { $f.Add('no main-only guard') }
        if ($Text -notmatch 'KNOWN LIMIT[^\n]*not stopped') { $f.Add('the header does not state that a deploy started during an apply is not stopped') }

        # Order: guards first, then login, then read, what-if, verdict, apply, post-check.
        $order = 'Refuse any ref but main', 'Require a recorded go', 'Refuse while a deploy', 'Refuse an empty alert email', 'Log in to Azure', 'Read the module', 'What-if of the monitoring module', 'Verdict on the what-if', 'Refuse a deploy that started since the early check', 'Apply the monitoring module', 'After the apply'
        $pos = foreach ($n in $order) { $i = $Text.IndexOf("name: $n"); if ($i -lt 0) { $f.Add("missing step '$n'") }; $i }
        $known = @($pos | Where-Object { $_ -ge 0 })
        if ($known.Count -eq $order.Count -and (($known | Sort-Object) -join ',') -ne ($known -join ',')) { $f.Add('steps are out of order') }

        # TL on PR #5801: the PI's go for apply=true is RECORDED, not procedural. The step refuses before the Azure login.
        if ($stripped -notmatch "(?s)go_ref:.*?default: ''") { $f.Add('no go_ref input') }
        $go = Get-Step $stripped 'Require a recorded go'
        if ($go -and $go -notmatch [regex]::Escape('^t/[0-9]+#[0-9]+')) { $f.Add('the go step does not require a t/N#M reference') }
        if ($go -and $go -notmatch [regex]::Escape('grep -Fq -- "$RUN_SHA"')) { $f.Add('the go step does not require the commit SHA') }
        if ($go -and $go -notmatch 'GITHUB_STEP_SUMMARY') { $f.Add('the go step does not write go_ref to the run summary') }
        if ($go) {
            $goScript = ($go -split 'run: |', 2)[1]
            if ($goScript -match '${{') { $f.Add('the go step puts an expression in the script (injection), not in env') }
        }

        $email = Get-Step $stripped 'Refuse an empty alert email'
        if ($email -and $email -notmatch 'exit 1') { $f.Add('the empty-email step does not fail') }
        if ($email -and $email -notmatch '-lt 3') { $f.Add('the empty-email step does not test the length') }

        $deploys = Get-Step $stripped 'Refuse while a deploy'
        if ($deploys -and ($deploys -notmatch 'deploy-azure\.yml' -or $deploys -notmatch 'deploy-staging\.yml')) { $f.Add('the concurrent-deploy step misses a deploy workflow') }
        if ($deploys -and $deploys -notmatch 'could not read') { $f.Add('an unreadable run list is not a failure') }

        $wi = Get-Step $stripped 'What-if of the monitoring module'
        if ($wi -and $wi -match '\|\|\s*true') { $f.Add('the what-if swallows its failure (|| true)') }
        if ($wi -and $wi -notmatch 'if ! az deployment group what-if') { $f.Add('the what-if exit code is not checked') }

        $verdict = Get-Step $stripped 'Verdict on the what-if'
        if ($verdict -and $verdict -notmatch 'Get-InfraWhatIfVerdict -Result') { $f.Add('the verdict step does not call Get-InfraWhatIfVerdict') }
        if ($verdict -and $verdict -notmatch '(?s)-not \$v\.Pass.*exit 1') { $f.Add('a non-Pass verdict does not fail the run') }

        $late = Get-Step $stripped 'Refuse a deploy that started since the early check'
        if ($late -and ($late -notmatch 'deploy-azure\.yml' -or $late -notmatch 'deploy-staging\.yml')) { $f.Add('the last guard misses a deploy workflow') }
        if ($late -and $late -notmatch 'could not read') { $f.Add('the last guard treats an unreadable run list as clear') }
        if ($late -and $late -notmatch "if: \`$\{\{ inputs\.apply == 'true' \}\}") { $f.Add('the last guard is not gated with the apply') }

        $apply = Get-Step $stripped 'Apply the monitoring module'
        if ($apply -and $apply -notmatch "if: \`$\{\{ inputs\.apply == 'true' \}\}") { $f.Add("the apply is not gated on inputs.apply == 'true'") }
        if ($apply -and $apply -notmatch '--mode Incremental') { $f.Add('the apply is not Incremental') }

        $after = Get-Step $stripped 'After the apply'
        if ($after -and $after -notmatch "if: \`$\{\{ inputs\.apply == 'true' \}\}") { $f.Add('the post-apply check is not gated with the apply') }
        if ($after -and $after -notmatch 'Deploy run\(s\) started during this window') { $f.Add('the moved error does not name deploy runs in the window') }
        if ($after -and $after -notmatch 'MOVED') { $f.Add('the post-apply check does not fail on a moved app') }
        if ($after -and $after -notmatch 'Changed\.Count -gt 0') { $f.Add('the post-apply check does not require nothing left to change') }

        # Only the module is ever a template; main.bicep, the budget and Key Vault diagnostics stay out.
        $templates = [regex]::Matches($stripped, '--template-file\s+(\S+)') | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique
        if (@($templates) -ne @('deploy/azure/infra-monitoring.bicep')) { $f.Add("template files are not the module alone: $($templates -join ', ')") }
        if ($stripped -match '(?i)kvDiagnostics|budget') { $f.Add('names the budget or Key Vault diagnostics') }
        $f
    }
}

Describe 'deploy-infra.yml (t/957)' -Tag 'devops' {
    It 'holds every guard' {
        $found = @(Get-DeployInfraFindings $script:Wf)
        $found | Should -BeNullOrEmpty -Because ($found -join '; ')
    }

    It 'finds the module as the only template and the step list is not vacuous' {
        (Get-Step $script:Wf 'Apply the monitoring module') | Should -Not -BeNullOrEmpty
        ([regex]::Matches($script:Wf, '(?m)^      - ')).Count | Should -BeGreaterThan 8
    }

    It 'pins the tags object to the var tags in main.bicep' {
        $bicep = [regex]::Match($script:Main, "(?s)var tags = \{(.*?)\}").Groups[1].Value
        $pairs = [regex]::Matches($bicep, "(?m)^\s*'?([\w-]+)'?:\s*'([^']*)'") | ForEach-Object { "$($_.Groups[1].Value)=$($_.Groups[2].Value)" } | Sort-Object
        $wfTags = [regex]::Match($script:Wf, "(?s)\`$tags = \[ordered\]@\{(.*?)\}").Groups[1].Value
        $wfPairs = [regex]::Matches($wfTags, "'?([\w-]+)'?\s*=\s*'([^']*)'") | ForEach-Object { "$($_.Groups[1].Value)=$($_.Groups[2].Value)" } | Sort-Object
        $pairs | Should -Not -BeNullOrEmpty
        ($wfPairs -join ',') | Should -Be ($pairs -join ',')
    }

    It "passes exactly the module's parameters" {
        $module = Get-Content (Join-Path $script:Root 'deploy' 'azure' 'infra-monitoring.bicep') -Raw
        $declared = [regex]::Matches($module, '(?m)^param (\w+) ') | ForEach-Object { $_.Groups[1].Value } | Sort-Object
        $given = [regex]::Matches((Get-Step $script:Wf 'Read the module'), '(?m)^\s+(\w+)\s+= @\{ value =') | ForEach-Object { $_.Groups[1].Value } | Sort-Object
        ($given -join ',') | Should -Be ($declared -join ',')
    }
}

# The failing arm: each case removes or weakens one guard in a COPY of the workflow and asserts the same
# check reports it.
Describe 'the checks catch a weakened workflow (t/957 failing arms)' {
    It '<Case>' -ForEach @(
        @{ Case = 'what-if failure swallowed'; From = 'if ! az deployment group what-if'; To = 'az deployment group what-if'; Match = 'exit code is not checked' }
        @{ Case = 'apply not gated on apply=true'; From = "- name: Apply the monitoring module`n        if: `${{ inputs.apply == 'true' }}"; To = '- name: Apply the monitoring module'; Match = 'apply is not gated' }
        @{ Case = 'apply defaults to true'; From = "default: 'false'"; To = "default: 'true'"; Match = "does not default to 'false'" }
        @{ Case = 'an automatic trigger is added'; From = "on:`n  workflow_dispatch:"; To = "on:`n  push:`n    branches: [main]`n  workflow_dispatch:"; Match = 'automatic trigger' }
        @{ Case = 'main.bicep becomes a template'; From = '--template-file deploy/azure/infra-monitoring.bicep'; To = '--template-file deploy/azure/main.bicep'; Match = 'template files are not the module alone' }
        @{ Case = 'the empty-email step stops failing'; From = 'if [ "${#ALERT_EMAIL}" -lt 3 ]; then'; To = 'if [ "${#ALERT_EMAIL}" -lt 0 ]; then'; Match = 'does not test the length' }
        @{ Case = 'a non-Pass verdict no longer fails'; From = 'if (-not $v.Pass) {'; To = 'if ($false) {'; Match = 'non-Pass verdict does not fail' }
        @{ Case = 'the last guard before the apply is removed'; From = '- name: Refuse a deploy that started since the early check (last guard before the apply)'; To = '- name: Something else'; Match = "missing step 'Refuse a deploy that started since the early check'" }
        @{ Case = 'the last guard stops failing closed'; From = 'could not read $wf runs ($st) right before'; To = 'unable to list $wf runs ($st) right before'; Match = 'unreadable run list as clear' }
        @{ Case = 'the moved error stops naming deploy runs'; From = 'Deploy run(s) started during this window'; To = 'Runs'; Match = 'does not name deploy runs' }
        @{ Case = 'the header drops the known limit'; From = 'KNOWN LIMIT (SO on t/957)'; To = 'NOTE (SO on t/957)'; Match = 'header does not state' }
        @{ Case = 'the go step is removed'; From = '- name: Require a recorded go for apply=true'; To = '- name: Something else'; Match = "missing step 'Require a recorded go'" }
        @{ Case = 'the go step stops requiring the SHA'; From = 'if ! printf ''%s'' "$GO_REF" | grep -Fq -- "$RUN_SHA"; then'; To = 'if false; then'; Match = 'does not require the commit SHA|steps are out of order' }
        @{ Case = 'the go_ref input is dropped'; From = "      go_ref:"; To = "      go_refx:"; Match = 'no go_ref input' }
        @{ Case = 'the budget joins the path'; From = '# The budget and Key Vault diagnostics stay OUT'; To = 'run: az consumption budget create # budget'; Match = 'budget or Key Vault diagnostics' }
    ) {
        $text = $script:Wf -replace "`r`n", "`n"
        $text.Contains($From) | Should -BeTrue -Because "the fixture anchor for '$Case' must exist in the workflow"
        $bad = $text.Replace($From, $To)
        (@(Get-DeployInfraFindings $bad) -join "`n") | Should -Match $Match
    }
}

# The go step run for real (bash), both arms: apply=true with no or a bad go_ref refuses; a good one passes.
Describe 'the recorded-go step refuses or passes (TL, PR #5801)' {
    BeforeAll {
        $script:Bash = (Get-Command bash -ErrorAction SilentlyContinue)
        $step = Get-Step ($script:Wf -replace "`r`n", "`n") 'Require a recorded go'
        $body = ($step -split '(?m)^\s+run: \|[ \t]*\n', 2)[1]
        $script:GoScript = (($body -split "`n") | ForEach-Object { if ($_.Length -ge 10) { $_.Substring(10) } else { $_ } }) -join "`n"
        $script:Sha = '0123456789abcdef0123456789abcdef01234567'
        function Invoke-GoStep([string]$Apply, [string]$GoRef, [string]$Sha) {
            $f = Join-Path ([IO.Path]::GetTempPath()) "go-step-$([guid]::NewGuid()).sh"
            $sum = Join-Path ([IO.Path]::GetTempPath()) "go-sum-$([guid]::NewGuid()).md"
            Set-Content -LiteralPath $f -Value $script:GoScript -NoNewline
            $env:APPLY = $Apply; $env:GO_REF = $GoRef; $env:RUN_SHA = $Sha; $savedSummary = $env:GITHUB_STEP_SUMMARY; $env:GITHUB_STEP_SUMMARY = $sum
            try { $out = & $script:Bash.Source $f 2>&1; [pscustomobject]@{ Exit = $LASTEXITCODE; Out = ($out -join "`n"); Summary = if (Test-Path $sum) { Get-Content -Raw $sum } else { '' } } }
            finally { Remove-Item $f, $sum -ErrorAction SilentlyContinue; $env:APPLY = $null; $env:GO_REF = $null; $env:RUN_SHA = $null; $env:GITHUB_STEP_SUMMARY = $savedSummary } # t/2936: restore, Pester shares one process
        }
    }
    It 'extracts the step script' { $script:GoScript | Should -Match 'GO_REF' }
    It 'apply=false ignores go_ref' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) {
        (Invoke-GoStep 'false' '' $script:Sha).Exit | Should -Be 0
    }
    It 'apply=true with no go_ref refuses' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) {
        $r = Invoke-GoStep 'true' '' $script:Sha
        $r.Exit | Should -Be 1; $r.Out | Should -Match 'needs go_ref'
    }
    It 'apply=true with a bad go_ref refuses (no t/N#M, or no SHA, or another commit''s SHA)' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) {
        (Invoke-GoStep 'true' "go $($script:Sha)" $script:Sha).Exit | Should -Be 1
        (Invoke-GoStep 'true' 't/957#9 go' $script:Sha).Exit | Should -Be 1
        (Invoke-GoStep 'true' ('t/957#9 go ' + ('f' * 40)) $script:Sha).Exit | Should -Be 1
        (Invoke-GoStep 'true' 't/957#9 go abc1234' $script:Sha).Exit | Should -Be 1
    }
    It 'apply=true with a good go_ref passes and records it' -Skip:(-not (Get-Command bash -ErrorAction SilentlyContinue)) {
        $r = Invoke-GoStep 'true' "t/957#9 the PI's go for $($script:Sha)" $script:Sha
        $r.Exit | Should -Be 0
        $r.Summary | Should -Match 't/957#9'
        $r.Summary | Should -Match $script:Sha
    }
}

# t/957 (found live 12-02): the workflow MERGED with a YAML error (a plain `run: echo "...: ..."` scalar holding a
# colon and a space), so GitHub refused it as a workflow file ("does not have a workflow_dispatch trigger", every push
# run failed with 0 jobs). Neither this file's text checks nor workflow-lint parse YAML, so nothing saw it. This
# Describe parses the real file with a real YAML parser, and its failing arm restores the exact mistake.
Describe 'deploy-infra.yml is valid YAML that GitHub can load (t/957)' -Tag 'devops' {
    BeforeAll {
        $script:Py = (Get-Command python3, python -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        # Returns @{ Ok; Message; Keys } from PyYAML. A missing python or PyYAML is a FAILURE, never a pass.
        function Test-WorkflowYaml([string]$Text) {
            if (-not $script:Py) { throw 'No python3 or python on PATH: the workflow cannot be parsed, so it is not verified. Install Python with PyYAML.' }
            $tmp = Join-Path ([IO.Path]::GetTempPath()) ("wf-" + [guid]::NewGuid().ToString('N') + '.yml')
            try {
                [IO.File]::WriteAllText($tmp, $Text, [Text.UTF8Encoding]::new($false))
                $code = 'import sys,yaml,json; d=yaml.safe_load(open(sys.argv[1],encoding="utf-8")); on=d.get("on", d.get(True)); print(json.dumps({"dispatch": isinstance(on,dict) and "workflow_dispatch" in on, "steps": len(d["jobs"]["infra"]["steps"])}))'
                $out = & $script:Py -I -c $code $tmp 2>&1
                if ($LASTEXITCODE -ne 0) { return @{ Ok = $false; Message = ($out -join ' ') } }
                $j = ($out -join '') | ConvertFrom-Json
                return @{ Ok = $true; Dispatch = [bool]$j.dispatch; Steps = [int]$j.steps; Message = '' }
            } finally { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        }
    }
    It 'parses, keeps workflow_dispatch, and has its steps' {
        $r = Test-WorkflowYaml $script:Wf
        $r.Ok | Should -BeTrue -Because $r.Message
        $r.Dispatch | Should -BeTrue
        $r.Steps | Should -BeGreaterThan 10
    }
    # GitHub evaluates every ${{ ... }} in a file, comments inside a run script included, and rejects an empty or
    # malformed one at dispatch ("An expression was expected", t/957 12-02) although PyYAML parses the file.
    It 'has no empty or text-only expression marker anywhere, comments included' {
        $bad = [regex]::Matches($script:Wf, '\$\{\{(?<body>[^}]*)\}\}') | Where-Object { $_.Groups['body'].Value.Trim() -eq '' -or $_.Groups['body'].Value.Trim() -match '^[^A-Za-z]+$' }
        @($bad).Count | Should -Be 0 -Because ('an expression body is empty or not an expression: ' + (($bad | ForEach-Object Value) -join ', '))
    }
    It 'catches an empty expression marker put back in a comment (the failing arm)' {
        $text = $script:Wf + "`n# note: not through " + '$' + "{{ }} here`n"
        $hits = [regex]::Matches($text, '\$\{\{(?<body>[^}]*)\}\}') | Where-Object { $_.Groups['body'].Value.Trim() -eq '' }
        @($hits).Count | Should -BeGreaterThan 0
    }
    It 'fails to parse when the colon-in-a-plain-scalar mistake is put back (the failing arm)' {
        $text = $script:Wf -replace "`r`n", "`n"
        $good = "        run: |`n          echo `"apply=false: the what-if"
        $text.Contains($good) | Should -BeTrue -Because 'the fixture anchor must exist'
        $bad = $text.Replace($good, "        run: echo `"apply=false: the what-if")
        (Test-WorkflowYaml $bad).Ok | Should -BeFalse
    }
}

# t/3715: the last step run for real, with az and gh stubbed. It must pass when the second what-if finds nothing to
# change, and still fail on any leftover change, the boot-warn rule's included (no change is ever waved through).
Describe 'the post-apply step fails on a leftover change (t/3715)' -Tag 'devops' {
    BeforeAll {
        $step = Get-Step ($script:Wf -replace "`r`n", "`n") 'After the apply'
        $body = ($step -split '(?m)^\s+run: \|[ \t]*\n', 2)[1]
        $script:AfterScript = (($body -split "`n") | ForEach-Object { if ($_.Length -ge 10) { $_.Substring(10) } else { $_ } }) -join "`n"
        function Invoke-AfterStep([object[]]$Changes) {
            $dir = New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) "after-$([guid]::NewGuid())")
            $app = '{"rev":"r1","image":"i1"}'
            Set-Content -LiteralPath (Join-Path $dir 'before.json') -Value ('{"prod":' + $app + ',"stg":' + $app + '}')
            Set-Content -LiteralPath (Join-Path $dir 'whatif.json') -Value (@{ status = 'Succeeded'; changes = @($Changes) } | ConvertTo-Json -Depth 8)
            $stubs = @"
function az { `$global:LASTEXITCODE = 0; if (`$args -contains 'what-if') { Get-Content -Raw -LiteralPath '$(Join-Path $dir 'whatif.json')' } else { '$app' } }
function gh { `$global:LASTEXITCODE = 0; '[]' }
`$env:SNAP_FILE = '$(Join-Path $dir 'before.json')'; `$env:PARAMS_FILE = 'unused'; `$env:STARTED_AT = '2026-01-01T00:00:00Z'
`$env:PROD_APP = 'prod'; `$env:STAGING_APP = 'stg'; `$env:RESOURCE_GROUP = 'rg'; `$env:RUNNER_TEMP = '$dir'
"@
            $file = Join-Path $dir 'step.ps1'
            Set-Content -LiteralPath $file -Value ($stubs + "`n" + $script:AfterScript)
            try {
                Push-Location $script:Root
                $out = & (Get-Process -Id $PID).Path -NoProfile -File $file 2>&1
                [pscustomobject]@{ Exit = $LASTEXITCODE; Out = ($out -join "`n") }
            } finally { Pop-Location; Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue }
        }
        function New-Change([string]$Name, [string]$Kind) {
            $rule = @{ properties = @{ enabled = $true; actions = @{ actionGroups = @('ag') } } }
            @{ resourceId = "/subscriptions/s/resourceGroups/rg/providers/Microsoft.Insights/scheduledQueryRules/$Name"; changeType = $Kind; before = $rule; after = $rule; delta = @() }
        }
    }
    It 'ends green when nothing is left to change' {
        $r = Invoke-AfterStep @(New-Change 'alert-data-root-boot-warn' 'NoChange')
        $r.Exit | Should -Be 0 -Because $r.Out
        $r.Out | Should -Match 'nothing left to change'
    }
    It 'fails when <Name> is still listed as a change' -ForEach @(
        @{ Name = 'alert-data-root-boot-warn' }, @{ Name = 'alert-github-api' }
    ) {
        $r = Invoke-AfterStep @((New-Change 'alert-restart-loop' 'NoChange'), (New-Change $Name 'Modify'))
        $r.Exit | Should -Be 1 -Because $r.Out
        $r.Out | Should -Match 'not at rest'
        $r.Out | Should -Match ([regex]::Escape($Name))
    }
}

# t/3715, Second Opinion on #9154: a runtime value handed to the module would make main.bicep's what-if skip it whole.
Describe 'main.bicep passes the module no identity lookup (t/3715)' -Tag 'devops' {
    It 'leaves the two identity ids to the module' {
        $call = [regex]::Match($script:Main, "(?s)(?m)^module monitoring 'infra-monitoring\.bicep' = .*?\r?\n\}").Value
        $call | Should -Not -BeNullOrEmpty
        $call | Should -Not -Match 'principalId|AppPrincipalId'
    }
}
