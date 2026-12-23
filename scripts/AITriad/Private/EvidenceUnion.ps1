# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Evidence union across a duplicate group: docs/specs/source-identity.md section 7, fixture
# tests/fixtures/evidence-union-cases.json (t/4337#60, SO e/347#2). Pure functions with no I/O.
# The TS implementation in lib/ asserts the same fixture; change the spec and fixture first.

# 7.2 step 1, applied before NFKC (NFKC turns U+00AA into 'a'). Variant B sequences before the
# variant A singles, because the sequences contain U+00F4 and U+00F6. Ordered (from, to) pairs, not
# hashtables: PowerShell hashtable keys are case-insensitive, so 'ΓÇÖ' (U+00D6) and 'ΓÇö' (U+00F6),
# or 'Æ' and 'æ', would collide. String.Replace is ordinal, so each pair matches case-exactly.
$script:EvidenceMojibakeSequences = @(
    , @(([string][char]0x393 + [char]0xC7 + [char]0xD6), "'")    # right single quote
    , @(([string][char]0x393 + [char]0xC7 + [char]0xFF), "'")    # left single quote
    , @(([string][char]0x393 + [char]0xC7 + [char]0xA3), '"')    # left double quote
    , @(([string][char]0x393 + [char]0xC7 + [char]0xA5), '"')    # right double quote
    , @(([string][char]0x393 + [char]0xC7 + [char]0xF4), '-')    # en dash
    , @(([string][char]0x393 + [char]0xC7 + [char]0xF6), '-')    # em dash
    , @(([string][char]0x393 + [char]0xC7 + [char]0xAA), '...')  # ellipsis
)
$script:EvidenceMojibakeSingles = @(
    , @([string][char]0xC6, "'"); , @([string][char]0xE6, "'")   # AE, ae
    , @([string][char]0xF4, '"'); , @([string][char]0xF6, '"')   # o-circumflex, o-diaeresis
    , @([string][char]0xFB, '-'); , @([string][char]0xF9, '-')   # u-circumflex, u-grave
)
$script:EvidenceTypography = @(
    , @([string][char]0x2018, "'"); , @([string][char]0x2019, "'")
    , @([string][char]0x201C, '"'); , @([string][char]0x201D, '"')
    , @([string][char]0x2013, '-'); , @([string][char]0x2014, '-')
)

function ConvertTo-EvidenceKey {
    <#
    .SYNOPSIS
        The de-duplication key of a quote (spec 7.2). Used only to compare quotes, never shown.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()][AllowEmptyString()][string]$Quote)
    if ([string]::IsNullOrEmpty($Quote)) { return '' }
    $s = $Quote
    foreach ($p in $script:EvidenceMojibakeSequences) { $s = $s.Replace($p[0], $p[1]) }
    foreach ($p in $script:EvidenceMojibakeSingles) { $s = $s.Replace($p[0], $p[1]) }
    $s = $s.Normalize([System.Text.NormalizationForm]::FormKC)
    foreach ($p in $script:EvidenceTypography) { $s = $s.Replace($p[0], $p[1]) }
    $s = $s.ToLowerInvariant()
    $s = [regex]::Replace($s, '[^\p{L}\p{Nd}]', ' ')
    [regex]::Replace($s, ' +', ' ').Trim()
}

# t/3028: the same dynamic program compiled. Interpreted, it was most of a 2 h Update-EntityMentionIndex run.
$script:EvidenceKernelTypeName = 'AITriad.EvidenceKernel'
$script:EvidenceKernelTypeSource = @'
namespace AITriad
{
    public static class EvidenceKernel
    {
        public static int Levenshtein(string a, string b)
        {
            int la = a.Length, lb = b.Length;
            if (la == 0) return lb;
            if (lb == 0) return la;
            int[] prev = new int[lb + 1], cur = new int[lb + 1];
            for (int j = 0; j <= lb; j++) prev[j] = j;
            for (int i = 1; i <= la; i++)
            {
                cur[0] = i;
                char ca = a[i - 1];
                for (int j = 1; j <= lb; j++)
                {
                    int v = prev[j] + 1;
                    if (cur[j - 1] + 1 < v) v = cur[j - 1] + 1;
                    int s = prev[j - 1] + (ca == b[j - 1] ? 0 : 1);
                    if (s < v) v = s;
                    cur[j] = v;
                }
                int[] t = prev; prev = cur; cur = t;
            }
            return prev[lb];
        }
    }
}
'@
$script:EvidenceKernelType = $null
$script:EvidenceKernelFailed = $false

