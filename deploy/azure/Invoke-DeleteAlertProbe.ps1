# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
Runs deploy/azure/Probe-UserFileDeleteAlert.js once inside the staging container (t/3009 proof A).
.DESCRIPTION
The script is passed gzipped and base64-encoded as ONE `node -e` argument with no spaces (az exec splits the command on spaces), so nothing is copied into the
container. The app and resource group are fixed: there is no parameter that points this at production. -ShowCommand prints the command and runs nothing.
#>
[CmdletBinding()]
param([switch]$ShowCommand)

$ErrorActionPreference = 'Stop'
$source = (Get-Content -Raw (Join-Path $PSScriptRoot 'Probe-UserFileDeleteAlert.js')) -replace "`r", ''
$bytes = [Text.Encoding]::UTF8.GetBytes($source)
$memory = [IO.MemoryStream]::new()
$gzip = [IO.Compression.GZipStream]::new($memory, [IO.Compression.CompressionLevel]::SmallestSize)
$gzip.Write($bytes, 0, $bytes.Length); $gzip.Dispose()
$encoded = [Convert]::ToBase64String($memory.ToArray())
$command = "node -e eval(require('zlib').gunzipSync(Buffer.from('$encoded','base64')).toString())"
# az exec rejects a long command with a handshake 404: 2000 characters worked and 2745 did not (measured 2026-12-23).
if ($command.Length -gt 2000) { throw "The probe command is $($command.Length) characters, over the 2000 that exec is known to accept. Shorten Probe-UserFileDeleteAlert.js." }
if ($ShowCommand) { return $command }
az containerapp exec -g ai-triad -n taxonomy-editor-staging --command $command
