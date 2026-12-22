import { randomUUID } from "node:crypto";
import { mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	caseConflicts,
	liveAliases,
	recoverCaseProbe,
} from "./case-conflicts.ts";
import {
	actualFolder,
	assertLinkName,
	assertTarget,
	entry,
	folderEntry,
	identity,
	type LinkIdentity,
	liveLink,
	pointsTo,
	realPathIfPresent,
	removeEmpty,
	sameDirectory,
	sameLink,
} from "./filesystem.ts";
import { publishSymlink, waitForPublisher } from "./publication.ts";
import {
	journalFor,
	type LinkState,
	loadJournal,
	type PendingLink,
	sameFolder,
	saveJournal,
	stateFromJournal,
} from "./state.ts";

export { type LinkState, linkStateDirectory, readLinkState } from "./state.ts";

export type FolderRequest = {
	folder: string;
	desired: ReadonlyMap<string, string>;
};
type Mode = "apply" | "prune";
type Location = { folder: string; name: string; path: string };
type Change = Location &
	(
		| { action: "create"; target: string }
		| { action: "adopt" | "remove"; link: LinkIdentity }
	);
type LinkPlan = {
	changes: readonly Change[];
	conflicts: readonly string[];
	managed: LinkState["folders"];
};
type ReconcileOptions = {
	mode?: Mode;
	baseProfiles?: readonly string[];
	preflight?: (plan: LinkPlan) => void;
};
type Boundary =
	| "intent"
	| "unrecorded-stage"
	| "stage"
	| "prepared"
	| "published"
	| "unstaged"
	| "committed"
	| "removed";
type ObserveBoundary = (point: Boundary) => void;

export function inspectLinks(
	state: LinkState,
	requests: readonly FolderRequest[],
	mode: Mode = "apply",
): LinkPlan {
	const changes: Change[] = [];
	const conflicts: string[] = [];
	const managed = new Map<string, Map<string, LinkIdentity>>();
	for (const request of requests) {
		const folder = actualFolder(request.folder);
		if (managed.has(folder)) {
			throw new Error(`Duplicate skills folder: ${folder}`);
		}
		const current = new Map<string, LinkIdentity>();
		managed.set(folder, current);
		const recorded = state.folders.get(folder);
		const requestedNames = new Set([
			...(recorded?.keys() ?? []),
			...request.desired.keys(),
		]);
		for (const name of requestedNames) {
			assertLinkName(name);
		}
		const aliases = liveAliases(folder, requestedNames);
		for (const [name, previous] of recorded ?? []) {
			const spelling = aliases.get(name) ?? name;
			const live = liveLink(join(folder, spelling));
			if (live && sameLink(live, previous)) {
				current.set(spelling, live);
			}
		}
		const desired = new Map<string, { name: string; target: string }>();
		for (const [name, target] of request.desired) {
			assertTarget(target);
			const spelling = aliases.get(name) ?? name;
			const earlier = desired.get(spelling);
			if (earlier) {
				conflicts.push(join(folder, earlier.name), join(folder, name));
			} else {
				desired.set(spelling, { name, target });
			}
		}
		const names = new Set([...current.keys(), ...desired.keys()]);
		for (const name of [...names].sort()) {
			const path = join(folder, name);
			const location = { folder, name, path };
			const wanted = desired.get(name);
			const owned = current.get(name);
			const live = owned ?? liveLink(path);
			const matches = wanted && live && pointsTo(path, live, wanted.target);
			if (owned) {
				if (!matches) {
					changes.push({ ...location, action: "remove", link: owned });
					if (wanted && mode === "apply") {
						changes.push({
							folder,
							name: wanted.name,
							path: join(folder, wanted.name),
							action: "create",
							target: wanted.target,
						});
					}
				}
			} else if (wanted) {
				if (matches && live) {
					changes.push({ ...location, action: "adopt", link: live });
				} else if (entry(path)) {
					conflicts.push(path);
				} else if (mode === "apply") {
					changes.push({
						...location,
						action: "create",
						target: wanted.target,
					});
				}
			}
		}
	}
	return { changes, conflicts, managed };
}

function cleanStage(pending: PendingLink) {
	const path = resolve(pending.folder, pending.stage);
	const scratch = dirname(path);
	if (
		pending.stagingDirectory
			? !sameDirectory(scratch, pending.stagingDirectory)
			: !sameFolder(pending)
	) {
		return;
	}
	// A symlink without a recorded identity might be a replacement.
	if (pending.link && sameLink(liveLink(path), pending.link)) {
		unlinkSync(path);
	}
	if (pending.stagingDirectory) {
		removeEmpty(scratch);
	}
	const container = dirname(scratch);
	if (
		pending.stagingContainer &&
		sameDirectory(container, pending.stagingContainer)
	) {
		removeEmpty(container);
	}
}

function requireSameLink(path: string, recorded: LinkIdentity) {
	if (!sameLink(liveLink(path), recorded)) {
		throw new Error(`Skill link changed during reconciliation: ${path}`);
	}
}

