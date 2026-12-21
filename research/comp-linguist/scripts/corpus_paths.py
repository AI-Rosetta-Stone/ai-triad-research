"""Where the training-corpus files live (D-224, t/2695).

The corpora hold third-party source text, so they move from the public data
repo to ai-triad-sources (t/2696). Until that move lands the files are still in
the data repo; readers prefer the sources copy and WARN when they fall back.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent.parent
DATA_ARTIFACTS_DIR = REPO_ROOT.parent / "ai-triad-data" / "research-artifacts" / "comp-linguist"
SOURCES_ENV = "AI_TRIAD_SOURCES_ROOT"
SOURCES_SUBDIR = Path("research-artifacts") / "comp-linguist"


def sources_root() -> Path:
    env = os.environ.get(SOURCES_ENV)
    return Path(env) if env else REPO_ROOT.parent / "ai-triad-sources"


def sources_artifacts_dir() -> Path:
    return sources_root() / SOURCES_SUBDIR


def _warn(msg: str) -> None:
    print(f"WARN: {msg}", file=sys.stderr)


def resolve_corpus_path(name: str) -> Path:
    """Existing corpus file: the sources copy, else the data-repo copy (WARN)."""
    in_sources = sources_artifacts_dir() / name
    if in_sources.is_file():
        return in_sources
    in_data = DATA_ARTIFACTS_DIR / name
    _warn(f"{name} not found under the sources root ({in_sources}); "
          f"falling back to the data repo ({in_data}). Set {SOURCES_ENV} if the sources checkout is elsewhere.")
    return in_data


def resolve_corpus_output(name: str) -> Path:
    """Where a build writes a corpus file: the sources repo when it exists, else the data repo (WARN)."""
    if sources_root().is_dir():
        return sources_artifacts_dir() / name
    _warn(f"sources root {sources_root()} is missing; writing {name} to the data repo, "
          f"which is public and must not hold source text (D-224).")
    return DATA_ARTIFACTS_DIR / name
