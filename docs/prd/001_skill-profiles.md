# PRD-001: Skill profiles, globally and per project

**Status**: Draft
**Date**: 2026-12-07

## Problem

The owner can't easily choose which Claude Code skills are active when sets of skills partially overlap. Trying a new way of working, or checking whether another set performs better, means managing symlinks by hand. So does keeping a set to one project, such as frontend skills active only in a frontend project.

## Goals

1. Switch between overlapping sets of skills without handling symlinks — one command replaces one set with another (AC1).
2. Give a project its own skills — they are active there and in no other project (AC4).
3. Be safe on the owner's real setup — every command is proven in temporary folders first, and the owner reviews a project's `.envrc` before it is installed.

## Non-Goals

- Usage tracking, ratings and reports — PRD-002, after this one.
- Server, web UI, team sharing, publishing — the tool is personal and local.
- Security scanning and evals of skills.
- Agents other than Claude Code.
- Cleanup on leaving a project folder — direnv has no leave hook, and leftover links affect only their own project.

## Domain Concepts

| Term         | Meaning                                                                       |
| ------------ | ----------------------------------------------------------------------------- |
| Skill        | A folder containing `SKILL.md`                                                |
| Source       | A local folder that holds skills, e.g. a clone of a skills repo               |
| Requirement  | A skill that another skill names under `requires:` in its `SKILL.md`          |
| Closure      | A set of skills plus all their requirements, direct and indirect              |
| Profile      | A named list of skills; a version is part of the name, e.g. `frontend-v1`     |
| Base profile | A profile active globally, in every project                                   |
| Managed link | A symlink to a skill that this tool created                                   |
| Drift        | A difference between the links the active profiles call for and those on disk |

## Requirements

### Profiles and requirements

- **R1**: The owner can define a profile that lists skills from any source; profiles may overlap.
- **R2**: The owner can activate several profiles together: the active skills are the closure of their union.
- **R3**: The tool rejects an activation in which one skill name comes from two different sources.
- **R4**: The owner is warned about an edit to a profile that has already been used, with the suggestion to create a new version instead (OQ2).
- **R5**: The owner can list profiles and show one.
- **R6**: The owner can see a skill's closure and, separately, the skills its text only mentions by name, as possible dependencies. A mention is never a requirement.

### Global and project scope

- **R7**: The owner can set the base profiles; those named replace the previous ones.
- **R8**: The owner can set a project's profiles in a file at its root and apply them from any folder inside it.
- **R9**: A requirement of a project skill can be met by a global or a project skill.
- **R10**: The owner is warned before a global skill is removed that a project's active skill still requires (OQ5).
- **R11**: The tool refuses to write to a project whose `.claude/skills` is tracked by git, unless the owner explicitly allows it.
- **R12**: The owner can see the active global and project profiles, and any drift.
- **R13**: The owner can remove a project's unwanted managed links without adding any.
- **R14**: A project's profiles can be applied automatically by direnv on entering its folder, or by hand.

## Invariants

- **INV1**: The tool creates and removes only its own symlinks: every other file, folder and symlink in a skills folder is left as it was.
- **INV2**: Applying the same profiles again changes nothing.
- **INV3**: Interrupted or concurrent runs never corrupt the tool's record of its links; the next run completes the work.
- **INV4**: The tool makes no network calls and never writes to a source.

## Interface

| Command                                    | Effect                                                        |
| ------------------------------------------ | ------------------------------------------------------------- |
| `shepherd base <profile...>`               | Make `~/.claude/skills` match these base profiles             |
| `shepherd sync [--quiet] [--allow-tracked]` | Make the project's `.claude/skills` match its profiles        |
| `shepherd status`                          | Show active global and project profiles, and drift            |
| `shepherd prune`                           | Remove the project's unwanted managed links                   |
| `shepherd deps <skill>`                    | Show the closure and the possible dependencies                |
| `shepherd profile list`                    | List profiles                                                 |
| `shepherd profile show <name>`             | Show one profile                                              |

Files the owner writes:

- A profile, `~/.config/skillshepherd/profiles/<name>.yaml`, where `<name>` is a lowercase slug:

  ```yaml
  skills: [component-design, accessibility]
  ```

