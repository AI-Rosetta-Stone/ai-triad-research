# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-SyntheticCorpusArgument {
    # t/2766: generate_corpus.py names no camp; these are the options one of its subcommands needs, from the topic manifest.
    # --profile-dir goes only to the built-in AI topic: research/comp-linguist holds that topic's POV profiles (PA t/2766#3).
    [CmdletBinding()]
    [OutputType([string[]])]
    param(
        [Parameter(Mandatory)][ValidateSet('get-prompts', 'get-hashes', 'export-embeddings')][string]$Command,
        [Parameter(Mandatory)][System.Collections.IDictionary]$Manifest
    )
    $Out = [System.Collections.Generic.List[string]]::new()
    foreach ($Camp in @($Manifest['camps'])) {
        if ($Command -ne 'export-embeddings') { $Out.Add('--camp-file'); $Out.Add("$($Camp['key'])=$($Camp['taxonomyFile'])") }
        if ($Command -ne 'get-hashes') { $Out.Add('--camp-prefix'); $Out.Add("$($Camp['key'])=$($Camp['prefix'])") }
        if ($Command -eq 'get-prompts') { $Out.Add('--camp-label'); $Out.Add("$($Camp['key'])=$($Camp['label'])") }
    }
    if ($Command -eq 'get-prompts') {
        $TopicId = [string]$Manifest['topic']['id']
        if ($TopicId -ceq [string](Get-AITriadDefaultTopicManifest)['topic']['id']) {
            $Out.Add('--profile-dir'); $Out.Add((Join-Path (Join-Path $script:RepoRoot 'research') 'comp-linguist'))
        }
        else {
            Write-Warning "Get-SyntheticCorpusArgument: topic '$TopicId' is not the built-in AI topic, so the prompts carry no POV exemplars, vocabulary profile or confusable neighbors."
        }
    }
    $Out.ToArray()
}
