import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
	entry,
	type Identity,
	identity,
	type LinkIdentity,
	liveLink,
	realPathIfPresent,
	sameIdentity,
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
	link?: LinkIdentity;
};

export type PendingProbe = {
	path: string;
	parentIdentity: Identity;
	probeIdentity?: Identity;
	names: string[];
	container?: Identity;
	marker?: { name: string; identity?: Identity; parentIdentity?: Identity };
};

type Journal = {
	version: 1;
	baseProfiles: readonly string[];
	folders: [string, [string, LinkIdentity][]][];
	pending?: PendingLink;
	probe?: PendingProbe;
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

export function saveProbe(directory: string, probe?: PendingProbe) {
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
	if (realPathIfPresent(pending.folder) !== pending.folder) {
		return false;
	}
	const stat = entry(pending.folder);
	return (
		stat?.isDirectory() && sameIdentity(identity(stat), pending.folderIdentity)
	);
}

export function stateFromJournal(journal: Journal) {
	const folders = new Map(
		journal.folders.map(([folder, links]) => [folder, new Map(links)]),
	);
	const pending = journal.pending;
	if (pending?.link && sameFolder(pending)) {
		const live = liveLink(join(pending.folder, pending.name));
		if (live && sameLink(live, pending.link)) {
			const links =
				folders.get(pending.folder) ?? new Map<string, LinkIdentity>();
			links.set(pending.name, live);
			folders.set(pending.folder, links);
		}
	}
	return { baseProfiles: journal.baseProfiles, folders };
}

export function readLinkState(directory: string): LinkState {
	return stateFromJournal(loadJournal(directory));
}
