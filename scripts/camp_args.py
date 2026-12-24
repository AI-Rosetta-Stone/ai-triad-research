#!/usr/bin/env python3

# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

"""t/2766: the camp options of the platform's Python scripts.

The scripts name no camp of their own. The caller reads them from the topic manifest (topic.json) and passes them; a
script that needs one and gets none stops (t/2740 rule 3: one topic's camps are never assumed for another's data).
"""

SITUATIONS_KEY = "situations"  # the platform's reserved word, not a camp

_OPTIONS = {
    "camp_file": ("--camp-file", "KEY=FILE", "--camp-file north=north.json"),
    "camp_prefix": ("--camp-prefix", "KEY=PREFIX", "--camp-prefix north=nth"),
    "camp_label": ("--camp-label", "KEY=LABEL", "--camp-label north=North"),
    "situations_file": ("--situations-file", "FILE", "--situations-file situations.json"),
    "situations_prefix": ("--situations-prefix", "PREFIX", "--situations-prefix sit"),
}


def add_camp_options(parser, *names):
    """Add the named options ('camp_file', 'camp_prefix', 'camp_label', 'situations_file', 'situations_prefix') to a parser."""
    for name in names:
        flag, metavar, example = _OPTIONS[name]
        repeat = {"action": "append"} if name.startswith("camp_") else {}
        parser.add_argument(flag, metavar=metavar, help=f"From topic.json, e.g. {example}", **repeat)


def _pairs(parser, flag, values):
    pairs = {}
    for item in values:
        key, _, value = item.partition("=")
        if not key or not value:
            parser.error(f"{flag} takes KEY=VALUE, got '{item}'")
        if key in pairs or key == SITUATIONS_KEY:
            parser.error(f"{flag}: '{key}' is repeated or reserved")
        pairs[key] = value
    return pairs


def read_camp_options(parser, args, *names):
    """The named options' values, in order (KEY=VALUE lists as dicts, manifest order kept). Stops naming every missing one."""
    missing = [_OPTIONS[n] for n in names if not getattr(args, n)]
    if missing:
        parser.error(
            f"missing {', '.join(flag for flag, _, _ in missing)}: pass the camps of your topic.json, e.g. "
            f"{' '.join(example for _, _, example in missing)} (repeat the --camp-* options once per camp)"
        )
    return [_pairs(parser, _OPTIONS[n][0], getattr(args, n)) if n.startswith("camp_") else getattr(args, n) for n in names]


def require_same_camps(parser, **maps):
    """The --camp-* maps must name the same camps."""
    keys = [set(m) for m in maps.values()]
    if any(k != keys[0] for k in keys):
        given = "; ".join(f"--{name.replace('_', '-')}: {', '.join(m)}" for name, m in maps.items())
        parser.error(f"the --camp-* options name different camps ({given})")


def require_configured(value, script):
    """A function that needs the camps was called before configure()."""
    if value is None:
        raise RuntimeError(f"{script}: the camps are not configured; run main() with the --camp-* options, or call configure()")
    return value
