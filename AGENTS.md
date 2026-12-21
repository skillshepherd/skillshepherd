# AGENTS.md

## Gate

Use Node from `.node-version`, pnpm from `package.json`, Git, direnv and pre-commit. Install pre-commit with `python3 -m pip install pre-commit`, install the Git hook with `pre-commit install`, and install package dependencies with `pnpm install --frozen-lockfile`.

Run `pnpm check`; CI runs the same as `check`. Run the CLI from source with `node src/cli.ts --help`.

## Domain words

- skill: a folder containing `SKILL.md`.
- source: a named local folder that holds skills. Avoid: store, registry.
- profile: a named list of skills. Avoid: set, bundle.
- base profile: a profile active globally, in every project. Avoid: global profile.
- requirement: a skill that another skill needs, as listed in `requires.yaml`. Avoid: dependency (a possible dependency is only a mention).
- closure: a set of skills plus all their requirements, direct and indirect.
- managed link: a symlink to a skill that this tool created.
- skills folders: `.claude/skills` and `.agents/skills`, global or of a project.
- drift: a difference between the links the active profiles call for and those on disk.
