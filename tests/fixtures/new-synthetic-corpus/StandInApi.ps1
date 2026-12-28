# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The stand-in AI call for the New-SyntheticCorpus pins (t/3652). The one-at-a-time run reaches it through a mock; the
# -Parallel workers through a stand-in AIEnrich.psm1 that loads this file. The prompt's text says which answer to give.
# Calls are noted in a queue held by the process, so every runspace adds to the same one.

function Invoke-ScApi {
    param([string]$SystemInstruction, [string]$Prompt, [string]$Model, [double]$Temperature, [bool]$JsonMode, [int]$MaxTokens)
    [System.AppDomain]::CurrentDomain.GetData('ScCalls').Enqueue("API|$Prompt|system=$SystemInstruction|$Model|$Temperature|json=$JsonMode|$MaxTokens")
    $Two = '{"statements":[{"statement":"First.","rationale":"why"},{"statement":"Second."}]}'
    $Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 500 }
    switch (($Prompt -split ' ')[0]) {
        'null' { return $null }
        'throws' { throw 'provider error' }
        'no-text' { return [pscustomobject]@{ Usage = $Usage } }
        'no-usage' { return [pscustomobject]@{ Text = $Two } }
        'null-usage' { return [pscustomobject]@{ Text = $Two; Usage = $null } }
        'bad-usage' { return [pscustomobject]@{ Text = $Two; Usage = [pscustomobject]@{ InputTokens = 'many'; OutputTokens = 1 } } }
        'thoughts' { return [pscustomobject]@{ Text = $Two; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 500; ThoughtsTokens = 250 } } }
        'no-thoughts' { return [pscustomobject]@{ Text = $Two; Usage = [pscustomobject]@{ InputTokens = 1000; OutputTokens = 500; ThoughtsTokens = $null } } }
        'dear' { return [pscustomobject]@{ Text = $Two; Usage = [pscustomobject]@{ InputTokens = 1000000; OutputTokens = 0 } } }
    }
    $Text = switch (($Prompt -split ' ')[0]) {
        'empty' { '' }
        'garbage' { 'not json at all' }
        'json-null' { 'null' }
        'truncated' { '{"statements":[{"statement":"Kept.","rationale":"r"},{"statement":"Cut' }
        'strings' { '["One.","Two.","Three."]' }
        'objects' { '[{"statement":"One.","rationale":"r1"},{"statement":"Two."}]' }
        'single' { '{"statement":"Alone.","rationale":"r"}' }
        'other-shape' { '{"answer":"x"}' }
        'some-blank' { '{"statements":[{"statement":""},{"rationale":"no statement"},{"statement":"Good."}]}' }
        'none' { '{"statements":[]}' }
        default { $Two }
    }
    [pscustomobject]@{ Text = $Text; Usage = $Usage }
}
