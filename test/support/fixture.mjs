import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const sourceCli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

export function createFixture(test) {
	const root = mkdtempSync(join(tmpdir(), "skillshepherd-"));
	test.after(() => rmSync(root, { recursive: true, force: true }));

	const home = join(root, "home");
	const project = join(root, "project");
	const env = {
		PATH: process.env.PATH,
		HOME: home,
		XDG_CONFIG_HOME: join(root, "config"),
		XDG_STATE_HOME: join(root, "state"),
		XDG_DATA_HOME: join(root, "data"),
		XDG_CACHE_HOME: join(root, "cache"),
		GIT_CONFIG_NOSYSTEM: "1",
	};
	mkdirSync(home);
	mkdirSync(project);

	function run(command, args, options = {}) {
		const result = spawnSync(command, args, {
			cwd: project,
			env,
			encoding: "utf8",
			...options,
		});
		if (result.error) {
			throw result.error;
		}
		return result;
	}

	return {
		root,
		home,
		project,
		env,
		run,
		runCli(args, options) {
			return run(process.execPath, [sourceCli, ...args], options);
		},
	};
}
