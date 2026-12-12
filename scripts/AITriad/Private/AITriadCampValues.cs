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

    public string[] GetValidValues()
    {
        var camps = new List<string>();
        using (var ps = PowerShell.Create(RunspaceMode.CurrentRunspace))
        {
            ps.AddScript("& (Get-Module AITriad) { (Get-TopicNodePrefixMap).CampKeys }");
            var output = ps.Invoke();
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
