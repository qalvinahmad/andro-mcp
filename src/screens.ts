import fs from "node:fs";
import path from "node:path";

import { AdbClient, ActionableError } from "./adb.js";
import { UiInspector, ScreenElement } from "./ui.js";

/** A screen to try the app on: size in pixels and density in dpi. */
export interface ScreenProfile {
	id: string;
	width: number;
	height: number;
	dpi: number;
	note: string;
}

export type ScreenSet = "phones" | "tablets" | "chromebooks";

const profile = (width: number, height: number, dpi: number, note: string): ScreenProfile => ({
	id: `${width}x${height}-${dpi}dpi`,
	width,
	height,
	dpi,
	note,
});

/**
 * Twenty screens per kind. They are sizes and densities found on real
 * devices, not copies of one model each: what the layout sees is the size in
 * dp and the shape, and those are what vary here.
 */
export const SCREEN_SETS: Record<ScreenSet, ScreenProfile[]> = {
	phones: [
		profile(480, 854, 240, "small 16:9, 320dp wide"),
		profile(720, 1280, 320, "HD 16:9, 360dp wide"),
		profile(720, 1520, 320, "HD+ 19:9"),
		profile(720, 1600, 320, "HD+ 20:9, common on budget phones"),
		profile(720, 1612, 320, "HD+ 20.15:9"),
		profile(1080, 1920, 480, "Full HD 16:9, 360dp wide"),
		profile(1080, 1920, 420, "Full HD 16:9, 411dp wide"),
		profile(1080, 2160, 420, "18:9"),
		profile(1080, 2280, 440, "19:9"),
		profile(1080, 2340, 480, "19.5:9, 360dp wide"),
		profile(1080, 2340, 420, "19.5:9, 411dp wide"),
		profile(1080, 2400, 440, "20:9, 393dp wide"),
		profile(1080, 2400, 420, "20:9, 411dp wide"),
		profile(1080, 2424, 420, "20.2:9"),
		profile(1080, 2640, 420, "22:9, tall flip phone"),
		profile(904, 2316, 420, "narrow cover screen of a foldable, 344dp wide"),
		profile(1220, 2712, 440, "1.5K 20:9"),
		profile(1344, 2992, 480, "20:9, 448dp wide"),
		profile(1440, 2560, 560, "Quad HD 16:9"),
		profile(1440, 3120, 560, "Quad HD+ 19.5:9"),
	],
	tablets: [
		profile(600, 1024, 160, "7 inch, 600dp wide"),
		profile(800, 1280, 213, "7 to 8 inch, 600dp wide"),
		profile(800, 1280, 160, "10 inch HD, 800dp wide"),
		profile(768, 1024, 160, "4:3"),
		profile(1200, 1920, 320, "7 inch Full HD, 600dp wide"),
		profile(1200, 1920, 240, "10 inch Full HD, 800dp wide"),
		profile(1080, 1920, 240, "8 inch Full HD, 720dp wide"),
		profile(1200, 2000, 240, "11 inch 5:3"),
		profile(1536, 2048, 320, "4:3, 768dp wide"),
		profile(1600, 2560, 320, "10 to 11 inch 16:10, 800dp wide"),
		profile(1600, 2560, 280, "12 inch 16:10"),
		profile(1752, 2800, 320, "12.4 inch 16:10"),
		profile(1848, 2960, 320, "14.6 inch 16:10"),
		profile(2000, 2800, 320, "7:5"),
		profile(1812, 2176, 420, "inner screen of a foldable, 690dp wide"),
		profile(1840, 2208, 420, "inner screen of a foldable, 701dp wide"),
		profile(1280, 800, 160, "10 inch HD, landscape"),
		profile(1920, 1200, 240, "10 inch Full HD, landscape"),
		profile(2560, 1600, 320, "11 inch, landscape"),
		profile(2176, 1812, 420, "inner screen of a foldable, landscape"),
	],
	chromebooks: [
		profile(1280, 720, 160, "HD 16:9"),
		profile(1280, 800, 160, "16:10"),
		profile(1366, 768, 160, "11.6 inch HD, the most common Chromebook screen"),
		profile(1366, 912, 160, "12 inch 3:2"),
		profile(1440, 900, 160, "16:10"),
		profile(1536, 864, 160, "Full HD shown at 125%"),
		profile(1600, 900, 160, "HD+ 16:9"),
		profile(1920, 1080, 160, "14 to 15.6 inch Full HD at 100%"),
		profile(1920, 1080, 213, "Full HD at 133%"),
		profile(1920, 1200, 160, "16:10 at 100%"),
		profile(1920, 1200, 213, "16:10 at 133%"),
		profile(1920, 1280, 213, "3:2"),
		profile(2160, 1440, 240, "3:2 at 150%"),
		profile(2256, 1504, 240, "13.5 inch 3:2"),
		profile(2400, 1600, 320, "3:2 at 200%"),
		profile(2560, 1440, 240, "Quad HD at 150%"),
		profile(2560, 1600, 240, "16:10 at 150%"),
		profile(2880, 1800, 320, "16:10 at 200%"),
		profile(3000, 2000, 320, "3:2 at 200%"),
		profile(3840, 2160, 320, "4K at 200%"),
	],
};