function Initialize-EvidenceKernelType {
    # Compiles the kernel once per process, on first use. $null when it can't: the caller then runs the
    # PowerShell program, with one WARN.
    [CmdletBinding()]
    param()
    if ($script:EvidenceKernelType -or $script:EvidenceKernelFailed) { return $script:EvidenceKernelType }
    try {
        if (-not ([System.Management.Automation.PSTypeName]$script:EvidenceKernelTypeName).Type) {
            Add-Type -Language CSharp -TypeDefinition $script:EvidenceKernelTypeSource -ErrorAction Stop
        }
        $script:EvidenceKernelType = ([System.Management.Automation.PSTypeName]$script:EvidenceKernelTypeName).Type
    }
    catch {
        $script:EvidenceKernelFailed = $true
        Write-Warning "Get-EvidenceLevenshtein: the edit-distance kernel could not be compiled ($($_.Exception.Message)); using the PowerShell program, which is far slower (t/3028)."
    }
    $script:EvidenceKernelType
}

function Get-EvidenceLevenshtein {
    # Unit-cost edit distance over UTF-16 code units (spec 7.3 arm 3).
    param([string]$A, [string]$B)
    $kernel = Initialize-EvidenceKernelType
    if ($kernel) { return $kernel::Levenshtein($A, $B) }
    Get-EvidenceLevenshteinFallback -A $A -B $B
}

function Get-EvidenceLevenshteinFallback {
    # The PowerShell program: the fallback, and the reference the kernel is pinned against.
    param([string]$A, [string]$B)
    $la = $A.Length; $lb = $B.Length
    if ($la -eq 0) { return $lb }
    if ($lb -eq 0) { return $la }
    $prev = [int[]]::new($lb + 1); $cur = [int[]]::new($lb + 1)
    for ($j = 0; $j -le $lb; $j++) { $prev[$j] = $j }
    for ($i = 1; $i -le $la; $i++) {
        $cur[0] = $i; $ca = $A[$i - 1]
        for ($j = 1; $j -le $lb; $j++) {
            $cost = if ($ca -ceq $B[$j - 1]) { 0 } else { 1 }
            $v = $prev[$j] + 1
            if ($cur[$j - 1] + 1 -lt $v) { $v = $cur[$j - 1] + 1 }
            if ($prev[$j - 1] + $cost -lt $v) { $v = $prev[$j - 1] + $cost }
            $cur[$j] = $v
        }
        $t = $prev; $prev = $cur; $cur = $t
    }
    $prev[$lb]
}

function Test-EvidenceNearEqual {
    <#
    .SYNOPSIS
        Spec 7.3: are two de-duplication keys near-equal? Integer thresholds only.
    #>
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowEmptyString()][string]$A, [AllowEmptyString()][string]$B)
    if ([string]::IsNullOrEmpty($A) -or [string]::IsNullOrEmpty($B)) { return $false }
    if ($A -ceq $B -or $A.Contains($B, [StringComparison]::Ordinal) -or $B.Contains($A, [StringComparison]::Ordinal)) { return $true }
    $ta = [System.Collections.Generic.HashSet[string]]::new([string[]]$A.Split(' '), [StringComparer]::Ordinal)
    $tb = [System.Collections.Generic.HashSet[string]]::new([string[]]$B.Split(' '), [StringComparer]::Ordinal)
    $inter = 0; foreach ($t in $ta) { if ($tb.Contains($t)) { $inter++ } }
    $union = $ta.Count + $tb.Count - $inter
    if (5 * $inter -ge 4 * $union) { return $true }
    $m = [Math]::Max($A.Length, $B.Length)
    # Exact shortcut: lev >= |len(a) - len(b)|, so if even that bound fails the threshold, skip the DP.
    if (20 * ($m - [Math]::Abs($A.Length - $B.Length)) -lt 17 * $m) { return $false }
    20 * ($m - (Get-EvidenceLevenshtein -A $A -B $B)) -ge 17 * $m
}

