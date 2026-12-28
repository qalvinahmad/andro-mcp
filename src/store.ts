import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ActionableError } from "./adb.js";
import { env, homeDir } from "./config.js";

export interface ChecklistItem {
	id: string;
	category: string;
	title: string;
	how: string;
	source: string;
	/** How andro-mcp checks the item itself. Without it, a person confirms it. */
	auto?: "target-sdk" | "not-debuggable" | "not-test-only" | "permission-group";
	permissions?: string[];
}

export interface Checklist {
	/** Date the list was last edited, YYYY-MM-DD. */
	version: string;
	note: string;
	targetSdk: { required: number; existingApps: number; since: string };
	items: ChecklistItem[];
}

export const CHECKLIST_URL = "https://raw.githubusercontent.com/qalvinahmad/android-mcp/main/checklist/play-store.json";
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const STALE_AFTER_DAYS = 120;
const ALLOWED_SOURCES = /^https:\/\/(support\.google\.com|developer\.android\.com|play\.google\.com|play\.google)\//;

const isText = (value: unknown, max: number): value is string =>
	typeof value === "string" && value.length > 0 && value.length <= max;

/**
 * Accepts a checklist only when every field has the expected shape and every
 * link goes to Google. The text reaches the agent, so nothing else gets in.
 */
export const parseChecklist = (value: any): Checklist | null => {
	if (!value || typeof value !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(value.version) || !isText(value.note, 1000)) {
		return null;
	}
	const sdk = value.targetSdk;
	if (!sdk || ![sdk.required, sdk.existingApps].every(n => Number.isInteger(n) && n >= 30 && n <= 99) || !isText(sdk.since, 10)) {
		return null;
	}
	if (!Array.isArray(value.items) || value.items.length === 0 || value.items.length > 200) {
		return null;
	}
	const seen = new Set<string>();
	for (const item of value.items) {
		const ok =
			item &&
			typeof item.id === "string" &&
			/^[a-z0-9-]{2,40}$/.test(item.id) &&
			!seen.has(item.id) &&
			isText(item.category, 60) &&
			isText(item.title, 120) &&
			isText(item.how, 600) &&
			isText(item.source, 200) &&
			ALLOWED_SOURCES.test(item.source) &&
			(item.auto === undefined || ["target-sdk", "not-debuggable", "not-test-only", "permission-group"].includes(item.auto)) &&
			(item.auto !== "permission-group" ||
				(Array.isArray(item.permissions) && item.permissions.length > 0 && item.permissions.every((p: unknown) => typeof p === "string" && /^[A-Za-z0-9_.]{3,100}$/.test(p))));
		if (!ok) {
			return null;
		}
		seen.add(item.id);
	}
	return value as Checklist;
};

const bundledPath = (): string => path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "checklist", "play-store.json");
const cachePath = (): string => path.join(homeDir(), "play-store.json");
const stampPath = (): string => path.join(homeDir(), "play-store.checked");

const readChecklist = (file: string): Checklist | null => {
	try {
		return parseChecklist(JSON.parse(fs.readFileSync(file, "utf8")));
	} catch {
		return null;
	}
};

export interface LoadedChecklist {
	checklist: Checklist;
	/** When the list was last compared with the published one. */
	checkedAt: Date | null;
	refresh: "updated" | "current" | "failed" | "off" | "not due";
}

/**
 * Returns the newest checklist: the one that came with this version, or a
 * newer one published in the repository. Looks there at most once a week.
 * The request sends nothing about the user, the app or the device.
 */
