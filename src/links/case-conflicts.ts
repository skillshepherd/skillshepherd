import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	caseKey,
	entry,
	folderEntry,
	identity,
	liveLink,
	removeEmpty,
	sameDirectory,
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
		// Inode identity alone can match two distinct hardlinked entries.
		if (group.length < 2 || spellings?.length !== 1) {
			continue;
		}
		const [spelling] = spellings;
		const link = liveLink(join(folder, spelling));
		if (link) {
			for (const name of group) {
				if (name !== spelling && sameLink(liveLink(join(folder, name)), link)) {
					aliases.set(name, spelling);
				}
			}
		}
	}
	return aliases;
}

function cleanProbe(probe: PendingProbe) {
	const { path, parentIdentity, probeIdentity, names } = probe;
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
		for (const name of names) {
			const child = join(path, name);
			if (entry(child)?.isDirectory()) {
				removeEmpty(child);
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
	// Empty directories inherit the destination's filesystem rules. The
	// probe never creates a skills folder or writes at a wanted skill path.
	const probe = join(ancestor, `.shepherd-case-${randomUUID()}`);
	if (entry(probe)) {
		throw new Error(`Name probe path already exists: ${probe}`);
	}
	const pending: PendingProbe = {
		path: probe,
		parentIdentity: identity(parent),
		names: candidates.flat(),
	};
	saveProbe(directory, pending);
	try {
		mkdirSync(probe, { mode: 0o700 });
	} catch (error) {
		saveProbe(directory);
		throw error;
	}
	const created = new Map<bigint, string>();
	const conflicts: string[] = [];
	try {
		const stat = folderEntry(probe);
		if (!stat) {
			throw new Error(`Name probe disappeared: ${probe}`);
		}
		pending.probeIdentity = identity(stat);
		saveProbe(directory, pending);
		for (const group of candidates) {
			for (const name of group) {
				const path = join(probe, name);
				try {
					mkdirSync(path);
				} catch (error) {
					const stat = entry(path);
					const earlier = stat && created.get(stat.ino);
					if (
						(error as NodeJS.ErrnoException).code !== "EEXIST" ||
						earlier === undefined
					) {
						throw error;
					}
					conflicts.push(join(folder, earlier), join(folder, name));
					continue;
				}
				const stat = folderEntry(path);
				if (!stat) {
					throw new Error(`Name probe disappeared: ${path}`);
				}
				created.set(stat.ino, name);
			}
		}
	} finally {
		cleanProbe(pending);
		saveProbe(directory);
	}
	return conflicts;
}
