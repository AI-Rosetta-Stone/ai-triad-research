# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2744 (phase 3 A, I5): the platform's prompt-template renderer. Pure: no file access, no module state. The grammar (v1) is t/2744#4 and the
# vectors that pin it are lib/topic/__fixtures__/prompt-render-cases.json, run by both this function and its TypeScript twin (t/2787).
#
# A token is {{NAME}}, {{NAME:ARG}} or {{NAME:ARG:ARG}}; NAME is [A-Za-z][A-Za-z0-9_-]* (case-sensitive), ARG is [A-Za-z0-9_.-]+. Reserved names:
# TOPIC_NAME TOPIC_DOMAIN CAMP_COUNT CAMP_KEYS CAMP_PREFIXES CAMP_LABELS CAMP_LIST SLOT EACH_CAMP (and CAMP:<field> inside an EACH_CAMP block),
# CAMP_AT:<n>:<field> (field: key, label, prefix) and the whole-line block SLOT_ELSE:begin:<slot>[:<key>] ... SLOT_ELSE:end, kept only when the slot
# has no value (t/3142).
# EACH_CAMP:begin:<sep>:after-first repeats the block for every camp but the first (t/3215).
# Any other {{...}} is left as text for the caller's replacements and fragments.

$script:RSPromptSeps = @{
    'comma' = ', '; 'or' = ' or '; 'and' = ' and '; 'slash' = ' / '; 'pipe' = '|'; 'spaced-pipe' = ' | '; 'newline' = "`n"; 'comma-newline' = ",`n"
    'oxford-and' = $null; 'oxford-or' = $null
}
$script:RSPromptListStyles = @{
    'bullet-label-prefix' = { param($C) "- **$($C.label)** ($($C.prefix)-): $($C.description)" }
    'bullet-key-prefix'   = { param($C) "- **$($C.key)** (prefix ``$($C.prefix)-``): $($C.description)" }
    'bullet-label-key'    = { param($C) "- **$($C.label)** ($($C.key)): $($C.description)" }
}

# The derived styles that use a camp's own slot text (t/3142): the slot, and how the camps' texts are put together.
$script:RSPromptCampSlotStyles = @{
    'lines-key-voice'    = @{ Slot = 'campVoice'; Inline = $false }
    'lines-key-guidance' = @{ Slot = 'campClassificationGuidance'; Inline = $false }
    'inline-key-voice'   = @{ Slot = 'campVoice'; Inline = $true }
}

function Get-RSPromptCampSlotBlock {
    # Each camp's text (its slot value, else its manifest description); $null when a camp has neither. Inline: one line, no full stop at an entry's end.
    [CmdletBinding()]
    [OutputType([string])]
    param([object[]]$Camps, $Wording, [System.Collections.IDictionary]$Style)
    $Values = if ($Wording -and $Wording.Contains($Style['Slot'])) { $Wording[$Style['Slot']] } else { $null }
    $Lines = foreach ($Camp in $Camps) {
        $Key = [string]$Camp['key']
        $Text = if ($Values -is [System.Collections.IDictionary] -and $Values.Contains($Key) -and $Values[$Key] -is [string]) { $Values[$Key].Trim() } else { '' }
        if (-not $Text) { $Text = ([string]$Camp['description']).Trim() }
        if (-not $Text) { return $null }
        if ($Style['Inline']) { "${Key}: $(($Text -creplace '\s*[\r\n]+\s*', ' ') -creplace '\.+$', '')" } else { "  $Key — $Text" }
    }
    @($Lines) -join $(if ($Style['Inline']) { '; ' } else { "`n" })
}

$script:RSPromptCountWords = 'zero', 'one', 'two', 'three', 'four', 'five', 'six'
# {{CAMP_COUNT:<form>}} (t/3105). The situations file is the one extra in 'words-with-situations'.
$script:RSPromptCountForms = @{
    'words'                 = { param($N) Get-RSPromptCountWord $N }
    'all'                   = { param($N) if ($N -eq 2) { 'both' } else { "all $(Get-RSPromptCountWord $N)" } }
    'words-with-situations' = { param($N) Get-RSPromptCountWord ($N + 1) }
}

