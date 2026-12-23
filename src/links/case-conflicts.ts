import { randomUUID } from "node:crypto";
import {
	closeSync,
	fstatSync,
	linkSync,
	mkdirSync,
	openSync,
	readdirSync,
	unlinkSync,
} from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import {
	destinationScratch,
	entry,
	folderEntry,
	type Identity,
	identity,
	liveLink,
	removeEmpty,
	removeOwnedEmpty,
	sameDirectory,
	sameIdentity,
	sameLink,
} from "./filesystem.ts";
import {
	loadJournal,
	type PendingProbe,
	type ProbeRecovery,
	saveProbe,
} from "./state.ts";

export function liveAliases(folder: string, names: Iterable<string>) {
	const aliases = new Map<string, string>();
	if (!folderEntry(folder)) {
		return aliases;
	}
	const spellings = new Set(readdirSync(folder));
	for (const name of names) {
		if (spellings.has(name)) {
			continue;
		}
		const live = liveLink(join(folder, name));
		if (!live) {
			continue;
		}
		// Let the destination resolve the spelling; Unicode casing in JS
		// does not necessarily match the filesystem's equivalence rules.
		const matches = [...spellings].filter((spelling) =>
			sameLink(liveLink(join(folder, spelling)), live),
		);
		if (matches.length !== 1) {
			throw new Error(
				`Cannot identify the directory entry for ${join(folder, name)}: ${matches.join(", ")}`,
			);
		}
		aliases.set(name, matches[0]);
	}
	return aliases;
}

function ownsMarkerLink(path: string, marker: Identity) {
	const stat = entry(path);
	return stat?.isFile() && sameIdentity(identity(stat), marker);
}

function unlinkMarkerLink(path: string, marker: Identity) {
	if (ownsMarkerLink(path, marker)) {
		unlinkSync(path);
	}
}

function cleanProbe(probe: PendingProbe) {
	const { path, parentIdentity, probeIdentity, names, marker, container } =
		probe;
	const root = container ? dirname(path) : path;
	if (!sameDirectory(dirname(root), parentIdentity)) {
		return;
	}
	if (container && !sameDirectory(root, container)) {
		return;
	}
	const ownsProbe = probeIdentity && sameDirectory(path, probeIdentity);
	if (ownsProbe && marker?.identity) {
		for (const name of names) {
			unlinkMarkerLink(join(path, name), marker.identity);
		}
	}
	if (marker) {
		// Old journals kept the marker in the same directory as the names.
		const scratch = container ? join(root, ".git") : path;
		const ownsScratch = container
			? marker.parentIdentity && sameDirectory(scratch, marker.parentIdentity)
			: ownsProbe;
		if (ownsScratch) {
			// A marker created before its identity was saved could have been
			// replaced. Preserve it in the reserved .git scratch directory.
			if (marker.identity) {
				unlinkMarkerLink(join(scratch, marker.name), marker.identity);
			}
			if (container) {
				removeEmpty(scratch);
			}
		}
	}
	if (ownsProbe) {
		removeEmpty(path);
	}
	if (container) {
		removeEmpty(root);
	}
}

function finishProbe(directory: string, probe: ProbeRecovery) {
	if (probe.path !== undefined) {
		cleanProbe(probe);
		removeOwnedEmpty(probe.scratchRoot);
	}
	removeOwnedEmpty(probe.provisional);
	saveProbe(directory);
}

export function recoverCaseProbe(directory: string) {
	const probe = loadJournal(directory).probe;
	if (probe) {
		finishProbe(directory, probe);
	}
}

export function caseConflicts(
	directory: string,
	folder: string,
	names: Iterable<string>,
) {
	// Live aliases and occupied paths were already checked by inspection.
	// Only names that are absent can collide with one another on creation.
	const candidates = [...names].filter((name) => !entry(join(folder, name)));
	if (candidates.length < 2) {
		return [];
	}

	let ancestor = folder;
	let parent = folderEntry(ancestor);
	while (!parent) {
		ancestor = dirname(ancestor);
		parent = folderEntry(ancestor);
	}
	let recovery: ProbeRecovery | undefined;
	try {
		let destination = destinationScratch(ancestor);
		if (destination.stat.dev !== parent.dev && ancestor !== folder) {
			// A fresh linked worktree may point to Git administration on a
			// different device. Probe below the first missing destination
			// component to inherit local lookup rules without publishing links.
			const path = join(ancestor, relative(ancestor, folder).split(sep)[0]);
			const provisional = {
				path,
				identity: identity(mkdirProbeDirectory(path, 0o777)),
			};
			recovery = { provisional };
			saveProbe(directory, recovery);
			destination = destinationScratch(path);
		}
		if (destination.stat.dev !== parent.dev) {
			throw new Error(
				`No real scratch directory on the destination filesystem: ${destination.path}`,
			);
		}
		const root = join(destination.path, `.shepherd-case-${randomUUID()}`);
		const probe = join(root, ".shepherd-case-entries");
		const scratch = join(root, ".git");
		const marker = { name: `.marker-${randomUUID()}` };
		const pending: PendingProbe = {
			path: probe,
			parentIdentity: identity(destination.stat),
			names: candidates,
			marker,
			scratchRoot: destination.created,
			provisional: recovery?.provisional,
		};
		recovery = pending;
		saveProbe(directory, pending);
		pending.container = identity(mkdirProbeDirectory(root));
		saveProbe(directory, pending);
		pending.probeIdentity = identity(mkdirProbeDirectory(probe));
		const markerParent = mkdirProbeDirectory(scratch);
		const source = join(scratch, marker.name);
		pending.marker = { ...marker, parentIdentity: identity(markerParent) };
		saveProbe(directory, pending);
		const descriptor = openSync(source, "wx", 0);
		try {
			pending.marker.identity = identity(
				fstatSync(descriptor, { bigint: true }),
			);
			saveProbe(directory, pending);
		} finally {
			closeSync(descriptor);
		}
		const markerIdentity = pending.marker.identity;
		const published: string[] = [];
		for (const name of candidates) {
			const path = join(probe, name);
			if (!ownsMarkerLink(source, markerIdentity)) {
				throw new Error(`Name probe marker changed: ${source}`);
			}
			try {
				linkSync(source, path);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
					throw error;
				}
				// Find the conflicting spelling by removing the links we
				// published until the new spelling no longer resolves.
				for (const earlier of published) {
					unlinkMarkerLink(join(probe, earlier), markerIdentity);
					if (!entry(path)) {
						return [join(folder, earlier), join(folder, name)];
					}
				}
				throw error;
			}
			published.push(name);
		}
		return [];
	} finally {
		if (recovery) {
			finishProbe(directory, recovery);
		}
	}
}

function mkdirProbeDirectory(path: string, mode = 0o700) {
	mkdirSync(path, { mode });
	const stat = folderEntry(path);
	if (!stat) {
		throw new Error(`Name probe directory disappeared: ${path}`);
	}
	return stat;
}
