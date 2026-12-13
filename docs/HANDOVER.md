# Handover

Updated: 2026-12-13, CI runs the pre-commit hooks

## Where we are

[PRD-001](prd/001_skill-profiles.md), skill profiles globally and per project, is merged (#2), with the [roadmap](ROADMAP.md) and `AGENTS.md`. No plan or code yet. `docs/documentation/` matches agentfiles main (4455a3e). CI runs the gate as the `check` status, which `main` requires.

## Prove it

Run: `SKIP=no-commit-to-branch pre-commit run --all-files`
Expect: every hook `Passed` or `Skipped`.

## Active chunk

None.

## Next action

`write-plan docs/prd/001_skill-profiles.md`.

## Decisions not to reopen

- What roadmap step 1 does: [PRD-001](prd/001_skill-profiles.md), approved by merging #2.
- Usage tracking, ratings and edited-profile warnings are PRD-002, roadmap step 2; migrating agentfiles is step 3: [roadmap](ROADMAP.md).

## Known issues

- The gate is only the pre-commit hooks; the plan's first chunk adds the pnpm gate to it and to CI.
- PRD-001 still says `Status: Draft`, though merged.
