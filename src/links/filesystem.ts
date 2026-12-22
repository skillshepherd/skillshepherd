import { lstatSync, readlinkSync, realpathSync, rmdirSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type Identity = { device: string; inode: string };
export type LinkIdentity = Identity & { modified: string; target: string };

export function entry(path: string) {
	return lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

export function identity(
	stat: NonNullable<ReturnType<typeof entry>>,
): Identity {
	return {
		device: stat.dev.toString(),
		inode: stat.ino.toString(),
	};
}

export function sameIdentity(actual: Identity | undefined, recorded: Identity) {
	return actual?.device === recorded.device && actual.inode === recorded.inode;
}

export function sameDirectory(path: string, recorded: Identity) {
	const stat = entry(path);
	return (
		stat?.isDirectory() &&
		sameIdentity(identity(stat), recorded) &&
		realPathIfPresent(path) === path
	);
}

export function removeEmpty(path: string) {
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

export function caseKey(name: string) {
	return name.normalize("NFD").toUpperCase();
}

export function liveLink(path: string): LinkIdentity | undefined {
	const stat = entry(path);
	if (stat?.isSymbolicLink()) {
		try {
			return {
				...identity(stat),
				modified: stat.mtimeNs.toString(),
				target: readlinkSync(path),
			};
		} catch (error) {
			if (
				!["ENOENT", "EINVAL"].includes(
					(error as NodeJS.ErrnoException).code ?? "",
				)
			) {
				throw error;
			}
		}
	}
}

export function sameLink(
	actual: LinkIdentity | undefined,
	recorded: LinkIdentity,
) {
	return (
		actual?.target === recorded.target &&
		actual.modified === recorded.modified &&
		sameIdentity(actual, recorded)
	);
}

export function realPathIfPresent(path: string): string | undefined {
	try {
		return realpathSync.native(path);
	} catch (error) {
		if (
			!["ENOENT", "ENOTDIR", "ELOOP"].includes(
				(error as NodeJS.ErrnoException).code ?? "",
			)
		) {
			throw error;
		}
	}
}

export function folderEntry(path: string) {
	const stat = entry(path);
	if (stat && !stat.isDirectory()) {
		throw new Error(`Not a real directory: ${path}`);
	}
	return stat;
}

export function actualFolder(path: string) {
	const parent = dirname(resolve(path));
	const root = realpathSync.native(dirname(parent));
	const actualParent = join(root, basename(parent));
	const folder = join(actualParent, basename(path));
	folderEntry(actualParent);
	folderEntry(folder);
	return folder;
}

export function pointsTo(path: string, live: LinkIdentity, wanted: string) {
	return (realPathIfPresent(path) ?? live.target) === wanted;
}

export function assertLinkName(name: string) {
	if (
		!name ||
		name === "." ||
		name === ".." ||
		basename(name) !== name ||
		name.includes("\0")
	) {
		throw new Error(`Invalid skill link name: ${JSON.stringify(name)}`);
	}
}

export function assertTarget(target: string) {
	if (!isAbsolute(target) || target.includes("\0")) {
		throw new Error(`Invalid skill target: ${JSON.stringify(target)}`);
	}
}
