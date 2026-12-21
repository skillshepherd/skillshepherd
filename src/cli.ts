#!/usr/bin/env node

const usage = "Usage: shepherd [--help]";
const args = process.argv.slice(2);

if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
	console.log(usage);
} else {
	console.error(`Unknown argument: ${args[0]}\n${usage}`);
	process.exitCode = 1;
}
