#Requires -Version 7.0
# Tag: unit (t/3231): a new topic's added document is committed in its sources repository.

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1')

    $script:Saved = @{}
    foreach ($Name in 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'AI_TRIAD_DATA_ROOT', 'AI_TRIAD_SOURCES_ROOT') { $script:Saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
    $script:User = Join-Path $TestDrive 'home'
    $script:Nameless = Join-Path $TestDrive 'home-nameless'
    $null = New-Item -ItemType Directory -Path $script:User, $script:Nameless -Force
    [System.IO.File]::WriteAllText((Join-Path $script:User '.gitconfig'), "[user]`n`tname = Test Person`n`temail = test@example.invalid`n")
    [System.IO.File]::WriteAllText((Join-Path $script:Nameless '.gitconfig'), "[user]`n`tuseConfigOnly = true`n")
    function script:Use-GitHome([string]$Folder) { $env:HOME = $Folder; $env:USERPROFILE = $Folder; $env:XDG_CONFIG_HOME = $Folder }

    function script:Add-Study([string]$Root, [string]$Name) {
        $file = Join-Path $TestDrive "$Name.md"
        [System.IO.File]::WriteAllText($file, "# $Name`n`nEvidence about $Name.`n")
        Import-AITriadDocument -File $file -Url "https://example.invalid/$Name" -NoSummarize -SkipAiMeta -SkipWayback 6>$null 3>&1
    }
}

AfterAll {
    foreach ($Name in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($Name, $script:Saved[$Name]) }
    InModuleScope AITriad { $script:DataConfig = $null; $script:TopicContextCache = @{}; $script:TopicManifestReadCache = @{}; $script:TaxonomyData = @{} }
    RosettaStone\Use-RSTopic -Clear
    Exit-IsolatedDataRoot
}

Describe 'a new topic records its documents (t/3231)' -Tag 'ingestion', 'topic' {
    BeforeEach { script:Use-GitHome $script:User }

    It 'commits the added document in sources, and nothing of it in the topic repository' {
        $root = (New-TopicPack -Path (Join-Path $TestDrive 'committed') -Name 'Tidal power' 6>$null).Path
        $null = Use-TopicPack -Path $root 6>$null
        $sources = Join-Path $root 'sources'
        $null = script:Add-Study $root 'tides'

        git -C $sources log -1 --format=%s | Should -Match '^Add the document tides'
        @(git -C $sources ls-files) -match '^tides[^/]*/(metadata\.json|snapshot\.md|raw/tides\.md)$' | Should -HaveCount 3
        git -C $sources status --porcelain | Should -BeNullOrEmpty
        @(git -C $root log --all --name-only --format=) -match '^sources/' | Should -BeNullOrEmpty

        # A later rewrite of the record (what the summary commands do) is committed too.
        $id = (Get-ChildItem -LiteralPath $sources -Directory -Filter 'tides*').Name
        Add-Content -LiteralPath (Join-Path $sources $id 'metadata.json') -Value ''
        InModuleScope AITriad -Parameters @{ Id = $id } { param($Id) Save-TopicSourceCommit -DocId $Id -Message "Record the summary of $Id" }
        git -C $sources status --porcelain | Should -BeNullOrEmpty
        git -C $sources log -1 --format=%s | Should -Be "Record the summary of $id"
    }

    It 'keeps the document and warns when git has no user name' {
        $root = (New-TopicPack -Path (Join-Path $TestDrive 'nameless') -Name 'Tidal power' 6>$null).Path
        $null = Use-TopicPack -Path $root 6>$null
        script:Use-GitHome $script:Nameless
        $said = script:Add-Study $root 'barrage'

        "$said" | Should -Match 'saved but not committed.*no user name or email'
        Get-ChildItem -LiteralPath (Join-Path $root 'sources') -Directory -Filter 'barrage*' | Should -HaveCount 1
        @(git -C (Join-Path $root 'sources') ls-files) -match '^barrage' | Should -BeNullOrEmpty
    }

    It 'makes no commit in a topic that was not made by setup' {
        $root = (New-TopicPack -Path (Join-Path $TestDrive 'no-setup') -Name 'Tidal power' 6>$null).Path
        $null = Use-TopicPack -Path $root 6>$null
        $sources = Join-Path $root 'sources'
        $before = git -C $sources rev-parse HEAD
        Remove-Item -LiteralPath (Join-Path $root 'setup' 'flow.json')   # as the AI topic: no setup folder
        $null = script:Add-Study $root 'estuary'

        git -C $sources rev-parse HEAD | Should -Be $before
    }
}