export const dpSize = (p: { width: number; height: number; dpi: number }): string =>
	`${Math.round((p.width * 160) / p.dpi)}x${Math.round((p.height * 160) / p.dpi)}dp`;

/**
 * Android accepts a forced size of at most twice the real screen in each
 * direction. A profile that is larger is scaled down with its density, which
 * keeps its size in dp and its shape: the layout comes out the same, only the
 * pixels are fewer.
 */
export const fitProfile = (
	p: ScreenProfile,
	physical: { width: number; height: number }
): { width: number; height: number; dpi: number; scaled: boolean } => {
	const factor = Math.min(1, (physical.width * 2) / p.width, (physical.height * 2) / p.height);
	if (factor === 1) {
		return { width: p.width, height: p.height, dpi: p.dpi, scaled: false };
	}
	return {
		width: Math.floor(p.width * factor),
		height: Math.floor(p.height * factor),
		dpi: Math.max(72, Math.round(p.dpi * factor)),
		scaled: true,
	};
};

export interface DisplayState {
	physical: { width: number; height: number };
	/** Null when the device runs at its own size or density. */
	sizeOverride: string | null;
	densityOverride: string | null;
}

/** Reads the output of `wm size; wm density`. */
export const parseDisplayState = (raw: string): DisplayState | null => {
	const physical = raw.match(/Physical size:\s*(\d+)x(\d+)/);
	if (!physical) {
		return null;
	}
	return {
		physical: { width: Number(physical[1]), height: Number(physical[2]) },
		sizeOverride: raw.match(/Override size:\s*(\d+x\d+)/)?.[1] ?? null,
		densityOverride: raw.match(/Override density:\s*(\d+)/)?.[1] ?? null,
	};
};

const MIN_TOUCH_DP = 48;
const MAX_LISTED = 5;

const nameOf = (el: ScreenElement): string => {
	const name = el.text || el.label || el.identifier || el.type;
	return name.length > 40 ? `"${name.substring(0, 40)}..."` : `"${name}"`;
};

const listSome = (names: string[]): string =>
	names.slice(0, MAX_LISTED).join(", ") + (names.length > MAX_LISTED ? ` and ${names.length - MAX_LISTED} more` : "");

/** Layout problems that can be read from the UI hierarchy of one screen. */
export const checkLayout = (
	elements: ScreenElement[],
	screen: { width: number; height: number; dpi: number }
): string[] => {
	const issues: string[] = [];

	const cut = elements.filter(
		el =>
			(el.text || el.label) &&
			(el.rect.x < 0 ||
				el.rect.y < 0 ||
				el.rect.x + el.rect.width > screen.width ||
				el.rect.y + el.rect.height > screen.height)
	);
	if (cut.length > 0) {
		issues.push(`Cut off at the screen edge: ${listSome(cut.map(nameOf))}`);
	}

	// half a pixel of rounding is not a problem
	const minimum = (MIN_TOUCH_DP * screen.dpi) / 160 - 1;
	const small = elements.filter(el => el.clickable && Math.min(el.rect.width, el.rect.height) < minimum);
	if (small.length > 0) {
		issues.push(`Touch target smaller than ${MIN_TOUCH_DP}dp: ${listSome(small.map(nameOf))}`);
	}

	return issues;
};

export interface ScreenTestOptions {
	set: ScreenSet;
	saveDir: string;
	packageName?: string;
	offset: number;
	limit: number;
	settleMs: number;
}

