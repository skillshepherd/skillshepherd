import assert from "node:assert/strict";
import childProcess, { spawn } from "node:child_process";
import { once } from "node:events";
import fs, {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
	inspectLinks,
	readLinkState,
	withLinkWriter,
} from "../src/links/index.ts";
import { createFixture } from "./support/fixture.mjs";

const linksModule = new URL("../src/links/index.ts", import.meta.url).href;

function setup(t) {
	const fixture = createFixture(t);
	const root = realpathSync.native(fixture.root);
	const project = realpathSync.native(fixture.project);
	const home = realpathSync.native(fixture.home);
	const { env } = fixture;
	const state = join(env.XDG_STATE_HOME, "skillshepherd");
	const first = join(project, ".claude", "skills");
	const second = join(project, ".agents", "skills");
	const one = join(root, "first", "demo");
	const two = join(root, "second", "demo");
	for (const source of [one, two]) {
		mkdirSync(dirname(source));
		mkdirSync(source, { mode: 0o555 });
	}
	const requests = (desired = []) => [
		{ folder: first, desired: new Map(desired) },
		{ folder: second, desired: new Map(desired) },
	];
	const reconcile = (desired = [], options) =>
		withLinkWriter(state, (writer) =>
			writer.reconcile(requests(desired), options),
		);
	return {
		root,
		project,
		home,
		state,
		first,
		second,
		one,
		two,
		requests,
		reconcile,
		run: fixture.run,
	};
}

function missing(path) {
	assert.throws(() => lstatSync(path), { code: "ENOENT" });
}

function identity(path) {
	const { ino, dev, ctimeNs, birthtimeNs } = lstatSync(path, { bigint: true });
	return { ino, dev, ctimeNs, birthtimeNs };
}

function child(t, state, folder, desire, barrier, options = {}) {
	const processArgs = JSON.stringify({
		state,
		folder,
		desire,
		barrier,
		options,
	});
	const source = `
		import { withLinkWriter } from ${JSON.stringify(linksModule)};
		import { readSync, writeSync } from "node:fs";
		const { state, folder, desire, barrier, options } = JSON.parse(process.argv[1]);
		writeSync(1, "ready\\n");
		withLinkWriter(state, writer => {
			writeSync(1, "entered\\n");
			writer.reconcile([{ folder, desired: new Map(desire) }], options);
		}, point => {
			if (point === barrier) {
				writeSync(1, "paused\\n");
				readSync(0, Buffer.alloc(1));
			}
		});
		writeSync(1, "done\\n");
	`;
	const process = spawn(globalThis.process.execPath, [
		"--input-type=module",
		"-e",
		source,
		processArgs,
	]);
	t.after(() => process.kill("SIGKILL"));
	const exited = once(process, "close");
	const lines = createInterface({ input: process.stdout })[
		Symbol.asyncIterator
	]();
	let stderr = "";
	process.stderr.setEncoding("utf8").on("data", (chunk) => {
		stderr += chunk;
	});
	return {
		async line(expected) {
			assert.equal((await lines.next()).value, expected, stderr);
		},
		async kill() {
			assert.equal(process.kill("SIGKILL"), true);
			assert.deepEqual(await exited, [null, "SIGKILL"]);
		},
		resume() {
			process.stdin.end("x");
		},
		async success() {
			assert.deepEqual(await exited, [0, null], stderr);
		},
	};
}

test("preflights both skills folders and all conflicts before changing either", (t) => {
	const f = setup(t);
	const wanted = [["demo", f.one]];
	mkdirSync(f.second, { recursive: true });
	const occupied = join(f.second, "demo");
	mkdirSync(occupied);
	assert.throws(
		() => f.reconcile(wanted),
		(error) => error.message.includes(occupied),
	);
	missing(f.first);
	assert.equal(lstatSync(occupied).isDirectory(), true);

	rmSync(occupied, { recursive: true });
	rmSync(f.second, { recursive: true });
	symlinkSync(f.root, f.second);
	assert.throws(
		() => f.reconcile(wanted),
		(error) => error.message.includes(f.second),
	);
	missing(f.first);
	unlinkSync(f.second);

	const failure = new Error("tracked path");
	assert.throws(
		() =>
			f.reconcile(wanted, {
				preflight(plan) {
					assert.deepEqual(
						plan.changes.map(({ path }) => path),
						[join(f.first, "demo"), join(f.second, "demo")],
					);
					throw failure;
				},
			}),
		failure,
	);
	missing(f.first);
	missing(f.second);
});

test("adopts exact wanted links and preserves unrelated files, folders and dangling links", (t) => {
	const f = setup(t);
	mkdirSync(f.first, { recursive: true });
	const path = join(f.first, "demo");
	const relativeTarget = relative(f.first, f.one);
	symlinkSync(relativeTarget, path);
	const adopted = identity(path);
	const file = join(f.first, "file");
	const directory = join(f.first, "directory");
	const dangling = join(f.first, "dangling");
	writeFileSync(file, "existing");
	mkdirSync(directory);
	symlinkSync("absent", dangling);

	f.reconcile([["demo", f.one]]);
	assert.deepEqual(identity(path), adopted);
	assert.equal(readlinkSync(path), relativeTarget);
	assert.equal(readlinkSync(join(f.second, "demo")), f.one);
	f.reconcile([["demo", f.one]]);
	assert.deepEqual(identity(path), adopted);

	f.reconcile([]);
	missing(path);
	missing(join(f.second, "demo"));
	assert.equal(readFileSync(file, "utf8"), "existing");
	assert.equal(lstatSync(directory).isDirectory(), true);
	assert.equal(readlinkSync(dangling), "absent");
});

test("a replacement is unmanaged even if its raw target matches the old record", (t) => {
	const f = setup(t);
	f.reconcile([["demo", f.one]]);
	const path = join(f.first, "demo");
	renameSync(path, join(f.first, "moved-by-owner"));
	symlinkSync(f.one, path);
	const replacement = identity(path);
	f.reconcile([]);
	assert.deepEqual(identity(path), replacement);
	assert.equal(readlinkSync(join(f.first, "moved-by-owner")), f.one);
	missing(join(f.second, "demo"));

	assert.throws(
		() => f.reconcile([["demo", f.two]]),
		(error) => error.message.includes(path),
	);
	missing(join(f.second, "demo"));
	f.reconcile([["demo", f.one]]);
	assert.deepEqual(identity(path), replacement);
	f.reconcile([]);
	missing(path);
});

