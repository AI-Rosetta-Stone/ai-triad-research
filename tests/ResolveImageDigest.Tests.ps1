# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Both-arms tests for the deploy-by-digest resolver (t/3679, condition 4 fail-closed proof).
# Dot-sources operations/devops/Resolve-ImageDigest.ps1 (the co-located single source) and
# exercises the PURE matcher Resolve-ImageDigestFromImages against synthetic GHCR image lists —
# no network. The impure entrypoint is guarded by `$MyInvocation.InvocationName -ne '.'`, so
# dot-sourcing here defines the function without querying GHCR.

BeforeAll {
    $script:ScriptPath = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'Resolve-ImageDigest.ps1'
    . $script:ScriptPath

    # GhcrImage-shaped stand-ins: the pure fn reads only .Tags (string[]) and .Digest (string).
    $script:DigestA = 'sha256:' + ('a' * 64)
    $script:DigestB = 'sha256:' + ('b' * 64)
    $script:FullSha = '30281107' + ('c' * 32)   # 40 hex chars
    function New-Img { param([string[]]$Tags, [string]$Digest) [pscustomobject]@{ Tags = $Tags; Digest = $Digest } }
}

Describe 'Resolve-ImageDigestFromImages — success arms' {
    It 'resolves an exact full-SHA tag to its immutable @sha256 ref' {
        $images = @(
            (New-Img -Tags @('latest', "sha-$script:FullSha") -Digest $script:DigestA),
            (New-Img -Tags @('sha-deadbeef1111111111111111111111111111beef') -Digest $script:DigestB)
        )
        $r = Resolve-ImageDigestFromImages -Sha $script:FullSha -Images $images
        $r.Digest   | Should -Be $script:DigestA
        $r.Tag      | Should -Be "sha-$script:FullSha"
        $r.ImageRef | Should -Be "ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA"
    }

    It 'resolves a short-SHA prefix to the full-SHA-tagged image' {
        $images = @( (New-Img -Tags @("sha-$script:FullSha") -Digest $script:DigestA) )
        $r = Resolve-ImageDigestFromImages -Sha '30281107' -Images $images
        $r.Digest | Should -Be $script:DigestA
    }

    It 'honours a custom -Registry/-Package in the returned ref' {
        $images = @( (New-Img -Tags @("sha-$script:FullSha") -Digest $script:DigestA) )
        $r = Resolve-ImageDigestFromImages -Sha $script:FullSha -Images $images -Registry 'example.io' -Package 'org/app'
        $r.ImageRef | Should -Be "example.io/org/app@$script:DigestA"
    }
}

Describe 'Resolve-ImageDigestFromImages — fail-closed arms (condition 4)' {
    It 'THROWS on an empty SHA and refuses to default to :latest' {
        $images = @( (New-Img -Tags @('latest') -Digest $script:DigestA) )
        { Resolve-ImageDigestFromImages -Sha '' -Images $images } |
            Should -Throw -ExpectedMessage '*refusing to default to :latest*'
    }

    It 'THROWS on a non-hex SHA' {
        $images = @( (New-Img -Tags @("sha-$script:FullSha") -Digest $script:DigestA) )
        { Resolve-ImageDigestFromImages -Sha 'not-a-sha!!' -Images $images } |
            Should -Throw -ExpectedMessage '*not a valid hex commit SHA*'
    }

    It 'THROWS (not-found) when no image carries the sha- tag — and does NOT fall back to a :latest image' {
        $images = @( (New-Img -Tags @('latest', 'known-good') -Digest $script:DigestA) )
        { Resolve-ImageDigestFromImages -Sha $script:FullSha -Images $images } |
            Should -Throw -ExpectedMessage '*No GHCR image is tagged*'
    }

    It 'THROWS (not-found) on an empty image list' {
        { Resolve-ImageDigestFromImages -Sha $script:FullSha -Images @() } |
            Should -Throw -ExpectedMessage '*No GHCR image is tagged*'
    }

    It 'THROWS (ambiguous) when a short-SHA prefix matches two distinct digests' {
        $images = @(
            (New-Img -Tags @('sha-abc1234def') -Digest $script:DigestA),
            (New-Img -Tags @('sha-abc1234fed') -Digest $script:DigestB)
        )
        { Resolve-ImageDigestFromImages -Sha 'abc1234' -Images $images } |
            Should -Throw -ExpectedMessage '*Ambiguous*'
    }

    It 'does NOT throw ambiguous when two sha- tags point at the SAME digest' {
        $images = @(
            (New-Img -Tags @("sha-$script:FullSha") -Digest $script:DigestA),
            (New-Img -Tags @('sha-30281107aaaa') -Digest $script:DigestA)
        )
        $r = Resolve-ImageDigestFromImages -Sha '30281107' -Images $images
        $r.Digest | Should -Be $script:DigestA
    }

    It 'THROWS (malformed) when the matched image digest is not a sha256 form' {
        $images = @( (New-Img -Tags @("sha-$script:FullSha") -Digest 'not-a-digest') )
        { Resolve-ImageDigestFromImages -Sha $script:FullSha -Images $images } |
            Should -Throw -ExpectedMessage '*missing or malformed*'
    }
}

