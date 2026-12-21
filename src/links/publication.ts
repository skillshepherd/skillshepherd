import { execFileSync } from "node:child_process";
import { closeSync, constants, linkSync, openSync, readSync } from "node:fs";
import { dirname, join } from "node:path";
import { entry } from "./filesystem.ts";

function publisherPipe(directory: string) {
	return join(directory, "publisher.fifo");
}

function openReader(pipe: string) {
	if (!entry(pipe)?.isFIFO()) {
		throw new Error(`Not a publisher FIFO: ${pipe}`);
	}
	return openSync(pipe, constants.O_RDONLY | constants.O_NONBLOCK);
}

export function waitForPublisher(directory: string) {
	if (process.platform !== "darwin") {
		return;
	}
	const pipe = publisherPipe(directory);
	if (!entry(pipe)) {
		return;
	}
	const reader = openReader(pipe);
	try {
		const buffer = Buffer.alloc(1);
		const deadline = Date.now() + 30_000;
		const sleep = new Int32Array(new SharedArrayBuffer(4));
		while (true) {
			try {
				// No process writes to the pipe. An open writer gives EAGAIN;
				// EOF proves the publishing subprocess closed its descriptor.
				if (readSync(reader, buffer, 0, 1, null) === 0) {
					return;
				}
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EAGAIN") {
					throw error;
				}
				if (Date.now() >= deadline) {
					throw new Error(
						`Timed out waiting for the skill link publisher: ${pipe}`,
					);
				}
				Atomics.wait(sleep, 0, 0, 10);
			}
		}
	} finally {
		closeSync(reader);
	}
}

export function publishSymlink(
	directory: string,
	staged: string,
	destination: string,
) {
	if (process.platform !== "darwin") {
		linkSync(staged, destination);
		return;
	}

	// Darwin's link(2) follows symlinks. Its ln -P uses linkat without
	// AT_SYMLINK_FOLLOW. Passing the skills folder fixes the destination
	// basename even if a directory appears at the final path.
	const pipe = publisherPipe(directory);
	if (!entry(pipe)) {
		try {
			execFileSync("/usr/bin/mkfifo", ["-m", "600", pipe], { stdio: "pipe" });
		} catch (error) {
			// A previous writer might have died while mkfifo was starting.
			if (!entry(pipe)?.isFIFO()) {
				throw error;
			}
		}
	}
	const reader = openReader(pipe);
	try {
		const writer = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
		try {
			// Inherit a pipe descriptor so the next SQLite lock holder can
			// wait for ln even if this process is killed while ln is running.
			execFileSync("/bin/ln", ["-P", staged, dirname(destination)], {
				stdio: ["ignore", "ignore", "pipe", writer],
			});
		} finally {
			closeSync(writer);
		}
	} finally {
		closeSync(reader);
	}
}
