import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { inspect } from "node:util";
import {
	type Config,
	isSkillNamePart,
	loadProfile,
	profilePath,
} from "../config/index.ts";
import { parseYaml, yamlMapping } from "../config/yaml.ts";

export type Skill = {
	readonly name: string;
	readonly source: string;
	readonly path: string;
};

type Closure = {
	roots: readonly Skill[];
	skills: ReadonlyMap<string, Skill>;
	requirements: ReadonlyMap<string, readonly Skill[]>;
};

type Reference = {
	name: string;
	origin: string;
};

function hasSkillMarker(path: string): boolean {
	try {
		return (
			statSync(join(path, "SKILL.md"), { throwIfNoEntry: false })?.isFile() ??
			false
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ELOOP") {
			return false;
		}
		throw error;
	}
}

function inventoryOf(
	sources: Config["sources"],
): ReadonlyMap<string, readonly Skill[]> {
	const inventory = new Map<string, Skill[]>();
	for (const [source, root] of sources) {
		const directories = [root];
		for (const path of directories) {
			if (hasSkillMarker(path)) {
				const name = basename(path);
				const skill = { name, source, path };
				const candidates = inventory.get(name);
				if (candidates) {
					candidates.push(skill);
				} else {
					inventory.set(name, [skill]);
				}
				continue;
			}
			const children = readdirSync(path, { withFileTypes: true })
				.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
				.map((entry) => entry.name)
				.sort();
			for (const child of children) {
				directories.push(join(path, child));
			}
		}
	}
	return inventory;
}

export function readSkill(skill: Skill): string {
	const path = join(skill.path, "SKILL.md");
	const text = readFileSync(path, "utf8");
	const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(
		text,
	);
	if (header?.index !== 0) {
		throw new Error(`${path}: expected YAML frontmatter between --- lines`);
	}
	const origin = `${path}: frontmatter`;
	const name = yamlMapping(parseYaml(header[1], origin), origin).get("name");
	if (name !== skill.name) {
		throw new Error(
			`${origin} name ${inspect(name)} must match folder name ${inspect(skill.name)}`,
		);
	}
	return text.slice(header[0].length);
}

function describe(skill: Skill): string {
	return `${skill.source}/${skill.name} (${skill.path})`;
}

export function createResolver(config: Config) {
	const inventory = inventoryOf(config.sources);
	const requiresPath = join(config.directory, "requires.yaml");

	function resolveReference({ name, origin }: Reference): Skill {
		const parts = name.split("/");
		if (parts.length > 2 || !parts.every(isSkillNamePart)) {
			throw new Error(
				`${origin}: invalid skill reference ${JSON.stringify(name)}; use skill or source/skill`,
			);
		}
		const [source, skillName] =
			parts.length === 2 ? parts : [undefined, parts[0]];
		const candidates = (inventory.get(skillName) ?? []).filter(
			(skill) => source === undefined || source === skill.source,
		);
		if (candidates.length === 0) {
			throw new Error(`${origin}: skill ${JSON.stringify(name)} not found`);
		}
		if (candidates.length > 1) {
			throw new Error(
				`${origin}: skill ${JSON.stringify(name)} is ambiguous: ${candidates.map(describe).join(", ")}`,
			);
		}
		return candidates[0];
	}

	function resolveClosure(references: Iterable<Reference>): Closure {
		const skills = new Map<string, Skill>();
		const requirements = new Map<string, readonly Skill[]>();

		function include(reference: Reference): Skill {
			const skill = resolveReference(reference);
			const selected = skills.get(skill.name);
			if (selected && selected !== skill) {
				throw new Error(
					`${reference.origin}: skill name conflict: ${describe(selected)} and ${describe(skill)}`,
				);
			}
			skills.set(skill.name, skill);
			return skill;
		}

		const roots = new Set<Skill>();
		for (const reference of references) {
			roots.add(include(reference));
		}

		// Map iteration visits new skills appended below; existing keys stay visited.
		for (const skill of skills.values()) {
			readSkill(skill);
			const direct = new Set<Skill>();
			for (const key of [skill.name, `${skill.source}/${skill.name}`]) {
				const references = config.requirements.get(key);
				if (!references) {
					continue;
				}
				const origin = `${requiresPath}: ${key}`;
				resolveReference({ name: key, origin });
				for (const name of references) {
					direct.add(include({ name, origin }));
				}
			}
			requirements.set(skill.name, [...direct]);
		}
		return { roots: [...roots], skills, requirements };
	}

	return {
		inventory,
		resolveProfiles(names: readonly string[]): Closure {
			return resolveClosure(
				names.flatMap((name) => {
					const skills = loadProfile(config, name);
					const origin = profilePath(config, name);
					return skills.map((name) => ({ name, origin }));
				}),
			);
		},
		resolveSkill(name: string): Closure {
			return resolveClosure([{ name, origin: "Skill" }]);
		},
	};
}
