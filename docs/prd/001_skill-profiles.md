# PRD-001: Skill profiles, globally and per project

**Status**: Approved
**Date**: 2026-12-07

## Problem

The owner can't easily choose which skills are active in Claude Code, Codex and OpenCode when sets of skills partially overlap. Trying a new way of working, or checking whether another set performs better, means managing symlinks by hand. So does keeping a set to one project, such as frontend skills active only in a frontend project.

## Goals

1. Switch between overlapping sets of skills without handling symlinks — one command replaces one set with another (AC1).
2. Give a project its own skills — they are active there and in no other project (AC4).
3. Be safe on the owner's real setup — every command is proven in temporary folders first, the owner writes a project's `.envrc`, and direnv runs it only after `direnv allow`.

## Non-Goals

- Usage tracking, ratings, reports and warnings about edited profiles — PRD-002, [roadmap](../ROADMAP.md) step 2.
- Server, web UI, team sharing, publishing — the tool is personal and local.
- Security scanning and evals of skills.
- Agents other than Claude Code, Codex and OpenCode.
- Different skills per agent — OpenCode also reads the skills folders of the other two.
- Migrating agentfiles to this tool — roadmap step 3.
- Skills from plugins or synced from claude.ai — to put a plugin's skills in profiles, the owner disables the plugin and uses a clone as a source.
- Turning off a global skill in one project — the owner keeps the base small.
- Windows — symlinks there need admin rights or Developer Mode; the tool supports Linux and macOS.
- Cleanup on leaving a project folder — direnv has no leave hook, and leftover links affect only their own project.

## Domain Concepts

| Term           | Meaning                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skill          | A folder containing `SKILL.md`                                                                                                                    |
| Source         | A named local folder that holds skills, e.g. a clone of a skills repo                                                                             |
| Requirement    | A skill that another skill needs, as the owner lists in `requires.yaml`                                                                           |
| Closure        | A set of skills plus all their requirements, direct and indirect                                                                                  |
| Profile        | A named list of skills; a version is part of the name, e.g. `frontend-v1`                                                                         |
| Base profile   | A profile active globally, in every project                                                                                                       |
| Managed link   | A symlink to a skill that this tool created                                                                                                       |
| Skills folders | `.claude/skills` (Claude Code, OpenCode) and `.agents/skills` (Codex), in the home folder for global skills and at the project's root for its own |
| Drift          | A difference between the links the active profiles call for and those on disk                                                                     |

## Requirements

### Profiles and requirements

- **R1**: The owner can define a profile that lists skills from any source; profiles may overlap. When several sources have a skill of that name, the profile says which source it means. Skills are found at any depth in a source, except in hidden folders and inside a skill.
- **R2**: The owner can activate several profiles together: the active skills are the closure of their union.
- **R3**: The tool rejects an activation in which the profiles want one skill name from two different sources.
- **R5**: The owner can list profiles and show one.
- **R20**: A skill's frontmatter `name` must match its folder name, because Claude Code and Codex name a skill by its frontmatter and OpenCode by its folder.
- **R21**: Sources must not contain one another, or every skill in the inner one would be ambiguous.
- **R6**: The owner can see a skill's closure as a tree and, separately, the skills its text only mentions by name, as possible dependencies. A mention is never a requirement.
- **R22**: Names in `requires.yaml` follow the profile rules; an ambiguous one fails only when it affects what is activated.

### Global and project scope

- **R7**: The owner can set the base profiles; those named replace the previous ones.
- **R8**: The owner can set a project's profiles in a file at its root and apply them from any folder inside it.
- **R9**: A requirement of a project skill can be met by a global or a project skill. If a base change removes the global one, the project's next `sync` links it in the project.
- **R11**: The owner can sync a project that commits its own skills. The tool's links stay out of `git status`, without changing a tracked file. The tool refuses to write to a skills folder that exists but isn't a real folder.
- **R12**: The owner can see the active global and project profiles, and any drift.
- **R13**: The owner can remove a project's unwanted managed links without adding any. Without a project file, all of them are unwanted.
- **R14**: A project's profiles can be applied automatically by direnv on entering its folder, or by hand.
- **R15**: The tool rejects a project skill whose name is already global from another source, or as a skill the tool didn't link, because Claude Code would run the global one. If a later base change causes the clash, the project's next `sync` fails and `status` shows it.
- **R16**: The skills the tool links are the same for Claude Code, Codex and OpenCode.
- **R17**: A project skill already global from the same source is not linked again in the project, because Codex would list it twice.
- **R18**: Each git worktree is a project of its own: it has its own links, and only if its checkout has the project file.
- **R19**: The owner can re-apply the current base profiles, or clear them.
- **R23**: A symlink at a wanted path that points to exactly the wanted skill becomes a managed link, so a moved project or a lost record needs no cleanup by hand. Records of skills folders that no longer exist are dropped silently.
- **R24**: The home folder is never a project: its skills folders are the global ones.

