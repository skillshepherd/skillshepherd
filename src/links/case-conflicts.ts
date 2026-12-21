import { mkdirSync, mkdtempSync, readdirSync, rmdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { entry, folderEntry } from "./filesystem.ts";

export function caseConflicts(folder: string, names: Iterable<string>) {
	const byCase = new Map<string, string[]>();
	for (const name of names) {
		const key = name.normalize("NFD").toUpperCase();
		const group = byCase.get(key) ?? [];
		group.push(name);
		byCase.set(key, group);
	}
	let candidates = [...byCase.values()].filter((group) => group.length > 1);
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
	while (!folderEntry(ancestor)) {
		ancestor = dirname(ancestor);
	}
	// Empty directories inherit the destination's filesystem rules. The
	// probe never creates a skills folder or writes at a wanted skill path.
	const probe = mkdtempSync(join(ancestor, ".shepherd-case-"));
	const created = new Map<bigint, string>();
	const conflicts: string[] = [];
	try {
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
		for (const name of created.values()) {
			rmdirSync(join(probe, name));
		}
		rmdirSync(probe);
	}
	return conflicts;
}
