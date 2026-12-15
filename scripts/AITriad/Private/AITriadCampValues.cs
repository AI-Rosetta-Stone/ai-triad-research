// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// ValidateSet generators for the camp parameters (t/1973 slice 4, PA t/1973#22, TL p/37#1295).
// Compiled by AITriad.psm1 with Add-Type BEFORE the Public files are parsed: each Public file is parsed on its own,
// and [ValidateSet([Type])] is resolved then, so a PowerShell class defined in the psm1 is not visible there.
// The generator keeps NO static state: it asks the runspace that is binding (RunspaceMode.CurrentRunspace) for the module's
// cached manifest read, so a parallel runspace ending cannot leave it pointing at a dead runspace.
using System;
using System.Collections.Generic;
using System.Linq;
using System.Management.Automation;
using System.Management.Automation.Runspaces;

public class AITriadCampValues : IValidateSetValuesGenerator
{
    protected virtual string[] Extra() { return new string[0]; }
    // The manifest list this generator reads: "CampKeys" (default) or "CampPrefixes" (t/1973 slice 9: the short ids acc/saf/skp).
    protected virtual string Source() { return "CampKeys"; }

    public string[] GetValidValues()
    {
        var camps = new List<string>();
        using (var ps = PowerShell.Create(RunspaceMode.CurrentRunspace))
        {
            // TopicReadQuiet: this read happens while a parameter is being bound, so a fallback WARN is parked for the next ordinary read instead of being lost (and spending the once-per-process WARN).
            ps.AddScript("& (Get-Module AITriad) { $script:TopicReadQuiet = $true; try { (Get-TopicNodePrefixMap)." + Source() + " } finally { $script:TopicReadQuiet = $false } }");
            System.Collections.ObjectModel.Collection<PSObject> output;
            try
            {
                output = ps.Invoke();
            }
            catch (RuntimeException e)
            {
                // The binding session runs with $ErrorActionPreference = 'Stop' (strict callers, Pester): the failed read arrives as an exception, not as HadErrors.
                throw new InvalidOperationException(
                    "AITriad could not read the active topic's camps for a camp parameter: " + e.Message
                    + " Check topic.json (Get-AITriadTopicManifest) and that the AITriad module is loaded.", e);
            }
            if (ps.HadErrors)
            {
                throw new InvalidOperationException(
                    "AITriad could not read the active topic's camps for a camp parameter: "
                    + string.Join("; ", ps.Streams.Error.Select(e => e.ToString()))
                    + " Check topic.json (Get-AITriadTopicManifest) and that the AITriad module is loaded.");
            }
            foreach (var o in output) { if (o != null) { camps.Add(o.ToString()); } }
        }
        if (camps.Count == 0)
        {
            throw new InvalidOperationException(
                "AITriad found no camps in the active topic's manifest, so a camp parameter has nothing to accept. "
                + "Check the 'camps' list in topic.json (Get-AITriadTopicManifest).");
        }
        camps.AddRange(Extra());
        return camps.ToArray();
    }
}

// The camp keys plus the empty string (Get-Situation -Camp '' means no camp filter).
public class AITriadCampOrEmptyValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "" }; }
}

// The camp keys plus the legacy words 'cross-cutting' and 'situations' (the order the literal lists had). 'situations' is the platform's reserved bucket name
// (lib/topic RESERVED_CAMP_KEYS), not a manifest value, and 'cross-cutting' is a legacy name the manifest does not carry, so both stay literals here (t/1973 slice 5).
public class AITriadCampCrossCuttingSituationsValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "cross-cutting", "situations" }; }
}

// The same, plus the empty string (Get-Edge -SourcePov '' means no filter).
public class AITriadCampCrossCuttingSituationsOrEmptyValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "cross-cutting", "situations", "" }; }
}

// The camp keys plus the word 'all' (Get-IngestionPriority -POV, Get-TopicFrequency -POV: 'all' means no camp filter; t/1973 slice 6).
public class AITriadCampOrAllValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "all" }; }
}

// The camp keys plus the platform's reserved bucket name 'situations' (Repair-PovLineage -POV, Read-PovTaxonomyNodes -Pov; t/1973 slice 7).
public class AITriadCampSituationsValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "situations" }; }
}

// The same, plus the empty string (Get-RelevantTaxonomyNodes -POV '' means no filter).
public class AITriadCampSituationsOrEmptyValues : AITriadCampValues
{
    protected override string[] Extra() { return new string[] { "situations", "" }; }
}

// The camp keys plus each camp's id prefix, in manifest order (New-OpEd -Pov: 'accelerationist' and 'acc'; t/1973 slice 8). The prefixes come from the same cached manifest read as the keys.
public class AITriadCampOrPrefixValues : AITriadCampValues
{
    protected override string[] Extra()
    {
        var prefixes = new List<string>();
        using (var ps = PowerShell.Create(RunspaceMode.CurrentRunspace))
        {
            ps.AddScript("& (Get-Module AITriad) { $script:TopicReadQuiet = $true; try { (Get-TopicNodePrefixMap).CampPrefixes } finally { $script:TopicReadQuiet = $false } }");
            System.Collections.ObjectModel.Collection<PSObject> output;
            try { output = ps.Invoke(); }
            catch (RuntimeException e)
            {
                throw new InvalidOperationException("AITriad could not read the active topic's camp prefixes for a camp parameter: " + e.Message + " Check topic.json (Get-AITriadTopicManifest) and that the AITriad module is loaded.", e);
            }
            if (ps.HadErrors)
            {
                throw new InvalidOperationException("AITriad could not read the active topic's camp prefixes for a camp parameter: " + string.Join("; ", ps.Streams.Error.Select(e => e.ToString())));
            }
            foreach (var o in output) { if (o != null) { prefixes.Add(o.ToString()); } }
        }
        return prefixes.ToArray();
    }
}

// The camp id prefixes only, in manifest order (Get-Concept -Camp, Get-NodeTestingRecord -Pov, Update-NodeTestingRecord -Pov: acc, saf, skp; t/1973 slice 9).
public class AITriadCampPrefixValues : AITriadCampValues
{
    protected override string Source() { return "CampPrefixes"; }
}

// The camp id prefixes plus the word 'all' (New-SyntheticCorpus, Update-SyntheticCorpus -Pov).
public class AITriadCampPrefixOrAllValues : AITriadCampPrefixValues
{
    protected override string[] Extra() { return new string[] { "all" }; }
}
