import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { describeAdbCall } from "../dist/config.js";
import { SCREEN_SETS, checkLayout, fitProfile, parseDisplayState } from "../dist/screens.js";
import { evaluate, loadChecklist, parseChecklist, parsePackageDump } from "../dist/store.js";

import { callsOf, connect, resetFakeAdb, skip, useFakeAdb } from "./fake.mjs";

const bundled = JSON.parse(fs.readFileSync(new URL("../checklist/play-store.json", import.meta.url), "utf8"));

const PACKAGE_DUMP = `Packages:
  Package [com.example.app] (1a2b3c):
    versionCode=7 minSdk=24 targetSdk=34
    versionName=1.4.0
    flags=[ DEBUGGABLE HAS_CODE ALLOW_CLEAR_USER_DATA ]
    requested permissions:
      android.permission.INTERNET
      android.permission.READ_SMS
      android.permission.ACCESS_BACKGROUND_LOCATION: restricted=true
    install permissions:
      android.permission.INTERNET: granted=true
`;

// ---------------------------------------------------------------- screens

test("offers 20 phones, 20 tablets and 20 Chromebooks, all different", () => {
	for (const [name, profiles] of Object.entries(SCREEN_SETS)) {
		assert.equal(profiles.length, 20, name);
		assert.equal(new Set(profiles.map(p => p.id)).size, 20, name);
	}
	assert.ok(SCREEN_SETS.phones.every(p => p.height > p.width));
	assert.ok(SCREEN_SETS.chromebooks.every(p => p.width > p.height));
	assert.ok(SCREEN_SETS.tablets.every(p => (Math.min(p.width, p.height) * 160) / p.dpi >= 600));
});

test("scales a screen that is too large for the device and keeps its size in dp", () => {
	const phone = { width: 720, height: 1612 };
	assert.deepEqual(fitProfile(SCREEN_SETS.phones[1], phone), { width: 720, height: 1280, dpi: 320, scaled: false });
	const big = SCREEN_SETS.chromebooks[19]; // 3840x2160 at 320dpi, 1920x1080dp
	const fitted = fitProfile(big, phone);
	assert.deepEqual(fitted, { width: 1440, height: 810, dpi: 120, scaled: true });
	assert.equal((fitted.width * 160) / fitted.dpi, (big.width * 160) / big.dpi);
	for (const profiles of Object.values(SCREEN_SETS)) {
		for (const p of profiles) {
			const f = fitProfile(p, phone);
			assert.ok(f.width <= 1440 && f.height <= 3224 && f.dpi >= 72, p.id);
		}
	}
});

test("reads what to put back after a test", () => {
	assert.deepEqual(parseDisplayState("Physical size: 720x1612\nPhysical density: 320\n"), {
		physical: { width: 720, height: 1612 },
		sizeOverride: null,
		densityOverride: null,
	});
	const changed = parseDisplayState("Physical size: 1080x2400\nOverride size: 720x1600\nPhysical density: 420\nOverride density: 280\n");
	assert.equal(changed.sizeOverride, "720x1600");
	assert.equal(changed.densityOverride, "280");
	assert.equal(parseDisplayState("error: closed"), null);
});

test("finds content past the edge and touch targets that are too small", () => {
	const element = (text, clickable, x, y, width, height) => ({ type: "View", text, clickable, rect: { x, y, width, height } });
	const elements = [element("Title", false, 40, 100, 660, 60), element("Close", true, 600, 20, 50, 50), element("OK", true, 40, 300, 200, 96)];
	assert.deepEqual(checkLayout(elements, { width: 720, height: 1280, dpi: 160 }), []);
	assert.deepEqual(checkLayout(elements, { width: 720, height: 1280, dpi: 320 }), ['Touch target smaller than 48dp: "Close"']);
	assert.deepEqual(checkLayout(elements, { width: 480, height: 854, dpi: 160 }), ['Cut off at the screen edge: "Title", "Close"']);
});

// ---------------------------------------------------------------- adb log

