import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer } from "../dist/server.js";

// A script cannot stand in for adb.exe.
const skip = process.platform === "win32" ? "needs a fake adb script" : false;

// Answers like adb for one device and writes every call to calls.log.
const FAKE_ADB = `#!/usr/bin/env node
const fs = require("fs");
const path = require("path");
const dir = process.env.FAKE_ADB_DIR;
const args = process.argv.slice(2);
const line = args.join(" ");
fs.appendFileSync(path.join(dir, "calls.log"), line + "\\n");
const flag = path.join(dir, "stopped");
if (line === "devices") {
	process.stdout.write("List of devices attached\\nS1\\tdevice\\n");
} else if (line.includes("getprop")) {
	process.stdout.write("Pixel\\n");
} else if (line.includes("wm size")) {
	process.stdout.write(fs.readFileSync(path.join(dir, "size"), "utf8"));
} else if (line.includes("screencap")) {
	process.stdout.write(Buffer.concat([Buffer.from("[Warning] Multiple displays\\n"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 9])]));
} else if (line.includes("screenrecord")) {
	if (fs.existsSync(path.join(dir, "no-recording"))) {
		process.stderr.write("screenrecord: not supported\\n");
		process.exit(1);
	}
	process.stdout.write("4242\\n");
	const timer = setInterval(() => {
		if (fs.existsSync(flag)) {
			clearInterval(timer);
		}
	}, 20);
} else if (line.includes("kill -2 4242")) {
	fs.writeFileSync(flag, "");
} else if (args[2] === "pull") {
	fs.writeFileSync(args[4], "video");
}
`;

let dir;
let client;
let cleanup;

const calls = () => fs.readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n");
const call = (name, args = {}) => client.callTool({ name, arguments: args });

before(async () => {
	if (skip) {
		return;
	}
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "android-mcp-"));
	fs.mkdirSync(path.join(dir, "platform-tools"));
	fs.writeFileSync(path.join(dir, "platform-tools", "adb"), FAKE_ADB, { mode: 0o755 });
	process.env.ANDROID_HOME = dir;
	process.env.FAKE_ADB_DIR = dir;
	delete process.env.ANDROID_MCP_DEVICE;

	const created = createServer();
	cleanup = created.cleanup;
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await created.server.connect(serverSide);
	client = new Client({ name: "test", version: "1" });
	await client.connect(clientSide);
});

beforeEach(() => {
	if (skip) {
		return;
	}
	for (const name of ["calls.log", "stopped", "no-recording"]) {
		fs.rmSync(path.join(dir, name), { force: true });
	}
	fs.writeFileSync(path.join(dir, "calls.log"), "");
	fs.writeFileSync(path.join(dir, "size"), "Physical size: 720x1612\n");
});

after(async () => {
	if (skip) {
		return;
	}
	await client.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

test("marks failures as errors for the client", { skip }, async () => {
	const result = await call("android_launch_app", { packageName: "bad name;" });
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /Invalid package name/);
});

test("returns the screenshot without the warning in front", { skip }, async () => {
	const result = await call("android_take_screenshot");
	assert.equal(result.isError, undefined);
	assert.deepEqual(Buffer.from(result.content[0].data, "base64"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 9]));
});

test("types %s as text, not as a space", { skip }, async () => {
	await call("android_type_text", { text: "100%s" });
	const typed = calls().filter(line => line.includes("input text"));
	assert.deepEqual(typed, ["-s S1 shell input text 100%", "-s S1 shell input text s"]);
});

test("swipes inside the screen as it is turned now", { skip }, async () => {
	fs.writeFileSync(path.join(dir, "size"), "Physical size: 720x1612\ncur=1612x720\n");
	const info = JSON.parse((await call("android_device_info")).content[0].text);
	assert.equal(info.screenSize, "1612x720");
	assert.equal(info.orientation, "landscape");
	await call("android_swipe", { direction: "left" });
	assert.ok(calls().includes("-s S1 shell input swipe 1289 360 323 360 500"));
});

test("stops only its own recording and saves the video", { skip }, async () => {
	const started = await call("android_start_recording", { timeLimit: 5 });
	assert.equal(started.isError, undefined, started.content[0].text);
	assert.equal((await call("android_start_recording")).isError, true);

	const saveTo = path.join(dir, "out.mp4");
	const stopped = await call("android_stop_recording", { saveTo });
	assert.equal(stopped.isError, undefined, stopped.content[0].text);
	assert.equal(fs.readFileSync(saveTo, "utf8"), "video");
	assert.ok(calls().includes("-s S1 shell kill -2 4242"));
	assert.ok(!calls().some(line => line.includes("killall")));
	assert.ok(calls().some(line => /shell rm \/sdcard\/android-mcp-recording-\d+\.mp4/.test(line)));
});

test("says why a recording did not start", { skip }, async () => {
	fs.writeFileSync(path.join(dir, "no-recording"), "");
	const result = await call("android_start_recording");
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /not supported/);
	assert.equal((await call("android_stop_recording")).isError, true);
});

test("ends a recording that is still running when the server closes", { skip }, async () => {
	await call("android_start_recording");
	cleanup();
	assert.ok(calls().includes("-s S1 shell kill -2 4242"));
	assert.ok(calls().some(line => /shell rm -f \/sdcard\/android-mcp-recording/.test(line)));
});
