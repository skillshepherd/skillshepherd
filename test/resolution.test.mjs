import assert from "node:assert/strict";
import {
	chmodSync,
	mkdirSync,
	realpathSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	configDirectory,
	listProfiles,
	loadConfig,
	loadProfile,
	loadProjectProfiles,
} from "../src/config/index.ts";
import { createResolver, readSkill } from "../src/skills/index.ts";
import { createFixture } from "./support/fixture.mjs";

function write(path, content) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content);
	return path;
}

function setup(t, config = "sources:\n  local: ~/source\n") {
	const fixture = createFixture(t);
	const directory = join(fixture.env.XDG_CONFIG_HOME, "skillshepherd");
	const source = join(fixture.home, "source");
	mkdirSync(source);
	const configFile = write(join(directory, "config.yaml"), config);

	return {
		...fixture,
		directory,
		configFile,
		source,
		profile(name, yaml) {
			return write(join(directory, "profiles", `${name}.yaml`), yaml);
		},
		requires(yaml) {
			return write(join(directory, "requires.yaml"), yaml);
		},
		resolver() {
			return createResolver(loadConfig(directory, fixture.home));
		},
	};
}

function skill(source, path, content) {
	const folder = join(source, path);
	const name = path.split("/").at(-1);
	write(join(folder, "SKILL.md"), content ?? `---\nname: ${name}\n---\n`);
	return realpathSync(folder);
}

test("loads PRD config paths, profiles and the root project file", (t) => {
	const fixture = setup(t, "sources: {local: ../../home/source}");
	assert.equal(configDirectory(fixture.env, fixture.home), fixture.directory);
	assert.equal(
		configDirectory({}, fixture.home),
		join(fixture.home, ".config", "skillshepherd"),
	);
	const config = loadConfig(fixture.directory, fixture.home);
	assert.equal(config.sources.get("local"), realpathSync(fixture.source));
	assert.deepEqual(listProfiles(config), []);

	fixture.profile("frontend-v1", "skills: [local/design, accessibility]");
	fixture.profile("empty", "skills: []");
	write(join(fixture.directory, "profiles", "notes.txt"), "not a profile");
	assert.deepEqual(listProfiles(config), ["empty", "frontend-v1"]);
	assert.deepEqual(loadProfile(config, "frontend-v1"), [
		"local/design",
		"accessibility",
	]);
	assert.throws(
		() => loadProfile(config, "missing"),
		/profiles\/missing\.yaml/,
	);
	assert.throws(() => loadProfile(config, "../config"), /profile name/i);

	write(join(fixture.project, "child", ".skillshepherd.yaml"), "profiles: []");
	assert.equal(loadProjectProfiles(fixture.project), undefined);
	const projectFile = write(
		join(fixture.project, ".skillshepherd.yaml"),
		"profiles:\n  - frontend-v1\n  - empty\n",
	);
	assert.deepEqual(loadProjectProfiles(fixture.project), [
		"frontend-v1",
		"empty",
	]);
	write(projectFile, "profiles: [false]");
	assert.throws(
		() => loadProjectProfiles(fixture.project),
		/\.skillshepherd\.yaml.*profiles.*profile name/i,
	);
	unlinkSync(projectFile);
	symlinkSync("absent.yaml", projectFile);
	assert.throws(
		() => loadProjectProfiles(fixture.project),
		/\.skillshepherd\.yaml/,
	);
});

test("reports invalid YAML and config shapes with file and field names", (t) => {
	const fixture = setup(t);
	write(fixture.configFile, "sources: [");
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*invalid YAML/i,
	);
	write(fixture.configFile, "sources: {local: 42}");
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*sources\.local.*path/i,
	);
	write(fixture.configFile, "sources: {local: ~/missing}");
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*local.*missing/i,
	);
	write(fixture.configFile, "sources: {local: ~/source}");
	fixture.profile("invalid", "skills: local/design");
	assert.throws(
		() => fixture.resolver().resolveProfiles(["invalid"]),
		/invalid\.yaml.*skills.*list/i,
	);
	fixture.requires("design: [false]");
	assert.throws(() => fixture.resolver(), /requires\.yaml.*design.*strings/i);
});

test("profile listing ignores symlinks with names that cannot be profiles", (t) => {
	const fixture = setup(t);
	const daily = fixture.profile("daily", "skills: []");
	const profiles = dirname(daily);
	symlinkSync("notes.txt", join(profiles, "notes.txt"));
	symlinkSync("Not-A-Slug.yaml", join(profiles, "Not-A-Slug.yaml"));
	symlinkSync("daily.yaml", join(profiles, "daily-alias.yaml"));
	const config = loadConfig(fixture.directory, fixture.home);
	assert.deepEqual(listProfiles(config), ["daily", "daily-alias"]);
	assert.deepEqual(loadProfile(config, "daily-alias"), []);
});