function Get-EvidenceProp {
    # A property of an object, or $null when the object or the property is absent.
    param($Object, [string]$Name)
    Set-StrictMode -Version Latest
    if ($null -ne $Object -and $Object.PSObject.Properties[$Name]) { $Object.$Name } else { $null }
}

function Get-EvidenceFirstText {
    # The first usable text among the named properties: a non-blank string, else a multi-span value's non-blank spans joined; '' when none.
    param($Object, [string[]]$Names)
    Set-StrictMode -Version Latest
    foreach ($n in $Names) {
        $v = Get-EvidenceProp $Object $n
        if ($v -is [string] -and -not [string]::IsNullOrWhiteSpace($v)) { return $v }
        # t/1112: a multi-span verbatim compares as its spans joined with one space (never displayed).
        if ($v -is [System.Collections.IEnumerable] -and $v -isnot [string]) {
            $parts = @($v | Where-Object { $_ -is [string] -and -not [string]::IsNullOrWhiteSpace($_) })
            if ($parts.Count -gt 0) { return ($parts -join ' ') }
        }
    }
    ''
}

function Test-EvidenceNodeId {
    # True for a non-empty string.
    param($Value)
    $Value -is [string] -and $Value.Length -gt 0
}

function Get-EvidenceKeyPointLink {
    # The key-point links of a summary, in file order (spec 7.1).
    param($Summary)
    Set-StrictMode -Version Latest
    $povs = Get-EvidenceProp $Summary 'pov_summaries'
    if ($null -ne $povs) {
        foreach ($p in $povs.PSObject.Properties) {
            foreach ($kp in @(Get-EvidenceProp $p.Value 'key_points')) {
                if ($null -eq $kp) { continue }
                $n = Get-EvidenceProp $kp 'taxonomy_node_id'
                if (Test-EvidenceNodeId $n) { [pscustomobject]@{ node = $n; field = 'key_point'; quote = (Get-EvidenceFirstText $kp @('verbatim', 'point')) } }
            }
        }
    }
}

function Get-EvidenceClaimLink {
    # The factual-claim links of a summary, in file order (spec 7.1).
    param($Summary)
    Set-StrictMode -Version Latest
    foreach ($fc in @(Get-EvidenceProp $Summary 'factual_claims')) {
        if ($null -eq $fc) { continue }
        $q = Get-EvidenceFirstText $fc @('claim')
        foreach ($f in 'linked_taxonomy_nodes', 'potential_taxonomy_nodes') {
            foreach ($n in @(Get-EvidenceProp $fc $f)) { if (Test-EvidenceNodeId $n) { [pscustomobject]@{ node = $n; field = 'factual_claim'; quote = $q } } }
        }
    }
}

function Get-EvidenceUnmappedConceptLink {
    # The resolved unmapped-concept links of a summary, in file order (spec 7.1).
    param($Summary)
    Set-StrictMode -Version Latest
    foreach ($uc in @(Get-EvidenceProp $Summary 'unmapped_concepts')) {
        if ($null -eq $uc) { continue }
        $n = Get-EvidenceProp $uc 'resolved_node_id'
        if (Test-EvidenceNodeId $n) {
            [pscustomobject]@{ node = $n; field = 'unmapped_concept'; quote = (Get-EvidenceFirstText $uc @('verbatim', 'suggested_description', 'description', 'concept', 'suggested_label')) }
        }
    }
}

