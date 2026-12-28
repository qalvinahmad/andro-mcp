import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { createServer } from "../dist/server.js";

// A script cannot stand in for adb.exe.
export const skip = process.platform === "win32" ? "needs a fake adb script" : false;

// Answers like adb for one device and writes every call to calls.log.
export const FAKE_ADB = `#!/usr/bin/env node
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
} else if (line.includes("wm size") || line.includes("wm density")) {
	const file = path.join(dir, "display.json");
	const display = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
	const size = line.match(/wm size (\\d+x\\d+|reset)/);
	const density = line.match(/wm density (\\d+|reset)/);
	if (size || density) {
		if (size) display.size = size[1] === "reset" ? undefined : size[1];
		if (density) display.density = density[1] === "reset" ? undefined : density[1];
		fs.writeFileSync(file, JSON.stringify(display));
	} else {
		process.stdout.write(fs.readFileSync(path.join(dir, "size"), "utf8"));
		if (display.size) process.stdout.write("Override size: " + display.size + "\\n");
		process.stdout.write("Physical density: 320\\n");
		if (display.density) process.stdout.write("Override density: " + display.density + "\\n");
	}
} else if (line.includes("uiautomator dump")) {
	process.stdout.write(fs.readFileSync(path.join(dir, "ui.xml"), "utf8"));
} else if (line.includes("dumpsys activity")) {
	process.stdout.write("  ResumedActivity: ActivityRecord{1 u0 com.example.app/.Main t1}\\n");
} else if (line.includes("dumpsys package")) {
	process.stdout.write(fs.readFileSync(path.join(dir, "package.txt"), "utf8"));
} else if (line.includes("shell date")) {
	process.stdout.write("12-28 10:00:00.000\\n");
} else if (line.includes("logcat")) {
	process.stdout.write(fs.readFileSync(path.join(dir, "logcat.txt"), "utf8"));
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


const UI = `<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
 <node class="android.widget.FrameLayout" bounds="[0,0][720,1612]">
  <node text="A long title that needs room" class="android.widget.TextView" clickable="false" bounds="[40,100][700,160]" />
  <node text="" content-desc="Close" class="android.widget.ImageButton" clickable="true" bounds="[600,20][650,70]" />
 </node>
</hierarchy>`;

/** Puts the fake adb first and gives andro-mcp a home of its own. */
export const useFakeAdb = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "andro-mcp-"));
	fs.mkdirSync(path.join(dir, "platform-tools"));
	fs.writeFileSync(path.join(dir, "platform-tools", "adb"), FAKE_ADB, { mode: 0o755 });
	process.env.ANDROID_HOME = dir;
	process.env.FAKE_ADB_DIR = dir;
	process.env.ANDRO_MCP_HOME = path.join(dir, "home");
	process.env.ANDRO_MCP_OFFLINE = "1";
	delete process.env.ANDRO_MCP_DEVICE;
	delete process.env.ANDROID_MCP_DEVICE;
	return dir;
};

/** Empties the call log and puts the phone back in its first state. */
export const resetFakeAdb = dir => {
	for (const name of ["stopped", "no-recording", "display.json"]) {
		fs.rmSync(path.join(dir, name), { force: true });
	}
	fs.writeFileSync(path.join(dir, "calls.log"), "");
	fs.writeFileSync(path.join(dir, "size"), "Physical size: 720x1612\n");
	fs.writeFileSync(path.join(dir, "ui.xml"), UI);
	fs.writeFileSync(path.join(dir, "logcat.txt"), "");
	fs.writeFileSync(path.join(dir, "package.txt"), "");
};

export const callsOf = dir => fs.readFileSync(path.join(dir, "calls.log"), "utf8").trim().split("\n");

/**
 * Connects a client to a new server. With `answers`, the client can show
 * questions to the user and answers them in that order (true is yes).
 */
export const connect = async ({ answers } = {}) => {
	const created = createServer();
	const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
	await created.server.connect(serverSide);
	const questions = [];
	const client = new Client({ name: "test", version: "1" }, { capabilities: answers ? { elicitation: {} } : {} });
	if (answers) {
		client.setRequestHandler(ElicitRequestSchema, async request => {
			questions.push(request.params.message);
			const yes = answers.shift();
			return yes === undefined ? { action: "cancel" } : { action: "accept", content: { confirm: yes } };
		});
	}
	await client.connect(clientSide);
	return {
		client,
		questions,
		cleanup: created.cleanup,
		call: (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 120000 }),
	};
};