test("a FIFO at the project YAML path fails promptly with a file diagnostic", (t) => {
	const fixture = setup(t);
	const path = join(fixture.project, ".skillshepherd.yaml");
	const fifo = fixture.run("mkfifo", [path]);
	assert.equal(fifo.status, 0, fifo.stderr);
	const configModule = new URL("../src/config/index.ts", import.meta.url);
	const result = fixture.run(
		process.execPath,
		[
			"--input-type=module",
			"--eval",
			`import { loadProjectProfiles } from ${JSON.stringify(configModule.href)};
				loadProjectProfiles(process.cwd());`,
		],
		{ timeout: 2_000 },
	);
	assert.equal(result.status, 1, result.stderr);
	assert.match(
		result.stderr,
		/Error: .*\.skillshepherd\.yaml: expected a regular file/,
	);
});

test("rejects nested and equal source paths after resolving aliases", (t) => {
	const fixture = setup(t);
	mkdirSync(join(fixture.source, "inner"));
	const alias = join(fixture.home, "alias");
	symlinkSync(join(fixture.source, "inner"), alias);
	write(fixture.configFile, "sources: {outer: ~/source, alias: ~/alias}");
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*outer.*alias.*inner/,
	);
	write(fixture.configFile, "sources: {outer: ~/source, alias: ~/alias/..}");
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*outer.*alias/,
	);
	write(
		fixture.configFile,
		"sources: {outer: ~/source, alias: ~/source/inner/..}",
	);
	assert.throws(
		() => loadConfig(fixture.directory, fixture.home),
		/config\.yaml.*outer.*alias/,
	);
	// A shared path prefix is not containment.
	mkdirSync(join(fixture.home, "source-extra"));
	write(
		fixture.configFile,
		"sources: {outer: ~/source, extra: ~/source-extra}",
	);
	assert.equal(loadConfig(fixture.directory, fixture.home).sources.size, 2);
});

test("discovers visible nested skills, stopping at skill boundaries", (t) => {
	const fixture = setup(t);
	const visible = skill(fixture.source, "categories/ui/design");
	skill(fixture.source, ".hidden/internal");
	skill(visible, "examples/embedded");
	const outside = join(fixture.home, "outside");
	skill(outside, "external");
	symlinkSync(outside, join(fixture.source, "linked"));
	symlinkSync(fixture.source, join(fixture.source, "loop"));
	mkdirSync(join(fixture.source, "group", "SKILL.md"), { recursive: true });
	skill(fixture.source, "group/child");

	const resolver = fixture.resolver();
	assert.deepEqual([...resolver.inventory.keys()].sort(), ["child", "design"]);
	assert.equal(
		resolver.resolveSkill("local/design").skills.get("design").path,
		visible,
	);
	assert.throws(
		() => resolver.resolveSkill("embedded"),
		/embedded.*not found/i,
	);
});

test("a looping SKILL.md symlink does not hide skills or break resolution", (t) => {
	const fixture = setup(t);
	const good = join(fixture.source, "good");
	const marker = write(
		join(fixture.home, "skill.md"),
		"---\nname: good\n---\n",
	);
	mkdirSync(good);
	symlinkSync(marker, join(good, "SKILL.md"));
	const child = skill(fixture.source, "unrelated/child");
	symlinkSync("SKILL.md", join(dirname(child), "SKILL.md"));
	fixture.profile("daily", "skills: [good]");

	const resolver = fixture.resolver();
	assert.deepEqual([...resolver.inventory.keys()].sort(), ["child", "good"]);
	assert.deepEqual(
		[...resolver.resolveProfiles(["daily"]).skills.keys()],
		["good"],
	);
});

test("a skill marker replaced by a FIFO fails promptly during resolution", (t) => {
	const fixture = setup(t);
	const marker = join(skill(fixture.source, "good"), "SKILL.md");
	fixture.profile("daily", "skills: [good]");
	const configModule = new URL("../src/config/index.ts", import.meta.url);
	const skillsModule = new URL("../src/skills/index.ts", import.meta.url);
	const result = fixture.run(
		process.execPath,
		[
			"--input-type=module",
			"--eval",
			`import { execFileSync } from "node:child_process";
				import { unlinkSync } from "node:fs";
				import { loadConfig } from ${JSON.stringify(configModule.href)};
				import { createResolver } from ${JSON.stringify(skillsModule.href)};
				const resolver = createResolver(loadConfig());
				const marker = ${JSON.stringify(marker)};
				unlinkSync(marker);
				execFileSync("mkfifo", [marker]);
				resolver.resolveProfiles(["daily"]);`,
		],
		{ timeout: 2_000 },
	);
	assert.equal(result.status, 1, result.stderr);
	assert.match(
		result.stderr,
		/Error: .*good\/SKILL\.md: expected a regular file/,
	);
});

