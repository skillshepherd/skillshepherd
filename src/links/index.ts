import { randomUUID } from "node:crypto";
import { mkdirSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { caseConflicts } from "./case-conflicts.ts";
import {
	actualFolder,
	assertLinkName,
	assertTarget,
	entry,
	folderEntry,
	type Identity,
	identity,
	type LinkIdentity,
	liveLink,
	pointsTo,
	realPathIfPresent,
	sameIdentity,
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
		const names = new Set([
			...(recorded?.keys() ?? []),
			...request.desired.keys(),
		]);
		for (const name of [...names].sort()) {
			assertLinkName(name);
			const path = join(folder, name);
			const location = { folder, name, path };
			const wanted = request.desired.get(name);
			if (wanted !== undefined) {
				assertTarget(wanted);
			}
			const previous = recorded?.get(name);
			const live = liveLink(path);
			const owned =
				live && previous && sameLink(live, previous) ? live : undefined;
			const matches =
				wanted !== undefined && live && pointsTo(path, live, wanted);
			if (owned) {
				current.set(name, owned);
				if (!matches) {
					changes.push({ ...location, action: "remove", link: owned });
					if (wanted !== undefined && mode === "apply") {
						changes.push({ ...location, action: "create", target: wanted });
					}
				}
			} else if (wanted !== undefined) {
				if (matches && live) {
					changes.push({ ...location, action: "adopt", link: live });
				} else if (entry(path)) {
					conflicts.push(path);
				} else if (mode === "apply") {
					changes.push({ ...location, action: "create", target: wanted });
				}
			}
		}
	}
	return { changes, conflicts, managed };
}

function sameDirectory(path: string, recorded: Identity) {
	const stat = entry(path);
	return (
		stat?.isDirectory() &&
		sameIdentity(identity(stat), recorded) &&
		realPathIfPresent(path) === path
	);
}

function removeEmpty(path: string) {
	try {
		rmdirSync(path);
	} catch (error) {
		if (
			!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(
				(error as NodeJS.ErrnoException).code ?? "",
			)
		) {
			throw error;
		}
	}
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
				caseConflicts(actualFolder(folder), desired.keys()),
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
