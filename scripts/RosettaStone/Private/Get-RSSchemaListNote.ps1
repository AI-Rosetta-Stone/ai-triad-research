# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSSchemaListNote {
    # Test-Json reports every schema record from PowerShell 7.6 on; 7.4 and 7.5 may stop at the first, so a one-problem list there is not "only one problem" (TL t/2212, p/37#1333).
    [CmdletBinding()]
    [OutputType([string])]
    param([version]$Version = $PSVersionTable.PSVersion)
    if ($Version -lt [version]'7.6') { return ' (PowerShell 7.4 and 7.5 may report only the first schema problem; 7.6 and later list them all)' }
    ''
}

