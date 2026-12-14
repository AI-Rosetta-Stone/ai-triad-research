# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

$script:RSTopicPackFormat = 1

function Stop-RSTopicSchemaCheck {
    # The one refusal for a schema this installation cannot use. $Code goes to Exception.Data['TopicCode'].
    [CmdletBinding()]
    param([string]$Code, [string]$Problem, [string]$SchemaPath)
    $Rec = New-RSActionableError -Goal 'Validate the topic manifest' -Problem $Problem -Location 'Test-RSTopicManifest' `
        -NextSteps @("Check the topic schema file: $SchemaPath", 'Reinstall or repair this RosettaStone installation: the schema ships in its schemas folder, or in taxonomy/schemas beside the module')
    $Rec.Exception.Data['TopicCode'] = $Code
    throw $Rec
}

function Get-RSTopicManifestIssue {
    # Every issue of a manifest, or an empty list. Throws (ActionableError) for an unusable schema; never lets one pass.
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([AllowNull()]$Manifest, [string]$SchemaPath)
    Set-StrictMode -Version Latest

    if ($Manifest -isnot [System.Collections.IDictionary]) {
        return @(ConvertTo-RSTopicIssue 'manifest_not_object' '' 'the manifest must be a JSON object')
    }
    # An ordered dictionary or another IDictionary is normalised through JSON (the validator walks hashtables); a hashtable is used as it is.
    $Table = if ($Manifest -is [hashtable]) { $Manifest } else { ConvertFrom-Json -InputObject (ConvertTo-Json -InputObject $Manifest -Depth 50 -Compress) -AsHashtable -NoEnumerate -Depth 50 }
    if (-not $Table.ContainsKey('packFormat')) {
        return @(ConvertTo-RSTopicIssue 'pack_format_missing' '' 'packFormat is missing')
    }
    $Fmt = $Table['packFormat']
    $IsInt = ($Fmt -is [int] -or $Fmt -is [long] -or $Fmt -is [int16] -or $Fmt -is [byte]) -or
        (($Fmt -is [double] -or $Fmt -is [decimal]) -and $Fmt -eq [math]::Floor($Fmt))
    if (-not $IsInt -or $Fmt -lt 1) {
        return @(ConvertTo-RSTopicIssue 'pack_format_invalid' '' 'packFormat must be a positive integer')
    }
    if ($Fmt -gt $script:RSTopicPackFormat) {
        return @(ConvertTo-RSTopicIssue 'pack_format_newer' '' "packFormat $Fmt is newer than this build reads ($script:RSTopicPackFormat)")
    }
    # Older majors would be migrated here (before the schema run); none exist yet (the format is 1, the lowest valid value).

    if (-not $SchemaPath) { $SchemaPath = Get-RSTopicSchemaPath }
    if (-not (Test-Path -LiteralPath $SchemaPath -PathType Leaf)) {
        Stop-RSTopicSchemaCheck -Code 'install_file_missing' -SchemaPath $SchemaPath `
            -Problem "The topic schema file is missing from this installation: $SchemaPath. This is not a problem with topic.json."
    }
    $Json = ConvertTo-Json -InputObject $Table -Depth 50 -Compress
    $SchemaError = $null
    $Ok = Test-Json -Json $Json -SchemaFile $SchemaPath -ErrorAction SilentlyContinue -ErrorVariable SchemaError
    $Errors = @($SchemaError)
    # A manifest that does not match raises InvalidJsonAgainstSchema*; any other error id means the SCHEMA could not be used, and Test-Json
    # can still return $true then, so a pass counts only when it raised nothing.
    $Unusable = @($Errors | Where-Object { $_.FullyQualifiedErrorId -notlike 'InvalidJsonAgainstSchema*' })
    if ($Unusable.Count -gt 0) {
        Stop-RSTopicSchemaCheck -Code 'schema_unloadable' -SchemaPath $SchemaPath `
            -Problem "The topic schema file could not be used ($($Unusable[0].FullyQualifiedErrorId): $($Unusable[0].Exception.Message)). This is not a problem with topic.json."
    }
    if (-not $Ok -or $Errors.Count -gt 0) {
        if ($Errors.Count -eq 0) { return @(ConvertTo-RSTopicIssue 'schema_invalid' '' 'the manifest does not match the topic schema') }
        # EVERY schema record is its own issue (TL t/2130, PA p/474#73), capped at 10 with a count of the rest; the first keeps the code the vectors pin.
        # Some records can come from alternatives of the schema (anyOf/oneOf), not from separate defects.
        $Cap = 10
        $Out = @($Errors | Select-Object -First $Cap | ForEach-Object { ConvertTo-RSTopicIssue 'schema_invalid' '' $_.Exception.Message })
        if ($Errors.Count -gt $Cap) { $Out += ConvertTo-RSTopicIssue 'schema_invalid' '' "$($Errors.Count - $Cap) more schema problem(s) are not listed (the first $Cap are shown)" }
        return $Out
    }
    return @(Test-RSTopicManifestCrossField -Manifest $Table)
}