function Get-RSPromptCountWord {
    [CmdletBinding()]
    [OutputType([string])]
    param([int]$Number)
    if ($Number -ge 0 -and $Number -lt $script:RSPromptCountWords.Count) { $script:RSPromptCountWords[$Number] } else { [string]$Number }
}

function Assert-RSPromptArgument {
    # A token that takes at most one argument from a fixed set (t/3105): anything else is refused, so a typo never renders the plain value.
    [CmdletBinding()]
    param([string[]]$Arguments, [string[]]$Allowed, [string]$PromptName, [string]$Token)
    if (@($Arguments).Count -gt 1 -or (@($Arguments).Count -eq 1 -and $Allowed -cnotcontains $Arguments[0])) {
        Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown argument in $Token." -PromptName $PromptName
    }
}

function Invoke-RSRegexReplace {
    # [regex]::Replace with a scriptblock as the evaluator swallows errors and warnings (the delegate runs outside the caller's streams); this loop keeps them.
    [CmdletBinding()]
    param([string]$Text, [string]$Pattern, [scriptblock]$Evaluator, [System.Text.RegularExpressions.RegexOptions]$Options = 'None')
    $Sb = [System.Text.StringBuilder]::new(); $Pos = 0
    foreach ($M in [regex]::Matches($Text, $Pattern, $Options)) {
        [void]$Sb.Append($Text, $Pos, $M.Index - $Pos)
        [void]$Sb.Append([string](& $Evaluator $M))
        $Pos = $M.Index + $M.Length
    }
    [void]$Sb.Append($Text, $Pos, $Text.Length - $Pos)
    return $Sb.ToString()
}

function Stop-RSPromptTemplate {
    # Throws the template's ActionableError; the stable code is in Exception.Data['TemplateCode'].
    [CmdletBinding()]
    param([string]$Code, [string]$Problem, [string]$PromptName)
    $Record = New-RSActionableError -Goal 'Render a prompt template for a topic' -Problem $Problem `
        -Location "Expand-RSPromptTemplate$(if ($PromptName) { ": $PromptName" })" `
        -NextSteps @('Fix the token in the prompt file: this is platform text, not pack content', 'Or add the slot to the platform registry')
    $Record.Exception.Data['TemplateCode'] = $Code
    throw $Record
}

function Join-RSPromptItems {
    [CmdletBinding()]
    param([string[]]$Items, [string]$Sep, [string]$PromptName, [string]$Token)
    $Items = @($Items)
    if ($Sep -eq 'oxford-and' -or $Sep -eq 'oxford-or') {
        $Word = if ($Sep -eq 'oxford-and') { 'and' } else { 'or' }
        if ($Items.Count -le 1) { return ($Items -join '') }
        if ($Items.Count -eq 2) { return "$($Items[0]) $Word $($Items[1])" }
        return (($Items[0..($Items.Count - 2)] -join ', ') + ", $Word $($Items[-1])")
    }
    if (-not $script:RSPromptSeps.ContainsKey($Sep)) { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown separator '$Sep' in $Token." -PromptName $PromptName }
    return ($Items -join $script:RSPromptSeps[$Sep])
}

function Test-RSPromptReservedValue {
    # True when a string anywhere in the value holds U+E000 (the renderer's internal marker). Walks lists and dictionary VALUES, as the TypeScript renderer does (t/2826).
    [CmdletBinding()]
    [OutputType([bool])]
    param([AllowNull()]$Value)
    if ($Value -is [string]) { return $Value.Contains([string][char]0xE000) }
    $Items = if ($Value -is [System.Collections.IDictionary]) { @($Value.Values) } elseif ($Value -is [System.Collections.IList]) { @($Value) } else { @() }
    foreach ($Item in $Items) { if (Test-RSPromptReservedValue -Value $Item) { return $true } }
    $false
}

function Assert-RSPromptSlot {
    # A template reads only a slot marked promptInput: page copy and validation data never reach a model (t/2744#9, t/2787). Fail closed, as the TypeScript renderer does.
    [CmdletBinding()]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Definition, [string]$PromptName, [string]$Token)
    if (-not ($Definition.Contains('promptInput') -and $Definition['promptInput'] -is [bool] -and $Definition['promptInput'])) {
        Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "$Token reads a slot that is not a prompt input." -PromptName $PromptName
    }
}