test("a dangling or differently resolving symlink at a wanted path blocks both folders", (t) => {
	const f = setup(t);
	mkdirSync(f.second, { recursive: true });
	const path = join(f.second, "demo");
	symlinkSync("absent", path);
	assert.throws(
		() => f.reconcile([["demo", f.one]]),
		(error) => error.message.includes(path),
	);
	assert.equal(readlinkSync(path), "absent");
	missing(f.first);

	unlinkSync(path);
	symlinkSync(f.two, join(dirname(f.one), "alias"));
	symlinkSync(`${dirname(f.one)}/alias/../demo`, path);
	assert.equal(realpathSync.native(path), f.two);
	assert.throws(
		() => f.reconcile([["demo", f.one]]),
		(error) => error.message.includes(path),
	);
	assert.equal(realpathSync.native(path), f.two);
	missing(f.first);
});

test("a path that appears after preflight is not overwritten", (t) => {
	const f = setup(t);
	const path = join(f.first, "demo");
	assert.throws(
		() =>
			withLinkWriter(
				f.state,
				(writer) => {
					writer.reconcile(f.requests([["demo", f.one]]));
				},
				(point) => {
					if (point === "prepared") {
						writeFileSync(path, "appeared after preflight");
					}
				},
			),
		(error) => error.message.includes(path),
	);
	assert.equal(readFileSync(path, "utf8"), "appeared after preflight");
	missing(f.second);
	f.reconcile([]);
	assert.deepEqual(readdirSync(f.first), ["demo"]);
});

