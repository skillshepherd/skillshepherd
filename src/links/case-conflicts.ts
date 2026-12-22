import { randomUUID } from "node:crypto";
import {
	linkSync,
	mkdirSync,
	readdirSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
	caseKey,
	entry,
	folderEntry,
	type Identity,
	identity,
	liveLink,
	removeEmpty,
	sameDirectory,
	sameIdentity,
	sameLink,
} from "./filesystem.ts";
import { loadJournal, type PendingProbe, saveProbe } from "./state.ts";

function namesByCase(names: Iterable<string>) {
	const byCase = new Map<string, string[]>();
	for (const name of names) {
		const key = caseKey(name);
		const group = byCase.get(key) ?? [];
		group.push(name);
		byCase.set(key, group);
	}
	return byCase;
}

export function liveAliases(folder: string, names: Iterable<string>) {
	const aliases = new Map<string, string>();
	const groups = namesByCase(names);
	if (
		![...groups.values()].some((group) => group.length > 1) ||
		!folderEntry(folder)
	) {
		return aliases;
	}
	const physical = namesByCase(readdirSync(folder));
	for (const [key, group] of groups) {
		const spellings = physical.get(key);
		if (group.length < 2 || !spellings) {
			continue;
		}
		const links = spellings.map((name) => ({
			name,
			link: liveLink(join(folder, name)),
		}));
		for (const name of group) {
			if (spellings.includes(name)) {
				continue;
			}
			const live = liveLink(join(folder, name));
			if (!live) {
				continue;
			}
			// A folding group can contain unrelated entries. Only use the
			// spelling if the lookup identifies one live directory entry.
			const matches = links.filter(({ link }) => sameLink(link, live));
			if (matches.length === 1) {
				aliases.set(name, matches[0].name);
			}
		}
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
	const { path, parentIdentity, probeIdentity, names, marker } = probe;
	if (
		!sameDirectory(dirname(path), parentIdentity) ||
		!entry(path)?.isDirectory()
	) {
		return;
	}
	if (probeIdentity) {
		if (!sameDirectory(path, probeIdentity)) {
			return;
		}
		if (marker) {
			const source = join(path, marker.name);
			if (marker.identity) {
				for (const name of names) {
					unlinkMarkerLink(join(path, name), marker.identity);
				}
				unlinkMarkerLink(source, marker.identity);
			} else {
				// The reserved marker can exist before its identity is recorded,
				// but no candidate link can have been published at that point.
				const stat = entry(source);
				if (
					stat?.isFile() &&
					(stat.mode & 0o7777n) === 0n &&
					stat.size === 0n &&
					stat.nlink === 1n
				) {
					unlinkSync(source);
				}
			}
		}
	}
	// Before recording the probe identity we might only have created the
	// empty directory at our reserved name.
	removeEmpty(path);
}

export function recoverCaseProbe(directory: string) {
	const probe = loadJournal(directory).probe;
	if (probe) {
		cleanProbe(probe);
		saveProbe(directory);
	}
}

export function caseConflicts(
	directory: string,
	folder: string,
	names: Iterable<string>,
) {
	let candidates = [...namesByCase(names).values()].filter(
		(group) => group.length > 1,
	);
	if (!candidates.length) {
		return [];
	}
	if (folderEntry(folder)) {
		const existing = new Set(readdirSync(folder));
		candidates = candidates.filter(
			(group) => !group.every((name) => existing.has(name)),
		);
		if (!candidates.length) {
			return [];
		}
	}

	let ancestor = folder;
	let parent = folderEntry(ancestor);
	while (!parent) {
		ancestor = dirname(ancestor);
		parent = folderEntry(ancestor);
	}
	// Probe within the destination filesystem, away from wanted skill paths.
	const probe = join(ancestor, `.shepherd-case-${randomUUID()}`);
	if (entry(probe)) {
		throw new Error(`Name probe path already exists: ${probe}`);
	}
	const marker: NonNullable<PendingProbe["marker"]> = {
		name: `.marker-${randomUUID()}`,
	};
	const pending: PendingProbe = {
		path: probe,
		parentIdentity: identity(parent),
		names: candidates.flat(),
		marker,
	};
	saveProbe(directory, pending);
	try {
		mkdirSync(probe, { mode: 0o700 });
	} catch (error) {
		saveProbe(directory);
		throw error;
	}
	const conflicts: string[] = [];
	try {
		const stat = folderEntry(probe);
		if (!stat) {
			throw new Error(`Name probe disappeared: ${probe}`);
		}
		pending.probeIdentity = identity(stat);
		saveProbe(directory, pending);
		const source = join(probe, marker.name);
		writeFileSync(source, "", { flag: "wx", mode: 0 });
		const markerStat = entry(source);
		if (!markerStat?.isFile()) {
			throw new Error(`Name probe marker disappeared: ${source}`);
		}
		const markerIdentity = identity(markerStat);
		marker.identity = markerIdentity;
		saveProbe(directory, pending);
		for (const group of candidates) {
			for (const [index, name] of group.entries()) {
				const path = join(probe, name);
				if (!ownsMarkerLink(source, markerIdentity)) {
					throw new Error(`Name probe marker changed: ${source}`);
				}
				// Publish one spelling at a time; any later spelling that
				// resolves to this inode aliases it on this filesystem.
				linkSync(source, path);
				for (const other of group.slice(index + 1)) {
					if (ownsMarkerLink(join(probe, other), markerIdentity)) {
						conflicts.push(join(folder, name), join(folder, other));
					}
				}
				unlinkMarkerLink(path, markerIdentity);
			}
		}
	} finally {
		cleanProbe(pending);
		saveProbe(directory);
	}
	return conflicts;
}