function Get-SummaryEvidenceLink {
    <#
    .SYNOPSIS
        Spec 7.1: the (node, quote) links of one summary, in file order.
    .OUTPUTS
        One [pscustomobject] { node; field; quote } per link.
    #>
    [CmdletBinding()]
    param([Parameter(Mandatory)][AllowNull()]$Summary)
    Set-StrictMode -Version Latest
    if ($null -eq $Summary) { return }
    Get-EvidenceKeyPointLink -Summary $Summary
    Get-EvidenceClaimLink -Summary $Summary
    Get-EvidenceUnmappedConceptLink -Summary $Summary
}

$script:EvidenceLegacyChunkManifestPath = Join-Path $PSScriptRoot '..' '..' '..' 'docs' 'specs' 'source-identity-legacy-chunks.json'
$script:EvidenceLegacyChunkManifest = $null
$script:EvidenceUnlistedChunkWarned = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)

function Get-EvidenceLegacyChunkManifest {
    <#
    .SYNOPSIS
        Spec 6.2 (t/355, TL t/355#43): the legacy-chunk manifest, chunk id -> base id. A summary is a
        chunk only if this list names it. Read once per session from the file beside the spec, the
        same file the Python and TypeScript readers load.
    .PARAMETER Path
        The manifest file. Default: docs/specs/source-identity-legacy-chunks.json in this repo.
    .PARAMETER Force
        Read the file again.
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Generic.Dictionary[string, string]])]
    param([string]$Path = $script:EvidenceLegacyChunkManifestPath, [switch]$Force)
    Set-StrictMode -Version Latest
    $default = $Path -eq $script:EvidenceLegacyChunkManifestPath
    if ($default -and -not $Force -and $null -ne $script:EvidenceLegacyChunkManifest) { return , $script:EvidenceLegacyChunkManifest }
    $map = [System.Collections.Generic.Dictionary[string, string]]::new([System.StringComparer]::Ordinal)
    if (-not (Test-Path -LiteralPath $Path)) {
        # Fallback: with no manifest no summary is a chunk, so nothing is folded. That is the safe
        # direction (a document is never merged into another), but the 16 legacy chunks count as
        # separate sources until the file is there.
        Write-Warning "Get-EvidenceLegacyChunkManifest: $Path not found; no summary is treated as a chunk (spec 6.2). Run from a full checkout of the repo."
    } else {
        $doc = [System.IO.File]::ReadAllText((Resolve-Path -LiteralPath $Path).Path) | ConvertFrom-Json
        if (-not $doc.PSObject.Properties['chunks']) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Load the legacy-chunk manifest (spec 6.2)' `
                -Problem "$Path has no 'chunks' object." `
                -Location 'EvidenceUnion.ps1: Get-EvidenceLegacyChunkManifest' `
                -NextSteps @('Restore the file from docs/specs on main', 'Check the shape: { version, spec, chunks: { <chunk id>: <base id> } }'))
        }
        foreach ($entry in $doc.chunks.PSObject.Properties) { $map[[string]$entry.Name] = [string]$entry.Value }
    }
    if ($default) { $script:EvidenceLegacyChunkManifest = $map }
    , $map
}

