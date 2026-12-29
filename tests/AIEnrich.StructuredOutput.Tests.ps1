# Tag: unit (t/1771)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1771: a schema-bearing call is enforced at the API per backend, so research labelling never gets a prose reply.
    claude: structured outputs (output_config.format json_schema; no forced tool, which claude-sonnet-5-5 rejects) and the answer is the text content;
    gemini: generationConfig.responseSchema; chat-completions: response_format json_schema. A reply without the tool result is passed through
    unchanged so the caller's parse fails closed (no tolerant prose parsing).
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:InEnrich([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module -All | Where-Object Name -eq 'AIEnrich' | Select-Object -First 1) $Block @ArgumentList }
    $script:Schema = @{ type = 'object'; properties = @{ label = @{ type = 'string' } }; required = @('label') }
}

Describe 'Claude: structured outputs (t/1771#7)' -Tag 'unit' {
    It 'a schema-bearing body carries output_config.format json_schema with the schema, and no tools or tool_choice' {
        $b = script:InEnrich { param($s) New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction 'sys' -Temperature 0 -MaxTokens 400 -ResponseSchema $s } @($script:Schema)
        $b.output_config.format.type | Should -Be 'json_schema'
        $b.output_config.format.schema.type | Should -Be 'object'
        $b.output_config.format.schema.required | Should -Be @('label')
        ($b.output_config.format.schema.required -is [System.Array]) | Should -BeTrue -Because 'a one-element required list must stay a list (a scalar "required" is not a schema)'
        (ConvertTo-Json -InputObject $b.output_config.format.schema.required -Compress) | Should -BeExactly '["label"]'
        $b.output_config.format.schema.properties.label.type | Should -Be 'string'
        $b.Contains('tools') | Should -BeFalse -Because 'forced tool use is removed on claude-sonnet-5-5 (HTTP 400)'
        $b.Contains('tool_choice') | Should -BeFalse
        $b.Contains('output_format') | Should -BeFalse -Because 'the top-level output_format is deprecated'
    }
    It 'a body without a schema has no output_config, tools or tool_choice' {
        $b = script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 }
        $b.Contains('output_config') | Should -BeFalse
        $b.Contains('tools') | Should -BeFalse
        $b.Contains('tool_choice') | Should -BeFalse
    }
    It 'Haiku 5.5 asks for low effort, with and without a schema, and keeps the schema (t/3702)' {
        $send = { param($s) $p = @{ Backend = 'claude'; ApiModelId = $script:ModelRegistry['claude-haiku-5-5'].ApiModelId; ResolvedKey = 'k'; Prompt = 'hi'; Temperature = 0; MaxTokens = 400 }
            if ($s) { $p['ResponseSchema'] = $s }
            (New-AIApiRequest @p).Body | ConvertFrom-Json }
        $plain = script:InEnrich $send @($null)
        $plain.output_config.effort | Should -BeExactly 'low'
        $plain.output_config.PSObject.Properties['format'] | Should -BeNullOrEmpty
        $b = script:InEnrich $send @($script:Schema)
        $b.output_config.effort | Should -BeExactly 'low'
        $b.output_config.format.type | Should -BeExactly 'json_schema'
        $b.output_config.format.schema.properties.label.type | Should -BeExactly 'string'
    }
    It 'no other registered Claude model is given an effort (t/3702)' {
        $efforts = script:InEnrich { param($s)
            foreach ($m in @($script:ModelRegistry.Values | Where-Object { $_.Backend -eq 'claude' -and $_.ApiModelId -cne 'claude-haiku-5-5' })) {
                $b = New-AIClaudeRequestBody -ApiModelId $m.ApiModelId -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema $s
                [pscustomobject]@{ Model = $m.ApiModelId; HasEffort = $b.output_config.Contains('effort') }
            } } @($script:Schema)
        @($efforts).Count | Should -BeGreaterThan 3
        @($efforts | Where-Object HasEffort) | Should -BeNullOrEmpty
    }
    It 'a schema whose root is not an object is refused before any call' {
        { script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema @{ type = 'array'; items = @{ type = 'string' } } } } | Should -Throw '*must be an object*'
    }
    It 'a root type that is not exactly lowercase object is refused too (JSON Schema types are case-sensitive)' {
        { script:InEnrich { New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema @{ type = 'Object'; properties = @{} } } } | Should -Throw '*must be an object*'
    }
    It 'nullable becomes a type union, an enum gains null, every object gets additionalProperties false, and the caller schema is not changed' {
        $in = @{ type = 'object'; required = @('a'); properties = @{
                a = @{ type = 'string'; nullable = $true }
                e = @{ type = 'string'; nullable = $true; enum = @('x', 'y') }
                n = @{ type = 'object'; properties = @{ note = @{ type = 'string'; nullable = $true } } }
                l = @{ type = 'array'; items = @{ type = 'object'; properties = @{ q = @{ type = 'integer'; nullable = $true } } } }
            } }
        $b = script:InEnrich { param($s) New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema $s } @($in)
        $s = $b.output_config.format.schema
        @($s.properties.a.type) | Should -Be @('string', 'null')
        $s.properties.a.Contains('nullable') | Should -BeFalse
        @($s.properties.e.enum) | Should -Contain $null
        @($s.properties.e.enum) | Should -Contain 'x'
        @($s.properties.n.properties.note.type) | Should -Be @('string', 'null')
        @($s.properties.l.items.properties.q.type) | Should -Be @('integer', 'null')
        $s.additionalProperties | Should -BeFalse
        $s.properties.n.additionalProperties | Should -BeFalse
        $s.properties.l.items.additionalProperties | Should -BeFalse
        $in.properties.a.nullable | Should -BeTrue -Because 'the caller schema is never mutated'
        $in.Contains('additionalProperties') | Should -BeFalse
    }
    It 'keywords the API does not take are dropped (numeric and length bounds, maxItems, minItems above 1) and the rest is kept' {
        $in = @{ type = 'object'; properties = @{
                n = @{ type = 'integer'; minimum = 0; maximum = 9; description = 'a count' }
                s = @{ type = 'string'; minLength = 1; maxLength = 5 }
                l = @{ type = 'array'; items = @{ type = 'string' }; minItems = 1; maxItems = 3 }
                m = @{ type = 'array'; items = @{ type = 'string' }; minItems = 4 }
            } }
        $s = (script:InEnrich { param($x) New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema $x } @($in)).output_config.format.schema
        $s.properties.n.Contains('minimum') | Should -BeFalse
        $s.properties.n.Contains('maximum') | Should -BeFalse
        $s.properties.n.description | Should -Be 'a count'
        $s.properties.s.Contains('minLength') | Should -BeFalse
        $s.properties.s.Contains('maxLength') | Should -BeFalse
        $s.properties.l.minItems | Should -Be 1
        $s.properties.l.Contains('maxItems') | Should -BeFalse
        $s.properties.m.Contains('minItems') | Should -BeFalse
    }
    It 'the request body carries a deeply nested schema intact: no type-name strings, the nested keys are there' {
        $deep = @{ type = 'object'; required = @('claims'); properties = @{ claims = @{ type = 'array'; items = @{ type = 'object'; properties = @{ evidence = @{ type = 'object'; properties = @{ spans = @{ type = 'array'; items = @{ type = 'object'; properties = @{ quote = @{ type = 'string'; nullable = $true } } } } } } } } } } }
        $req = script:InEnrich { param($s) New-AIApiRequest -Backend 'claude' -ApiModelId 'claude-sonnet-5-5' -ResolvedKey 'k' -Prompt 'p' -SystemInstruction '' -Temperature 0 -MaxTokens 100 -ResponseSchema $s } @($deep)
        $req.Body | Should -Not -Match 'System\.Collections|Hashtable|PSCustomObject'
        ($req.Body -replace '\s', '') | Should -Match '"required":\["claims"\]' -Because 'a one-element list stays a list on the wire'
        $body = $req.Body | ConvertFrom-Json
        $quote = $body.output_config.format.schema.properties.claims.items.properties.evidence.properties.spans.items.properties.quote
        @($quote.type) | Should -Be @('string', 'null')
        $body.PSObject.Properties['tool_choice'] | Should -BeNullOrEmpty
    }
    It 'the schema copied into the prompt is serialized in full too: a deeply nested leaf is there, no type-name strings' {
        $s = @{ type = 'object'; properties = @{ deepleaf = @{ type = 'string' } } }; for ($i = 0; $i -lt 10; $i++) { $s = @{ type = 'object'; properties = @{ n = $s } } }
        $b = script:InEnrich { param($x) New-AIClaudeRequestBody -ApiModelId 'claude-sonnet-5-5' -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -ResponseSchema $x } @($s)
        $prompt = [string]$b.messages[0].content
        $prompt | Should -Match 'deepleaf'
        $prompt | Should -Not -Match 'System\.Collections|Hashtable'
    }
    It 'the text content is the answer: returned as the JSON text, arrays and empty arrays intact' {
        $resp = [pscustomobject]@{ stop_reason = 'end_turn'; usage = [pscustomobject]@{ input_tokens = 5; output_tokens = 7 }
            content = @([pscustomobject]@{ type = 'text'; text = '{"claims":[],"tags":["a"],"deep":{"x":[{"y":{"z":[1,2]}}]}}' }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp)
        ($r.Text | ConvertFrom-Json).tags | Should -Be @('a')
        $r.Text | Should -Match '"claims":\[\]'
        ($r.Text | ConvertFrom-Json).deep.x[0].y.z | Should -Be @(1, 2)
        $r.Usage.OutputTokens | Should -Be 7
        $r.Truncated | Should -BeFalse
    }
    It 'a schema was sent and the reply stopped at max_tokens: an ActionableError, never the partial JSON' {
        $resp = [pscustomobject]@{ stop_reason = 'max_tokens'; content = @([pscustomobject]@{ type = 'text'; text = '{"claims":[{"id":"c1"' }) }
        { script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp) } | Should -Throw '*stop_reason ''max_tokens''*'
        # without a schema the same reply keeps the old Truncated flag
        $prose = [pscustomobject]@{ stop_reason = 'max_tokens'; content = @([pscustomobject]@{ type = 'text'; text = 'cut o' }) }
        (script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($prose)).Truncated | Should -BeTrue
    }
    It 'a schema was sent and the model refused: an ActionableError, never the refusal text as an answer' {
        $resp = [pscustomobject]@{ stop_reason = 'refusal'; content = @([pscustomobject]@{ type = 'text'; text = 'I cannot help with that.' }) }
        { script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x -SchemaSent } @($resp) } | Should -Throw '*stop_reason ''refusal''*'
        # no schema sent: a refusal is plain text for the caller to judge
        (script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($resp)).Text | Should -Be 'I cannot help with that.'
    }
    It 'a prose reply keeps its text, and that text does not parse as JSON: the caller fails closed' {
        $resp = [pscustomobject]@{ stop_reason = 'end_turn'; content = @([pscustomobject]@{ type = 'text'; text = 'Sure! Here is my answer: it is about jobs.' }) }
        $r = script:InEnrich { param($x) ConvertFrom-AIClaudeEnvelope -Response $x } @($resp)
        $r.Text | Should -Be 'Sure! Here is my answer: it is about jobs.'
        InModuleScope AITriad { ConvertFrom-ClaimModelJson -Text 'Sure! Here is my answer: it is about jobs.' } | Should -BeNullOrEmpty
    }
}

Describe 'the other backends keep their enforcement fields (t/1771)' -Tag 'unit' {
    It 'gemini sends generationConfig.responseSchema' {
        $b = script:InEnrich { param($s) New-AIGeminiRequestBody -Prompt 'hi' -SystemInstruction '' -Temperature 0 -MaxTokens 400 -JsonMode -ResponseSchema $s } @($script:Schema)
        $b.generationConfig.responseSchema | Should -Not -BeNullOrEmpty
        $b.generationConfig.responseMimeType | Should -Be 'application/json'
    }
}
