# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Copy-RSValue {
    <#
    .SYNOPSIS
        A deep copy of a manifest value (hashtables, lists, scalars) with no JSON round trip, so a date-like value keeps its type (PA t/1948#14).
    #>
    [CmdletBinding()]
    param([AllowNull()]$Value)
    if ($null -eq $Value) { return $null }
    if ($Value -is [System.Collections.IDictionary]) {
        $copy = if ($Value -is [System.Collections.Specialized.OrderedDictionary]) { [ordered]@{} } else { @{} }
        foreach ($k in $Value.Keys) { $copy[$k] = Copy-RSValue $Value[$k] }
        return $copy
    }
    if ($Value -is [System.Collections.IList] -and $Value -isnot [string]) {
        $items = [System.Collections.Generic.List[object]]::new()
        foreach ($i in $Value) { $items.Add((Copy-RSValue $i)) }
        return , $items.ToArray()
    }
    $Value
}
