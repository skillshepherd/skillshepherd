import { execFileSync } from "node:child_process";
import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	rmdirSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export type Identity = { device: string; inode: string };
export type OwnedDirectory = { path: string; identity: Identity };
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

function canonicalDirectory(path: string) {
	const stat = folderEntry(path);
	if (!stat) {
		return path;
	}
	const parent = dirname(path);
	const names = readdirSync(parent);
	if (names.includes(basename(path))) {
		return path;
	}
	const recorded = identity(stat);
	const matches = names
		.map((name) => join(parent, name))
		.filter((candidate) => {
			const live = entry(candidate);
			return live?.isDirectory() && sameIdentity(identity(live), recorded);
		});
	if (matches.length !== 1) {
		throw new Error(`Cannot identify the directory entry for ${path}`);
	}
	return matches[0];
}

export function actualFolder(path: string) {
	const parent = dirname(resolve(path));
	const root = realpathSync.native(dirname(parent));
	const actualParent = canonicalDirectory(join(root, basename(parent)));
	return canonicalDirectory(join(actualParent, basename(path)));
}

export function existingActualFolder(path: string) {
	try {
		const root = dirname(dirname(path));
		if (realPathIfPresent(root) !== root) {
			return undefined;
		}
		const actual = actualFolder(path);
		return folderEntry(actual) ? actual : undefined;
	} catch {
		// Old ownership records can refer to paths now missing or redirected.
		return undefined;
	}
}

export function destinationScratch(folder: string, device: bigint) {
	let path = join(folder, ".git");
	let stat = entry(path);
	let created: OwnedDirectory | undefined;
	if (!stat) {
		mkdirSync(path, { mode: 0o700 });
		stat = folderEntry(path);
		if (!stat) {
			throw new Error(`Scratch directory disappeared: ${path}`);
		}
		created = { path, identity: identity(stat) };
	} else if (stat.isFile()) {
		// A linked worktree has a .git file rather than a directory.
		path = execFileSync(
			"git",
			["-C", folder, "rev-parse", "--absolute-git-dir"],
			{
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
			},
		).replace(/\n$/, "");
		stat = folderEntry(path);
	}
	if (
		!stat?.isDirectory() ||
		stat.dev !== device ||
		realPathIfPresent(path) !== path
	) {
		throw new Error(
			`No real scratch directory on the destination filesystem: ${path}`,
		);
	}
	return { path, stat, created };
}

export function removeOwnedEmpty(directory: OwnedDirectory | undefined) {
	if (directory && sameDirectory(directory.path, directory.identity)) {
		removeEmpty(directory.path);
	}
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