function Get-EvidenceChunkBase {
    <#
    .SYNOPSIS
        Spec 6.2 (t/355, R1; TL t/355#43): the base of $Id when the legacy-chunk manifest names $Id as a
        chunk, else $null. Chunks are named, not inferred: an id that is not listed is never a chunk.
    .DESCRIPTION
        A listed chunk whose base is not in $Docs is an error. An id that is not listed but looks like
        the old folder-only rule's chunk (<X>-N, no source dir, X has one) gets one WARN and stays its
        own source.
    .PARAMETER Docs
        id -> [pscustomobject] { HasSource = [bool]; Mark = <target id or $null> }.
    .PARAMETER Manifest
        chunk id -> base id. Default: Get-EvidenceLegacyChunkManifest.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Id, [Parameter(Mandatory)][hashtable]$Docs,
        [System.Collections.IDictionary]$Manifest = (Get-EvidenceLegacyChunkManifest))
    Set-StrictMode -Version Latest
    # Cast: a generic Dictionary exposes Contains only through the IDictionary interface.
    if (([System.Collections.IDictionary]$Manifest).Contains($Id)) {
        $base = [string]$Manifest[$Id]
        if (-not $Docs.ContainsKey($base)) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Resolve a legacy chunk to its base document (spec 6.2)' `
                -Problem "The legacy-chunk manifest lists '$Id' as a chunk of '$base', but '$base' does not exist." `
                -Location 'EvidenceUnion.ps1: Get-EvidenceChunkBase' `
                -NextSteps @("Check that '$base' has a summary or a source dir in this checkout", 'Correct the entry in docs/specs/source-identity-legacy-chunks.json (a reviewed change)'))
        }
        return $base
    }
    $m = [regex]::Match($Id, '^(.+)-(\d+)$')
    if ($m.Success -and $Docs.ContainsKey($Id) -and -not $Docs[$Id].HasSource) {
        $stem = $m.Groups[1].Value
        if ($Docs.ContainsKey($stem) -and $Docs[$stem].HasSource -and $script:EvidenceUnlistedChunkWarned.Add($Id)) {
            Write-Warning "Evidence union: '$Id' has no source dir and '$stem' has one, but '$Id' is not in the legacy-chunk manifest. It stays its own source (spec 6.2). If its source dir is missing from this checkout, restore it."
        }
    }
    $null
}

function Get-EvidenceValidMark {
    <#
    .SYNOPSIS
        The target of $Id's mark when it names another document in $Docs, else $null (spec 6.1).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Id, [Parameter(Mandatory)][hashtable]$Docs)
    Set-StrictMode -Version Latest
    if (-not $Docs.ContainsKey($Id)) { return $null }
    $target = $Docs[$Id].Mark
    if ($target -is [string] -and $target.Length -gt 0 -and $target -cne $Id -and $Docs.ContainsKey($target)) { return $target }
    $null
}

function Resolve-EvidenceDocId {
    <#
    .SYNOPSIS
        Spec 6.2 (t/355, R1, transitive): the document a summary id resolves to. A valid mark, or a chunk's
        base, is followed to the end. A cycle is an error.
    .PARAMETER Docs
        id -> [pscustomobject] { HasSource = [bool]; Mark = <target id or $null> }.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Id, [Parameter(Mandatory)][hashtable]$Docs, [string[]]$Seen = @(),
        [System.Collections.IDictionary]$Manifest = (Get-EvidenceLegacyChunkManifest))
    Set-StrictMode -Version Latest
    if ($Seen -contains $Id) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Resolve the evidence document for a summary id' `
            -Problem "The mark or chunk chain loops back to '$Id'." `
            -Location 'EvidenceUnion.ps1: Resolve-EvidenceDocId' `
            -NextSteps @('Remove or correct one mark in the loop (spec 6.1)', 'Check that no chunk names its own copy as its base'))
    }
    $target = Get-EvidenceValidMark -Id $Id -Docs $Docs
    if ($target) { return (Resolve-EvidenceDocId -Id $target -Docs $Docs -Seen (@($Seen) + $Id) -Manifest $Manifest) }
    $base = Get-EvidenceChunkBase -Id $Id -Docs $Docs -Manifest $Manifest
    if ($base) { return (Resolve-EvidenceDocId -Id $base -Docs $Docs -Seen (@($Seen) + $Id) -Manifest $Manifest) }
    $Id
}