Describe 'Assert-ImageProvenance — refuses unless the attestation check passes (t/3890)' {
    BeforeAll { $script:Ref = "ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA" }
    It 'passes when the check exits 0' {
        { Assert-ImageProvenance -ImageRef $script:Ref -Verify { @{ ExitCode = 0; Output = '' } } } | Should -Not -Throw
    }
    It 'refuses a non-zero exit' {
        { Assert-ImageProvenance -ImageRef $script:Ref -Verify { @{ ExitCode = 1; Output = 'no attestations found' } } } |
            Should -Throw '*no attestations found*'
    }
    It 'refuses when the check throws' {
        { Assert-ImageProvenance -ImageRef $script:Ref -Verify { throw 'gh not found' } } | Should -Throw '*could not run*'
    }
    It 'refuses when the check returns nothing' {
        { Assert-ImageProvenance -ImageRef $script:Ref -Verify { } } | Should -Throw '*no result*'
    }
}

Describe 'Assert-ImageProvenance — the default gh call (t/3890)' {
    It 'asks gh about the digest, pinned to this repo, container.yml and main' {
        $script:GhArgs = $null
        function gh { $script:GhArgs = @($args | ForEach-Object { "$_" }); $global:LASTEXITCODE = 0 }
        $Ref = "ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA"

        Assert-ImageProvenance -ImageRef $Ref

        $script:GhArgs[0..2] | Should -Be @('attestation', 'verify', "oci://$Ref")
        $Value = { param($Flag) $i = [array]::IndexOf($script:GhArgs, $Flag); if ($i -ge 0) { $script:GhArgs[$i + 1] } }
        & $Value '--repo'            | Should -Be 'AI-Rosetta-Stone/ai-triad-research'
        & $Value '--signer-workflow' | Should -Be 'AI-Rosetta-Stone/ai-triad-research/.github/workflows/container.yml'
        & $Value '--source-ref'      | Should -Be 'refs/heads/main'
    }
}