## Invariants

- **INV1**: The tool creates and removes only its own symlinks: every other file, folder and symlink in a skills folder is left as it was.
- **INV2**: Applying the same profiles again changes nothing.
- **INV3**: Interrupted or concurrent runs never corrupt the tool's record of its links; the next run completes the work.
- **INV4**: The tool makes no network calls and never writes to a source.

## Interface

| Command                        | Effect                                                    |
| ------------------------------ | --------------------------------------------------------- |
| `shepherd base <profile...>`   | Make the global skills folders match these base profiles  |
| `shepherd base`                | Re-apply the current base profiles                        |
| `shepherd base --none`         | Clear the base profiles                                   |
| `shepherd sync [--quiet]`      | Make the project's skills folders match its profiles      |
| `shepherd status`              | Show active global and project profiles, and drift        |
| `shepherd prune`               | Remove the project's unwanted managed links               |
| `shepherd deps <skill>`        | Show the closure as a tree, and the possible dependencies |
| `shepherd profile list`        | List profiles                                             |
| `shepherd profile show <name>` | Show one profile                                          |

Files the owner writes:

- The sources, `~/.config/skillshepherd/config.yaml`:

  ```yaml
  sources:
    agentfiles: ~/dev/agentfiles/skills
    mattpocock: ~/dev/mattpocock-skills/skills
    experiment: ~/dev/skills-experiment
  ```

- A profile, `~/.config/skillshepherd/profiles/<name>.yaml`, where `<name>` is a lowercase slug:

  ```yaml
  skills: [component-design, accessibility]
  ```

  A skill that several sources have is written `source/skill`. To compare two versions of `grill`, the owner makes a profile for each and activates one at a time:

  ```yaml
  # mine.yaml
  skills: [agentfiles/grill]
  ```

  ```yaml
  # experiment.yaml
  skills: [experiment/grill]
  ```

- A project's profiles, `.skillshepherd.yaml` at its root:

  ```yaml
  profiles: [frontend-v1]
  ```

- The requirements of any skill, own or third-party, `~/.config/skillshepherd/requires.yaml`. Optional; each skill lists only its direct requirements, named as in a profile:

  ```yaml
  agentfiles/execute-plan: [agentfiles/review-chunk]
  mattpocock/grill-with-docs: [mattpocock/grilling, mattpocock/domain-modeling]
  ```

- A project's `.envrc`, for direnv:

  ```sh
  shepherd sync --quiet || true
  ```

## Edge Cases

- **Invalid setup** (missing profile or skill; missing project file, except for `prune`; unclear source for a skill; a wanted skill twice in one source; one skill name wanted from two sources, or already global from elsewhere; wanted name taken by something unmanaged; a wanted skill whose frontmatter `name` differs from its folder; a source inside another; a project file in the home folder): the command fails, says why and changes nothing, in any skills folder. `--quiet` still prints errors.
- **Requirement cycle**: valid; each skill is in the closure once.
- **Managed link replaced by hand**: no longer the tool's, so INV1 protects it, unless it points to exactly the wanted skill (R23).
- **Session started outside the shell**: direnv doesn't run; `sync` and `status` work by hand.

## Acceptance Criteria

