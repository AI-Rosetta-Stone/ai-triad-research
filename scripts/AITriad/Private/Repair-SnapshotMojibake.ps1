# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Repair-SnapshotMojibake {
    <#
    .SYNOPSIS
        Lossless read-side repair of console-code-page mojibake in a snapshot body (t/4394).
    .DESCRIPTION
        ConvertFrom-MarkItDown used to capture markitdown's stdout, which PowerShell decoded through
        the Windows console code page (cp437). The result depends on what Python wrote:
          - variant 'cp1252-as-cp437': Python wrote cp1252, so U+2019 became U+00C6 ("governmentXs"),
            curly quotes became U+00F4/U+00F6, dashes U+00FB/U+00F9, e-acute U+0398.
          - variant 'utf8-as-cp437': Python wrote UTF-8, so U+2019 became U+0393 U+00C7 U+00D6.
        Both invert exactly: encode the body back to cp437 bytes (one byte per char), then decode the
        bytes with the encoding Python used. Confirmed on 418/418 signature docs (t/4394#2, #3) and on
        a live markitdown run (t/4394).

        The file on disk is never rewritten: content_sha256 is computed over the snapshot as written
        (source-identity spec 1.1), so the repair happens on read, like Remove-MarkdownDataUri (t/4386).

        This is the LOSSLESS whole-body inverse, for display and model input. It is NOT a comparison
        key: ConvertTo-EvidenceKey (#3661) is a separate, deliberately lossy char map for matching.

        Gate (t/4394#3 as amended by #4, refined by a corpus measurement recorded on t/4394):
          1. Split off the wrapper at the first "---" rule line; it is our own clean UTF-8, never touched.
          2. Leave the body unless it has non-ASCII and every character is cp437-encodable.
          3. 'utf8-as-cp437', strict: the cp437 bytes decode as strict UTF-8 and change the text.
          3b. 'utf8-as-cp437', lenient: only with a clear signature (>= 3 U+0393 U+00C7 pairs). Decode each
              valid UTF-8 sequence and keep the original char for each invalid byte. 30 corpus docs had a
              few sequences broken after conversion (most often a lone 0xA0, the tail of a no-break space),
              which made the strict decode reject the whole body -- and the agreed gate then applied the
              cp1252 arm, producing double mojibake.
          4. 'cp1252-as-cp437': the bytes decode as strict cp1252, the result gains
             U+2019/U+201C/U+201D/U+2013/U+2014, the body holds a variant-A char
             (U+00C6 U+00E6 U+00F4 U+00F6 U+00FB U+00F9 U+0398), AND the result shows typographic
             evidence: an in-word apostrophe; both curly double quotes; an em dash between letters; a
             spaced dash; or an en dash between digits. Clean French/German pass the two #4 guards
             (o-circumflex -> U+201C, o-umlaut -> U+201D, u-circumflex mid-word -> en dash, "ou" with a
             grave accent -> em dash before a space) but produce none of this evidence.
          5. Otherwise leave it.
    .PARAMETER Text
        The whole snapshot text (wrapper + body).
    .OUTPUTS
        [pscustomobject] { Text; Variant = 'none' | 'utf8-as-cp437' | 'cp1252-as-cp437' }
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([AllowNull()][AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest

    $unchanged = [pscustomobject]@{ Text = $Text; Variant = 'none' }
    if ([string]::IsNullOrEmpty($Text)) { return $unchanged }

    # Characters are built from code points: a literal U+2019/U+201C/U+201D in PowerShell source is a
    # quote delimiter, and an escape can be decoded back into a literal on its way to disk.
    $c = { param([int[]]$cp) -join ($cp | ForEach-Object { [char]$_ }) }

    # 1. Wrapper: the HTML comment + metadata block, up to and including the first '---' rule line.
    $rule = [regex]::Match($Text, '\r?\n---\r?\n')
    if ($rule.Success) {
        $head = $Text.Substring(0, $rule.Index + $rule.Length)
        $body = $Text.Substring($rule.Index + $rule.Length)
    }
    else {
        $head = ''
        $body = $Text
    }

    # 2. Only a body with non-ASCII that is wholly cp437-encodable can be this mojibake.
    if ($body -notmatch '[^\x00-\x7F]') { return $unchanged }
    $strictE = [Text.EncoderFallback]::ExceptionFallback
    $strictD = [Text.DecoderFallback]::ExceptionFallback
    $cp437   = [Text.Encoding]::GetEncoding(437, $strictE, $strictD)
    try { $bytes = $cp437.GetBytes($body) }
    catch [Text.EncoderFallbackException] {
        # t/864: a body that also holds a character cp437 cannot encode is not wholly clean. The t/652 repair wrote
        # real symbols (a check mark, a bullet, Greek letters) over lost marks, and a PDF can hold CJK or maths
        # symbols of its own, so the damaged text around them was never repaired. Judge and invert the encodable
        # stretches, and leave every other character where it is.
        $mixed = Repair-SnapshotMojibakeMixed -Body $body -Cp437 $cp437
        if ($null -eq $mixed) { return $unchanged }
        return [pscustomobject]@{ Text = $head + $mixed.Text; Variant = $mixed.Variant }
    }

    # 3. UTF-8 written, cp437 read. Checked first: its bytes often also decode as cp1252, wrongly.
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    try {
        $asUtf8 = $utf8.GetString($bytes)
        if ($asUtf8 -cne $body) { return [pscustomobject]@{ Text = $head + $asUtf8; Variant = 'utf8-as-cp437' } }
    }
    catch [Text.DecoderFallbackException] { }

    # 3b. Lenient UTF-8, only with a clear variant-B signature (see .DESCRIPTION).
    $bLead = & $c 0x0393, 0x00C7
    if ([regex]::Matches($body, [regex]::Escape($bLead)).Count -ge 3) {
        $sb = [Text.StringBuilder]::new($body.Length)
        $i = 0
        while ($i -lt $bytes.Length) {
            $b0 = $bytes[$i]
            if ($b0 -lt 0x80) { [void]$sb.Append([char]$b0); $i++; continue }
            $len = if ($b0 -ge 0xC2 -and $b0 -le 0xDF) { 2 } elseif ($b0 -ge 0xE0 -and $b0 -le 0xEF) { 3 } elseif ($b0 -ge 0xF0 -and $b0 -le 0xF4) { 4 } else { 0 }
            $seq = $null
            if ($len -gt 0 -and ($i + $len) -le $bytes.Length) {
                try { $seq = $utf8.GetString($bytes, $i, $len) } catch [Text.DecoderFallbackException] { $seq = $null }
            }
            if ($null -ne $seq) { [void]$sb.Append($seq); $i += $len }
            else { [void]$sb.Append($body[$i]); $i++ }   # cp437 is one byte per char: byte i is body char i
        }
        $lenient = $sb.ToString()
        if ($lenient -cne $body) { return [pscustomobject]@{ Text = $head + $lenient; Variant = 'utf8-as-cp437' } }
    }

    # 4. cp1252 written, cp437 read.
    $cp1252 = [Text.Encoding]::GetEncoding(1252, $strictE, $strictD)
    try { $asCp1252 = $cp1252.GetString($bytes) }
    catch [Text.DecoderFallbackException] { return $unchanged }
    # .NET's 1252 decoder does not throw for the five bytes cp1252 leaves undefined (0x81, 0x8D, 0x8F, 0x90, 0x9D): it
    # writes a C1 control character. cp437 draws those bytes as u-umlaut, i-grave, A-ring, E-acute and yen, so a body
    # that holds one of them is not wholly cp1252 text read as cp437, and the inverse would put a control character
    # in it. Treated as the strict decode's failure (Shared Lib, t/874).
    # A character test, not a pass over the bytes: step 4 is reached by every clean body with an accented name, and the
    # pipeline cost about a second on a 456k-character body (Quality, #5690). The five bytes are cp437's u-umlaut,
    # i-grave, A-ring, E-acute and yen.
    if ($body -cmatch ('[' + (& $c 0x00FC, 0x00EC, 0x00C5, 0x00C9, 0x00A5) + ']')) { return $unchanged }

    $rsq = & $c 0x2019; $ldq = & $c 0x201C; $rdq = & $c 0x201D; $en = & $c 0x2013; $em = & $c 0x2014
    $smart        = '[' + $rsq + $ldq + $rdq + $en + $em + ']'
    $gain         = [regex]::Matches($asCp1252, $smart).Count -gt [regex]::Matches($body, $smart).Count
    $variantAChar = $body -cmatch ('[' + (& $c 0x00C6, 0x00E6, 0x00F4, 0x00F6, 0x00FB, 0x00F9, 0x0398) + ']')
    $typographic  = ($asCp1252 -cmatch ('[A-Za-z]' + $rsq + '[A-Za-z]')) -or
                    ($asCp1252.Contains($ldq) -and $asCp1252.Contains($rdq)) -or
                    ($asCp1252 -cmatch ('[A-Za-z]' + $em + '[A-Za-z]')) -or
                    ($asCp1252 -cmatch (' [' + $en + $em + '] ')) -or
                    ($asCp1252 -cmatch ('\d' + $en + '\d'))
    if ($gain -and $variantAChar -and $typographic) {
        return [pscustomobject]@{ Text = $head + $asCp1252; Variant = 'cp1252-as-cp437' }
    }

    $unchanged
}

function ConvertFrom-SnapshotCp437Run {
    # Inverts one stretch of cp437-encodable text with a variant that is already decided (t/864). Pure.
    param([string]$Run, [string]$Variant, [Text.Encoding]$Cp437)
    $bytes = $Cp437.GetBytes($Run)
    if ($Variant -eq 'cp1252-as-cp437') {
        # cp437 bytes E0 to FB also draw Greek letters and maths signs, and a document can hold those for real (a
        # symbol the t/652 repair wrote over a lost mark, or the PDF's own maths). CL's ruling on t/864 (p/70#210,
        # stipulated: a corpus census, no labels): a Greek letter or maths sign that has an ASCII letter on BOTH sides
        # is the damaged form of an accented letter (Tramer, Hofstatter, Ramon Lopez, Castaneda, Francois, naive:
        # about 590 of them in the 36 firing documents) and is inverted; with anything else beside it, it stays.
        # The identical-to, almost-equal and infinity signs stay whatever stands beside them (`Let` + identical-to).
        # Word-final damage (Giuffre, Heikkila) stays damaged: a later rule needs its own before/after.
        # The black square (byte FE) is in the same list: damaged it is a thorn, which an English corpus does not have,
        # and as a real bullet it is common.
        $always = [Text.Encoding]::GetEncoding(437).GetString([byte[]](0xEC, 0xF0, 0xF7))
        $beside = [Text.Encoding]::GetEncoding(437).GetString([byte[]](0xE0, 0xE3, 0xE4, 0xE5, 0xE6, 0xE7, 0xE8, 0xEA, 0xEB, 0xEE, 0xEF, 0xF1, 0xF2, 0xF3, 0xF4, 0xF5, 0xF8, 0xFB, 0xFE))
        $ascii = '[A-Za-z]'
        $cp1252 = [Text.Encoding]::GetEncoding(1252, [Text.EncoderFallback]::ExceptionFallback, [Text.DecoderFallback]::ExceptionFallback)
        $sb = [Text.StringBuilder]::new($Run.Length)
        for ($i = 0; $i -lt $bytes.Length; $i++) {
            $ch = $Run[$i]
            if ($bytes[$i] -lt 0x80 -or $always.IndexOf($ch) -ge 0) { [void]$sb.Append($ch); continue }
            if ($ch -eq [char]0x00DC) {
                # Byte 9A, a capital U-umlaut in cp437, is the damaged form of s-caron (Matousek, Josko, Nebojsa). CL (p/70#213,
                # stipulated: 13 of 13 contexts with a lowercase ASCII letter on both sides were s-caron): inverted only
                # with a LOWERCASE ASCII letter on both sides. TUV and TUSIAD (capitals) and Ustun (word-initial) are real.
                $lower = $i -gt 0 -and $i -lt $Run.Length - 1 -and ([string]$Run[$i - 1]) -cmatch '[a-z]' -and ([string]$Run[$i + 1]) -cmatch '[a-z]'
                if (-not $lower) { [void]$sb.Append($ch); continue }
            }
            if ($beside.IndexOf($ch) -ge 0) {
                $both = $i -gt 0 -and $i -lt $Run.Length - 1 -and ([string]$Run[$i - 1]) -match $ascii -and ([string]$Run[$i + 1]) -match $ascii
                if (-not $both) { [void]$sb.Append($ch); continue }
            }
            if ($bytes[$i] -in 0x81, 0x8D, 0x8F, 0x90, 0x9D) { [void]$sb.Append($ch); continue }   # undefined in cp1252: keep the character (defensive: the probe has already refused a body that holds one)
            try { [void]$sb.Append($cp1252.GetString($bytes, $i, 1)) } catch [Text.DecoderFallbackException] { [void]$sb.Append($ch) }
        }
        return $sb.ToString()
    }
    # utf8-as-cp437, lenient like step 3b: a byte that starts no valid sequence keeps its own character.
    $utf8 = [Text.UTF8Encoding]::new($false, $true)
    $sb = [Text.StringBuilder]::new($Run.Length)
    $i = 0
    while ($i -lt $bytes.Length) {
        $b0 = $bytes[$i]
        if ($b0 -lt 0x80) { [void]$sb.Append([char]$b0); $i++; continue }
        $len = if ($b0 -ge 0xC2 -and $b0 -le 0xDF) { 2 } elseif ($b0 -ge 0xE0 -and $b0 -le 0xEF) { 3 } elseif ($b0 -ge 0xF0 -and $b0 -le 0xF4) { 4 } else { 0 }
        $seq = $null
        if ($len -gt 0 -and ($i + $len) -le $bytes.Length) {
            try { $seq = $utf8.GetString($bytes, $i, $len) } catch [Text.DecoderFallbackException] { $seq = $null }
        }
        if ($null -ne $seq) { [void]$sb.Append($seq); $i += $len }
        else { [void]$sb.Append($Run[$i]); $i++ }
    }
    $sb.ToString()
}

function Repair-SnapshotMojibakeMixed {
    <#
    .SYNOPSIS
        t/864: the repair for a body that holds characters cp437 cannot encode as well as the damage.
    .DESCRIPTION
        The body is split into stretches the console code page could have produced and the characters it
        could not. The variant is decided on the stretches joined together, by the same gate as a clean body
        (Repair-SnapshotMojibake), and only on a clear signature (the threshold of three is stipulated, CL p/70#210:
        a corpus census, no labels; any threshold from 1 to 4 gives the same 36 documents on the corpus): three or more in-word apostrophes written as
        the damaged form (a letter, U+00C6, a letter) or three or more U+0393 U+00C7 pairs. A clean document
        that merely holds a foreign character and a few accented letters has neither. When the variant fires,
        each encodable stretch is inverted by itself and the other characters are copied unchanged, so a real
        symbol is never altered. Returns $null when nothing is to be repaired.
    #>
    [CmdletBinding()]
    param([string]$Body, [Text.Encoding]$Cp437)
    $encodable = [System.Collections.Generic.HashSet[char]]::new()
    foreach ($ch in $Cp437.GetChars([byte[]](0..255))) {
        try { if ($Cp437.GetBytes([string]$ch).Length -eq 1) { [void]$encodable.Add($ch) } } catch [Text.EncoderFallbackException] { }
    }
    $runs = [System.Collections.Generic.List[object]]::new()
    $sb = [Text.StringBuilder]::new()
    $inEnc = $true
    foreach ($ch in $Body.ToCharArray()) {
        $isEnc = $encodable.Contains($ch)
        if ($isEnc -ne $inEnc) {
            if ($sb.Length -gt 0) { $runs.Add([pscustomobject]@{ Enc = $inEnc; Text = $sb.ToString() }) }
            [void]$sb.Clear(); $inEnc = $isEnc
        }
        [void]$sb.Append($ch)
    }
    if ($sb.Length -gt 0) { $runs.Add([pscustomobject]@{ Enc = $inEnc; Text = $sb.ToString() }) }

    $projection = -join @($runs | Where-Object { $_.Enc } | ForEach-Object { $_.Text })
    $ae = [string][char]0x00C6
    $lead = [string][char]0x0393 + [char]0x00C7
    $apostrophes = [regex]::Matches($projection, '[A-Za-z]' + $ae + '[A-Za-z]').Count
    $leads = [regex]::Matches($projection, [regex]::Escape($lead)).Count
    # CL p/70#210 (c): a damaged em dash is a third signature. A space, U+00F9 and a space is the em dash of
    # cp1252 read as cp437; Italian and French attach a real u-grave to a word, so it is essentially never a real
    # character between two spaces (2,537 of them in 168 snapshots).
    $emDashes = [regex]::Matches($projection, ' ' + [char]0x00F9 + ' ').Count
    if ($apostrophes -lt 3 -and $leads -lt 3 -and $emDashes -lt 3) { return $null }

    # A first rule line of our own keeps a '---' inside the text from being read as the wrapper's end.
    $probe = Repair-SnapshotMojibake -Text ("x`n---`n" + $projection)
    if ($probe.Variant -eq 'none') { return $null }
    $out = [Text.StringBuilder]::new($Body.Length)
    foreach ($r in $runs) {
        if ($r.Enc) { [void]$out.Append((ConvertFrom-SnapshotCp437Run -Run $r.Text -Variant $probe.Variant -Cp437 $Cp437)) }
        else { [void]$out.Append($r.Text) }
    }
    [pscustomobject]@{ Text = $out.ToString(); Variant = $probe.Variant }
}