test("hides typed text in the adb log", () => {
	assert.equal(describeAdbCall(["-s", "S1", "shell", "input", "text", "hunter2"]), "adb -s S1 shell input text <7 characters>");
	assert.equal(describeAdbCall(["-s", "S1", "shell", "input", "tap", "1", "2"]), "adb -s S1 shell input tap 1 2");
});

// ---------------------------------------------------------------- checklist

test("ships a checklist that passes its own checks", () => {
	const checklist = parseChecklist(bundled);
	assert.ok(checklist);
	assert.equal(checklist.items.length, 40);
	assert.equal(checklist.targetSdk.required, 36);
});

test("refuses a checklist with links outside Google or fields out of shape", () => {
	const change = edit => {
		const copy = structuredClone(bundled);
		edit(copy);
		return parseChecklist(copy);
	};
	assert.equal(change(c => { c.items[0].source = "https://evil.example/policy"; }), null);
	assert.equal(change(c => { c.items[0].how = "x".repeat(601); }), null);
	assert.equal(change(c => { c.items[1].id = c.items[0].id; }), null);
	assert.equal(change(c => { c.version = "soon"; }), null);
	assert.equal(change(c => { c.items[0].auto = "run-command"; }), null);
	assert.ok(change(c => { c.version = "2027-01-01"; }));
});

test("reads target API, build flags and permissions of the installed app", () => {
	assert.deepEqual(parsePackageDump(PACKAGE_DUMP, "com.example.app"), {
		versionName: "1.4.0",
		targetSdk: 34,
		debuggable: true,
		testOnly: false,
		permissions: ["android.permission.INTERNET", "android.permission.READ_SMS", "android.permission.ACCESS_BACKGROUND_LOCATION"],
	});
	assert.equal(parsePackageDump("Unable to find package: com.example.app", "com.example.app"), null);
});

test("checks what the device can tell and leaves the rest to the developer", () => {
	const checklist = parseChecklist(structuredClone(bundled));
	const state = (info, ticks = {}) => Object.fromEntries(evaluate(checklist, info, ticks).map(r => [r.item.id, r.state]));
	const debug = state(parsePackageDump(PACKAGE_DUMP, "com.example.app"));
	assert.equal(debug["target-sdk"], "fail");
	assert.equal(debug["not-debuggable"], "fail");
	assert.equal(debug["not-test-only"], "pass");
	assert.equal(debug["perm-sms-call-log"], "confirm");
	assert.equal(debug["perm-background-location"], "confirm");
	assert.equal(debug["perm-all-files"], "pass");
	assert.equal(debug["privacy-policy"], "confirm");

	const release = { versionName: "2", targetSdk: 36, debuggable: false, testOnly: false, permissions: [] };
	const tick = version => ({ "privacy-policy": { note: "https://example.com/privacy", at: "2026-12-28T00:00:00Z", version } });
	assert.equal(state(release)["target-sdk"], "pass");
	assert.equal(state(release, tick(checklist.version))["privacy-policy"], "confirmed");
	// a tick from before the list changed has to be looked at again
	assert.equal(state(release, tick("2026-01-01"))["privacy-policy"], "confirm again");
});

// ---------------------------------------------------------------- with a device

let dir;
let client;
let cleanup;
let call;

before(async () => {
	if (skip) {
		return;
	}
	dir = useFakeAdb();
	({ client, cleanup, call } = await connect());
});

beforeEach(() => {
	if (!skip) {
		resetFakeAdb(dir);
		fs.writeFileSync(path.join(dir, "package.txt"), PACKAGE_DUMP);
		fs.rmSync(process.env.ANDRO_MCP_HOME, { recursive: true, force: true });
		process.env.ANDRO_MCP_OFFLINE = "1";
	}
});

after(async () => {
	if (skip) {
		return;
	}
	await client.close();
	fs.rmSync(dir, { recursive: true, force: true });
});

const sizes = () => callsOf(dir).filter(line => /wm size (\d|reset)/.test(line)).map(line => line.replace("-s S1 shell ", ""));