test("macOS publication cannot overwrite a file arriving at the publication syscall", (t) => {
	const f = setup(t);
	const path = join(f.first, "demo");
	const platform = Object.getOwnPropertyDescriptor(process, "platform");
	const rename = fs.renameSync;
	const exec = childProcess.execFileSync;
	let published = false;
	function insertFile() {
		published = true;
		writeFileSync(path, "owner's file", { flag: "wx" });
	}
	t.mock.method(fs, "renameSync", (from, to) => {
		if (to === path) {
			insertFile();
		}
		return rename(from, to);
	});
	t.mock.method(childProcess, "execFileSync", (command, args, options) => {
		if (command === "/bin/ln" && !published) {
			insertFile();
		}
		return exec(command, args, options);
	});
	try {
		Object.defineProperty(process, "platform", { value: "darwin" });
		syncBuiltinESMExports();
		assert.throws(
			() => f.reconcile([["demo", f.one]]),
			(error) => error.message.includes(path),
		);
		assert.equal(published, true);
		assert.equal(readFileSync(path, "utf8"), "owner's file");
		missing(f.second);

		unlinkSync(path);
		f.reconcile([["demo", f.one]]);
		assert.equal(readlinkSync(path), f.one);
		assert.equal(readlinkSync(join(f.second, "demo")), f.one);
	} finally {
		Object.defineProperty(process, "platform", platform);
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("a macOS writer waits for an inherited publisher descriptor before reconciling", {
	timeout: 15_000,
}, async (t) => {
	const f = setup(t);
	mkdirSync(f.state, { recursive: true });
	const fifo = join(f.state, "publisher.fifo");
	childProcess.execFileSync("/usr/bin/mkfifo", [fifo]);
	const { O_RDONLY, O_WRONLY, O_NONBLOCK } = fs.constants;
	const reader = fs.openSync(fifo, O_RDONLY | O_NONBLOCK);
	const writer = fs.openSync(fifo, O_WRONLY | O_NONBLOCK);
	const holder = spawn(
		process.execPath,
		[
			"--input-type=module",
			"-e",
			'import { readSync } from "node:fs"; readSync(0, Buffer.alloc(1));',
		],
		{ stdio: ["pipe", "ignore", "inherit", writer] },
	);
	fs.closeSync(writer);
	fs.closeSync(reader);
	t.after(() => holder.kill("SIGKILL"));
	const holderExited = once(holder, "close");

	const source = `
		import fs from "node:fs";
		import { syncBuiltinESMExports } from "node:module";
		import { withLinkWriter } from ${JSON.stringify(linksModule)};
		Object.defineProperty(process, "platform", { value: "darwin" });
		const read = fs.readSync;
		let reported = false;
		fs.readSync = (...args) => {
			try {
				return read(...args);
			} catch (error) {
				if (error.code === "EAGAIN" && !reported) {
					reported = true;
					fs.writeSync(1, "waiting\\n");
				}
				throw error;
			}
		};
		syncBuiltinESMExports();
		const [state, folder, target] = process.argv.slice(1);
		withLinkWriter(state, writer => writer.reconcile([{folder, desired: new Map([["demo", target]])}]));
	`;
	const waiter = spawn(
		process.execPath,
		["--input-type=module", "-e", source, f.state, f.first, f.one],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	t.after(() => waiter.kill("SIGKILL"));
	const waiterExited = once(waiter, "close");
	const lines = createInterface({ input: waiter.stdout })[
		Symbol.asyncIterator
	]();
	assert.equal((await lines.next()).value, "waiting");
	missing(f.first);
	holder.stdin.end("x");
	assert.deepEqual(await holderExited, [0, null]);
	assert.deepEqual(await waiterExited, [0, null]);
	assert.equal(readlinkSync(join(f.first, "demo")), f.one);
});

test("preflight reports case-equivalent wanted names before creating skills folders", (t) => {
	const f = setup(t);
	const link = fs.linkSync;
	let caseInsensitiveLookups = 0;
	t.mock.method(fs, "linkSync", (source, path) => {
		if (basename(dirname(path)).startsWith(".shepherd-case-")) {
			caseInsensitiveLookups++;
			return link(source, join(dirname(path), basename(path).toLowerCase()));
		}
		return link(source, path);
	});
	const unlink = fs.unlinkSync;
	t.mock.method(fs, "unlinkSync", (path) =>
		unlink(
			basename(dirname(path)).startsWith(".shepherd-case-")
				? join(dirname(path), basename(path).toLowerCase())
				: path,
		),
	);
	const stat = fs.lstatSync;
	t.mock.method(fs, "lstatSync", (path, options) =>
		stat(
			basename(dirname(path)).startsWith(".shepherd-case-")
				? join(dirname(path), basename(path).toLowerCase())
				: path,
			options,
		),
	);
	try {
		syncBuiltinESMExports();
		assert.throws(
			() =>
				f.reconcile([
					["Demo", f.one],
					["demo", f.two],
				]),
			(error) =>
				error.message.includes("Demo") && error.message.includes("demo"),
		);
		assert.ok(caseInsensitiveLookups >= 2);
		missing(f.first);
		missing(f.second);
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("distinct case variants can coexist on a destination that supports them", (t) => {
	const f = setup(t);
	const probe = join(f.root, "case-Probe");
	writeFileSync(probe, "");
	const wanted = [
		["Demo", f.one],
		["demo", f.two],
	];
	if (lstatSync(join(f.root, "case-probe"), { throwIfNoEntry: false })) {
		assert.throws(() => f.reconcile(wanted), /Conflicting skill paths/);
		missing(f.first);
		missing(f.second);
		return;
	}
	f.reconcile(wanted);
	for (const folder of [f.first, f.second]) {
		assert.equal(readlinkSync(join(folder, "Demo")), f.one);
		assert.equal(readlinkSync(join(folder, "demo")), f.two);
	}
});

function killDuringCaseProbe(
	f,
	wanted,
	point = "candidate",
	offDeviceAdmin = "",
) {
	const source = `
		import fs from "node:fs";
		import { basename, dirname } from "node:path";
		import { syncBuiltinESMExports } from "node:module";
		import { withLinkWriter } from ${JSON.stringify(linksModule)};
		const [state, folder, desire, point, offDeviceAdmin] = process.argv.slice(1);
		const stat = fs.lstatSync;
		fs.lstatSync = (path, options) => {
			const result = stat(path, options);
			if (path === offDeviceAdmin && result) result.dev = -1n;
			return result;
		};
		const mkdir = fs.mkdirSync;
		fs.mkdirSync = (path, options) => {
			const name = basename(path);
			if (point === "before-scratch" && name === ".git") {
				process.kill(process.pid, "SIGKILL");
			}
			const result = mkdir(path, options);
			if ((point === "root" && (name === ".git" || (name.startsWith(".shepherd-case-") && name !== ".shepherd-case-entries"))) ||
				(point === "entries" && name === ".shepherd-case-entries")) {
				process.kill(process.pid, "SIGKILL");
			}
			return result;
		};
		const link = fs.linkSync;
		fs.linkSync = (source, path) => {
			const result = link(source, path);
			if (point === "candidate" && basename(dirname(path)).startsWith(".shepherd-case-")) {
				process.kill(process.pid, "SIGKILL");
			}
			return result;
		};
		function afterMarkerCreation(path) {
			if (point === "marker" && basename(path).startsWith(".marker-")) {
				process.kill(process.pid, "SIGKILL");
			}
		}
		for (const name of ["openSync", "writeFileSync"]) {
			const syscall = fs[name];
			fs[name] = (path, ...args) => {
				const result = syscall(path, ...args);
				afterMarkerCreation(path);
				return result;
			};
		}
		syncBuiltinESMExports();
		withLinkWriter(state, writer => writer.reconcile([
			{ folder, desired: new Map(JSON.parse(desire)) },
		]));
	`;
	const killed = f.run(process.execPath, [
		"--input-type=module",
		"-e",
		source,
		f.state,
		f.first,
		JSON.stringify(wanted),
		point,
		offDeviceAdmin,
	]);
	assert.equal(killed.signal, "SIGKILL", killed.stderr);
	missing(f.first);
}

function separateGitAdministration(f) {
	const admin = join(f.root, "git-admin");
	const git = f.run("git", ["init", "-q", "--separate-git-dir", admin]);
	assert.equal(git.status, 0, git.stderr);
	return admin;
}

for (const foldsCase of [false, true]) {
	test(`a fresh worktree with off-device Git administration ${foldsCase ? "rejects case aliases before activation" : "applies distinct names"}`, (t) => {
		const f = setup(t);
		const admin = separateGitAdministration(f);
		const gitFile = join(f.project, ".git");
		const originalGitFile = identity(gitFile);
		const stat = fs.lstatSync;
		const link = fs.linkSync;
		const unlink = fs.unlinkSync;
		function lookup(path) {
			return foldsCase && basename(dirname(path)) === ".shepherd-case-entries"
				? join(dirname(path), basename(path).toLowerCase())
				: path;
		}
		t.mock.method(fs, "lstatSync", (path, options) => {
			const result = stat(lookup(path), options);
			if (path === admin && result) {
				result.dev = -1n;
			}
			return result;
		});
		t.mock.method(fs, "linkSync", (source, path) => link(source, lookup(path)));
		t.mock.method(fs, "unlinkSync", (path) => unlink(lookup(path)));
		try {
			syncBuiltinESMExports();
			if (foldsCase) {
				assert.throws(
					() =>
						f.reconcile([
							["Demo", f.one],
							["demo", f.two],
						]),
					/Conflicting skill paths:[\s\S]*Demo[\s\S]*demo/,
				);
				missing(dirname(f.first));
				missing(dirname(f.second));
				assert.equal(readLinkState(f.state).folders.size, 0);
			} else {
				f.reconcile(
					[
						["first", f.one],
						["second", f.two],
					],
					{
						preflight() {
							missing(dirname(f.first));
							missing(dirname(f.second));
						},
					},
				);
				for (const folder of [f.first, f.second]) {
					assert.equal(readlinkSync(join(folder, "first")), f.one);
					assert.equal(readlinkSync(join(folder, "second")), f.two);
				}
				f.reconcile([]);
			}
			assert.deepEqual(identity(gitFile), originalGitFile);
			assert.deepEqual(
				readdirSync(admin).filter((name) => name.startsWith(".shepherd-")),
				[],
			);
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
	});
}

for (const [point, replaced] of [
	["before-scratch", false],
	["candidate", false],
	["candidate", true],
]) {
	test(`off-device probe recovery at ${point} ${replaced ? "preserves a replacement agent directory" : "removes its recorded provisional agent directory"}`, (t) => {
		const f = setup(t);
		const admin = separateGitAdministration(f);
		killDuringCaseProbe(
			f,
			[
				["first", f.one],
				["second", f.two],
			],
			point,
			admin,
		);
		const provisional = dirname(f.first);
		assert.ok(lstatSync(provisional).isDirectory());
		if (replaced) {
			renameSync(provisional, join(f.root, "moved-provisional"));
			mkdirSync(provisional);
			writeFileSync(join(provisional, "owner"), "preserve");
		}
		const prior = identity(provisional);

		f.reconcile([]);
		if (replaced) {
			assert.deepEqual(identity(provisional), prior);
			assert.equal(
				readFileSync(join(provisional, "owner"), "utf8"),
				"preserve",
			);
		} else {
			missing(provisional);
			const clean = f.run("git", ["clean", "-nd"]);
			assert.equal(clean.status, 0, clean.stderr);
			assert.equal(clean.stdout, "");
		}
	});
}

test("an off-device probe does not remove a directory that wins its scratch name", (t) => {
	const f = setup(t);
	const admin = separateGitAdministration(f);
	const stat = fs.lstatSync;
	const mkdir = fs.mkdirSync;
	let collision;
	let before;
	t.mock.method(fs, "lstatSync", (path, options) => {
		const result = stat(path, options);
		if (path === admin && result) {
			result.dev = -1n;
		}
		return result;
	});
	t.mock.method(fs, "mkdirSync", (path, options) => {
		if (basename(path).startsWith(".shepherd-case-") && !collision) {
			mkdir(path, options);
			collision = path;
			before = identity(path);
		}
		return mkdir(path, options);
	});
	try {
		syncBuiltinESMExports();
		const wanted = [
			["first", f.one],
			["second", f.two],
		];
		assert.throws(() => f.reconcile(wanted), { code: "EEXIST" });
		assert.deepEqual(identity(collision), before);
		missing(f.first);
		missing(f.second);

		f.reconcile(wanted);
		f.reconcile([]);
		assert.deepEqual(identity(collision), before);
		const status = f.run("git", [
			"status",
			"--porcelain",
			"--untracked-files=all",
		]);
		assert.equal(status.status, 0, status.stderr);
		assert.equal(status.stdout, "");
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("probe recovery preserves a replacement at an unrecorded marker path", (t) => {
	const f = setup(t);
	assert.equal(f.run("git", ["init", "-q"]).status, 0);
	const wanted = [
		["Demo", f.one],
		["demo", f.two],
	];
	killDuringCaseProbe(f, wanted, "marker");
	const { probe } = JSON.parse(
		readFileSync(join(f.state, "links.json"), "utf8"),
	);
	assert.equal(probe.marker.identity, undefined);
	const scratch = probe.container
		? join(dirname(probe.path), ".git")
		: probe.path;
	const marker = join(scratch, probe.marker.name);
	renameSync(marker, join(f.root, "original-marker"));
	writeFileSync(marker, "", { mode: 0 });
	const replacement = identity(marker);

	f.reconcile([["demo", f.one]]);
	assert.equal(readlinkSync(join(f.first, "demo")), f.one);
	f.reconcile([]);
	assert.deepEqual(identity(marker), replacement);
	assert.equal(
		JSON.parse(readFileSync(join(f.state, "links.json"), "utf8")).probe,
		undefined,
	);
	assert.equal(readLinkState(f.state).folders.size, 0);
	const status = f.run("git", [
		"status",
		"--porcelain",
		"--untracked-files=all",
	]);
	assert.equal(status.status, 0, status.stderr);
	assert.equal(status.stdout, "");
});

test("a writer killed during a case probe leaves no probe after retry", (t) => {
	const f = setup(t);
	assert.equal(f.run("git", ["init", "-q"]).status, 0);
	const wanted = [
		["Demo", f.one],
		["demo", f.two],
	];
	killDuringCaseProbe(f, wanted);
	const { probe } = JSON.parse(
		readFileSync(join(f.state, "links.json"), "utf8"),
	);
	if (lstatSync(join(f.project, ".GIT"), { throwIfNoEntry: false })) {
		assert.throws(() => f.reconcile(wanted), /Conflicting skill paths/);
	} else {
		f.reconcile(wanted);
	}
	f.reconcile([]);
	const clean = f.run("git", ["clean", "-nd"]);
	assert.equal(clean.status, 0, clean.stderr);
	assert.doesNotMatch(clean.stdout, /\.shepherd-case-/);
	missing(dirname(probe.path));
	assert.deepEqual(
		readdirSync(f.project).filter((name) => name.startsWith(".shepherd-case-")),
		[],
	);
});

for (const point of ["root", "entries"]) {
	test(`a writer killed creating the probe ${point} leaves no untracked probe after retry`, (t) => {
		const f = setup(t);
		assert.equal(f.run("git", ["init", "-q"]).status, 0);
		const wanted = [
			["Demo", f.one],
			["demo", f.two],
		];
		killDuringCaseProbe(f, wanted, point);
		if (lstatSync(join(f.project, ".GIT"), { throwIfNoEntry: false })) {
			assert.throws(() => f.reconcile(wanted), /Conflicting skill paths/);
		} else {
			f.reconcile(wanted);
			assert.equal(readlinkSync(join(f.first, "Demo")), f.one);
			assert.equal(readlinkSync(join(f.first, "demo")), f.two);
		}
		f.reconcile([]);
		assert.equal(readLinkState(f.state).folders.size, 0);
		const clean = f.run("git", ["clean", "-nd"]);
		assert.equal(clean.status, 0, clean.stderr);
		assert.doesNotMatch(clean.stdout, /\.shepherd-case-/);
	});
}

test("probe recovery preserves a replacement for an unrecorded scratch directory", (t) => {
	const f = setup(t);
	assert.equal(f.run("git", ["init", "-q"]).status, 0);
	killDuringCaseProbe(
		f,
		[
			["Demo", f.one],
			["demo", f.two],
		],
		"root",
	);
	const { probe } = JSON.parse(
		readFileSync(join(f.state, "links.json"), "utf8"),
	);
	assert.equal(probe.container, undefined);
	const path = dirname(probe.path);
	renameSync(path, join(f.root, "original-probe"));
	mkdirSync(path);
	const replacement = identity(path);

	f.reconcile([]);
	assert.deepEqual(identity(path), replacement);
	const clean = f.run("git", ["clean", "-nd"]);
	assert.equal(clean.status, 0, clean.stderr);
	assert.equal(clean.stdout, "");
});

for (const kind of ["directory", "file"]) {
	test(`probe recovery preserves a replacement ${kind} at a probe entry`, (t) => {
		const f = setup(t);
		const wanted = [
			["Demo", f.one],
			["demo", f.two],
		];
		killDuringCaseProbe(f, wanted);
		const { probe } = JSON.parse(
			readFileSync(join(f.state, "links.json"), "utf8"),
		);
		const root = dirname(probe.path);
		assert.ok(basename(root).startsWith(".shepherd-case-"));
		assert.equal(lstatSync(root).isDirectory(), true);
		const path = join(probe.path, "Demo");
		renameSync(path, join(f.root, "moved-probe-entry"));
		if (kind === "directory") {
			mkdirSync(path);
		} else {
			writeFileSync(path, "", { mode: 0 });
		}
		const replacement = identity(path);

		f.reconcile([]);
		assert.deepEqual(identity(path), replacement);
		assert.deepEqual(readdirSync(dirname(path)), ["Demo"]);
	});
}

for (const switchTarget of [false, true]) {
	test(`a case-only alias ${switchTarget ? "can change the target" : "keeps the existing link"}`, (t) => {
		const f = setup(t);
		f.reconcile([["demo", f.one]]);
		const original = identity(join(f.first, "demo"));
		const stat = fs.lstatSync;
		function lookup(path) {
			if (
				[f.first, f.second].includes(dirname(path)) &&
				["Demo", "demo"].includes(basename(path)) &&
				!stat(path, { throwIfNoEntry: false })
			) {
				const name = basename(path) === "Demo" ? "demo" : "Demo";
				return join(dirname(path), name);
			}
			return path;
		}
		const readlink = fs.readlinkSync;
		const realpath = fs.realpathSync.native;
		const unlink = fs.unlinkSync;
		t.mock.method(fs, "lstatSync", (path, options) =>
			stat(lookup(path), options),
		);
		t.mock.method(fs, "readlinkSync", (path) => readlink(lookup(path)));
		t.mock.method(fs.realpathSync, "native", (path) => realpath(lookup(path)));
		t.mock.method(fs, "unlinkSync", (path) => unlink(lookup(path)));
		try {
			syncBuiltinESMExports();
			const target = switchTarget ? f.two : f.one;
			const wanted = [["Demo", target]];
			f.reconcile(wanted);
			const path = join(f.first, "Demo");
			assert.equal(readlinkSync(path), target);
			if (!switchTarget) {
				assert.deepEqual(identity(path), original);
			}
			const stable = identity(path);
			const state = readLinkState(f.state);
			const plan = inspectLinks(state, f.requests(wanted));
			assert.deepEqual(plan.conflicts, []);
			assert.deepEqual(plan.changes, []);
			assert.equal(state.folders.get(f.first).size, 1);
			f.reconcile(wanted);
			assert.deepEqual(identity(path), stable);
			// A writer interrupted after adopting the alias may have recorded
			// both spellings of the same entry.
			const journalPath = join(f.state, "links.json");
			const journal = JSON.parse(readFileSync(journalPath, "utf8"));
			const [, links] = journal.folders.find(([folder]) => folder === f.first);
			const [[name, link]] = links;
			links.push([name === "Demo" ? "demo" : "Demo", link]);
			writeFileSync(journalPath, JSON.stringify(journal));
			f.reconcile(wanted);
			assert.deepEqual(identity(path), stable);
			assert.equal(readLinkState(f.state).folders.get(f.first).size, 1);
			f.reconcile([]);
			missing(path);
			assert.equal(readLinkState(f.state).folders.size, 0);
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
	});

	test(`a Unicode alias ${switchTarget ? "can change the target" : "keeps the existing link"} beside a distinct name with the same uppercase key`, (t) => {
		const f = setup(t);
		f.reconcile([["demoI", f.one]]);
		const occupied = join(f.first, "demoı");
		mkdirSync(occupied);
		const original = identity(join(f.first, "demoI"));
		const directory = identity(occupied);
		const stat = fs.lstatSync;
		function lookup(path) {
			if (
				[f.first, f.second].includes(dirname(path)) &&
				["demoI", "demoi"].includes(basename(path)) &&
				!stat(path, { throwIfNoEntry: false })
			) {
				const name = basename(path) === "demoI" ? "demoi" : "demoI";
				return join(dirname(path), name);
			}
			return path;
		}
		const readlink = fs.readlinkSync;
		const realpath = fs.realpathSync.native;
		const unlink = fs.unlinkSync;
		t.mock.method(fs, "lstatSync", (path, options) =>
			stat(lookup(path), options),
		);
		t.mock.method(fs, "readlinkSync", (path) => readlink(lookup(path)));
		t.mock.method(fs.realpathSync, "native", (path) => realpath(lookup(path)));
		t.mock.method(fs, "unlinkSync", (path) => unlink(lookup(path)));
		try {
			syncBuiltinESMExports();
			const target = switchTarget ? f.two : f.one;
			const wanted = [["demoi", target]];
			f.reconcile(wanted);
			const path = join(f.first, "demoi");
			assert.equal(readlinkSync(path), target);
			if (!switchTarget) {
				assert.deepEqual(identity(path), original);
			}
			const plan = inspectLinks(readLinkState(f.state), f.requests(wanted));
			assert.deepEqual(plan.conflicts, []);
			assert.deepEqual(plan.changes, []);
			f.reconcile([]);
			missing(path);
			assert.deepEqual(identity(occupied), directory);
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
	});
}

function withSharpSAliases(t, f, run) {
	const stat = fs.lstatSync;
	function lookup(path) {
		const parent = dirname(path);
		const name = basename(path);
		if (
			([f.first, f.second].includes(parent) ||
				basename(parent).startsWith(".shepherd-case-")) &&
			["demoẞ", "demoß"].includes(name) &&
			!stat(path, { throwIfNoEntry: false })
		) {
			return join(parent, name === "demoẞ" ? "demoß" : "demoẞ");
		}
		return path;
	}
	const readlink = fs.readlinkSync;
	const realpath = fs.realpathSync.native;
	const unlink = fs.unlinkSync;
	const link = fs.linkSync;
	t.mock.method(fs, "lstatSync", (path, options) =>
		stat(lookup(path), options),
	);
	t.mock.method(fs, "readlinkSync", (path) => readlink(lookup(path)));
	t.mock.method(fs.realpathSync, "native", (path) => realpath(lookup(path)));
	t.mock.method(fs, "unlinkSync", (path) => unlink(lookup(path)));
	t.mock.method(fs, "linkSync", (source, path) => {
		const alternate = lookup(path);
		return link(
			source,
			stat(alternate, { throwIfNoEntry: false }) ? alternate : path,
		);
	});
	try {
		syncBuiltinESMExports();
		run();
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
}

for (const switchTarget of [false, true]) {
	test(`a sharp-S alias ${switchTarget ? "can change the target" : "keeps the existing link"}`, (t) => {
		const f = setup(t);
		f.reconcile([
			["demoẞ", f.one],
			["other", f.one],
		]);
		const original = identity(join(f.first, "demoẞ"));
		withSharpSAliases(t, f, () => {
			const target = switchTarget ? f.two : f.one;
			const wanted = [
				["demoß", target],
				["other", f.one],
			];
			f.reconcile(wanted);
			const path = join(f.first, "demoß");
			assert.equal(fs.readlinkSync(path), target);
			if (!switchTarget) {
				assert.deepEqual(identity(path), original);
			}
			const plan = inspectLinks(readLinkState(f.state), f.requests(wanted));
			assert.deepEqual(plan.conflicts, []);
			assert.deepEqual(plan.changes, []);
			const journal = join(f.state, "links.json");
			const stable = identity(journal);
			f.reconcile(wanted);
			assert.deepEqual(identity(journal), stable);
		});
	});
}

test("preflight rejects both sharp-S aliases without publishing either link", (t) => {
	const f = setup(t);
	withSharpSAliases(t, f, () => {
		assert.throws(
			() =>
				f.reconcile([
					["demoẞ", f.one],
					["demoß", f.two],
				]),
			/Conflicting skill paths:[\s\S]*demo[ẞß][\s\S]*demo[ẞß]/,
		);
		missing(f.first);
		missing(f.second);
		assert.equal(readLinkState(f.state).folders.size, 0);
	});
});

function withoutSameDeviceState(t, state, run) {
	const stat = fs.lstatSync;
	t.mock.method(fs, "lstatSync", (path, options) => {
		const result = stat(path, options);
		if (path === state && result) {
			result.dev = -1n;
		}
		return result;
	});
	try {
		syncBuiltinESMExports();
		return run();
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
}

test("cross-device staging needs no writes to the parent of an existing skills folder", (t) => {
	const f = setup(t);
	mkdirSync(f.first, { recursive: true });
	const mkdir = fs.mkdirSync;
	t.mock.method(fs, "mkdirSync", (path, options) => {
		if (dirname(path) === dirname(f.first) && path !== f.first) {
			throw Object.assign(new Error(`permission denied: ${path}`), {
				code: "EACCES",
			});
		}
		return mkdir(path, options);
	});
	withoutSameDeviceState(t, f.state, () => f.reconcile([["demo", f.one]]));
	assert.equal(readlinkSync(join(f.first, "demo")), f.one);
});

for (const point of ["unrecorded-stage", "stage"]) {
	test(`a ${point} interruption on the worktree device leaves Git status clean`, (t) => {
		const f = setup(t);
		assert.equal(f.run("git", ["init", "-q"]).status, 0);
		const interrupted = new Error("interrupted");
		withoutSameDeviceState(t, f.state, () => {
			assert.throws(
				() =>
					withLinkWriter(
						f.state,
						(writer) => {
							writer.reconcile(f.requests([["demo", f.one]]));
						},
						(boundary) => {
							if (boundary === point) {
								throw interrupted;
							}
						},
					),
				interrupted,
			);
			const journal = JSON.parse(
				readFileSync(join(f.state, "links.json"), "utf8"),
			);
			const stage = resolve(f.first, journal.pending.stage);
			f.reconcile([["demo", f.one]]);
			f.reconcile([]);
			if (point === "stage") {
				missing(stage);
				assert.deepEqual(readdirSync(f.first), []);
			}
		});
		assert.equal(readLinkState(f.state).folders.size, 0);
		const status = f.run("git", [
			"status",
			"--porcelain",
			"--untracked-files=all",
		]);
		assert.equal(status.status, 0, status.stderr);
		assert.equal(status.stdout, "");
	});
}

for (const point of ["outer-created", "inner-removed"]) {
	test(`a cross-device stage killed at ${point} leaves no untracked scratch after retry`, (t) => {
		const f = setup(t);
		assert.equal(f.run("git", ["init", "-q"]).status, 0);
		mkdirSync(f.first, { recursive: true });
		writeFileSync(join(f.first, "keep"), "owner");
		assert.equal(f.run("git", ["add", "."]).status, 0);
		const source = `
			import fs from "node:fs";
			import { basename, dirname } from "node:path";
			import { syncBuiltinESMExports } from "node:module";
			import { withLinkWriter } from ${JSON.stringify(linksModule)};
			const [state, folder, target, point] = process.argv.slice(1);
			const stat = fs.lstatSync;
			fs.lstatSync = (path, options) => {
				const result = stat(path, options);
				if (path === state && result) result.dev = -1n;
				return result;
			};
			const mkdir = fs.mkdirSync;
			fs.mkdirSync = (path, options) => {
				const result = mkdir(path, options);
				if (point === "outer-created" && dirname(path) === folder &&
					(basename(path).startsWith(".shepherd-link-") || basename(path) === ".git")) {
					process.kill(process.pid, "SIGKILL");
				}
				return result;
			};
			const rmdir = fs.rmdirSync;
			fs.rmdirSync = path => {
				const result = rmdir(path);
				if (point === "inner-removed" &&
					(basename(path) === ".git" || basename(path).startsWith(".shepherd-link-"))) {
					process.kill(process.pid, "SIGKILL");
				}
				return result;
			};
			syncBuiltinESMExports();
			withLinkWriter(state, writer => writer.reconcile([
				{ folder, desired: new Map([["demo", target]]) },
			]));
		`;
		const killed = f.run(process.execPath, [
			"--input-type=module",
			"-e",
			source,
			f.state,
			f.first,
			f.one,
			point,
		]);
		assert.equal(killed.signal, "SIGKILL", killed.stderr);
		withLinkWriter(f.state, (writer) =>
			writer.reconcile([
				{ folder: f.first, desired: new Map([["demo", f.one]]) },
			]),
		);
		assert.equal(readlinkSync(join(f.first, "demo")), f.one);
		withLinkWriter(f.state, (writer) =>
			writer.reconcile([{ folder: f.first, desired: new Map() }]),
		);
		assert.equal(readLinkState(f.state).folders.size, 0);
		assert.equal(readFileSync(join(f.first, "keep"), "utf8"), "owner");
		const clean = f.run("git", ["clean", "-nd"]);
		assert.equal(clean.status, 0, clean.stderr);
		assert.equal(clean.stdout, "");
		if (point === "inner-removed") {
			missing(join(f.first, ".git"));
		}
	});
}

for (const replaced of [false, true]) {
	test(`recovery of an old cross-device stage ${replaced ? "preserves a replacement container" : "removes its recorded outer directory"}`, (t) => {
		const f = setup(t);
		mkdirSync(f.first, { recursive: true });
		const outer = join(f.first, ".shepherd-link-old");
		const scratch = join(outer, ".git");
		mkdirSync(scratch, { recursive: true });
		const recordIdentity = (path) => {
			const { ino, dev } = identity(path);
			return { device: dev.toString(), inode: ino.toString() };
		};
		const pending = {
			folder: f.first,
			folderIdentity: recordIdentity(f.first),
			name: "demo",
			stage: join(scratch, "demo"),
			stagingDirectory: recordIdentity(scratch),
			stagingContainer: recordIdentity(outer),
		};
		rmSync(scratch, { recursive: true });
		if (replaced) {
			renameSync(outer, join(f.root, "original-stage-container"));
			mkdirSync(outer);
		}
		const before = identity(outer);
		mkdirSync(f.state, { recursive: true });
		writeFileSync(
			join(f.state, "links.json"),
			JSON.stringify({ version: 1, baseProfiles: [], folders: [], pending }),
		);
		f.reconcile([]);
		if (replaced) {
			assert.deepEqual(identity(outer), before);
		} else {
			missing(outer);
		}
	});
}

for (const action of ["create", "clear"]) {
	test(`an alias of the skills folder can ${action} links under the actual ownership key`, (t) => {
		const f = setup(t);
		mkdirSync(f.first, { recursive: true });
		const wanted = [["demo", f.one]];
		if (action === "clear") {
			f.reconcile(wanted);
		}
		const aliasParent = join(f.project, ".CLAUDE");
		const alias = join(aliasParent, "SKILLS");
		const stat = fs.lstatSync;
		const readdir = fs.readdirSync;
		const realpath = fs.realpathSync.native;
		function lookup(path) {
			const [parent, name, ...rest] = relative(f.project, path).split("/");
			if ([".CLAUDE", ".claude"].includes(parent)) {
				return join(
					f.project,
					".claude",
					name === "SKILLS" ? "skills" : (name ?? ""),
					...rest,
				);
			}
			return path;
		}
		t.mock.method(fs, "lstatSync", (path, options) =>
			stat(lookup(path), options),
		);
		t.mock.method(fs, "readdirSync", (path, options) =>
			readdir(lookup(path), options),
		);
		t.mock.method(fs.realpathSync, "native", (path) => realpath(lookup(path)));
		try {
			syncBuiltinESMExports();
			withLinkWriter(f.state, (writer) =>
				writer.reconcile([
					{
						folder: alias,
						desired: new Map(action === "create" ? wanted : []),
					},
				]),
			);
			if (action === "create") {
				assert.equal(readlinkSync(join(f.first, "demo")), f.one);
				assert.deepEqual([...readLinkState(f.state).folders.keys()], [f.first]);
			} else {
				missing(join(f.first, "demo"));
				assert.equal(readLinkState(f.state).folders.has(f.first), false);
			}
		} finally {
			t.mock.restoreAll();
			syncBuiltinESMExports();
		}
	});
}

test("a legacy case-aliased ownership record is read and cleared under the actual path", (t) => {
	const f = setup(t);
	f.reconcile([["demo", f.one]]);
	const alias = join(f.project, ".CLAUDE", "skills");
	const journalPath = join(f.state, "links.json");
	const journal = JSON.parse(readFileSync(journalPath, "utf8"));
	const folder = journal.folders.find(([path]) => path === f.first);
	folder[0] = alias;
	writeFileSync(journalPath, JSON.stringify(journal));
	const stat = fs.lstatSync;
	const aliasParent = dirname(alias);
	function lookup(path) {
		if (path === aliasParent || path.startsWith(`${aliasParent}/`)) {
			return join(dirname(f.first), relative(aliasParent, path));
		}
		return path;
	}
	t.mock.method(fs, "lstatSync", (path, options) =>
		stat(lookup(path), options),
	);
	try {
		syncBuiltinESMExports();
		const state = readLinkState(f.state);
		assert.ok(state.folders.has(f.first));
		assert.equal(state.folders.has(alias), false);
		f.reconcile([]);
		missing(join(f.first, "demo"));
		assert.equal(readLinkState(f.state).folders.size, 0);
	} finally {
		t.mock.restoreAll();
		syncBuiltinESMExports();
	}
});

test("inspection reports drift without writes; prune never creates links", (t) => {
	const f = setup(t);
	f.reconcile([
		["old", f.one],
		["demo", f.one],
	]);
	const missingPath = join(f.first, "demo");
	unlinkSync(missingPath);
	const wanted = [["demo", f.one]];
	const state = readLinkState(f.state);
	const plan = inspectLinks(state, f.requests(wanted));
	assert.deepEqual(
		plan.changes.map(({ action, path }) => [action, path]),
		[
			["create", missingPath],
			["remove", join(f.first, "old")],
			["remove", join(f.second, "old")],
		],
	);
	assert.deepEqual(readLinkState(f.state), state);
	assert.equal(readlinkSync(join(f.first, "old")), f.one);
	f.reconcile(wanted, { mode: "prune" });
	missing(missingPath);
	missing(join(f.first, "old"));
	missing(join(f.second, "old"));
	assert.equal(readlinkSync(join(f.second, "demo")), f.one);
});

test("a repeated apply does not rewrite the ownership record", (t) => {
	const f = setup(t);
	f.reconcile([["z", f.one]]);
	f.reconcile([
		["z", f.one],
		["a", f.two],
	]);
	const record = join(f.state, "links.json");
	const before = identity(record);
	f.reconcile([
		["a", f.two],
		["z", f.one],
	]);
	assert.deepEqual(identity(record), before);
});

test("records use actual paths, isolate worktrees and forget vanished folders", (t) => {
	const f = setup(t);
	const alias = join(f.root, "alias");
	symlinkSync(f.project, alias);
	const sibling = join(f.home, ".claude", "skills");
	const desired = new Map([["demo", f.one]]);
	withLinkWriter(f.state, (writer) =>
		writer.reconcile([
			{ folder: join(alias, ".claude", "skills"), desired },
			{ folder: sibling, desired },
		]),
	);
	assert.deepEqual([...readLinkState(f.state).folders.keys()].sort(), [
		sibling,
		f.first,
	]);

	const moved = join(f.root, "moved");
	renameSync(f.project, moved);
	const movedFolder = join(moved, ".claude", "skills");
	const path = join(movedFolder, "demo");
	const before = identity(path);
	withLinkWriter(f.state, (writer) =>
		writer.reconcile([{ folder: movedFolder, desired }]),
	);
	assert.deepEqual(identity(path), before);
	assert.deepEqual([...readLinkState(f.state).folders.keys()].sort(), [
		sibling,
		movedFolder,
	]);
	assert.equal(readlinkSync(join(sibling, "demo")), f.one);
});

for (const point of [
	"intent",
	"unrecorded-stage",
	"stage",
	"prepared",
	"published",
	"unstaged",
	"committed",
]) {
	test(`a writer killed at ${point} converges without relinking completed paths`, {
		timeout: 15_000,
	}, async (t) => {
		const f = setup(t);
		const wanted = [["demo", f.one]];
		const worker = child(t, f.state, f.first, wanted, point, {
			baseProfiles: ["chosen"],
		});
		await worker.line("ready");
		await worker.line("entered");
		await worker.line("paused");
		await worker.kill();

		assert.deepEqual(readLinkState(f.state).baseProfiles, ["chosen"]);
		const path = join(f.first, "demo");
		const published = ["published", "unstaged", "committed"].includes(point);
		const prior = published ? identity(path).birthtimeNs : undefined;
		f.reconcile(wanted);
		if (published) {
			assert.equal(identity(path).birthtimeNs, prior);
		}
		assert.deepEqual(readdirSync(f.first), ["demo"]);
		assert.equal(readlinkSync(path), f.one);
		const stable = identity(path);
		f.reconcile(wanted);
		assert.deepEqual(identity(path), stable);
		f.reconcile([]);
		missing(path);
	});
}

test("a killed removal does not delete a replacement when the next writer runs", {
	timeout: 15_000,
}, async (t) => {
	const f = setup(t);
	f.reconcile([["demo", f.one]]);
	const worker = child(t, f.state, f.first, [], "removed");
	await worker.line("ready");
	await worker.line("entered");
	await worker.line("paused");
	await worker.kill();
	const path = join(f.first, "demo");
	missing(path);
	writeFileSync(path, "replacement");
	f.reconcile([]);
	assert.equal(readFileSync(path, "utf8"), "replacement");
	missing(join(f.second, "demo"));
});

test("recovery leaves a same-target replacement at an unrecorded staging path", {
	timeout: 15_000,
}, async (t) => {
	const f = setup(t);
	const wanted = [["demo", f.one]];
	const worker = child(t, f.state, f.first, wanted, "unrecorded-stage");
	await worker.line("ready");
	await worker.line("entered");
	await worker.line("paused");
	const journal = JSON.parse(readFileSync(join(f.state, "links.json"), "utf8"));
	const stage = resolve(f.first, journal.pending.stage);
	renameSync(stage, join(f.root, "original-stage"));
	symlinkSync(f.one, stage);
	const replacement = identity(stage);
	await worker.kill();

	f.reconcile(wanted);
	assert.deepEqual(identity(stage), replacement);
	assert.equal(readlinkSync(stage), f.one);
	assert.equal(readlinkSync(join(f.first, "demo")), f.one);
});

test("a published link is recovered as owned even when the next writer wants another target", {
	timeout: 15_000,
}, async (t) => {
	const f = setup(t);
	const worker = child(t, f.state, f.first, [["demo", f.one]], "published");
	await worker.line("ready");
	await worker.line("entered");
	await worker.line("paused");
	assert.equal(
		readLinkState(f.state).folders.get(f.first).get("demo").target,
		f.one,
	);
	await worker.kill();
	f.reconcile([["demo", f.two]]);
	assert.deepEqual(readdirSync(f.first), ["demo"]);
	assert.equal(readlinkSync(join(f.first, "demo")), f.two);
});

for (const interrupted of [false, true]) {
	test(`overlapping writers reload ownership across scopes after a ${interrupted ? "killed" : "completed"} writer`, {
		timeout: 15_000,
	}, async (t) => {
		const f = setup(t);
		const writer = child(t, f.state, f.first, [["demo", f.one]], "published");
		await writer.line("ready");
		await writer.line("entered");
		await writer.line("paused");
		const follower = child(t, f.state, f.first, [["demo", f.two]]);
		const otherFolder = join(f.home, ".agents", "skills");
		const other = child(t, f.state, otherFolder, [["demo", f.one]]);
		await follower.line("ready");
		await other.line("ready");
		const probe = new DatabaseSync(join(f.state, "writer.sqlite"));
		try {
			assert.throws(() => probe.exec("BEGIN IMMEDIATE"), /database is locked/);
		} finally {
			probe.close();
		}
		missing(dirname(otherFolder));
		if (interrupted) {
			await writer.kill();
		} else {
			writer.resume();
			await writer.line("done");
			await writer.success();
		}
		for (const worker of [follower, other]) {
			await worker.line("entered");
			await worker.line("done");
			await worker.success();
		}
		assert.equal(readlinkSync(join(f.first, "demo")), f.two);
		assert.equal(readlinkSync(join(otherFolder, "demo")), f.one);
		assert.deepEqual(readdirSync(f.first), ["demo"]);
		assert.equal(readLinkState(f.state).folders.size, 2);
	});
}
