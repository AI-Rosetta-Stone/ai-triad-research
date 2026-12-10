# Tag: unit (t/1771)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1771: a schema-bearing call is enforced at the API per backend, so research labelling never gets a prose reply.
    claude: forced tool use (tools[0].input_schema = the schema, tool_choice names the tool) and the tool's input comes back as the text;
    gemini: generationConfig.responseSchema; chat-completions: response_format json_schema. A reply without the tool result is passed through
    unchanged so the caller's parse fails closed (no tolerant prose parsing).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:InEnrich([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module -All | Where-Object Name -eq 'AIEnrich' | Select-Object -First 1) $Block @ArgumentList }
    $script:Schema = @{ type = 'object'; properties = @{ label = @{ type = 'string' } }; required = @('label') }
}

Describe 'Claude: forced tool use (t/1771)' -Tag 'unit' {
    It 'a schema-bearing body carries the tool with input_schema and a tool_choice naming it' {
        $b = script:InEnrich { param($s) New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction 'sys' -Temperature 0 -MaxTokens 400 -ResponseSchema $s } @($script:Schema)
        @($b.tools).Count | Should -Be 1
        $b.tools[0].name | Should -Be 'respond'
        $b.tools[0].input_schema.type | Should -Be 'object'
        $b.tools[0].input_schema.required | Should -Be @('label')
        $b.tool_choice.type | Should -Be 'tool'
        $b.tool_choice.name | Should -Be $b.tools[0].name
    }
    It 'a body without a schema has no tools and no tool_choice' {
        $b = script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 }
        $b.ContainsKey('tools') | Should -BeFalse
        $b.ContainsKey('tool_choice') | Should -BeFalse
    }
    It 'a schema whose root is not an object is refused before any call' {
        { script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema @{ type = 'array'; items = @{ type = 'string' } } } } | Should -Throw '*must be an object*'
    }
    It 'a root type that is not exactly lowercase object is refused too (JSON Schema types are case-sensitive)' {
        { script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema @{ type = 'Object'; properties = @{} } } } | Should -Throw '*must be an object*'
    }
    It 'the tool result is returned as the JSON text, arrays and empty arrays intact' {
        $resp = [pscustomobject]@{ stop_reason = 'tool_use'; usage = [pscustomobject]@{ input_tokens = 5; output_tokens = 7 }
            content = @([pscustomobject]@{ type = 'tool_use'; id = 'tu1'; name = 'respond'; input = [pscustomobject]@{ claims = @(); tags = @('a') } }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp)
        ($r.Text | ConvertFrom-Json).tags | Should -Be @('a')
        $r.Text | Should -Match '"claims":\[\]'
        $r.Usage.OutputTokens | Should -Be 7
    }
    It 'a deeply nested tool input round-trips exactly: object, array of objects, object inside, array inside (ConvertTo-Json depth)' {
        # as Invoke-RestMethod hands it over: parsed JSON, so every level is a PSCustomObject or an array. ConvertTo-Json below its depth writes the inner
        # objects as type-name strings, which would silently corrupt a claims answer.
        $answerJson = '{"doc":{"claims":[{"id":"c1","evidence":{"spans":[{"start":0,"end":12,"quote":{"text":"a \"quoted\" line","parts":["x","y"]}}],"none":[]},"tags":["a","b"]},{"id":"c2","evidence":{"spans":[],"none":[]},"tags":[]}],"meta":{"n":2}}}'
        $input = $answerJson | ConvertFrom-Json
        $resp = [pscustomobject]@{ stop_reason = 'tool_use'
            content = @([pscustomobject]@{ type = 'tool_use'; id = 'tu1'; name = 'respond'; input = $input }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp)
        $back = $r.Text | ConvertFrom-Json
        $back.doc.claims[0].evidence.spans[0].quote.text | Should -Be 'a "quoted" line'
        $back.doc.claims[0].evidence.spans[0].quote.parts | Should -Be @('x', 'y')
        $back.doc.claims[0].evidence.spans[0].end | Should -Be 12
        @($back.doc.claims[1].evidence.spans).Count | Should -Be 0
        $r.Text | Should -Not -Match 'System\.Management\.Automation|PSCustomObject|System\.Collections'
        ($back | ConvertTo-Json -Depth 30 -Compress) | Should -BeExactly ($input | ConvertTo-Json -Depth 30 -Compress)
    }
    It 'a prose reply with no tool result keeps its text, and that text does not parse as JSON: the caller fails closed' {
        $resp = [pscustomobject]@{ stop_reason = 'end_turn'; content = @([pscustomobject]@{ type = 'text'; text = 'Sure! Here is my answer: it is about jobs.' }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($resp)
        $r.Text | Should -Be 'Sure! Here is my answer: it is about jobs.'
        InModuleScope AITriad { ConvertFrom-ClaimModelJson -Text 'Sure! Here is my answer: it is about jobs.' } | Should -BeNullOrEmpty
    }
    It 'a schema was sent and no respond tool block came back: warn, return null (never the prose), so a fallback can be tried' {
        $resp = [pscustomobject]@{ stop_reason = 'end_turn'; content = @([pscustomobject]@{ type = 'text'; text = '{"label":"looks like json but is prose"}' }) }
        $r = script:InEnrich { param($x) $w = $null; $v = ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent -WarningVariable w -WarningAction SilentlyContinue; [pscustomobject]@{ V = $v; W = @($w) } } @($resp)
        $r.V | Should -BeNullOrEmpty
        $r.W.Count | Should -Be 1
        $r.W[0].Message | Should -BeLike "*no 'respond' tool block*"
        # the dispatcher turns it into a failed call, not a text result
        (script:InEnrich { param($x) ConvertFrom-AIResponseEnvelope -Backend 'claude' -Model 'claude-opus-5' -Response $x -SchemaSent -WarningAction SilentlyContinue } @($resp)) | Should -BeNullOrEmpty
    }
    It 'a tool block of another name with a schema sent is not an answer either' {
        $resp = [pscustomobject]@{ stop_reason = 'tool_use'; content = @([pscustomobject]@{ type = 'tool_use'; name = 'other'; input = [pscustomobject]@{ x = 1 } }) }
        (script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent -WarningAction SilentlyContinue } @($resp)) | Should -BeNullOrEmpty
    }
    It 'a schema was sent and the reply stopped at max_tokens with a tool block: an ActionableError, never a partial answer' {
        $resp = [pscustomobject]@{ stop_reason = 'max_tokens'; content = @([pscustomobject]@{ type = 'tool_use'; name = 'respond'; input = [pscustomobject]@{ claims = @([pscustomobject]@{ id = 'c1' }) } }) }
        { script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp) } | Should -Throw '*stopped at max_tokens*'
        # without a schema the same reply keeps the old Truncated flag (no tool, nothing to refuse)
        $prose = [pscustomobject]@{ stop_reason = 'max_tokens'; content = @([pscustomobject]@{ type = 'text'; text = 'cut o' }) }
        (script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($prose)).Truncated | Should -BeTrue
    }
    It 'a complete tool reply with a schema sent is returned as before' {
        $resp = [pscustomobject]@{ stop_reason = 'tool_use'; content = @([pscustomobject]@{ type = 'tool_use'; name = 'respond'; input = [pscustomobject]@{ label = 'x' } }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp)
        ($r.Text | ConvertFrom-Json).label | Should -Be 'x'
        $r.Truncated | Should -BeFalse
    }
    It 'the request body carries a deeply nested schema intact: no type-name strings, the nested keys are there' {
        $deep = @{ type = 'object'; properties = @{ claims = @{ type = 'array'; items = @{ type = 'object'; properties = @{ evidence = @{ type = 'object'; properties = @{ spans = @{ type = 'array'; items = @{ type = 'object'; properties = @{ quote = @{ type = 'string' } } } } } } } } } } }
        $req = script:InEnrich { param($s) New-AIApiRequest -Backend 'claude' -ApiModelId 'claude-sonnet-5-5' -ResolvedKey 'k' -Prompt 'p' -SystemInstruction '' -Temperature 0 -MaxTokens 100 -ResponseSchema $s } @($deep)
        $req.Body | Should -Not -Match 'System\.Collections|Hashtable|PSCustomObject'
        $body = $req.Body | ConvertFrom-Json
        $body.tools[0].input_schema.properties.claims.items.properties.evidence.properties.spans.items.properties.quote.type | Should -Be 'string'
    }
    It 'a tool block of another name is not taken as the answer' {
        $resp = [pscustomobject]@{ stop_reason = 'tool_use'; content = @([pscustomobject]@{ type = 'tool_use'; name = 'other'; input = [pscustomobject]@{ x = 1 } }) }
        (script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($resp)).Text | Should -BeNullOrEmpty
    }
}

Describe 'the other backends keep their enforcement fields (t/1771)' -Tag 'unit' {
    It 'gemini sends generationConfig.responseSchema' {
        $b = script:InEnrich { param($s) New-AIGeminiRequestBody -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -JsonMode -ResponseSchema $s } @($script:Schema)
        $b.generationConfig.responseSchema | Should -Not -BeNullOrEmpty
        $b.generationConfig.responseMimeType | Should -Be 'application/json'
    }
}