test("tries each screen, reports its problems and puts the device back", { skip }, async () => {
	fs.writeFileSync(path.join(dir, "logcat.txt"), "I flutter : A RenderFlex overflowed by 24 pixels on the right.\n");
	const saveDir = path.join(dir, "shots");
	const result = await call("android_test_screens", { limit: 3, settle: 300, saveDir, packageName: "com.example.app", confirmed: true });
	assert.equal(result.isError, undefined, result.content[0].text);
	const report = JSON.parse(result.content[0].text);

	assert.deepEqual(sizes(), [
		"wm size 480x854; wm density 240",
		"wm size 720x1280; wm density 320",
		"wm size 720x1520; wm density 320",
		"wm size reset; wm density reset",
	]);
	assert.equal(report.runs.length, 1);
	const [phones] = report.runs;
	assert.equal(phones.tested, 3);
	assert.equal(phones.withIssues, 3);
	assert.deepEqual(phones.results[0].issues, [
		'Cut off at the screen edge: "A long title that needs room", "Close"',
		'Touch target smaller than 48dp: "Close"',
		"Flutter layout overflow: A RenderFlex overflowed by 24 pixels on the right.",
	]);
	assert.equal(phones.results[1].dp, "360x640dp");
	assert.deepEqual(fs.readdirSync(saveDir).sort(), [
		"phones-01-480x854-240dpi.png",
		"phones-02-720x1280-320dpi.png",
		"phones-03-720x1520-320dpi.png",
	]);
});

test("returns to a size the user had set before the test", { skip }, async () => {
	fs.writeFileSync(path.join(dir, "display.json"), JSON.stringify({ size: "600x1000", density: "200" }));
	await call("android_test_screens", { set: "chromebooks", offset: 19, settle: 300, confirmed: true });
	assert.deepEqual(sizes(), ["wm size 1440x810; wm density 120", "wm size 600x1000; wm density 200"]);
	await call("android_reset_screen");
	assert.equal(sizes().at(-1), "wm size reset; wm density reset");
});

test("puts the screen back when the server closes in the middle of a test", { skip }, async () => {
	const running = call("android_test_screens", { limit: 2, settle: 1500, confirmed: true });
	await new Promise(resolve => setTimeout(resolve, 700));
	cleanup();
	assert.equal(sizes().at(-1), "wm size reset; wm density reset");
	await running;
});

