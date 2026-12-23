# Handover

Updated: 2026-12-22, plan 001 C03 resumed review stop

## Where we are

C01 shipped the CLI harness. [C02 (PR #8)](https://github.com/skillshepherd/skillshepherd/pull/8) merged the resolver. C03 fixed F7 and stopped again at the three-round review cap with F8, F9 and F10 open. There is no C03 implementation PR.

## Prove it

At C03 head [`9bace4e`](https://github.com/skillshepherd/skillshepherd/commit/9bace4e0d263c71f5d1c7efe864fe70d4ad8464e), the reviewer ran `pnpm install --frozen-lockfile`, `pnpm check` (47 tests passed), and `node --test test/links.test.mjs` (34 passed). The reviewer reproduced F8 and F9 separately.

## Active chunk

[Plan 001](plans/001_skill-profiles.md) C03, branch `feat/plan-001-c03-skill-profiles`.

## Next action

Confirm on this PR whether to resume with F8–F10, then merge the handover and run `execute-plan docs/plans/001_skill-profiles.md`. The dispatcher can start that run after merge.

## Decisions not to reopen

- [PRD-001](prd/001_skill-profiles.md) defines roadmap step 1.
- [Plan 001](plans/001_skill-profiles.md#key-decisions) defines the Git worktree root as the project boundary.
- The [decision log](decisions.md) records the XDG config and state locations and the implementation decisions.

## Open questions

Approve another review cycle to fix F8–F10 on the pushed C03 branch?

## Known issues

- F8: The uppercase key splits sharp-S aliases (`demoẞ` and `demoß`), causing link loss, false conflicts or a partial apply.
- F9: Recovery can delete an unrecorded probe marker's replacement by matching its name and attributes rather than its identity.
- F10: Two new C03 decision rows describe a probe strategy and then explicitly reverse it. Record the final choice once.
- Case-insensitive lookups were simulated on Linux; native macOS was not tested.