test("reports missing, ambiguous and conflicting skill references", (t) => {
	const fixture = setup(t, "sources: {local: ~/source, other: ~/other}");
	const other = join(fixture.home, "other");
	const left = skill(fixture.source, "one/grill");
	const right = skill(other, "two/grill");
	fixture.profile("left", "skills: [local/grill]");
	fixture.profile("right", "skills: [other/grill]");
	fixture.profile("plain", "skills: [grill]");
	fixture.profile("missing", "skills: [local/nope]");
	const resolver = fixture.resolver();

	assert.equal(
		resolver.resolveProfiles(["left"]).skills.get("grill").path,
		left,
	);
	assert.equal(
		resolver.resolveProfiles(["right"]).skills.get("grill").path,
		right,
	);
	assert.throws(
		() => resolver.resolveProfiles(["plain"]),
		/plain\.yaml.*grill.*ambiguous.*local\/grill.*other\/grill/i,
	);
	assert.throws(
		() => resolver.resolveProfiles(["left", "right"]),
		/right\.yaml.*conflict.*local\/grill.*other\/grill/i,
	);
	assert.throws(
		() => resolver.resolveProfiles(["missing"]),
		/missing\.yaml.*local\/nope.*not found/i,
	);

	const duplicate = skill(fixture.source, "three/grill");
	assert.throws(
		() => fixture.resolver().resolveProfiles(["left"]),
		(error) => {
			assert.match(error.message, /left\.yaml.*local\/grill.*ambiguous/i);
			assert.ok(error.message.includes(left));
			assert.ok(error.message.includes(duplicate));
			return true;
		},
	);
});

test("unions profiles and computes a cycle-safe closure with direct edges", (t) => {
	const fixture = setup(t);
	const alpha = skill(
		fixture.source,
		"alpha",
		"\uFEFF---\r\nname: 'alpha'\r\n---\r\nThis mentions delta.\r\n",
	);
	for (const name of ["beta", "gamma", "delta"]) {
		skill(fixture.source, name);
	}
	chmodSync(join(alpha, "SKILL.md"), 0o444);
	fixture.profile("first", "skills: [alpha, local/alpha]");
	fixture.profile("second", "skills: [alpha, beta]");
	fixture.requires(
		"alpha: [beta]\nlocal/alpha: [local/beta]\nlocal/beta: [gamma]\ngamma: [alpha, gamma]\n",
	);

	chmodSync(alpha, 0o555);
	let closure;
	try {
		closure = fixture.resolver().resolveProfiles(["first", "second"]);
	} finally {
		chmodSync(alpha, 0o755);
	}
	assert.deepEqual(
		closure.roots.map(({ name }) => name),
		["alpha", "beta"],
	);
	assert.deepEqual([...closure.skills.keys()], ["alpha", "beta", "gamma"]);
	assert.deepEqual(
		[...closure.requirements].map(([name, requirements]) => [
			name,
			requirements.map((requirement) => requirement.name),
		]),
		[
			["alpha", ["beta"]],
			["beta", ["gamma"]],
			["gamma", ["alpha", "gamma"]],
		],
	);
	assert.match(readSkill(closure.skills.get("alpha")), /This mentions delta/);
	assert.equal(fixture.resolver().resolveProfiles([]).skills.size, 0);
});

test("validates only reached requirement references and skill frontmatter", (t) => {
	const fixture = setup(t, "sources: {local: ~/source, other: ~/other}");
	skill(fixture.source, "unused");
	skill(fixture.source, "used");
	skill(fixture.source, "grill");
	skill(join(fixture.home, "other"), "grill");
	skill(fixture.source, "mismatch", "---\nname: other-name\n---\n");
	skill(fixture.source, "no-header", "No frontmatter here.");
	skill(fixture.source, "invalid-header", "---\nname: [\n---\n");
	fixture.requires(
		"used: [grill]\ngrill: [mismatch]\nunused-missing: [missing]\n",
	);
	const resolver = fixture.resolver();
	assert.deepEqual(
		[...resolver.resolveSkill("unused").skills.keys()],
		["unused"],
	);
	assert.throws(
		() => resolver.resolveSkill("used"),
		/requires\.yaml.*used.*grill.*ambiguous.*local\/grill.*other\/grill/i,
	);
	assert.throws(
		() => resolver.resolveSkill("local/grill"),
		/requires\.yaml.*grill.*ambiguous.*local\/grill.*other\/grill/i,
	);
	assert.throws(
		() => resolver.resolveSkill("mismatch"),
		/mismatch\/SKILL\.md.*other-name.*mismatch/,
	);
	assert.throws(
		() => resolver.resolveSkill("no-header"),
		/no-header\/SKILL\.md.*frontmatter/,
	);
	assert.throws(
		() => resolver.resolveSkill("invalid-header"),
		/invalid-header\/SKILL\.md.*frontmatter.*invalid YAML/i,
	);

	fixture.requires("used: [mismatch]\n");
	assert.throws(
		() => fixture.resolver().resolveSkill("used"),
		/mismatch\/SKILL\.md.*other-name.*mismatch/,
	);
});
