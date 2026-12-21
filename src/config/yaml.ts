import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { parseDocument } from "yaml";

export function isMissing(error: unknown): boolean {
	return (
		error instanceof Error && (error as NodeJS.ErrnoException).code === "ENOENT"
	);
}

export function parseYaml(text: string, origin: string): unknown {
	try {
		const document = parseDocument(text);
		if (document.errors.length > 0) {
			throw document.errors[0];
		}
		return document.toJS({ mapAsMap: true });
	} catch (error) {
		throw new Error(`${origin}: invalid YAML: ${String(error)}`, {
			cause: error,
		});
	}
}

export function readYaml(path: string, optional = false): unknown {
	let file: number;
	try {
		// A FIFO must not block opening while we check the file type.
		file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
	} catch (error) {
		if (
			optional &&
			isMissing(error) &&
			!lstatSync(path, { throwIfNoEntry: false })
		) {
			return undefined;
		}
		throw error;
	}
	let text: string;
	try {
		if (!fstatSync(file).isFile()) {
			throw new Error(`${path}: expected a regular file`);
		}
		text = readFileSync(file, "utf8");
	} finally {
		closeSync(file);
	}
	return parseYaml(text, path);
}

export function yamlMapping(
	value: unknown,
	origin: string,
): ReadonlyMap<unknown, unknown> {
	if (!(value instanceof Map)) {
		throw new Error(`${origin}: expected a YAML mapping`);
	}
	return value;
}

export function yamlStrings(value: unknown, origin: string): string[] {
	if (
		!Array.isArray(value) ||
		!value.every((item) => typeof item === "string")
	) {
		throw new Error(`${origin}: expected a list of strings`);
	}
	return value;
}