function publishLink(
	directory: string,
	state: LinkState,
	change: Location & { target: string },
	boundary?: ObserveBoundary,
) {
	mkdirSync(dirname(change.folder), { recursive: true });
	folderEntry(dirname(change.folder));
	try {
		mkdirSync(change.folder);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
			throw error;
		}
	}
	const stat = folderEntry(change.folder);
	if (!stat) {
		throw new Error(`Skills folder disappeared: ${change.folder}`);
	}
	const privateState = realPathIfPresent(directory);
	const privateRoot =
		privateState && entry(privateState)?.dev === stat.dev
			? privateState
			: undefined;
	const container = join(
		privateRoot ?? change.folder,
		`.shepherd-link-${randomUUID()}`,
	);
	// A destination-mounted skills folder may have no other writable directory
	// on its filesystem. Keep uncertain stages in a reserved .git subtree of
	// our private scratch directory, without editing the project's own metadata.
	const scratch = privateRoot ? container : join(container, ".git");
	const staged = join(scratch, change.name);
	const pending: PendingLink = {
		folder: change.folder,
		folderIdentity: identity(stat),
		name: change.name,
		stage: staged,
	};
	saveJournal(directory, state, pending);
	boundary?.("intent");

	mkdirSync(container, { mode: 0o700 });
	if (scratch !== container) {
		const containerStat = folderEntry(container);
		if (!containerStat) {
			throw new Error(`Staging directory disappeared: ${container}`);
		}
		pending.stagingContainer = identity(containerStat);
		mkdirSync(scratch, { mode: 0o700 });
	}
	const scratchStat = folderEntry(scratch);
	if (!scratchStat) {
		throw new Error(`Staging directory disappeared: ${scratch}`);
	}
	pending.stagingDirectory = identity(scratchStat);
	saveJournal(directory, state, pending);
	symlinkSync(change.target, staged);
	boundary?.("unrecorded-stage");
	const link = liveLink(staged);
	if (!link || link.target !== change.target) {
		throw new Error(`Staged skill link changed: ${staged}`);
	}
	pending.link = link;
	saveJournal(directory, state, pending);
	boundary?.("stage");

	boundary?.("prepared");
	if (!sameFolder(pending)) {
		throw new Error(
			`Skills folder changed during reconciliation: ${pending.folder}`,
		);
	}
	requireSameLink(staged, link);
	publishSymlink(directory, staged, change.path);
	boundary?.("published");
	cleanStage(pending);
	boundary?.("unstaged");
	requireSameLink(change.path, link);
	return link;
}

type LinkWriter = {
	readonly state: LinkState;
	reconcile(
		requests: readonly FolderRequest[],
		options?: ReconcileOptions,
	): LinkPlan;
};

export function withLinkWriter<Result>(
	directory: string,
	run: (writer: LinkWriter) => Result,
	boundary?: ObserveBoundary,
): Result {
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	// SQLite holds the OS-backed writer lock. The ownership journal is separate so
	// it can be committed while this lock is held across filesystem operations.
	const lock = new DatabaseSync(join(directory, "writer.sqlite"), {
		timeout: 30_000,
	});
	try {
		lock.exec("BEGIN IMMEDIATE");
		waitForPublisher(directory);
		recoverCaseProbe(directory);
		let active = true;
		try {
			return run({
				get state() {
					return stateFromJournal(loadJournal(directory));
				},
				reconcile(requests, options = {}) {
					if (!active) {
						throw new Error("Link writer used outside its lock");
					}
					return reconcile(directory, requests, options, boundary);
				},
			});
		} finally {
			active = false;
		}
	} finally {
		lock.close();
	}
}

function reconcile(
	directory: string,
	requests: readonly FolderRequest[],
	options: ReconcileOptions,
	boundary?: ObserveBoundary,
) {
	const journal = loadJournal(directory);
	const old = stateFromJournal(journal);
	const plan = inspectLinks(old, requests, options.mode);
	const conflicts = plan.conflicts.length
		? plan.conflicts
		: requests.flatMap(({ folder, desired }) =>
				caseConflicts(directory, actualFolder(folder), desired.keys()),
			);
	if (conflicts.length) {
		throw new Error(
			`Conflicting skill paths:\n${[...new Set(conflicts)].join("\n")}`,
		);
	}
	options.preflight?.(plan);

	const folders = new Map(old.folders);
	for (const folder of folders.keys()) {
		if (realPathIfPresent(folder) === undefined) {
			folders.delete(folder);
		}
	}
	for (const [folder, current] of plan.managed) {
		folders.set(folder, new Map(current));
	}
	const state = {
		baseProfiles: options.baseProfiles ?? old.baseProfiles,
		folders,
	};
	if (journal.pending) {
		cleanStage(journal.pending);
	}
	if (JSON.stringify(journal) !== JSON.stringify(journalFor(state))) {
		saveJournal(directory, state);
	}

	for (const change of plan.changes) {
		if (actualFolder(change.folder) !== change.folder) {
			throw new Error(
				`Skills folder changed during reconciliation: ${change.folder}`,
			);
		}
		const links = folders.get(change.folder) ?? new Map<string, LinkIdentity>();
		switch (change.action) {
			case "remove":
				// The committed ownership record is sufficient intent for an unlink:
				// after interruption only an entry with that same identity is ours.
				requireSameLink(change.path, change.link);
				unlinkSync(change.path);
				boundary?.("removed");
				links.delete(change.name);
				break;
			case "adopt":
				requireSameLink(change.path, change.link);
				links.set(change.name, change.link);
				break;
			case "create":
				links.set(change.name, publishLink(directory, state, change, boundary));
				break;
		}
		if (links.size) {
			folders.set(change.folder, links);
		} else {
			folders.delete(change.folder);
		}
		saveJournal(directory, state);
		boundary?.("committed");
	}
	return plan;
}