export interface ScreenResult {
	screen: string;
	note: string;
	size: string;
	dp: string;
	scaled?: boolean;
	screenshot?: string;
	issues: string[];
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export class ScreenTester {
	/** Devices whose size is forced right now, with what to put back. */
	private changed = new Map<string, DisplayState>();

	constructor(private adb: AdbClient, private ui: UiInspector) {
	}

	private readState(deviceId: string): DisplayState {
		const raw = this.adb.shell(deviceId, "wm size; wm density");
		const state = parseDisplayState(raw);
		if (!state) {
			throw new ActionableError(`Could not read the screen size of ${deviceId}: ${raw.trim()}`);
		}
		return state;
	}

	/** Puts back the size and density the device had. Safe to call at any time. */
	public restore(deviceId: string): boolean {
		const state = this.changed.get(deviceId);
		if (!state) {
			return false;
		}
		this.changed.delete(deviceId);
		this.adb.tryShell(
			deviceId,
			`wm size ${state.sizeOverride ?? "reset"}; wm density ${state.densityOverride ?? "reset"}`
		);
		return true;
	}

	public restoreAll(): void {
		for (const deviceId of [...this.changed.keys()]) {
			this.restore(deviceId);
		}
	}

	/** Back to the device's own screen, also when another program changed it. */
	public reset(deviceId: string): void {
		this.changed.delete(deviceId);
		this.adb.shell(deviceId, "wm size reset; wm density reset");
	}

	public async run(deviceId: string, options: ScreenTestOptions): Promise<{ physical: string; results: ScreenResult[] }> {
		if (this.changed.has(deviceId)) {
			throw new ActionableError(`A screen test is already running on ${deviceId}.`);
		}
		const profiles = SCREEN_SETS[options.set].slice(options.offset, options.offset + options.limit);
		if (profiles.length === 0) {
			throw new ActionableError(`The ${options.set} set has ${SCREEN_SETS[options.set].length} screens; offset ${options.offset} is past the end.`);
		}
		fs.mkdirSync(options.saveDir, { recursive: true });

		const state = this.readState(deviceId);
		this.changed.set(deviceId, state);
		const results: ScreenResult[] = [];
		try {
			for (const [i, p] of profiles.entries()) {
				const fitted = fitProfile(p, state.physical);
				const result: ScreenResult = {
					screen: p.id,
					note: p.note,
					size: `${fitted.width}x${fitted.height} at ${fitted.dpi}dpi`,
					dp: dpSize(fitted),
					issues: [],
				};
				if (fitted.scaled) {
					result.scaled = true;
				}
				results.push(result);

				const since = this.adb.shell(deviceId, "date", "+%m-%d %H:%M:%S.000").trim();
				this.adb.shell(deviceId, `wm size ${fitted.width}x${fitted.height}; wm density ${fitted.dpi}`);
				await sleep(options.settleMs);

				if (options.packageName) {
					let front = this.adb.getCurrentApp(deviceId).packageName;
					if (front !== options.packageName) {
						result.issues.push(`${options.packageName} left the screen after the change (it showed ${front}); opened it again`);
						this.adb.tryShell(deviceId, "monkey", "-p", options.packageName, "-c", "android.intent.category.LAUNCHER", "1");
						await sleep(options.settleMs);
						front = this.adb.getCurrentApp(deviceId).packageName;
						if (front !== options.packageName) {
							result.issues.push("The app did not come back: it may crash at this size");
							continue;
						}
					}
				}

				try {
					const file = path.join(options.saveDir, `${options.set}-${`${options.offset + i + 1}`.padStart(2, "0")}-${p.id}.png`);
					fs.writeFileSync(file, this.adb.screenshot(deviceId));
					result.screenshot = file;
				} catch (error: any) {
					result.issues.push(`No screenshot: ${error.message}`);
				}

				try {
					result.issues.push(...checkLayout(this.ui.getElements(deviceId), fitted));
				} catch (error: any) {
					result.issues.push(`Elements could not be read: ${error.message}`);
				}

				try {
					const overflows = this.adb
						.adb(deviceId, "logcat", "-d", "-T", since)
						.toString()
						.split("\n")
						.filter(line => line.includes("overflowed by"));
					if (overflows.length > 0) {
						const text = overflows[0].replace(/^.*?(A \w+ overflowed by)/, "$1").trim();
						result.issues.push(`Flutter layout overflow: ${text}${overflows.length > 1 ? ` (and ${overflows.length - 1} more)` : ""}`);
					}
				} catch {
					// the log is a bonus
				}
			}
		} finally {
			this.restore(deviceId);
		}
		return { physical: `${state.physical.width}x${state.physical.height}`, results };
	}
}