Describe 'Resolve-ImageDigest.ps1 entry point (t/3890)' {
    BeforeAll {
        # A throwaway tree with the real script and a stub module, run in a child pwsh so the stub
        # never replaces a loaded AITriad module. gh is a fake; nothing touches the network.
        $script:Tree = Join-Path $TestDrive 'tree'
        $Devops  = New-Item -ItemType Directory -Force (Join-Path $script:Tree 'operations' 'devops')
        $Private = New-Item -ItemType Directory -Force (Join-Path $script:Tree 'scripts' 'AITriad' 'Private')
        Copy-Item $script:ScriptPath $Devops.FullName
        Copy-Item (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'New-ActionableError.ps1') $Private.FullName
        Set-Content (Join-Path $script:Tree 'scripts' 'AITriad' 'AITriad.psm1') @"
function Get-TaxEditorImage { param(`$Last, `$Package)
    [pscustomobject]@{ Tags = @('sha-$script:FullSha'); Digest = '$script:DigestA' } }
"@
        Set-Content (Join-Path $script:Tree 'run.ps1') @'
param($Sha, $GhExit, $Revision)
function global:Invoke-WebRequest { param($Uri, $Headers, $TimeoutSec)
    $body = if ($Uri -like '*/token?*') { @{ token = 't' } }
        elseif ($Uri -like '*/manifests/sha256:child') { @{ config = @{ digest = 'sha256:cfg' } } }
        elseif ($Uri -like '*/manifests/*') { @{ manifests = @(@{ digest = 'sha256:child'; platform = @{ os = 'linux'; architecture = 'amd64' } }, @{ digest = 'sha256:att'; platform = @{ os = 'unknown'; architecture = 'unknown' } }) } }
        else { @{ config = @{ Labels = @{ 'org.opencontainers.image.revision' = $Revision } } } }
    [pscustomobject]@{ Content = ($body | ConvertTo-Json -Depth 6) }
}
function global:gh { Set-Content (Join-Path $PSScriptRoot 'gh-args.txt') ($args -join "`n"); $global:LASTEXITCODE = [int]$GhExit }
& (Join-Path $PSScriptRoot 'operations' 'devops' 'Resolve-ImageDigest.ps1') -Sha $Sha -GitHubOutput
'@
        function Invoke-Entry {
            param([int]$GhExit, [string]$Revision = $script:FullSha)
            $Out = Join-Path $script:Tree "output-$GhExit-$Revision.txt"
            $null = New-Item -ItemType File -Force $Out
            $Saved = $env:GITHUB_OUTPUT
            try {
                $env:GITHUB_OUTPUT = $Out
                $null = & pwsh -NoProfile -File (Join-Path $script:Tree 'run.ps1') $script:FullSha $GhExit $Revision 2>&1
                $Exit = $LASTEXITCODE
            }
            finally { $env:GITHUB_OUTPUT = $Saved }
            [pscustomobject]@{
                ExitCode = $Exit
                Output   = @(Get-Content $Out)
                GhArgs   = @(Get-Content (Join-Path $script:Tree 'gh-args.txt') -ErrorAction SilentlyContinue)
            }
        }
    }

    It 'checks the resolved image and writes the outputs when the check passes' {
        $r = Invoke-Entry -GhExit 0
        $r.ExitCode | Should -Be 0
        $r.GhArgs   | Should -Contain "oci://ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA"
        $r.Output   | Should -Be @("image_ref=ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA", "digest=$script:DigestA")
    }

    It 'fails and writes no image_ref or digest when the check refuses' {
        $r = Invoke-Entry -GhExit 1
        $r.ExitCode | Should -Not -Be 0
        $r.Output   | Should -BeNullOrEmpty
    }

    It 'fails and writes nothing when the image was built from another commit' {
        $r = Invoke-Entry -GhExit 0 -Revision ('d' * 40)
        $r.ExitCode | Should -Not -Be 0
        $r.Output   | Should -BeNullOrEmpty
    }
}

Describe 'Assert-ImageRevision — the image must come from the deployed commit (t/3931)' {
    BeforeAll { $script:Ref = "ghcr.io/ai-rosetta-stone/taxonomy-editor@$script:DigestA" }
    It 'passes for the full and the short SHA' {
        { Assert-ImageRevision -ImageRef $script:Ref -Sha $script:FullSha -ReadRevision { $script:FullSha } } | Should -Not -Throw
        { Assert-ImageRevision -ImageRef $script:Ref -Sha '30281107' -ReadRevision { $script:FullSha } } | Should -Not -Throw
    }
    It 'refuses another commit' {
        { Assert-ImageRevision -ImageRef $script:Ref -Sha $script:FullSha -ReadRevision { 'd' * 40 } } | Should -Throw '*was built from*'
    }
    It 'refuses a missing or short label' {
        { Assert-ImageRevision -ImageRef $script:Ref -Sha $script:FullSha -ReadRevision { } } | Should -Throw '*not a full commit SHA*'
        { Assert-ImageRevision -ImageRef $script:Ref -Sha '30281107' -ReadRevision { '30281107' } } | Should -Throw '*not a full commit SHA*'
    }
    It 'refuses when the label cannot be read' {
        { Assert-ImageRevision -ImageRef $script:Ref -Sha $script:FullSha -ReadRevision { throw '404' } } | Should -Throw '*could not be read*'
    }
}