- **AC1** (R1, R2, R7): Given profiles A and B that share a skill, and A as base, when the owner runs `shepherd base B`, then exactly B's closure is linked globally.
- **AC2** (R2): Given A and B share a skill, when both are activated together, then the closure of their union is linked, each skill once.
- **AC3** (R1, R3): Given sources X and Y both have skill S, when a profile with plain `S`, or two profiles with `X/S` and `Y/S`, are activated, then the command fails naming both sources and changes nothing.
- **AC4** (R8): Given a project with `frontend-v1`, when `shepherd sync` runs in one of its subfolders, then those skills are linked in that project only.
- **AC5** (R8, INV1): Given a profile was removed from a project that also has skills the tool didn't create, when `shepherd sync` runs, then only that profile's managed links that are no longer wanted are removed.
- **AC6** (R9): Given a project skill requires a global skill, when `shepherd sync` runs, then the requirement counts as met.
- **AC8** (R11): Given git tracks skills in a project's skills folder, when `shepherd sync` runs, then its links are added beside them, and `git status` is as before.
- **AC10** (R6): Given a skill requires X and its text mentions Y, when `shepherd deps` runs, then X is in the closure and Y is only a possible dependency.
- **AC11** (R5, R12): Given active profiles and a managed link deleted by hand, when the owner runs `status`, `profile list` and `profile show`, then they see the active profiles and the missing link, all profiles, and the one's skills.
- **AC12** (R13): Given one unwanted managed link and one missing wanted link, when `shepherd prune` runs, then the first is removed and the second is not added.
- **AC13** (R14): Given an allowed `.envrc` with `shepherd sync --quiet || true`, when the owner enters the folder, then the project's skills are linked; run by hand outside direnv, the result is the same.
- **AC14** (INV1): Given a real folder, or a symlink the tool didn't create, at a wanted skill's path, when profiles are applied, then it is unchanged.
- **AC15** (INV2, INV3): Given two simultaneous `sync` runs, or one killed midway, when `sync` runs again, then links and record agree; another run changes nothing.
- **AC16** (INV4): Given no network and read-only sources, when every command runs, then each works.
- **AC17** (R1): Given sources X and Y both have skill S, and a profile with `X/S` is the base, when the owner runs `shepherd base` with a profile with `Y/S`, then S is linked from Y.
- **AC18** (R15): Given S is global from source X, when `shepherd sync` runs in a project that wants `Y/S`, then it fails naming both sources and changes nothing; with `X/S` it succeeds.
- **AC19** (R15): Given a synced project with `Y/S`, when the owner makes `X/S` global, then `shepherd base` succeeds, and in the project `status` shows the clash and `sync` fails.
- **AC20** (R2): Given A requires B and B requires C, when a profile with only A is activated, then A, B and C are linked.
- **AC21** (R9): Given a project skill's requirement is met globally, when the owner changes the base to one without it and then runs `shepherd sync` in the project, then the requirement is linked in the project.
- **AC22** (R16): Given base and project profiles, when `shepherd base` and `shepherd sync` run, then Claude Code, Codex and OpenCode each find the same linked skills.
- **AC23** (R17): Given S is global from source X, when `shepherd sync` runs in a project that wants `X/S`, then S is not linked in the project.
- **AC28** (R15, INV1): Given a skill S the tool didn't link in a global skills folder, when `shepherd sync` runs in a project that wants a skill S, then it fails naming that folder and changes nothing.
- **AC29** (R1): Given source X has skill S in a subfolder, when a profile with S is activated, then S is linked; if X has two skills S, then the command fails showing both paths and changes nothing.
- **AC30** (R13): Given a synced project whose project file was deleted, when `shepherd sync` runs, then it fails and changes nothing; when `shepherd prune` runs, then all the project's managed links are removed.
- **AC24** (R11): Given a project's skills folder is a symlink, when `shepherd sync` runs, then it fails and changes nothing.
- **AC25** (R18): Given a project and one of its worktrees, both with the project file, when `shepherd sync` runs in the worktree, then only the worktree's links change.
- **AC26** (R19): Given base profile A was edited, when the owner runs `shepherd base`, then exactly A's new closure is linked globally; with `--none`, no managed link is left globally.
- **AC27** (R14): Given an invalid setup, when the owner enters a folder whose `.envrc` has `shepherd sync --quiet || true` and then sets a variable, then the error is shown, no link changes and the variable is set.
- **AC31** (R1): Given skill S contains a subfolder with `SKILL.md`, when profiles are listed or applied, then only S is a skill.
- **AC32** (R20): Given skill S's frontmatter `name` is T, when a profile with S is activated, then the command fails naming both and changes nothing.
- **AC33** (R21): Given source X's folder is inside source Y's, when any command runs, then it fails naming both.
- **AC34** (R22): Given `requires.yaml` has plain `grill` and two sources have `grill`, when a profile needing it is activated, then it fails naming the entry; a profile not needing it succeeds.
- **AC35** (R23, INV1): Given a synced project moved to a new path, when `shepherd sync` runs there, then its links become managed and nothing changes on disk; a symlink to another target stays unmanaged.
- **AC36** (R24): Given `~/.skillshepherd.yaml`, when `shepherd sync` runs in the home folder, then it fails naming the file and changes nothing.

## Open Questions

None.
