# Handover

Updated: 2026-12-16, PRD-001 grilled again

## Where we are

[PRD-001](prd/001_skill-profiles.md), skill profiles globally and per project, is approved: merged in #2, then grilled again, adding R20–R24 and AC31–AC36. The [roadmap](ROADMAP.md), `AGENTS.md` and the [decision log](decisions.md) exist. No plan or code yet. `docs/documentation/` matches agentfiles main (5c98869). CI runs the gate as the `check` status, which `main` requires.

## Prove it

Run: `SKIP=no-commit-to-branch pre-commit run --all-files`
Expect: every hook `Passed` or `Skipped`.

## Active chunk

None.

## Next action

`write-plan docs/prd/001_skill-profiles.md`.

## Decisions not to reopen

- What roadmap step 1 does: [PRD-001](prd/001_skill-profiles.md), approved by merging #2 and the PR of its second grill.
- Usage tracking, ratings and edited-profile warnings are PRD-002, roadmap step 2; migrating agentfiles is step 3: [roadmap](ROADMAP.md).

## Known issues

- The gate is only the pre-commit hooks; the plan's first chunk adds the pnpm gate to it and to CI.
- Not settled in PRD-001, so `write-plan` asks the owner: how a project's root is found (a project file in a repo's subfolder or above the git root) and where `prune` looks without a project file (AC30). Claude Code and Codex read project skills from the cwd up to the git root; OpenCode reads up to `/`.