export const loadChecklist = async (fetcher: typeof fetch = fetch, now = Date.now()): Promise<LoadedChecklist> => {
	const bundled = readChecklist(bundledPath());
	if (!bundled) {
		throw new Error("The checklist that comes with andro-mcp is missing or damaged. Install it again.");
	}
	let best = bundled;
	const cached = readChecklist(cachePath());
	if (cached && cached.version > best.version) {
		best = cached;
	}

	let checkedAt: Date | null = null;
	try {
		checkedAt = fs.statSync(stampPath()).mtime;
	} catch {
		// never checked
	}

	if (env("OFFLINE") === "1") {
		return { checklist: best, checkedAt, refresh: "off" };
	}
	if (checkedAt && now - checkedAt.getTime() < REFRESH_AFTER_MS) {
		return { checklist: best, checkedAt, refresh: "not due" };
	}

	try {
		const response = await fetcher(env("CHECKLIST_URL") || CHECKLIST_URL, { signal: AbortSignal.timeout(5000) });
		if (!response.ok) {
			throw new Error(`HTTP ${response.status}`);
		}
		const text = await response.text();
		const published = text.length <= 512 * 1024 ? parseChecklist(JSON.parse(text)) : null;
		if (!published) {
			throw new Error("unexpected content");
		}
		fs.mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
		fs.writeFileSync(stampPath(), "");
		if (published.version > best.version) {
			fs.writeFileSync(cachePath(), text);
			return { checklist: published, checkedAt: new Date(now), refresh: "updated" };
		}
		return { checklist: best, checkedAt: new Date(now), refresh: "current" };
	} catch {
		return { checklist: best, checkedAt, refresh: "failed" };
	}
};

export interface PackageInfo {
	versionName: string;
	targetSdk: number;
	debuggable: boolean;
	testOnly: boolean;
	permissions: string[];
}

/** Reads what the checklist needs from `dumpsys package <name>`. */
export const parsePackageDump = (dump: string, packageName: string): PackageInfo | null => {
	if (!dump.includes(`Package [${packageName}]`)) {
		return null;
	}
	const flags = `${dump.match(/\bflags=\[([^\]]*)\]/)?.[1] ?? ""} ${dump.match(/\bpkgFlags=\[([^\]]*)\]/)?.[1] ?? ""}`;
	const permissions = new Set<string>();
	const lines = dump.split("\n");
	const start = lines.findIndex(line => line.trim() === "requested permissions:");
	for (let i = start + 1; start >= 0 && i < lines.length; i++) {
		// one permission per line, some followed by ": restricted=true"
		const name = lines[i].match(/^\s+([A-Za-z0-9_]+(?:\.[A-Za-z0-9_]+)+)(?::.*)?\s*$/)?.[1];
		if (!name) {
			break;
		}
		permissions.add(name);
	}
	// services are listed by the permission that guards them
	if (dump.includes("android.permission.BIND_ACCESSIBILITY_SERVICE")) {
		permissions.add("android.permission.BIND_ACCESSIBILITY_SERVICE");
	}
	return {
		versionName: dump.match(/versionName=(\S+)/)?.[1] ?? "unknown",
		targetSdk: Number(dump.match(/targetSdk=(\d+)/)?.[1] ?? 0),
		debuggable: /\bDEBUGGABLE\b/.test(flags),
		testOnly: /\bTEST_ONLY\b/.test(flags),
		permissions: [...permissions],
	};
};

export interface Tick {
	note: string;
	at: string;
	/** Checklist version the item was confirmed against. */
	version: string;
}

const ticksPath = (packageName: string): string => path.join(homeDir(), "store", `${packageName}.json`);

export const readTicks = (packageName: string): Record<string, Tick> => {
	try {
		const value = JSON.parse(fs.readFileSync(ticksPath(packageName), "utf8"));
		return value && typeof value === "object" ? value : {};
	} catch {
		return {};
	}
};

export const writeTick = (packageName: string, id: string, tick: Tick | null): void => {
	const ticks = readTicks(packageName);
	if (tick) {
		ticks[id] = tick;
	} else {
		delete ticks[id];
	}
	const file = ticksPath(packageName);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.writeFileSync(file, JSON.stringify(ticks, null, 2));
};

export type ItemState = "pass" | "fail" | "confirmed" | "confirm" | "confirm again";

export interface ItemResult {
	item: ChecklistItem;
	state: ItemState;
	detail: string;
}

/** True when a person has to confirm the item for this app. */
export const needsPerson = (item: ChecklistItem, info: PackageInfo): boolean =>
	item.auto === undefined ||
	(item.auto === "permission-group" && (item.permissions ?? []).some(p => info.permissions.includes(p)));

