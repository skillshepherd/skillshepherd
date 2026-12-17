# 001: Skill profiles

## Overview

Build `shepherd`, a local CLI that switches base profiles and applies project profiles without hand-managing symlinks. It keeps Claude Code, Codex and OpenCode in sync while preserving existing skills, tracked files and other worktrees' links.

## References

- [PRD-001](../prd/001_skill-profiles.md)
- [Roadmap step 1](../ROADMAP.md)
- [XDG config and state decision](../decisions.md)

## Breaking Changes

None. This is the first CLI and config format.

## Scope

- **In:** All PRD-001 commands, both skills folders, Linux and macOS, manual and direnv-driven sync.
- **Out:** PRD-002, agentfiles migration, plugin and synced skills, per-agent profiles, per-project suppression of base skills, and cleanup on directory exit.

## Technical Approach

### Key Decisions

| Decision | Choice | Rationale |
| --- | --- | --- |
| Project boundary | The root of the current Git worktree. `sync` reads `.skillshepherd.yaml` only there; `prune` uses that same root even if the file is absent. Subfolder and ancestor configs are ignored. The home folder is never a project. | Control-room decision; PRD R8, R13, R18 and R24. |
| Input and state | Use the PRD's YAML interface under `$XDG_CONFIG_HOME/skillshepherd` and private state under `$XDG_STATE_HOME/skillshepherd`, defaulting to `~/.config` and `~/.local/state` respectively. | Decision log and PRD interface. |
| Activation | Resolve the union of named profiles and their transitive requirements. Match global skills by actual source and skill; an identical managed global skill satisfies project demand, and a different or unmanaged global skill of that name blocks it. | PRD R2, R3, R9 and R15–R17. |
| Ownership | Protect unmanaged entries; adopt an exact wanted symlink; prune only obsolete managed links. | PRD R13, R23 and INV1. |

Use TypeScript, Node 24, pnpm and Node's test runner. Keep one package with separate resolution, filesystem reconciliation and CLI modules so the same rules serve activation and inspection. Use syntax Node can run directly and compile the same entry point for the packaged CLI.

### Risks & Trade-offs

| Risk | Mitigation |
| --- | --- |
| Invalid input or a collision discovered after mutation | Validate all inputs and preflight both skills folders and any Git metadata changes before writing. Fail with the conflicting names or paths. |
| Interruption between a link change and state update | Serialize writers across base and project commands with a process-death-safe lock. Persist intent before link changes and commit state atomically; on retry distinguish completed operations from missing or replaced entries. |
| Git's repository-local excludes are shared across linked worktrees | Use exact root-anchored paths for managed entries, never whole folders. Preserve existing rules, account for paths still managed in sibling worktrees when retiring tool-owned rules, and leave all tracked files untouched. An exact shared rule can also match the same untracked path in a sibling. |

## Implementation

1. **Resolve.** Canonicalize source paths before checking containment, including aliases. Walk visible directories only and stop at `SKILL.md` boundaries. Preserve candidate paths for diagnostics: qualifying with `source/` cannot disambiguate duplicate skills in one source. Check frontmatter names on activation. Resolve requirement references only when reached, tolerate cycles, and keep text mentions separate from the requirement graph.
2. **Reconcile.** Compare desired links with both the ownership record and the live filesystem, including dangling links. Key records by actual skills folder so worktrees stay independent. Detect replaced links before deleting; a same-target unmanaged symlink is eligible for adoption only when wanted. Drop records for vanished folders without touching other entries. Record enough identity and progress to recover from a process killed at each write boundary. A completed retry converges without relinking unchanged paths.
3. **Apply.** `base` replaces, re-applies or clears the persisted base profile names and reconciles the two home skills folders; it never edits project links. `sync` resolves from the worktree root and compares the project closure with what is actually global in both skills folders. `prune` uses the same desired project links when configured, or an empty desired set without a project file; it never adds links. Refuse non-directory or symlinked destination folders and protect tracked paths, including tracked paths currently absent from disk. Revalidate under the writer lock so another `shepherd` run cannot invalidate the plan.
4. **Inspect.** `status` reports active names, missing and unwanted managed links, and conflicts from the same comparisons, without repairing them. Outside a project it reports base state; a worktree with no project file has no desired project links, so stale managed project links can still be reported. `profile list`, `profile show` and `deps` share the config and resolution rules. Reject nested sources for all commands.

### Files to Create

