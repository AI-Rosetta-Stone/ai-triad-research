#Requires -Version 7.0
# t/3184: run nightly, not on every PR (it takes minutes), so the name is not *.Tests.ps1: the CI shards only take those.
#   Invoke-Pester -Path tests/rehearsal/TopicRehearsal.Nightly.ps1
# A throwaway topic goes through the new-topic setup steps. The real step programs run under Node; only
# their model requests are answered, from tests/fixtures/topic-rehearsal. Missing Node, tsx or an answer fails the test, never skips it.

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $script:Repo = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'NODE_OPTIONS', 'TOPIC_REHEARSAL_ANSWERS', 'TOPIC_REHEARSAL_LOG', 'GEMINI_API_KEY', 'AI_API_KEY', 'AI_MODEL') {
        $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name)
    }
    $script:User = Join-Path $TestDrive 'home'
    $null = New-Item -ItemType Directory -Path $script:User -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    $env:HOME = $script:User; $env:USERPROFILE = $script:User; $env:XDG_CONFIG_HOME = $script:User

    $Fixtures = Join-Path $PSScriptRoot '..' 'fixtures' 'topic-rehearsal'
    $script:Log = Join-Path $TestDrive 'refused.log'
    $env:TOPIC_REHEARSAL_ANSWERS = Join-Path $Fixtures 'answers.json'
    $env:TOPIC_REHEARSAL_LOG = $script:Log
    # UriKind.Absolute: on Linux, [uri] reads a rooted path as a relative address and its AbsoluteUri is empty.
    $Preload = [System.Uri]::new((Join-Path $Fixtures 'replay-fetch.mjs'), [System.UriKind]::Absolute).AbsoluteUri
    $env:NODE_OPTIONS = "--import $Preload"
    $env:GEMINI_API_KEY = 'recorded-answers-no-key'
    $env:AI_API_KEY = $null; $env:AI_MODEL = $null

    # Python builds the embeddings; its own tests cover it.
    Mock -ModuleName AITriad Update-TaxEmbeddings { }

    function script:Assert-AllRecorded { if (Test-Path -LiteralPath $script:Log) { @(Get-Content -LiteralPath $script:Log) | Should -BeNullOrEmpty } }
    function script:Get-Flow { Get-RSTopicFlow -Path $script:Pack }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    Remove-Module RosettaStone -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'rehearsal: a throwaway topic from the issue to the debater voices (t/3184)' {
    BeforeAll {
        $script:Pack = (New-TopicPack -Path (Join-Path $TestDrive 'rehearsal') -Name 'Tidal power' 6>$null).Path
        $script:PriorRoot = $env:AI_TRIAD_DATA_ROOT
        $null = Use-TopicPack -Path $script:Pack 6>$null
    }
    AfterAll { $env:AI_TRIAD_DATA_ROOT = $script:PriorRoot; InModuleScope AITriad { Initialize-DataConfig -Force } }

    It 'stage 1: checks the issue and approves it' {
        $Check = Test-TopicIssue -Path $script:Pack -Issue 'Should the coast build tidal power?'
        script:Assert-AllRecorded
        $Check.status | Should -Be 'Completed'
        $null = Set-TopicIssue -Path $script:Pack -Issue $Check.result.issue -TopicId $Check.result.topicId -DomainPhrase $Check.result.domainPhrase -BudgetUsd 20 6>$null
        (script:Get-Flow)['stages']['1']['state'] | Should -Be 'approved'
    }

    It 'stage 2: suggests sub-topics and approves them' {
        $Found = Find-TopicSubtopic -Path $script:Pack
        script:Assert-AllRecorded
        $Found.status | Should -Be 'Completed'
        (Set-TopicSubtopic -Path $script:Pack -Subtopic $Found.result.subtopics 6>$null).State | Should -Be 'approved'
    }

    It 'stage 3: suggests camps, compares them and approves them' {
        $Found = Find-TopicCamp -Path $script:Pack
        script:Assert-AllRecorded
        $Found.status | Should -Be 'Completed'
        (Set-TopicCamp -Path $script:Pack -Camp $Found.result.camps 6>$null).State | Should -Be 'approved'
    }

    It 'stage 4: drafts the first ideas, approves them, and the taxonomy holds together' {
        $Seed = New-TopicSeed -Path $script:Pack
        script:Assert-AllRecorded
        $Seed.status | Should -Be 'Completed'
        $Seed.result.ids.Count | Should -Be 55
        Approve-TaxonomyProposal -Path $Seed.result.proposalFile -ApproveAll 6>$null
        Test-Path -LiteralPath (Join-Path $script:Pack 'taxonomy' 'skeptic.json') | Should -BeTrue
        (script:Get-Flow)['stages']['4']['state'] | Should -Be 'approved'
        $Integrity = Test-TaxonomyIntegrity -PassThru 6>$null
        $Integrity.Nodes | Should -Be 55
        # The embeddings are stubbed here; anything else is a broken link (a new topic has no policy file, t/3837).
        @($Integrity.Details | Where-Object Check -NE 'Embeddings') | Should -BeNullOrEmpty
    }

    It 'stage 5: drafts the voices, approves them and hears them in a short debate' {
        $Voices = New-CampPersona -Path $script:Pack
        script:Assert-AllRecorded
        $Voices.status | Should -Be 'Completed'
        # t/3856: without this a step that asks for other camps fails below as 'Cannot index into a null array'.
        foreach ($Camp in 'builder', 'guardian', 'skeptic') {
            $Voices.result.PSObject.Properties[$Camp] | Should -Not -BeNullOrEmpty -Because "the voices step must answer this topic's camp '$Camp' (it answered: $(@($Voices.result.PSObject.Properties.Name) -join ', ')); a step that uses the AI topic's camps fails here"
        }
        foreach ($Camp in 'builder', 'guardian', 'skeptic') { $null = Set-CampPersona -Path $script:Pack -Camp $Camp -Persona $Voices.result.$Camp 6>$null }
        (script:Get-Flow)['stages']['5']['state'] | Should -Be 'approved'
        $Debate = Test-CampPersona -Path $script:Pack 3>$null
        script:Assert-AllRecorded
        $Debate.status | Should -Be 'Completed'
        Test-Path -LiteralPath $Debate.result.debatePath | Should -BeTrue
        # t/3184: either message means the debate used the AI topic's camps. The debate keeps them in its flight record.
        $Flight = @(Get-ChildItem -LiteralPath (Join-Path $script:Pack 'debates') -Filter '*-flight-recorder.jsonl')
        $Flight.Count | Should -BeGreaterThan 0
        @(Select-String -LiteralPath $Flight.FullName -Pattern 'no topic camps were passed') | Should -BeNullOrEmpty
    }

    It 'stage 6: brings in one document, summarizes it, and says what comes next' {
        $Source = Join-Path $TestDrive 'tides.md'
        Set-Content -LiteralPath $Source -Value "# Tides and the harbour`n`nA tidal barrage would raise household bills for a decade and change where herring spawn."
        $null = Import-AITriadDocument -File $Source -NoSummarize -SkipAiMeta -SkipWayback 6>$null
        $Docs = @(Get-ChildItem -LiteralPath (InModuleScope AITriad { Get-SourcesDir }) -Directory | Where-Object Name -NotLike '_*')
        $Docs.Count | Should -Be 1
        $script:DocId = $Docs[0].Name
        Mock -ModuleName AIEnrich Invoke-RestMethod {
            if ($Uri -notmatch ':generateContent') { return [pscustomobject]@{ totalTokens = 1000 } }
            $Answer = @{ pov_summaries = @{ builder = @{ key_points = @() }; guardian = @{ key_points = @() }; skeptic = @{ key_points = @() } }; factual_claims = @(); unmapped_concepts = @() } | ConvertTo-Json -Depth 8
            ([pscustomobject]@{ candidates = @(@{ content = @{ parts = @(@{ text = $Answer }) }; finishReason = 'STOP' }); usageMetadata = @{ promptTokenCount = 1000; candidatesTokenCount = 500 } } | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        }
        if ($env:TOPIC_REHEARSAL_ESTIMATE) { Invoke-BatchSummary -DocId $script:DocId -WhatIf 6>$null | ConvertTo-Json -Depth 6 -Compress | Set-Content -LiteralPath $env:TOPIC_REHEARSAL_ESTIMATE }
        Invoke-BatchSummary -DocId $script:DocId 6>$null
        Test-Path -LiteralPath (Join-Path (InModuleScope AITriad { Get-SummariesDir }) "$($script:DocId).json") | Should -BeTrue
        Should -Invoke -ModuleName AIEnrich Invoke-RestMethod
        # t/3231: the import and the summary's status are both committed in the documents repository.
        git -C (Join-Path $script:Pack 'sources') status --porcelain | Should -BeNullOrEmpty
        (Get-TopicStatus -Path $script:Pack 6>$null) | Should -Not -BeNullOrEmpty

        # t/3482 (D-291): the publish check wants a web address for a source a summary quotes, and caps the quoted words.
        $SummaryFile = Join-Path (InModuleScope AITriad { Get-SummariesDir }) "$($script:DocId).json"
        $Summary = Get-Content -Raw -LiteralPath $SummaryFile | ConvertFrom-Json
        $Summary.factual_claims = @(@{ claim = 'Bills rise.'; verbatim = 'raise household bills' })
        $Summary | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $SummaryFile
        $Codes = { @((Test-TopicPack -Path $script:Pack 3>$null 6>$null).Findings.Code | Where-Object { $_ -match '^(source_address|quote_limit|summary_unreadable)' }) }
        & $Codes | Should -Be 'source_address_missing'
        $Record = Join-Path (InModuleScope AITriad { Get-SourcesDir }) $script:DocId 'metadata.json'
        $Metadata = Get-Content -Raw -LiteralPath $Record | ConvertFrom-Json
        $Metadata | Add-Member -NotePropertyName url -NotePropertyValue 'https://example.org/tides' -Force
        $Metadata | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $Record
        & $Codes | Should -BeNullOrEmpty
    }
}