function Get-RSPromptDerivedValue {
    # The text of a 'derived' slot the pack does not supply, built from the manifest. Never nothing: a slot with no way to build it is refused (t/2744#11).
    [CmdletBinding()]
    [OutputType([string])]
    param([object[]]$Camps, [System.Collections.IDictionary]$Definition, [string]$Id, [string]$Key, [string]$PromptName, [string]$DomainPhrase, $Wording)
    $Styles = if ($Definition.Contains('neutralStyle')) { $Definition['neutralStyle'] } else { $null }
    $Style = if ($Styles -is [string]) { $Styles } elseif ($Key -and $Styles -is [System.Collections.IDictionary] -and $Styles.Contains($Key)) { [string]$Styles[$Key] } else { $null }
    if ($Style -ceq 'camp-description') {
        $Camp = $Camps | Where-Object { [string]$_['key'] -ceq $Key } | Select-Object -First 1
        if ($Camp -and -not [string]::IsNullOrWhiteSpace([string]$Camp['description'])) { return [string]$Camp['description'] }
    }
    elseif ($Style -ceq 'domain-phrase') {
        if (-not [string]::IsNullOrWhiteSpace($DomainPhrase)) { return $DomainPhrase }
    }
    elseif ($Style -and $script:RSPromptCampSlotStyles.ContainsKey($Style)) {
        $Block = Get-RSPromptCampSlotBlock -Camps $Camps -Wording $Wording -Style $script:RSPromptCampSlotStyles[$Style]
        if ($Block) { return $Block }
    }
    elseif ($Style -and $script:RSPromptListStyles.ContainsKey($Style)) {
        return ((@($Camps | ForEach-Object { & $script:RSPromptListStyles[$Style] $_ })) -join "`n")
    }
    Stop-RSPromptTemplate -Code 'template_required_slot_missing' -Problem "The topic's wording has no value for slot '$Id', and none can be derived from the manifest." -PromptName $PromptName
}

function Get-RSPromptSuppliedValue {
    # The slot's value as the pack supplied it; $null when it did not (or the shape is wrong).
    [CmdletBinding()]
    [OutputType([string])]
    param($Wording, [string]$Id, [string]$Kind, [string]$Key)
    if (-not ($Wording -and $Wording.Contains($Id))) { return $null }
    $V = $Wording[$Id]
    switch ($Kind) {
        'text' { if ($V -is [string]) { return $V } }
        'list' { if ($V -is [System.Collections.IEnumerable] -and $V -isnot [string]) { return (@($V) -join "`n") } }
        'byKey' { if ($Key -and $V -is [System.Collections.IDictionary] -and $V.Contains($Key) -and $V[$Key] -is [string]) { return $V[$Key] } }
    }
    return $null
}