function Get-EvidenceGroupMembers {
    <#
    .SYNOPSIS
        Spec 7.1 (t/355, R2): the group of a canonical as ordered members { Id; Kind; Via }.
        Order: marked copies by ordinal id, then D's own chunks, then each copy's chunks, each by N ascending.
        Kind is 'copy', 'chunk_D' (a chunk of the canonical) or 'chunk_copy' (a chunk of a marked copy; Via = that copy).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$Canonical, [Parameter(Mandatory)][hashtable]$Docs,
        [System.Collections.IDictionary]$Manifest = (Get-EvidenceLegacyChunkManifest))
    Set-StrictMode -Version Latest
    $ids = [string[]]@($Docs.Keys | Where-Object { $_ -cne $Canonical })
    [Array]::Sort($ids, [StringComparer]::Ordinal)
    $copies = [string[]]@($ids | Where-Object {
            $null -eq (Get-EvidenceChunkBase -Id $_ -Docs $Docs -Manifest $Manifest) -and
            (Get-EvidenceValidMark -Id $_ -Docs $Docs) -and
            (Resolve-EvidenceDocId -Id $_ -Docs $Docs -Manifest $Manifest) -ceq $Canonical })
    $byN = {
        param($list)
        @($list | Sort-Object -Property @{ Expression = { [int64]([regex]::Match($_, '(\d+)$').Groups[1].Value) } }, @{ Expression = { $_ } })
    }
    $out = [System.Collections.Generic.List[pscustomobject]]::new()
    foreach ($c in $copies) { $out.Add([pscustomobject]@{ Id = $c; Kind = 'copy'; Via = $null }) }
    $own = [string[]]@($ids | Where-Object { (Get-EvidenceChunkBase -Id $_ -Docs $Docs -Manifest $Manifest) -ceq $Canonical })
    foreach ($k in (& $byN $own)) { $out.Add([pscustomobject]@{ Id = $k; Kind = 'chunk_D'; Via = $null }) }
    foreach ($c in $copies) {
        $kids = [string[]]@($ids | Where-Object { (Get-EvidenceChunkBase -Id $_ -Docs $Docs -Manifest $Manifest) -ceq $c })
        foreach ($k in (& $byN $kids)) { $out.Add([pscustomobject]@{ Id = $k; Kind = 'chunk_copy'; Via = $c }) }
    }
    $out.ToArray()
}

function Get-EvidenceMemberKind {
    # A group member's kind: its Kind when it has one, else 'copy' (a marked copy; spec 7.1, t/355 R2).
    param($Member)
    if ($Member.PSObject.Properties['Kind'] -and $Member.Kind) { [string]$Member.Kind } else { 'copy' }
}

function Test-EvidenceNearDuplicate {
    # True when the key is near-equal to any key already kept for the node (spec 7.3).
    param([string]$Key, $Kept)
    foreach ($kk in $Kept) { if (Test-EvidenceNearEqual -A $Key -B $kk) { return $true } }
    return $false
}

function Add-EvidenceAttribution {
    # Adds via or chunk_of to a merged entry (mutates $Entry in place).
    param($Entry, $Member, [string]$Kind, [bool]$Own)
    Set-StrictMode -Version Latest
    # Attribution (t/355 R3): a copy's link is via the copy; a chunk of the canonical is chunk_of the chunk;
    # a chunk of a marked copy is via that copy, never chunk_of.
    if ($Kind -eq 'copy' -and -not $Own) { $Entry['via'] = [string]$Member.Id }
    elseif ($Kind -eq 'chunk_D') { $Entry['chunk_of'] = [string]$Member.Id }
    elseif ($Kind -eq 'chunk_copy') { $Entry['via'] = [string]$Member.Via }
}

function Add-EvidenceChunkProvenance {
    # Adds the chunk summary's own generated-at and model to a kept chunk item when they are known (mutates $Entry in place).
    param($Entry, $Member, [string]$Kind)
    Set-StrictMode -Version Latest
    # N2 (t/355, 7.6a): a kept chunk item carries the chunk summary's own provenance when it is known.
    if ($Kind -like 'chunk_*') {
        if ($Member.PSObject.Properties['ChunkGeneratedAt'] -and $Member.ChunkGeneratedAt) { $Entry['chunk_generated_at'] = [string]$Member.ChunkGeneratedAt }
        if ($Member.PSObject.Properties['ChunkModel'] -and $Member.ChunkModel) { $Entry['chunk_model'] = [string]$Member.ChunkModel }
    }
}

