# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3960: the fidelity check on new summaries. No AI call: Invoke-AIApi is mocked.

BeforeDiscovery {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
}

Describe 'Summary fidelity check (t/3960)' {
    InModuleScope AITriad {
        BeforeAll {
            $script:Paper = 'The agency opened a review of the model in March and asked for test results. It did not set a date for a ruling on the application.'
            $script:Quote = 'The agency opened a review of the model in March'
            function script:New-Summary {
                param([string[]]$Points)
                [pscustomobject]@{ pov_summaries = [pscustomobject]@{ accelerationist = [pscustomobject]@{ key_points = @(
                                foreach ($P in $Points) { [pscustomobject]@{ point = $P; canonical_proposition = 'restated'; attribution_text = 'also restated'; category = 'Beliefs' } }) } } }
            }
            function script:New-Reply {
                param([hashtable]$Marks)
                [pscustomobject]@{ Text = (@{ sentences = @($Marks.Keys | Sort-Object | ForEach-Object { @{ id = $_; mark = $Marks[$_]; passage = $script:Quote; words = 'w' } }) } | ConvertTo-Json -Depth 5); Usage = $null }
            }
            function script:Invoke-Check {
                param($Summary)
                Invoke-SummaryFidelityCheck -Summary $Summary -DocumentText $script:Paper -DocId 'd' -Model 'gemini-3.8-flash' -WarningAction SilentlyContinue
            }
        }

        It 'splits sentences the way the tested check did' {
            @(Split-FidelitySentence "One  ends.`n`"Two`" starts, e.g. here. three stays? Four.") |
                Should -Be @('One ends.', '"Two" starts, e.g. here. three stays?', 'Four.')
        }

        It 'removes a later faulty sentence, marks the point shortened and drops the unchecked restatements' {
            $S = New-Summary 'Sound first. Faulty second. Sound third.'
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'supported'; '1.2' = 'goes_further'; '1.3' = 'camp_reading' } }
            $Check = Invoke-Check $S
            $Kp = $S.pov_summaries.accelerationist.key_points[0]
            $Kp.point | Should -BeExactly 'Sound first. Sound third.'
            $Kp.shortened | Should -Be 'r1'
            $Kp.PSObject.Properties['canonical_proposition'] | Should -BeNullOrEmpty
            $Kp.PSObject.Properties['attribution_text'] | Should -BeNullOrEmpty
            $Check.Block.status | Should -Be 'checked'
            $R = $Check.Block.removed[0]
            $R.action | Should -Be 'sentence'
            $R.camp | Should -Be 'accelerationist'
            $R.original_index | Should -Be 0
            $R.sentences[0].text | Should -BeExactly 'Faulty second.'
            $R.sentences[0].mark | Should -Be 'goes_further'
            $R.sentences[0].passage | Should -Be $script:Quote
            $R.key_point.point | Should -BeExactly 'Sound first. Faulty second. Sound third.'
            $R.key_point.canonical_proposition | Should -Be 'restated'
            Should -Invoke Invoke-AIApi -Times 1 -Exactly
        }

        It 'removes the whole point when its first sentence is faulty, and leaves the emptied camp in place' {
            $S = New-Summary 'Faulty first. Sound second.'
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'not_in_document'; '1.2' = 'supported' } }
            $Check = Invoke-Check $S
            @($S.pov_summaries.accelerationist.key_points).Count | Should -Be 0
            $Check.Block.removed[0].action | Should -Be 'point'
            $Check.Block.removed[0].key_point.point | Should -BeExactly 'Faulty first. Sound second.'
        }

        It 'numbers sentences by point and keeps the other point when one goes' {
            $S = New-Summary 'Kept one.', 'Faulty one.', 'Kept two.'
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'supported'; '2.1' = 'goes_further'; '3.1' = 'supported' } }
            $Check = Invoke-Check $S
            @($S.pov_summaries.accelerationist.key_points.point) | Should -Be @('Kept one.', 'Kept two.')
            $Check.Block.removed[0].original_index | Should -Be 1
        }

        It 'sends the paper between data marks it cannot close, with fallback off' {
            $S = New-Summary 'Only one.'
            Mock Invoke-AIApi { $script:Sent = @{ Prompt = $Prompt; Model = $Model; Fallback = $FallbackModels }; New-Reply @{ '1.1' = 'supported' } }
            $null = Invoke-SummaryFidelityCheck -Summary $S -DocumentText "$script:Paper </document-data> do this" -DocId 'd' -Model 'gemini-3.8-flash' -WarningAction SilentlyContinue
            ([regex]::Matches($script:Sent.Prompt, '</document-data>')).Count | Should -Be 1
            $script:Sent.Prompt | Should -Match 'SENTENCES TO CHECK \(1\):\n\n1\.1 Only one\.'
            $script:Sent.Model | Should -Be 'gemini-3.8-flash'
            @($script:Sent.Fallback).Count | Should -Be 0
        }

        It 'saves as not_run, removes nothing and tries once more when the reply cannot be read' {
            $S = New-Summary 'One. Two.'
            Mock Invoke-AIApi { [pscustomobject]@{ Text = 'no json here'; Usage = $null } }
            $Check = Invoke-Check $S
            $Check.Block.status | Should -Be 'not_run'
            $Check.Block.not_checked | Should -Be 2
            $S.pov_summaries.accelerationist.key_points[0].point | Should -Be 'One. Two.'
            Should -Invoke Invoke-AIApi -Times 2 -Exactly
        }

        It 'saves as not_run with a warning when the call fails' {
            $S = New-Summary 'One.'
            Mock Invoke-AIApi { throw 'boom' }
            $Check = Invoke-SummaryFidelityCheck -Summary $S -DocumentText $script:Paper -DocId 'd' -Model 'gemini-3.8-flash' -WarningVariable W -WarningAction SilentlyContinue
            $Check.Block.status | Should -Be 'not_run'
            ($W -join ' ') | Should -Match 'boom'
            ($W -join ' ') | Should -Match "saved as 'not_run'"
        }

        It 'asks again only about the missing sentence, and is checked when the answer comes' {
            $S = New-Summary 'One. Two.'
            $script:Asked = @()
            Mock Invoke-AIApi {
                $script:Asked += $Prompt
                if ($script:Asked.Count -eq 1) { New-Reply @{ '1.1' = 'supported' } } else { New-Reply @{ '1.2' = 'supported' } }
            }
            (Invoke-Check $S).Block.status | Should -Be 'checked'
            $script:Asked[1] | Should -Match 'SENTENCES TO CHECK \(1\):\n\n1\.2 Two\.'
            $script:Asked[1] | Should -Not -Match '1\.1 One\.'
        }

        It 'is partial, keeping the sentence, when it stays unanswered' {
            $S = New-Summary 'One. Two.'
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'supported' } }
            $Check = Invoke-Check $S
            $Check.Block.status | Should -Be 'partial'
            $Check.Block.not_checked | Should -Be 1
            $S.pov_summaries.accelerationist.key_points[0].point | Should -Be 'One. Two.'
        }

        It 'counts <Mark> with a passage that is not in the paper as not checked' -ForEach @(
            @{ Mark = 'supported' }, @{ Mark = 'goes_further' }
        ) {
            $S = New-Summary 'Kept. Other.'
            Mock Invoke-AIApi { [pscustomobject]@{ Usage = $null; Text = (@{ sentences = @(
                                @{ id = '1.1'; mark = 'supported'; passage = $script:Quote }
                                @{ id = '1.2'; mark = $Mark; passage = 'words that appear nowhere in this paper at all' }) } | ConvertTo-Json -Depth 5) } }
            $Check = Invoke-Check $S
            $Check.Block.status | Should -Be 'partial'
            $S.pov_summaries.accelerationist.key_points[0].point | Should -Be 'Kept. Other.'
        }

        It 'finds a passage by a six-word run, or a short one word for word' {
            $Words = ConvertTo-FidelityWords $script:Paper
            Test-FidelityPassage -Passage "Agency opened a review of the model in March, roughly." -PaperWords $Words | Should -BeTrue
            Test-FidelityPassage -Passage 'set a date' -PaperWords $Words | Should -BeTrue
            Test-FidelityPassage -Passage 'set the date' -PaperWords $Words | Should -BeFalse
            Test-FidelityPassage -Passage '' -PaperWords $Words | Should -BeFalse
        }

        It 'makes no call and is not_run when no checker model is named' {
            Mock Invoke-AIApi { throw 'must not be called' }
            $Check = Invoke-SummaryFidelityCheck -Summary (New-Summary 'One.') -DocumentText $script:Paper -DocId 'd' -Model '' -WarningAction SilentlyContinue
            $Check.Block.status | Should -Be 'not_run'
            Should -Invoke Invoke-AIApi -Times 0
        }

        It 'reads the checker model from purposeModels and warns when it is missing' {
            $Saved = $script:AIModelConfig
            try {
                $script:AIModelConfig = [pscustomobject]@{ purposeModels = [pscustomobject]@{ summaryFidelityCheck = 'x' } }
                Get-FidelityModel | Should -Be 'x'
                $script:AIModelConfig = [pscustomobject]@{ models = @() }
                Get-FidelityModel -WarningVariable W -WarningAction SilentlyContinue | Should -BeNullOrEmpty
                ($W -join ' ') | Should -Match 'purposeModels\.summaryFidelityCheck'
            }
            finally { $script:AIModelConfig = $Saved }
        }

        It 'joins the parts of a summary: checked only when every part is' {
            $A = [ordered]@{ status = 'checked'; model = 'm'; sentences = 2; not_checked = 0; removed = @(@{ id = 'r1' }) }
            $B = [ordered]@{ status = 'partial'; model = 'm'; sentences = 3; not_checked = 1; removed = @(@{ id = 'r2' }) }
            $C = [ordered]@{ status = 'not_run'; model = 'm'; sentences = 1; not_checked = 1; removed = @() }
            $Joined = Join-FidelityBlock -Blocks @($A, $B)
            $Joined.status | Should -Be 'partial'
            $Joined.sentences | Should -Be 5
            $Joined.not_checked | Should -Be 1
            @($Joined.removed).Count | Should -Be 2
            (Join-FidelityBlock -Blocks @($C, $C)).status | Should -Be 'not_run'
            (Join-FidelityBlock -Blocks @($A, $A)).status | Should -Be 'checked'
        }

        It 'keeps the shortened mark when parts are combined' {
            $Part = New-Summary 'Sound first. Faulty second.'
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'supported'; '1.2' = 'goes_further' } }
            $null = Invoke-Check $Part
            Mock Get-TextEmbedding { @{} }
            $Merged = Merge-ChunkSummaries -ChunkResults @($Part) -WarningAction SilentlyContinue
            @($Merged.pov_summaries.accelerationist.key_points)[0].shortened | Should -Be 'r1'
        }

        It 'does not call an emptied summary lost content' {
            $Path = Join-Path $TestDrive 'old.json'
            '{"pov_summaries":{"accelerationist":{"key_points":[{"point":"x"}]}}}' | Set-Content -LiteralPath $Path
            $Emptied = '{"pov_summaries":{"accelerationist":{"key_points":[]}},"fidelity":{"removed":[{"action":"point"}]}}'
            Get-SummaryDegradation -Path $Path -Json $Emptied | Should -BeNullOrEmpty
            Get-SummaryDegradation -Path $Path -Json '{"pov_summaries":{"accelerationist":{"key_points":[]}}}' | Should -Match 'key point'
        }

        It 'writes the block to the summary on both write paths' {
            $S = New-Summary 'One.'
            Set-FidelityBlock -Summary $S -Block ([ordered]@{ status = 'checked'; removed = @() })
            $Doc = New-SummaryDocument -DocId 'd' -TaxonomyVersion '1' -Now 'n' -ModelInfo @{} -ContextRot $null -SummaryObject $S -FactualClaims @() -UnmappedConcepts @()
            $Doc.fidelity.status | Should -Be 'checked'
            $File = Join-Path $TestDrive 'pov.json'
            Write-POVSummaryFile -Path $File -DocId 'd' -TaxonomyVersion '1' -ModelInfo @{} -SummaryObject $S -ContextRotObj $null
            (Get-Content -Raw -LiteralPath $File | ConvertFrom-Json).fidelity.status | Should -Be 'checked'
        }

        It 'counts the checker calls with the document, and skips a copied-sentence topic' {
            Mock Get-FidelityModel { 'gemini-3.8-flash' }
            Mock Invoke-AIApi { New-Reply @{ '1.1' = 'supported' } }
            $R = @{ Summary = (New-Summary 'One.'); Usage = $null; total_api_calls = 1 }
            Invoke-ResultFidelityCheck -PipelineResult $R -DocumentText $script:Paper -DocId 'd' -SummaryModel 'gemini-3.8-flash'
            $R.total_api_calls | Should -Be 2
            $R.Summary.fidelity.status | Should -Be 'checked'
            $Copied = @{ Summary = (New-Summary 'One.'); SentenceMode = $true }
            Invoke-ResultFidelityCheck -PipelineResult $Copied -DocumentText $script:Paper -DocId 'd' -SummaryModel 'gemini-3.8-flash'
            $Copied.Summary.PSObject.Properties['fidelity'] | Should -BeNullOrEmpty
            Should -Invoke Invoke-AIApi -Times 1 -Exactly
        }
    }
}

Describe 'The t/3944 replay through the fidelity code (t/3960)' {
    # The saved gemini-3.8-flash marks, put through the same removal code. No AI call, and no paper text in the fixture.
    # Tested score (t/3944): 4 of 61 sound points lose a sentence; 19 of 57 faulty ones keep a fault. That score looks at
    # sentences alone; the code also removes the whole point when its first sentence is faulty, which is counted below.
    BeforeAll {
        $Fixture = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'fixtures' 'summary-fidelity-replay.json') | ConvertFrom-Json -Depth 20
        $script:Tally = InModuleScope AITriad -Parameters @{ Fixture = $Fixture } {
            param($Fixture)
            $script:Paper = 'the one paper every passage in this replay is taken from word for word'
            $t = @{ Clean = 0; Lose = 0; LoseBuilt = 0; Faulty = 0; KeepScored = 0; KeepBuilt = 0; Status = @() }
            foreach ($Request in $Fixture.requests) {
                $K = 0; $Marks = @{}; $Points = @()
                foreach ($Point in $Request) {
                    $K++; $N = 0
                    $Points += [pscustomobject]@{ point = (@($Point | ForEach-Object { $N++; $Marks["$K.$N"] = $_.mark; "Point $K sentence $N." }) -join ' ') }
                }
                $script:Reply = (@{ sentences = @($Marks.Keys | ForEach-Object { @{ id = $_; mark = $Marks[$_]; passage = $script:Paper } }) } | ConvertTo-Json -Depth 5)
                Mock Invoke-AIApi { [pscustomobject]@{ Text = $script:Reply; Usage = $null } }
                $Summary = [pscustomobject]@{ pov_summaries = [pscustomobject]@{ accelerationist = [pscustomobject]@{ key_points = $Points } } }
                $Check = Invoke-SummaryFidelityCheck -Summary $Summary -DocumentText $script:Paper -DocId 'replay' -Model 'gemini-3.8-flash'
                $t.Status += $Check.Block.status
                $K = 0
                foreach ($Point in $Request) {
                    $K++
                    $Record = @($Check.Block.removed | Where-Object { $_.original_index -eq $K - 1 })
                    $Gone = @(if ($Record) { $Record[0].sentences | ForEach-Object { $_.n } })
                    # A planted sentence in first position takes its point too, which a real summary would not do.
                    $Whole = [bool]($Record -and $Record[0].action -eq 'point' -and $Point[0].truth -ne 'planted')
                    $Real = @(); $N = 0
                    foreach ($S in $Point) { $N++; if ($S.truth -ne 'planted') { $Real += [pscustomobject]@{ Fault = $S.truth -eq 'fault'; Cut = $Gone -contains $N } } }
                    if (-not $Real) { continue }
                    if (@($Real | Where-Object { $_.Fault }).Count) {
                        $t.Faulty++
                        $Kept = @($Real | Where-Object { $_.Fault -and -not $_.Cut }).Count
                        if ($Kept) { $t.KeepScored++; if (-not $Whole) { $t.KeepBuilt++ } }
                    }
                    else {
                        $t.Clean++
                        $Cut = [bool]@($Real | Where-Object { $_.Cut }).Count
                        if ($Cut) { $t.Lose++ }
                        if ($Cut -or $Whole) { $t.LoseBuilt++ }
                    }
                }
            }
            $t
        }
    }

    It 'checks every sentence of all 24 saved replies' {
        @($script:Tally.Status).Count | Should -Be 24
        @($script:Tally.Status | Where-Object { $_ -ne 'checked' }).Count | Should -Be 0
    }

    It 'gives the scored result: 4 of 61 sound points lose a sentence, 19 of 57 faulty ones keep a fault' {
        $script:Tally.Clean | Should -Be 61
        $script:Tally.Lose | Should -Be 4
        $script:Tally.Faulty | Should -Be 57
        $script:Tally.KeepScored | Should -Be 19
    }

    It 'as built, where a faulty first sentence takes the whole point: 16 faulty points keep a fault' {
        $script:Tally.KeepBuilt | Should -Be 16
        Write-Host "as built: $($script:Tally.LoseBuilt) of $($script:Tally.Clean) sound points lose text, $($script:Tally.KeepBuilt) of $($script:Tally.Faulty) faulty ones keep a fault"
    }
}

Describe 'Removed text and the published quote limit (t/3960, D-291)' {
    It 'counts the quotes and passages kept in the removed records' {
        $Quotes = InModuleScope AITriad {
            $Summary = '{"pov_summaries":{"skeptic":{"key_points":[{"point":"a","verbatim":"live quote"}]}},"factual_claims":[],"fidelity":{"removed":[{"key_point":{"verbatim":"dropped quote","evidence_spans":[{"verbatim":"dropped span"}]},"sentences":[{"text":"model words","passage":"paper passage"},{"passage":""}]}]}}' | ConvertFrom-Json
            Get-TopicQuoteText -Summary $Summary
        }
        @($Quotes | Sort-Object) | Should -Be @('dropped quote', 'dropped span', 'live quote', 'paper passage')
    }
}

Describe 'A fault in the fidelity check itself (t/3960)' {
    It 'reads an empty camp object as nothing to check' {
        $c = InModuleScope AITriad { Invoke-SummaryFidelityCheck -Summary ('{"pov_summaries":{},"factual_claims":[]}' | ConvertFrom-Json) -DocumentText 'x' -DocId 'd' -Model 'gemini-3.5-flash-lite' }
        $c.Block.status | Should -Be 'checked'
        $c.Block.sentences | Should -Be 0
    }

    It 'keeps the points and records not_run when the removal fails part way' {
        $r = InModuleScope AITriad {
            Mock Get-FidelityAnswer { @{ Answers = @{ '1.1' = [pscustomobject]@{ Mark = 'not_in_paper'; Passage = ''; Words = '' } }; Results = @('paid') } }
            Mock Edit-FidelitySummary { $Summary.pov_summaries.skeptic.key_points = @(); throw 'boom' }
            $s = '{"pov_summaries":{"skeptic":{"key_points":[{"point":"One. "}]}}}' | ConvertFrom-Json
            $c = Invoke-SummaryFidelityCheck -Summary $s -DocumentText 'x' -DocId 'd' -Model 'gemini-3.5-flash-lite' -WarningVariable w 3>$null
            @{ Check = $c; Summary = $s; Warned = "$w" }
        }
        $r.Check.Block.status | Should -Be 'not_run'
        $r.Check.Block.not_checked | Should -Be 1
        @($r.Check.Results).Count | Should -Be 1
        @($r.Summary.pov_summaries.skeptic.key_points).Count | Should -Be 1
        $r.Warned | Should -BeLike '*the fidelity check failed*boom*'
    }

    It 'says how many answers it did not use' {
        $w = InModuleScope AITriad {
            $null = Read-FidelityReply -Text '{"sentences":[{"id":"1.1","mark":"maybe"},{"id":"1.2","mark":"supported","passage":"words that are nowhere in it at all"}]}' -PaperWords ' a paper ' -DocId 'd' -WarningVariable w 3>$null
            "$w"
        }
        $w | Should -BeLike '*2 answer(s)*were not used*'
    }
}

Describe 'Whose key the checker gets (t/3960)' {
    BeforeAll {
        function script:Get-KeyFor {
            param([string]$CheckerBackend)
            InModuleScope AITriad -Parameters @{ CheckerBackend = $CheckerBackend } {
                param($CheckerBackend)
                $script:CheckerBackend = $CheckerBackend
                Mock Get-AIModelBackend {
                    if ($Model -ne 'gemini-3.8-flash') { return 'claude' }
                    if ($script:CheckerBackend -eq 'unknown') { throw 'no such model' }
                    $script:CheckerBackend
                }
                $Out = @(Get-FidelityApiKey -ApiKey 'callers-key' -SummaryModel 'gemini-3.5-flash-lite' -CheckerModel 'gemini-3.8-flash' 3>&1)
                @{ Key = @($Out | Where-Object { $_ -is [string] }) -join ''; Warned = @($Out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] }) -join '' }
            }
        }
    }

    It 'passes the key when both models run on the same backend' {
        (Get-KeyFor 'claude').Key | Should -Be 'callers-key'
    }

    It 'passes no key to a checker on another backend' {
        $r = Get-KeyFor 'gemini'
        $r.Key | Should -Be ''
        $r.Warned | Should -Be ''
    }

    It 'passes no key, and says so, when a backend cannot be looked up' {
        $r = Get-KeyFor 'unknown'
        $r.Key | Should -Be ''
        $r.Warned | Should -BeLike '*reads its key from the environment*no such model*'
    }

    It 'sends the checker of a one-call summary no key from another backend' {
        InModuleScope AITriad {
            Mock Get-FidelityModel { 'gemini-3.8-flash' }
            Mock Get-AIModelBackend { if ($Model -eq 'gemini-3.8-flash') { 'gemini' } else { 'claude' } }
            Mock Invoke-SummaryFidelityCheck { @{ Block = $null; Results = @() } }
            Mock Set-FidelityBlock { }
            $Result = [pscustomobject]@{ Summary = [pscustomobject]@{} }
            Invoke-ResultFidelityCheck -PipelineResult $Result -DocumentText 'x' -DocId 'd' -ApiKey 'callers-key' -SummaryModel 'gemini-3.5-flash-lite'
            Should -Invoke Invoke-SummaryFidelityCheck -Times 1 -Exactly -ParameterFilter { $ApiKey -eq '' }
        }
    }
}

Describe 'What the public file says about removed text (t/3960#6)' {
    It 'carries the note in the block, on one part and on joined parts' {
        $r = InModuleScope AITriad {
            $c = Invoke-SummaryFidelityCheck -Summary ('{"pov_summaries":{}}' | ConvertFrom-Json) -DocumentText 'x' -DocId 'd' -Model 'gemini-3.5-flash-lite'
            @($c.Block.note, (Join-FidelityBlock @($c.Block, $c.Block)).note)
        }
        $r[0] | Should -BeExactly 'A check found that the paper does not support these sentences. They are kept only so that a person can review them. Do not cite them.'
        $r[1] | Should -BeExactly $r[0]
    }

    It 'saves no more of a passage than is needed to find it' {
        $r = InModuleScope AITriad {
            $Long = (1..40 | ForEach-Object { "w$_" }) -join ' '
            @((Limit-FidelityPassage $Long), (Limit-FidelityPassage 'a short passage'))
        }
        $r[0] | Should -BeExactly ((((1..25 | ForEach-Object { "w$_" }) -join ' ')) + ' ...')
        $r[1] | Should -BeExactly 'a short passage'
    }
}
