import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	existingActualFolder,
	type Identity,
	type LinkIdentity,
	liveLink,
	type OwnedDirectory,
	sameDirectory,
	sameLink,
} from "./filesystem.ts";

export type LinkState = {
	baseProfiles: readonly string[];
	folders: ReadonlyMap<string, ReadonlyMap<string, LinkIdentity>>;
};

export type PendingLink = {
	folder: string;
	folderIdentity: Identity;
	name: string;
	stage: string;
	stagingDirectory?: Identity;
	stagingContainer?: Identity;
	scratchRoot?: OwnedDirectory;
	link?: LinkIdentity;
};

export type PendingProbe = {
	path: string;
	parentIdentity: Identity;
	probeIdentity?: Identity;
	names: string[];
	container?: Identity;
	scratchRoot?: OwnedDirectory;
	provisional?: OwnedDirectory;
	marker?: { name: string; identity?: Identity; parentIdentity?: Identity };
};

export type ProbeRecovery =
	PendingProbe | { path?: never; provisional: OwnedDirectory };

type Journal = {
	version: 1;
	baseProfiles: readonly string[];
	folders: [string, [string, LinkIdentity][]][];
	pending?: PendingLink;
	probe?: ProbeRecovery;
};

export function linkStateDirectory(home = homedir(), env = process.env) {
	const xdg = env.XDG_STATE_HOME;
	return join(
		xdg && isAbsolute(xdg) ? xdg : join(home, ".local", "state"),
		"skillshepherd",
	);
}

export function loadJournal(directory: string): Journal {
	const path = join(directory, "links.json");
	let contents: string;
	try {
		contents = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return { version: 1, baseProfiles: [], folders: [] };
		}
		throw error;
	}
	const journal: Journal = JSON.parse(contents);
	if (journal.version !== 1) {
		throw new Error(`Unsupported link state version in ${path}`);
	}
	return journal;
}

export function journalFor(state: LinkState, pending?: PendingLink): Journal {
	const folders: Journal["folders"] = [];
	for (const [folder, links] of state.folders) {
		if (links.size) {
			folders.push([
				folder,
				[...links].sort(([left], [right]) => left.localeCompare(right, "en")),
			]);
		}
	}
	folders.sort(([left], [right]) => left.localeCompare(right, "en"));
	return {
		version: 1,
		baseProfiles: state.baseProfiles,
		folders,
		pending,
	};
}

export function saveJournal(
	directory: string,
	state: LinkState,
	pending?: PendingLink,
) {
	writeJournal(directory, journalFor(state, pending));
}

export function saveProbe(directory: string, probe?: ProbeRecovery) {
	writeJournal(directory, { ...loadJournal(directory), probe });
}

function writeJournal(directory: string, journal: Journal) {
	const temporary = join(directory, "links.json.next");
	writeFileSync(temporary, `${JSON.stringify(journal)}\n`, {
		mode: 0o600,
	});
	renameSync(temporary, join(directory, "links.json"));
}

export function sameFolder(pending: PendingLink) {
	const actual = existingActualFolder(pending.folder);
	return actual !== undefined && sameDirectory(actual, pending.folderIdentity);
}

export function stateFromJournal(journal: Journal) {
	const folders = new Map<string, Map<string, LinkIdentity>>();
	for (const [folder, links] of journal.folders) {
		const actual = existingActualFolder(folder) ?? folder;
		const canonical = folders.get(actual) ?? new Map<string, LinkIdentity>();
		for (const [name, link] of links) {
			if (
				!canonical.has(name) ||
				sameLink(liveLink(join(actual, name)), link)
			) {
				canonical.set(name, link);
			}
		}
		folders.set(actual, canonical);
	}
	const pending = journal.pending;
	const actual = pending && existingActualFolder(pending.folder);
	if (
		pending?.link &&
		actual &&
		sameDirectory(actual, pending.folderIdentity)
	) {
		const live = liveLink(join(actual, pending.name));
		if (live && sameLink(live, pending.link)) {
			const links = folders.get(actual) ?? new Map<string, LinkIdentity>();
			links.set(pending.name, live);
			folders.set(actual, links);
		}
	}
	return { baseProfiles: journal.baseProfiles, folders };
}

export function readLinkState(directory: string): LinkState {
	return stateFromJournal(loadJournal(directory));
}
