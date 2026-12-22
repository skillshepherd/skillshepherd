import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { inspect } from "node:util";
import { isMissing, readYaml, yamlMapping, yamlStrings } from "./yaml.ts";

export type Config = {
	directory: string;
	sources: ReadonlyMap<string, string>;
	requirements: ReadonlyMap<string, readonly string[]>;
};

const profileName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function configDirectory(env = process.env, home = homedir()): string {
	const xdg = env.XDG_CONFIG_HOME;
	return join(
		xdg && isAbsolute(xdg) ? xdg : join(home, ".config"),
		"skillshepherd",
	);
}

export function isSkillNamePart(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		value !== "." &&
		value !== ".." &&
		!value.includes("/") &&
		!value.includes("\0")
	);
}

function sourceDirectory(
	directory: string,
	home: string,
	path: string,
	origin: string,
): string {
	let expanded = path;
	if (path === "~") {
		expanded = home;
	} else if (path.startsWith("~/")) {
		expanded = `${home}/${path.slice(2)}`;
	} else if (!isAbsolute(path)) {
		expanded = `${directory}/${path}`;
	}

	try {
		// Let the filesystem resolve ".." after following any symlinks.
		const canonical = realpathSync.native(expanded);
		if (!statSync(canonical).isDirectory()) {
			throw new Error("expected a directory");
		}
		return canonical;
	} catch (error) {
		throw new Error(
			`${origin}: cannot use source path ${path}: ${String(error)}`,
			{ cause: error },
		);
	}
}

function contains(parent: string, child: string): boolean {
	const offset = relative(parent, child);
	return (
		offset !== ".." && !offset.startsWith(`..${sep}`) && !isAbsolute(offset)
	);
}

export function loadConfig(
	directory = configDirectory(),
	home = homedir(),
): Config {
	directory = resolve(directory);
	const path = join(directory, "config.yaml");
	const config = yamlMapping(readYaml(path), path);
	const sources = new Map<string, string>();
	for (const [name, value] of yamlMapping(
		config.get("sources"),
		`${path}: sources`,
	)) {
		if (!isSkillNamePart(name)) {
			throw new Error(`${path}: invalid source name ${inspect(name)}`);
		}
		const origin = `${path}: sources.${name}`;
		if (typeof value !== "string" || value.trim() === "") {
			throw new Error(`${origin}: expected a directory path`);
		}
		const canonical = sourceDirectory(directory, home, value, origin);
		for (const [otherName, otherPath] of sources) {
			if (contains(otherPath, canonical) || contains(canonical, otherPath)) {
				throw new Error(
					`${path}: source directories overlap: ${otherName} (${otherPath}) and ${name} (${canonical}); use separate directories`,
				);
			}
		}
		sources.set(name, canonical);
	}

	const requirementsPath = join(directory, "requires.yaml");
	const requirementsFile = readYaml(requirementsPath, true);
	const requirements = new Map<string, readonly string[]>();
	if (requirementsFile !== undefined) {
		for (const [skill, direct] of yamlMapping(
			requirementsFile,
			requirementsPath,
		)) {
			if (typeof skill !== "string") {
				throw new Error(`${requirementsPath}: expected a skill name as a key`);
			}
			requirements.set(
				skill,
				yamlStrings(direct, `${requirementsPath}: ${skill}`),
			);
		}
	}
	return { directory, sources, requirements };
}

export function listProfiles(config: Config): string[] {
	const directory = join(config.directory, "profiles");
	try {
		const profiles: string[] = [];
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const name = entry.name.slice(0, -".yaml".length);
			if (!entry.name.endsWith(".yaml") || !profileName.test(name)) {
				continue;
			}
			if (
				entry.isFile() ||
				(entry.isSymbolicLink() &&
					statSync(join(directory, entry.name), {
						throwIfNoEntry: false,
					})?.isFile())
			) {
				profiles.push(name);
			}
		}
		return profiles.sort();
	} catch (error) {
		if (isMissing(error)) {
			return [];
		}
		throw error;
	}
}

export function profilePath(config: Config, name: string): string {
	if (!profileName.test(name)) {
		throw new Error(
			`Invalid profile name ${JSON.stringify(name)}: use a lowercase slug`,
		);
	}
	return join(config.directory, "profiles", `${name}.yaml`);
}

export function loadProfile(config: Config, name: string): string[] {
	const path = profilePath(config, name);
	const profile = yamlMapping(readYaml(path), path);
	return yamlStrings(profile.get("skills"), `${path}: skills`);
}

export function loadProjectProfiles(projectRoot: string): string[] | undefined {
	const path = join(projectRoot, ".skillshepherd.yaml");
	const file = readYaml(path, true);
	if (file === undefined) {
		return undefined;
	}
	const profiles = yamlMapping(file, path).get("profiles");
	if (
		!Array.isArray(profiles) ||
		!profiles.every(
			(name) => typeof name === "string" && profileName.test(name),
		)
	) {
		throw new Error(
			`${path}: profiles must be a list of lowercase slug profile names`,
		);
	}
	return profiles;
}
