# Opening a topic pack without letting git run its programs

A folder that arrives with its own `.git/` can make git run programs, on `status` and `add` as well as on commit. A pack reader therefore checks the folder **before any git command runs in it**.

- Data: `lib/topic/pack-git-policy.json` (Security ruling t/3156#4).
- Cases both readers run: `lib/topic/__fixtures__/pack-git-policy-cases.json`.
- Readers: the PowerShell pack commands (C1) and the desktop switcher (S2a). The data file enforces nothing until a reader applies it.

## Order

1. **Layout**, the fixed paths, from the file system only: `.git` is a real directory; the listed paths are not links; no forbidden file; `.git/remotes` and `.git/branches` hold nothing; no `filter=`, `diff=` or `merge=` attribute.
2. **Config**, with `git <readConfigArgs>` on `.git/config` and, if it exists, `.git/config.worktree`. `--no-includes --list` reads a file without acting on it. Run it outside the pack with the cleared environment.
3. Walk rule (`layout.walk`): never follow a link. A folder with its own `.git` is still read. The pack root is never skipped; only another listed worktree with nothing tracked under it (checked without case) may be, and only after the config check, so the `Anywhere` rules then run after step 2.
4. Refuse on the first offence. Never "fix" a pack's config.

Only then run git, and **every** call uses `git.args` and the cleared environment from the policy.

## Consequences to tell the user

- **No git LFS** in a pack or its sources repository, because `filter=` is refused. A source document must stay under GitHub's 100 MB file limit.
- The git LFS filter is switched off in `git.args`, so a filter that an attribute in the index or in a pulled commit selects does not run. Other filter names in the user's global config are not switched off.
- A key that runs a command (an editor, a pager, an alias) is refused, not overridden.
- A tool that writes its own keys into a repository (for example `gh` writes `remote.<name>.gh-resolved`) makes the pack refused until the key is removed.

## Limits

- Only the repository's own files are checked. The user's global and system git config still apply, including their credential helpers and URL rewrites.
- On Windows, a test machine without the symlink right cannot build the file-link cases; those are reported skipped there and run on Linux.
- A pack changed after the check is not re-checked by it: check again before each operation that follows outside changes.
- The test beside this file proves the listed program-running cases against the git on the CI runner and the developer's machine, not against every git version.
