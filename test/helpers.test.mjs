import assert from "node:assert/strict";
import { test } from "node:test";

import { extractPng, parseScreenSize, textChunks } from "../dist/adb.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

test("finds the PNG after a warning from a device with two displays", () => {
	assert.deepEqual(extractPng(PNG), PNG);
	const noisy = Buffer.concat([Buffer.from("[Warning] Multiple displays were found\n"), PNG]);
	assert.deepEqual(extractPng(noisy), PNG);
	assert.throws(() => extractPng(Buffer.from("error: closed")), /not a valid PNG/);
});

test("reads the screen size in the current orientation", () => {
	const natural = "Physical size: 720x1612\n";
	assert.deepEqual(parseScreenSize(natural), { width: 720, height: 1612 });
	assert.deepEqual(parseScreenSize(natural + "Override size: 540x1209\n"), { width: 540, height: 1209 });
	assert.deepEqual(parseScreenSize(natural + "cur=1612x720\n"), { width: 1612, height: 720 });
	assert.equal(parseScreenSize("nothing"), null);
});

test("never sends %s in one piece, because input text turns it into a space", () => {
	assert.deepEqual(textChunks("hello"), ["hello"]);
	assert.deepEqual(textChunks(""), []);
	for (const text of ["100%s ok", "%s", "%%s%s", "a%sb%sc", "50% sure"]) {
		const chunks = textChunks(text);
		assert.equal(chunks.join(""), text);
		assert.ok(chunks.every(chunk => !chunk.includes("%s")), text);
	}
});