| File Path | Purpose | Chunk |
| --- | --- | --- |
| `package.json`, `pnpm-lock.yaml`, `tsconfig.json`, `.gitignore` | CLI package, locked tools and build settings | C01, C02 |
| `src/cli.ts` | Command entry point and dispatch | C01, C04, C05, C06, C07 |
| `src/config/`, `src/skills/` | Config, inventory and closure | C02 |
| `src/links/` | Ownership, state, locking, preflight and reconciliation | C03 |
| `src/base.ts` | Base command | C04 |
| `src/project-context.ts`, `src/project-links.ts`, `src/git-excludes.ts` | Worktree discovery, project demand and Git exclusions | C05, C06 |
| `src/inspect/` | Status, profiles and requirements inspection | C07 |
| `test/harness.test.mjs`, `test/support/` | CLI smoke test and isolated fixture helpers | C01 |
| `test/resolution.test.mjs` | Source, profile and requirement tests | C02 |
| `test/links.test.mjs` | Ownership, concurrency and recovery tests | C03 |
| `test/base.test.mjs` | Base CLI tests | C04 |
| `test/sync.test.mjs` | Project sync CLI tests | C05 |
| `test/prune.test.mjs` | Project prune CLI tests | C06 |
| `test/inspect.test.mjs` | Read-only CLI tests | C07 |
| `test/workflows.test.mjs`, `README.md` | End-to-end workflows and owner setup | C08 |

### Files to Modify

| File Path | Reason | Chunk |
| --- | --- | --- |
| `AGENTS.md`, `.github/workflows/ci.yml` | Install the pinned toolchain and adopt the pnpm gate, retaining the existing pre-commit checks and `check` status | C01 |

### Configuration Changes

The owner supplies sources, profiles, optional requirements and each root project file as specified in PRD-001. The CLI owns only its private state, managed links and its local Git exclude entries. The owner writes and allows `.envrc`; quiet sync suppresses routine output and still prints errors.

## Testing Strategy

- Use temporary homes, XDG paths, read-only sources, Git repositories and linked worktrees. Exercise commands through the package's CLI and assert exit status, output, link targets and unchanged paths.
- Cover ambiguous and qualified names, cyclic and transitive requirements, lazy validation of requirement names, nested sources and skill boundaries in resolution tests. Exercise base profile replacement, union and re-application through the CLI.
- Test that a subfolder config and an ancestor config cannot override the root, and that only `prune` succeeds in removing stale project links when that root file disappears. Cover a later base change that introduces a clash or uncovers a requirement, plus an unmanaged global skill in either skills folder.
- Use deterministic barriers or fault injection at mutation boundaries for overlapping writers and killed processes. Verify invalid configurations leave both skills folders unchanged, retries agree with state, and reapplication leaves link identity unchanged.
- Test direnv with actual `allow` and export in isolation, including an error followed by a variable assignment. Verify offline operation and both skills folders. Check actual skill discovery in the three clients using a disposable setup.

## Acceptance Criteria

- [PRD-001 acceptance criteria](../prd/001_skill-profiles.md#acceptance-criteria) pass across the chunks below. Both skills folders have the intended links, and all commands work against read-only sources without network access.
- The gate passes locally and in CI. Each chunk supplies its acceptance command and gate output.

## Open questions

None.

## Execution

Gate for C01 on entry: `SKIP=no-commit-to-branch pre-commit run --all-files`. C01 also proves the replacement gate, `pnpm check`, which builds, checks formatting and lint, runs all tests and runs the existing pre-commit hooks with the branch check skipped. C02 onward use `pnpm check`. C01 supplies fixtures for suites runnable directly against the source CLI with `node --test`, and tests the built CLI in its smoke test. CI provisions Git and direnv so the tests run without skips.

- [ ] C01 — The installable CLI builds and its smoke test runs through the replacement gate locally and under the existing CI `check` job.
  - Accept: `pnpm check`
- [ ] C02 — The resolver loads PRD config, discovers skills and computes a cycle-safe closure with actionable validation errors.
  - Accept: `node --test test/resolution.test.mjs`
  - Depends: C01
- [ ] C03 — The reconciler preserves unmanaged paths and converges after interruption or overlapping writers.
  - Accept: `node --test test/links.test.mjs`
  - Depends: C01
- [ ] C04 — `base` replaces, re-applies and clears the global activation, including switching the source for one skill name.
  - Accept: `node --test test/base.test.mjs`
  - Depends: C02, C03
- [ ] C05 — `sync` applies the current worktree's root config from a subfolder, honors actual global skills and leaves tracked paths and sibling links alone.
  - Accept: `node --test test/sync.test.mjs`
  - Depends: C04
- [ ] C06 — `prune` removes only unwanted managed links at the current worktree root, including after deletion of the root config.
  - Accept: `node --test test/prune.test.mjs`
  - Depends: C05
- [ ] C07 — `status`, `profile list`, `profile show` and `deps` report activation, drift, clashes and profile or skill details without changing links or state.
  - Accept: `node --test test/inspect.test.mjs`
  - Depends: C06
- [ ] C08 — The documented manual and direnv workflows produce the same links in disposable projects, and every command runs offline against read-only sources.
  - Accept: `node --test test/workflows.test.mjs`
  - Depends: C07
  - Owner check: In a disposable setup, verify Claude Code, Codex and OpenCode discover the same base and project skills on Linux or macOS (AC22).