test("does not start until the user has said yes", { skip }, async () => {
	const refused = await call("android_test_screens", { settle: 300 });
	assert.equal(refused.isError, true);
	assert.match(refused.content[0].text, /ask the user yourself: "Test 20 phone screens on S1\?/);
	assert.deepEqual(sizes(), []);

	// without a question the agent gets one set per yes
	const one = JSON.parse((await call("android_test_screens", { settle: 300, confirmed: true })).content[0].text);
	assert.deepEqual(one.runs.map(run => [run.set, run.tested]), [["phones", 20]]);
	assert.match(one.next, /Ask the user whether to continue with the 20 tablet screens/);
});

test("asks the user before the phones, the tablets and the Chromebooks", { skip }, async () => {
	const asking = await connect({ answers: [true, true, false] });
	const result = await asking.call("android_test_screens", { settle: 300 });
	const report = JSON.parse(result.content[0].text);
	assert.deepEqual(report.runs.map(run => [run.set, run.tested]), [["phones", 20], ["tablets", 20]]);
	assert.match(report.next, /chose not to continue with the chromebooks/);
	assert.equal(asking.questions.length, 3);
	assert.match(asking.questions[0], /^Test 20 phone screens on S1\?/);
	assert.match(asking.questions[1], /^The phones are done\. Test 20 tablet screens on S1\?/);
	assert.match(asking.questions[2], /^The tablets are done\. Test 20 chromebook screens/);
	assert.equal(sizes().length, 42); // 40 screens and two returns to the device's own size
	assert.equal(sizes().at(-1), "wm size reset; wm density reset");
	await asking.client.close();
});

test("leaves the device alone when the user says no", { skip }, async () => {
	const asking = await connect({ answers: [false] });
	// a yes from the agent does not replace the user's answer
	const result = await asking.call("android_test_screens", { settle: 300, confirmed: true });
	assert.equal(result.isError, true);
	assert.match(result.content[0].text, /chose not to run/);
	assert.deepEqual(sizes(), []);
	await asking.client.close();
});

test("lists the screens of a set", { skip }, async () => {
	const listed = JSON.parse((await call("android_list_screen_profiles", { set: "tablets" })).content[0].text);
	assert.deepEqual(Object.keys(listed), ["tablets"]);
	assert.equal(listed.tablets[0], "1. 600x1024 at 160dpi (600x1024dp): 7 inch, 600dp wide");
});

test("ticks an item only with the developer's answer", { skip }, async () => {
	const text = async () => (await call("android_store_checklist", { packageName: "com.example.app" })).content[0].text;
	const before = await text();
	assert.match(before, /# Google Play checklist: com\.example\.app 1\.4\.0/);
	assert.match(before, /- \[!\] `target-sdk`/);
	assert.match(before, /Targets API 34; new apps and updates need 36\./);
	assert.match(before, /- \[!\] `not-debuggable`/);
	assert.match(before, /- \[ \] `perm-sms-call-log`[^\n]*\n  Requests READ_SMS\./);
	assert.match(before, /- \[x\] `perm-all-files`[^\n]*\(checked on the device\)/);
	assert.match(before, /- \[ \] `privacy-policy`/);

	const tick = args => call("android_store_checklist_tick", { packageName: "com.example.app", ...args });
	assert.equal((await tick({ id: "privacy-policy", done: true })).isError, true);
	assert.equal((await tick({ id: "target-sdk", done: true, note: "it is fine" })).isError, true);
	assert.equal((await tick({ id: "perm-all-files", done: true, note: "not used" })).isError, true);
	assert.equal((await tick({ id: "nothing", done: true, note: "what" })).isError, true);
	assert.equal((await tick({ id: "privacy-policy", done: true, note: "https://example.com/privacy" })).isError, undefined);
	assert.match(await text(), /- \[x\] `privacy-policy`[^\n]*\n  Confirmed on \d{4}-\d\d-\d\d: https:\/\/example\.com\/privacy/);

	await tick({ id: "privacy-policy", done: false });
	assert.match(await text(), /- \[ \] `privacy-policy`/);
	assert.equal((await call("android_store_checklist", { packageName: "not.installed" })).isError, true);
});

test("looks for a newer checklist at most once a week", { skip }, async () => {
	delete process.env.ANDRO_MCP_OFFLINE;
	let requests = 0;
	const publish = body => async () => {
		requests++;
		return new Response(typeof body === "string" ? body : JSON.stringify(body));
	};
	const newer = { ...structuredClone(bundled), version: "2099-01-01" };

	assert.equal((await loadChecklist(publish("<html>not a checklist</html>"))).refresh, "failed");
	assert.equal((await loadChecklist(publish({ ...newer, items: [{ id: "x" }] }))).refresh, "failed");
	assert.equal((await loadChecklist(publish(bundled))).refresh, "current");
	assert.equal((await loadChecklist(publish(newer))).refresh, "not due");
	assert.equal(requests, 3);

	const week = 8 * 24 * 60 * 60 * 1000;
	const updated = await loadChecklist(publish(newer), Date.now() + week);
	assert.equal(updated.refresh, "updated");
	assert.equal(updated.checklist.version, "2099-01-01");
	process.env.ANDRO_MCP_OFFLINE = "1";
	assert.equal((await loadChecklist(publish(bundled))).checklist.version, "2099-01-01");
	assert.equal(requests, 4);
});

test("writes every adb call to the log, without what was typed", { skip }, async () => {
	await call("android_type_text", { text: "hunter2" });
	const log = fs.readFileSync(path.join(process.env.ANDRO_MCP_HOME, "adb.log"), "utf8");
	assert.match(log, /\d\d:\d\d:\d\d\.\d{3}  ok  \s+\d+ms  adb -s S1 shell input text <7 characters>\n/);
	assert.ok(!log.includes("hunter2"));
});