function New-EvidenceMergedEntry {
    # One kept link as a merged-union entry: the link, its attribution, the chunk provenance and the caller's payload.
    param($Link, [string]$Node, $Member, [string]$Kind, [bool]$Own, [string]$CanonicalId)
    Set-StrictMode -Version Latest
    $entry = [ordered]@{ node = $Node; field = [string]$Link.field; quote = [string]$Link.quote; doc = $CanonicalId }
    Add-EvidenceAttribution -Entry $entry -Member $Member -Kind $Kind -Own $Own
    Add-EvidenceChunkProvenance -Entry $entry -Member $Member -Kind $Kind
    # A caller's own record for the link (e.g. a source-index entry), carried through untouched.
    if ($Link.PSObject.Properties['payload']) { $entry['payload'] = $Link.payload }
    return $entry
}

function Merge-GroupEvidence {
    <#
    .SYNOPSIS
        Spec 7.4: the de-duplicated union of a duplicate group's links, attributed to the canonical.
    .PARAMETER CanonicalId
        The group's canonical document id.
    .PARAMETER Members
        The group's members, in any order: @{ Id = <exact id>; Links = <Get-SummaryEvidenceLink
        output> }. They're put in spec 7.1 order here (the canonical first, then the marked members
        by ordinal id), so a caller can't change which copy's quote survives by passing them unsorted.
    .OUTPUTS
        An ordered dictionary: node -> list of { node; field; quote; doc; via; payload } (via only on
        links kept from a marked member; payload only when the input link carried one).
    #>
    [CmdletBinding()]
    [OutputType([System.Collections.Specialized.OrderedDictionary])]
    param(
        [Parameter(Mandatory)][string]$CanonicalId,
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Members
    )
    Set-StrictMode -Version Latest
    $canonicalMembers = @($Members | Where-Object { $_.Id -ceq $CanonicalId })
    $others = [object[]]@($Members | Where-Object { $_.Id -cne $CanonicalId })
    # Spec 7.1 (t/355 R2): a member with no Kind is a marked copy. Copies sort by ordinal id; chunks keep the
    # order the caller gives them, which Get-EvidenceGroupMembers builds (D's own chunks, then each copy's, N ascending).
    $copies = [object[]]@($others | Where-Object { (Get-EvidenceMemberKind $_) -eq 'copy' })
    $chunks = [object[]]@($others | Where-Object { (Get-EvidenceMemberKind $_) -ne 'copy' })
    $ids = [string[]]@(foreach ($m in $copies) { [string]$m.Id })
    # The casts select the non-generic Array.Sort(Array, Array, IComparer). Without them PowerShell
    # binds Sort<TKey,TValue>, converts $copies into a copy, and sorts only the keys.
    [Array]::Sort([Array]$ids, [Array]$copies, [System.Collections.IComparer][StringComparer]::Ordinal)
    $marked = [object[]]@($copies + $chunks)
    $out = [ordered]@{}; $keys = @{}
    foreach ($m in $canonicalMembers + $marked) {
        $own = $m.Id -ceq $CanonicalId
        $kind = Get-EvidenceMemberKind $m
        foreach ($l in @($m.Links)) {
            if ($null -eq $l) { continue }
            $n = [string]$l.node; $k = ConvertTo-EvidenceKey -Quote ([string]$l.quote)
            if (-not $out.Contains($n)) { $out[$n] = [System.Collections.Generic.List[object]]::new(); $keys[$n] = [System.Collections.Generic.List[string]]::new() }
            if (-not $own -and (Test-EvidenceNearDuplicate -Key $k -Kept $keys[$n])) { continue }
            $entry = New-EvidenceMergedEntry -Link $l -Node $n -Member $m -Kind $kind -Own $own -CanonicalId $CanonicalId
            $out[$n].Add([pscustomobject]$entry); $keys[$n].Add($k)
        }
    }
    $out
}
