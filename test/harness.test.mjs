import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createFixture } from "./support/fixture.mjs";

const repository = fileURLToPath(new URL("../", import.meta.url));
const usage = /^Usage: shepherd\b/m;

test("the source CLI runs directly on Node", (t) => {
	const fixture = createFixture(t);
	const help = fixture.runCli(["--help"]);
	assert.equal(help.status, 0, help.stderr);
	assert.match(help.stdout, usage);

	const invalid = fixture.runCli(["unknown"]);
	assert.equal(invalid.status, 1, invalid.stderr);
	assert.equal(invalid.stdout, "");
	assert.match(invalid.stderr, /unknown/);
});

test("the packaged CLI installs locally and runs through its shepherd bin", (t) => {
	const fixture = createFixture(t);
	const tarball = join(fixture.root, "skillshepherd.tgz");
	const pack = fixture.run("pnpm", ["pack", "--out", tarball], {
		cwd: repository,
	});
	assert.equal(pack.status, 0, pack.stdout + pack.stderr);

	writeFileSync(
		join(fixture.project, "package.json"),
		JSON.stringify({
			private: true,
			dependencies: { skillshepherd: `file:${tarball}` },
		}),
	);
	const install = fixture.run("pnpm", [
		"install",
		"--prefer-offline",
		"--prod",
		"--no-lockfile",
	]);
	assert.equal(install.status, 0, install.stdout + install.stderr);

	const shepherd = join(fixture.project, "node_modules", ".bin", "shepherd");
	const help = fixture.run(shepherd, ["--help"]);
	assert.equal(help.status, 0, help.stderr);
	assert.match(help.stdout, usage);
	assert.equal(help.stderr, "");
});