- A project's profiles, `.skillshepherd.yaml` at its root:

  ```yaml
  profiles: [frontend-v1]
  ```

- A skill's requirements, in the frontmatter of its `SKILL.md`:

  ```yaml
  requires: [design-tokens]
  ```

- A project's `.envrc`, for direnv:

  ```sh
  shepherd sync --quiet
  ```

## Edge Cases

- **Invalid setup** (missing profile, skill or project file; two sources for a skill; wanted name taken by something unmanaged): the command fails, says why and changes nothing (OQ4).
- **Requirement cycle**: valid; each skill is in the closure once.
- **Managed link replaced by hand**: no longer the tool's, so INV1 protects it.
- **Session started outside the shell**: direnv doesn't run; `sync` and `status` work by hand.

## Acceptance Criteria

- **AC1** (R1, R2, R7): Given profiles A and B that share a skill, and A as base, when the owner runs `shepherd base B`, then exactly B's closure is linked globally.
- **AC2** (R2): Given A and B share a skill, when both are activated together, then the closure of their union is linked, each skill once.
- **AC3** (R3): Given a wanted skill exists in two sources, when its profile is activated, then the command fails naming both and changes nothing.
- **AC4** (R8): Given a project with `frontend-v1`, when `shepherd sync` runs in one of its subfolders, then those skills are linked in that project only.
- **AC5** (R8, INV1): Given a profile was removed from a project that also has skills the tool didn't create, when `shepherd sync` runs, then only that profile's managed links that are no longer wanted are removed.
- **AC6** (R9): Given a project skill requires a global skill, when `shepherd sync` runs, then the requirement counts as met.
- **AC7** (R10): Given a synced project's skill requires a global skill, when `shepherd base` would remove it, then the owner is warned, with the project named, before anything is removed.
- **AC8** (R11): Given git tracks files in `.claude/skills`, when `shepherd sync` runs, then it refuses and changes nothing; with `--allow-tracked` it proceeds.
- **AC9** (R4): Given a profile was used and then edited, when it is next applied, then the owner is warned and a new version is suggested.
- **AC10** (R6): Given a skill requires X and its text mentions Y, when `shepherd deps` runs, then X is in the closure and Y is only a possible dependency.
- **AC11** (R5, R12): Given active profiles and a managed link deleted by hand, when the owner runs `status`, `profile list` and `profile show`, then they see the active profiles and the missing link, all profiles, and the one's skills.
- **AC12** (R13): Given one unwanted managed link and one missing wanted link, when `shepherd prune` runs, then the first is removed and the second is not added.
- **AC13** (R14): Given an allowed `.envrc` with `shepherd sync --quiet`, when the owner enters the folder, then the project's skills are linked; run by hand outside direnv, the result is the same.
- **AC14** (INV1): Given a real folder, or a symlink the tool didn't create, at a wanted skill's path, when profiles are applied, then it is unchanged.
- **AC15** (INV2, INV3): Given two simultaneous `sync` runs, or one killed midway, when `sync` runs again, then links and record agree; another run changes nothing.
- **AC16** (INV4): Given no network and read-only sources, when every command runs, then each works.

## Open Questions

- **OQ1**: How does the owner tell the tool where skills are? — Recommended: a list of folders in `~/.config/skillshepherd/config.yaml`; changes: Interface.
- **OQ2**: The tool can't see an edit made in a text editor until afterwards: when does R4 warn? — Recommended: when the changed profile is next applied, which still goes ahead; changes: R4 and AC9. The alternative, a `profile edit` command that warns first, only helps when the owner uses it.
- **OQ3**: Should a project's links stay out of `git status`? — Recommended: yes, without changing any tracked file; changes: adds a requirement.
- **OQ4**: When part of an activation is invalid, is the rest applied? — Recommended: no, all or nothing, so a set under test is never partial; changes: Edge Cases, AC3.
- **OQ5**: Does R10 only warn, or stop? — Recommended: stop, unless run with `--force`; changes: Interface, AC7.
- **OQ6**: Can a project turn off a base skill, e.g. to test a set on its own? — Recommended: not in this PRD; the owner keeps the base small; changes: if yes, adds a requirement. As drafted, a project only adds skills.