function Expand-RSPromptEarlyTokens {
    # SLOT_ELSE, then CAMP_AT: both run before EACH_CAMP (t/3142). SLOT_ELSE is whole lines only: the body stays when the slot has no value and goes
    # otherwise; the marker lines always go. A marker that is left over (no end, no begin, inline, nested) is refused.
    [CmdletBinding()]
    [OutputType([string])]
    param([string]$Text, [object[]]$Camps, $Wording, [System.Collections.IDictionary]$Registry, [string]$PromptName, [string]$Esc)
    $Out = Invoke-RSRegexReplace -Text $Text -Options 'Multiline' -Pattern '^[ \t]*\{\{SLOT_ELSE:begin:([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.-]+))?\}\}[ \t]*\r?\n([\s\S]*?)^[ \t]*\{\{SLOT_ELSE:end\}\}[ \t]*(?:\r?\n|\z)' -Evaluator {
        param($M)
        $Id = $M.Groups[1].Value; $Token = @($M.Value.Trim() -split '\r?\n')[0]
        if (-not $Registry.Contains($Id) -or $Registry[$Id]['kind'] -eq 'records') { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown slot in $Token." -PromptName $PromptName }
        Assert-RSPromptSlot -Definition $Registry[$Id] -PromptName $PromptName -Token $Token
        if ($null -ne (Get-RSPromptSuppliedValue -Wording $Wording -Id $Id -Kind $Registry[$Id]['kind'] -Key $M.Groups[2].Value)) { return '' }
        return $M.Groups[3].Value
    }
    $Stray = [regex]::Match($Out, '\{\{SLOT_ELSE[^}]*\}\}')
    if ($Stray.Success) { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "$($Stray.Value) is not part of a whole-line SLOT_ELSE block." -PromptName $PromptName }
    return Invoke-RSRegexReplace -Text $Out -Pattern '\{\{CAMP_AT((?::[A-Za-z0-9_.-]+)*)\}\}' -Evaluator {
        param($M)
        $A = @($M.Groups[1].Value.Split(':') | Where-Object { $_ })
        if ($A.Count -ne 2 -or $A[0] -cnotmatch '^[1-9]$' -or [int]$A[0] -gt $Camps.Count -or @('key', 'label', 'prefix') -cnotcontains $A[1]) {
            Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown camp number or field in $($M.Value)." -PromptName $PromptName
        }
        return ([string]$Camps[[int]$A[0] - 1][$A[1]]).Replace('{{', $Esc)
    }
}

function Get-RSPromptCampField {
    [CmdletBinding()]
    param($Camp, [int]$Index, [string]$Field, $Wording, $Registry, [string]$Rest, [string]$PromptName, [string]$Token, [object[]]$Camps, [string]$DomainPhrase)
    switch ($Field) {
        'key' { return [string]$Camp['key'] }
        'label' { return [string]$Camp['label'] }
        'prefix' { return [string]$Camp['prefix'] }
        'description' { return [string]$Camp['description'] }
        'index' { return [string]$Index }
        'slot' {
            if (-not $Rest -or -not $Registry.ContainsKey($Rest) -or $Registry[$Rest]['kind'] -ne 'byKey') { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown camp slot in $Token." -PromptName $PromptName }
            Assert-RSPromptSlot -Definition $Registry[$Rest] -PromptName $PromptName -Token $Token
            $V = if ($Wording -and $Wording.ContainsKey($Rest) -and $Wording[$Rest] -is [System.Collections.IDictionary] -and $Wording[$Rest].Contains($Camp['key']) -and $Wording[$Rest][$Camp['key']] -is [string]) { $Wording[$Rest][$Camp['key']] } else { $null }
            if ($null -ne $V) { return $V }
            if ($Registry[$Rest]['ifAbsent'] -eq 'derived') { return (Get-RSPromptDerivedValue -Camps $Camps -Definition $Registry[$Rest] -Id $Rest -Key ([string]$Camp['key']) -PromptName $PromptName -DomainPhrase $DomainPhrase -Wording $Wording) }
            return ''
        }
        default { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown camp field '$Field' in $Token." -PromptName $PromptName }
    }
}

function Expand-RSPromptTemplate {
    <#
    .SYNOPSIS
        Renders a prompt template's platform tokens for one topic (grammar v1, t/2744#4).
    .DESCRIPTION
        Passes, one each and never recursive: (a) escapes (a backslash before a double brace renders the double brace); (b) the caller's -Replacements, exact
        {{KEY}}, literal text; (b2) SLOT_ELSE, then CAMP_AT; (c) EACH_CAMP blocks; (d) the other platform tokens. Fragments and the unresolved-placeholder WARN stay in Get-Prompt.
        A value that is inserted is never rescanned for tokens. A reserved token with an unknown slot, style or separator throws an ActionableError whose
        Exception.Data['TemplateCode'] is 'template_unknown_token'; a required slot the pack does not supply throws 'template_required_slot_missing'.
        CAMP_COUNT takes words, all or words-with-situations, and TOPIC_DOMAIN takes hyphenated (t/3105); any other argument is 'template_unknown_token'.
        An absent slot follows the registry's ifAbsent: 'omit' (a token alone on its line removes the line; an inline token is empty, with one WARN) or
        'derived' (built from the manifest in the registry's neutralStyle, a camp list style, a camp-slot style, 'camp-description' or 'domain-phrase', one for the slot or one per key;
        with no usable style, or a camp with no description, the template is refused with 'template_required_slot_missing'; never empty, t/2744#11).
    .PARAMETER Context
        @{ name; domainPhrase; camps = @(@{ key; label; prefix; description }); wording = @{ slotId = value } }. The camps are in manifest order; a prefix has no hyphen.
    .PARAMETER Registry
        @{ slotId = @{ kind = 'text'|'list'|'byKey'|'records'; ifAbsent = 'omit'|'derived'; neutralStyle; required; promptInput } } (from wording.slots.json). A template reads only a slot with promptInput = $true.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [AllowEmptyString()][Parameter(Mandatory)][string]$Text,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Context,
        [System.Collections.IDictionary]$Registry = @{},
        [System.Collections.IDictionary]$Replacements = @{},
        [string]$PromptName = ''
    )
    Set-StrictMode -Version Latest
    if (-not ($Context.Contains('camps') -and $null -ne $Context['camps'])) {
        throw (New-RSActionableError -Goal 'Render a prompt template' -Problem "The render context has no 'camps'." -Location 'Expand-RSPromptTemplate' `
            -NextSteps @('Pass the topic''s camps (key, label, prefix, description) in -Context'))
    }
    $Camps = @($Context['camps'])
    $Wording = if ($Context.Contains('wording')) { $Context['wording'] } else { $null }
    $Esc = [string][char]0xE000

    # U+E000 is the internal marker for a literal double brace; an input that already holds it would be rewritten to '{{' (t/2826, both renderers refuse it)
    if ($Text.Contains($Esc)) {
        Stop-RSPromptTemplate -Code 'template_reserved_character' -Problem 'The template contains U+E000, which the renderer reserves as its internal marker for a literal double brace.' -PromptName $PromptName
    }
    foreach ($K in $Replacements.Keys) {
        if (([string]$Replacements[$K]).Contains($Esc)) {
            Stop-RSPromptTemplate -Code 'template_reserved_character' -Problem "The caller value for '$K' contains U+E000, which the renderer reserves as its internal marker for a literal double brace." -PromptName $PromptName
        }
    }

    $ContextText = @($Context['name'], $Context['domainPhrase']) + @($Camps | ForEach-Object { $_['key']; $_['label']; $_['prefix']; $_['description'] })
    $Where = if (Test-RSPromptReservedValue -Value $ContextText) { 'The topic context' } elseif (Test-RSPromptReservedValue -Value $Wording) { 'A wording value' } else { $null }
    if ($Where) {
        Stop-RSPromptTemplate -Code 'template_reserved_character' -Problem "$Where contains U+E000, which the renderer reserves as its internal marker for a literal double brace." -PromptName $PromptName
    }

    # (a) escapes
    $Out = $Text.Replace('\{{', $Esc)
    # (b) caller replacements, literal
    foreach ($K in $Replacements.Keys) { $Out = $Out.Replace("{{$K}}", ([string]$Replacements[$K]).Replace('{{', $Esc)) }

    # (b2) SLOT_ELSE blocks and CAMP_AT
    $Out = Expand-RSPromptEarlyTokens -Text $Out -Camps $Camps -Wording $Wording -Registry $Registry -PromptName $PromptName -Esc $Esc

    $CampField = { param($Body, $Camp, $Index)
        Invoke-RSRegexReplace -Text $Body -Pattern '\{\{CAMP:([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.-]+))?\}\}' -Evaluator {
            param($M) Get-RSPromptCampField -Camp $Camp -Index $Index -Field $M.Groups[1].Value -Rest $M.Groups[2].Value -Wording $Wording -Registry $Registry -PromptName $PromptName -Token $M.Value -Camps $Camps -DomainPhrase ([string]$Context['domainPhrase'])
        }
    }
    $Blocks = {
        param($Body, $RawArgs, $Term)
        $SepName, $Which, $Extra = @($RawArgs.Split(':', [System.StringSplitOptions]::RemoveEmptyEntries))
        $SepName = [string]$SepName   # absent is '', not $null: ContainsKey($null) throws
        if ($Extra -or ($Which -and $Which -cne 'after-first')) { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown argument in {{EACH_CAMP:begin$RawArgs}}." -PromptName $PromptName }
        # 'after-first' drops the first camp; CAMP:index still counts from the manifest
        $First = if ($Which) { 1 } else { 0 }
        $Items = for ($i = $First; $i -lt $Camps.Count; $i++) { (& $CampField $Body $Camps[$i] $i).Replace('{{', $Esc) }
        $Items = @($Items)
        if ($Term -ne $null) {
            # whole-line block: the body carries its own terminator; join on the separator, then restore one terminator
            $Trim = @($Items | ForEach-Object { $_.TrimEnd("`r", "`n") })
            $Sep = if ($SepName -eq 'newline') { $Term } elseif ($script:RSPromptSeps.ContainsKey($SepName) -and $SepName -notlike 'oxford-*') { $script:RSPromptSeps[$SepName].Replace("`n", $Term) } else { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown separator '$SepName' in EACH_CAMP." -PromptName $PromptName }
            return (($Trim -join $Sep) + $Term)
        }
        $JoinSep = if ($SepName) { $SepName } else { 'newline' }
        return (Join-RSPromptItems -Items $Items -Sep $JoinSep -PromptName $PromptName -Token 'EACH_CAMP')
    }
    # (c) EACH_CAMP blocks: whole-line form first, then inline
    $Out = Invoke-RSRegexReplace -Text $Out -Pattern '(?m)^[ \t]*\{\{EACH_CAMP:begin((?::[A-Za-z0-9_.-]+)*)\}\}[ \t]*(\r?\n)(.*?)^[ \t]*\{\{EACH_CAMP:end\}\}[ \t]*(?:\r?\n|\z)' -Options 'Singleline, Multiline' -Evaluator {
        param($M) & $Blocks $M.Groups[3].Value $M.Groups[1].Value $M.Groups[2].Value
    }
    $Out = Invoke-RSRegexReplace -Text $Out -Pattern '\{\{EACH_CAMP:begin((?::[A-Za-z0-9_.-]+)*)\}\}(.*?)\{\{EACH_CAMP:end\}\}' -Options 'Singleline' -Evaluator {
        param($M) & $Blocks $M.Groups[2].Value $M.Groups[1].Value $null
    }

    # (d) other platform tokens, one pass over the text
    $Warned = [System.Collections.Generic.HashSet[string]]::new()
    $Resolve = {
        param($Name, [string[]]$Args2, $Token)
        $Sep = if ($Args2.Count -ge 1 -and $Args2[0]) { $Args2[0] } else { 'comma' }
        $Quoted = ($Args2.Count -ge 2 -and $Args2[1] -eq 'quoted')
        $Wrap = { param($v) if ($Quoted) { "`"$v`"" } else { $v } }
        switch ($Name) {
            'TOPIC_NAME' { return [string]$Context['name'] }
            'TOPIC_DOMAIN' {
                Assert-RSPromptArgument -Arguments $Args2 -Allowed 'hyphenated' -PromptName $PromptName -Token $Token
                if ($Args2.Count -eq 0) { return [string]$Context['domainPhrase'] }
                return ([string]$Context['domainPhrase']).Replace(' ', '-')
            }
            'CAMP_COUNT' {
                Assert-RSPromptArgument -Arguments $Args2 -Allowed @($script:RSPromptCountForms.Keys) -PromptName $PromptName -Token $Token
                if ($Args2.Count -eq 0) { return [string]$Camps.Count }
                return [string](& $script:RSPromptCountForms[$Args2[0]] $Camps.Count)
            }
            'CAMP_KEYS' { return (Join-RSPromptItems -Items @($Camps | ForEach-Object { & $Wrap ([string]$_['key']) }) -Sep $Sep -PromptName $PromptName -Token $Token) }
            'CAMP_LABELS' { return (Join-RSPromptItems -Items @($Camps | ForEach-Object { & $Wrap ([string]$_['label']) }) -Sep $Sep -PromptName $PromptName -Token $Token) }
            'CAMP_PREFIXES' { return (Join-RSPromptItems -Items @($Camps | ForEach-Object { & $Wrap ("$($_['prefix'])-") }) -Sep $Sep -PromptName $PromptName -Token $Token) }
            'CAMP_LIST' {
                $Style = $Args2[0]
                if (-not $Style -or -not $script:RSPromptListStyles.ContainsKey($Style)) { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown camp list style in $Token." -PromptName $PromptName }
                return ((@($Camps | ForEach-Object { & $script:RSPromptListStyles[$Style] $_ })) -join "`n")
            }
            'SLOT' {
                $Id = $Args2[0]; $Key = if ($Args2.Count -ge 2) { $Args2[1] } else { $null }
                if (-not $Id -or -not $Registry.Contains($Id)) { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "Unknown slot in $Token." -PromptName $PromptName }
                $Def = $Registry[$Id]
                Assert-RSPromptSlot -Definition $Def -PromptName $PromptName -Token $Token
                if ($Def['kind'] -eq 'records') { Stop-RSPromptTemplate -Code 'template_unknown_token' -Problem "$Token reads a records slot, which a template cannot render." -PromptName $PromptName }
                $Have = Get-RSPromptSuppliedValue -Wording $Wording -Id $Id -Kind $Def['kind'] -Key $Key
                if ($null -ne $Have) { return $Have }
                if ($Def.ContainsKey('required') -and $Def['required']) { Stop-RSPromptTemplate -Code 'template_required_slot_missing' -Problem "The topic's wording has no value for required slot '$Id'." -PromptName $PromptName }
                if ($Def['ifAbsent'] -eq 'derived') { return (Get-RSPromptDerivedValue -Camps $Camps -Definition $Def -Id $Id -Key $Key -PromptName $PromptName -DomainPhrase ([string]$Context['domainPhrase']) -Wording $Wording) }
                return $null   # omit
            }
        }
        return [string]::Empty
    }
    $Reserved = 'TOPIC_NAME', 'TOPIC_DOMAIN', 'CAMP_COUNT', 'CAMP_KEYS', 'CAMP_PREFIXES', 'CAMP_LABELS', 'CAMP_LIST', 'SLOT'
    $TokenRx = '\{\{([A-Za-z][A-Za-z0-9_-]*)((?::[A-Za-z0-9_.-]+)*)\}\}'
    # whole-line absent slots first: a line that is only an absent slot token disappears with its terminator
    $Out = Invoke-RSRegexReplace -Text $Out -Pattern "(?m)^[ \t]*$TokenRx[ \t]*(?:\r?\n|\z)" -Evaluator {
            param($M)
            $Name = $M.Groups[1].Value
            if ($Name -ne 'SLOT') { return $M.Value }
            $A = @($M.Groups[2].Value.Split(':') | Where-Object { $_ })
            $V = & $Resolve $Name $A $M.Groups[0].Value.Trim()
            if ($null -eq $V) { return '' }
            return (([string]$V).Replace('{{', $Esc) + $(if ($M.Value -match '(\r?\n)$') { $Matches[1] } else { '' }))
        }
    $Out = Invoke-RSRegexReplace -Text $Out -Pattern $TokenRx -Evaluator {
            param($M)
            $Name = $M.Groups[1].Value
            if ($Reserved -cnotcontains $Name) { return $M.Value }
            $A = @($M.Groups[2].Value.Split(':') | Where-Object { $_ })
            $V = & $Resolve $Name $A $M.Value
            if ($null -eq $V) {
                if ($Warned.Add($M.Value)) { Write-Warning "Expand-RSPromptTemplate$(if ($PromptName) { " ($PromptName)" }): $($M.Value) has no value for this topic; rendered empty." }
                return ''
            }
            return ([string]$V).Replace('{{', $Esc)
        }
    return $Out.Replace($Esc, '{{')
}
