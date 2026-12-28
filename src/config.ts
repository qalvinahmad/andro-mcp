import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Reads ANDRO_MCP_<name>, or the ANDROID_MCP_<name> of versions before the rename. */
export const env = (name: string): string =>
	(process.env[`ANDRO_MCP_${name}`] ?? process.env[`ANDROID_MCP_${name}`] ?? "").trim();

/** Folder for the adb log, the checklist cache and ticked checklist items. */
export const homeDir = (): string => env("HOME") || path.join(os.homedir(), ".andro-mcp");

export const adbLogPath = (): string => path.join(homeDir(), "adb.log");

const MAX_LOG_BYTES = 1024 * 1024;

/** Hides what was typed: it may be a password. */
export const describeAdbCall = (args: string[]): string => {
	const shown = [...args];
	const text = shown.indexOf("text");
	if (text > 0 && shown[text - 1] === "input" && shown.length > text + 1) {
		const typed = shown.splice(text + 1).join(" ");
		shown.push(`<${typed.length} characters>`);
	}
	return `adb ${shown.join(" ")}`.replace(/\s*\n\s*/g, " ");
};

/**
 * Appends one adb call to the log, so `andro-mcp log` can show what the
 * agent does while it does it. Never throws: logging must not break a tool.
 */
export const logAdbCall = (args: string[], ms: number, ok: boolean): void => {
	if (env("LOG") === "0") {
		return;
	}
	try {
		const file = adbLogPath();
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		try {
			if (fs.statSync(file).size > MAX_LOG_BYTES) {
				fs.renameSync(file, `${file}.1`);
			}
		} catch {
			// no log yet
		}
		const time = new Date().toISOString().substring(11, 23);
		const line = `${time}  ${ok ? "ok  " : "FAIL"}  ${`${ms}`.padStart(5)}ms  ${describeAdbCall(args)}\n`;
		fs.appendFileSync(file, line, { mode: 0o600 });
	} catch {
		// read-only home, full disk: carry on without the log
	}
};

/** Prints the log and keeps printing new lines until the process is stopped. */
export const followAdbLog = (write: (text: string) => void): void => {
	const file = adbLogPath();
	let position = 0;
	try {
		const size = fs.statSync(file).size;
		const start = Math.max(0, size - 4096);
		const tail = fs.readFileSync(file).subarray(start).toString();
		write(start === 0 ? tail : tail.substring(tail.indexOf("\n") + 1));
		position = size;
	} catch {
		write(`Waiting for adb calls (${file})\n`);
	}
	setInterval(() => {
		try {
			const size = fs.statSync(file).size;
			if (size < position) {
				position = 0; // the log was rotated
			}
			if (size > position) {
				const handle = fs.openSync(file, "r");
				const buffer = Buffer.alloc(size - position);
				fs.readSync(handle, buffer, 0, buffer.length, position);
				fs.closeSync(handle);
				position = size;
				write(buffer.toString());
			}
		} catch {
			// not there yet
		}
	}, 200);
};