export const evaluate = (checklist: Checklist, info: PackageInfo, ticks: Record<string, Tick>): ItemResult[] =>
	checklist.items.map(item => {
		if (item.auto === "target-sdk") {
			const { required, existingApps } = checklist.targetSdk;
			if (info.targetSdk >= required) {
				return { item, state: "pass", detail: `Targets API ${info.targetSdk}.` };
			}
			return {
				item,
				state: "fail",
				detail:
					`Targets API ${info.targetSdk || "unknown"}; new apps and updates need ${required}.` +
					(info.targetSdk >= existingApps ? " An app that is already published stays visible, but cannot be updated." : ""),
			};
		}
		if (item.auto === "not-debuggable") {
			return info.debuggable
				? { item, state: "fail", detail: "The installed build is debuggable. Install the release build." }
				: { item, state: "pass", detail: "Not debuggable." };
		}
		if (item.auto === "not-test-only") {
			return info.testOnly
				? { item, state: "fail", detail: "The installed build is test-only." }
				: { item, state: "pass", detail: "Not test-only." };
		}
		if (!needsPerson(item, info)) {
			return { item, state: "pass", detail: "Not requested by the app." };
		}
		const used = (item.permissions ?? []).filter(p => info.permissions.includes(p));
		const prefix = used.length > 0 ? `Requests ${used.map(p => p.split(".").pop()).join(", ")}. ` : "";
		const tick = ticks[item.id];
		if (!tick) {
			return { item, state: "confirm", detail: `${prefix}${item.how}` };
		}
		if (tick.version !== checklist.version) {
			return {
				item,
				state: "confirm again",
				detail: `${prefix}Confirmed on ${tick.at.substring(0, 10)}, before the checklist changed (${tick.version}). ${item.how}`,
			};
		}
		return { item, state: "confirmed", detail: `${prefix}Confirmed on ${tick.at.substring(0, 10)}: ${tick.note}` };
	});

const MARK: Record<ItemState, string> = {
	pass: "[x]",
	confirmed: "[x]",
	fail: "[!]",
	confirm: "[ ]",
	"confirm again": "[ ]",
};

export const renderChecklist = (
	packageName: string,
	info: PackageInfo,
	loaded: LoadedChecklist,
	results: ItemResult[],
	now = Date.now()
): string => {
	const { checklist } = loaded;
	const lines = [`# Google Play checklist: ${packageName} ${info.versionName}`, ""];
	const count = (states: ItemState[]): number => results.filter(r => states.includes(r.state)).length;
	lines.push(
		`${count(["pass", "confirmed"])} of ${results.length} done, ${count(["fail"])} failed, ${count(["confirm", "confirm again"])} to confirm.`,
		""
	);

	let category = "";
	for (const result of results) {
		if (result.item.category !== category) {
			category = result.item.category;
			lines.push(`## ${category}`);
		}
		const checked = result.state === "pass" ? " (checked on the device)" : "";
		lines.push(`- ${MARK[result.state]} \`${result.item.id}\` ${result.item.title}${checked}`);
		lines.push(`  ${result.detail}`);
		if (result.state !== "pass") {
			lines.push(`  Source: ${result.item.source}`);
		}
	}

	const ageDays = Math.floor((now - Date.parse(checklist.version)) / 86400000);
	lines.push("", `Checklist of ${checklist.version}. ${checklist.note}`);
	lines.push(
		{
			updated: "A newer checklist was downloaded just now.",
			current: "Compared with the published checklist just now: this is the newest.",
			"not due": `Last compared with the published checklist on ${loaded.checkedAt?.toISOString().substring(0, 10)}.`,
			failed: "Could not reach the published checklist, so this may not be the newest.",
			off: "Checking for a newer checklist is turned off (ANDRO_MCP_OFFLINE=1).",
		}[loaded.refresh]
	);
	if (ageDays > STALE_AFTER_DAYS) {
		lines.push(
			`This checklist is ${ageDays} days old. Google Play changes its policies several times a year: read the sources before you rely on it.`
		);
	}
	lines.push(
		"",
		"`[x]` done, `[!]` failed, `[ ]` needs the developer. Tick a `[ ]` item with android_store_checklist_tick only after the developer has confirmed it. This list helps to prepare a release; Google Play decides."
	);
	return lines.join("\n");
};

export const requireItem = (checklist: Checklist, id: string): ChecklistItem => {
	const item = checklist.items.find(i => i.id === id);
	if (!item) {
		throw new ActionableError(`No checklist item "${id}". Run android_store_checklist to see the ids.`);
	}
	return item;
};
