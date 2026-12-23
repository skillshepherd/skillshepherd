# Handover

Updated: 2026-12-23, plan 001 C03 owner decision

## Where we are

C01 shipped the CLI harness and [C02 (PR #8)](https://github.com/skillshepherd/skillshepherd/pull/8) merged the resolver. C03 has no implementation PR. The resumed review reproduced F14–F15 and found F16. C04–C08 wait for C03.

## Prove it

At C03 head [`dfcce97`](https://github.com/skillshepherd/skillshepherd/commit/dfcce97c6bb1242adca63822e49f57c6ffa4f105), `pnpm check` passed 67 tests and `node --test test/links.test.mjs` passed 54 tests. Independent review and the implementer reproduced the open findings despite the passing suite.

## Active chunk

[Plan 001](plans/001_skill-profiles.md) C03, branch `feat/plan-001-c03-skill-profiles`.

## Next action

Decide the guarantee below on the handover PR, then merge it. The dispatcher can resume with `execute-plan docs/plans/001_skill-profiles.md`.

## Decisions not to reopen

- [PRD-001](prd/001_skill-profiles.md) defines roadmap step 1.
- [Plan 001](plans/001_skill-profiles.md#key-decisions) defines the Git worktree root as the project boundary.
- The [decision log](decisions.md) records the XDG config and state locations and the implementation decisions.

## Open questions

Must reconciliation preserve unmanaged paths even when another process changes them during a filesystem operation, or may it require external edits to stay outside an active reconciliation? If the strict guarantee stands, what platform restrictions or behavior changes may C03 use?

## Known issues

- F14: A kill immediately after creating provisional `.claude` or `.claude/.git` can leave `.claude` behind after retry and clear.
- F15: A replacement at the provisional path can be recorded and deleted if it arrives before the identity lookup.
- F16: Removal can delete a replacement that arrives after the managed link's identity was checked.
- Case-insensitive lookups were simulated on Linux; native macOS was not tested.
