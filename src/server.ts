import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChildProcess } from "node:child_process";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { AdbClient, ActionableError, textChunks, validatePackageName } from "./adb.js";
import { env } from "./config.js";
import { SCREEN_SETS, ScreenTester, dpSize } from "./screens.js";
import { evaluate, loadChecklist, needsPerson, parsePackageDump, readTicks, renderChecklist, requireItem, writeTick } from "./store.js";
import { UiInspector, ElementSelector, elementCenter } from "./ui.js";

export const SERVER_VERSION = "1.2.0";
const ALLOWED_SCREENSHOT_EXTENSIONS = [".png"];
const ALLOWED_RECORDING_EXTENSIONS = [".mp4"];
const MAX_RECORDING_SECONDS = 180; // hard limit of android screenrecord

const KEYCODE_ALIASES: Record<string, string> = {
	BACK: "KEYCODE_BACK",
	HOME: "KEYCODE_HOME",
	MENU: "KEYCODE_MENU",
	ENTER: "KEYCODE_ENTER",
	DELETE: "KEYCODE_DEL",
	DEL: "KEYCODE_DEL",
	TAB: "KEYCODE_TAB",
	SPACE: "KEYCODE_SPACE",
	ESCAPE: "KEYCODE_ESCAPE",
	POWER: "KEYCODE_POWER",
	APP_SWITCH: "KEYCODE_APP_SWITCH",
	VOLUME_UP: "KEYCODE_VOLUME_UP",
	VOLUME_DOWN: "KEYCODE_VOLUME_DOWN",
	VOLUME_MUTE: "KEYCODE_VOLUME_MUTE",
	DPAD_UP: "KEYCODE_DPAD_UP",
	DPAD_DOWN: "KEYCODE_DPAD_DOWN",
	DPAD_LEFT: "KEYCODE_DPAD_LEFT",
	DPAD_RIGHT: "KEYCODE_DPAD_RIGHT",
	DPAD_CENTER: "KEYCODE_DPAD_CENTER",
};

interface ActiveRecording {
	process: ChildProcess;
	/** Process id of screenrecord on the device. */
	pid: number;
	devicePath: string;
	startedAt: number;
}

const validateFileExtension = (filePath: string, allowed: string[]): void => {
	const ext = path.extname(filePath).toLowerCase();
	if (!allowed.includes(ext)) {
		throw new ActionableError(`File extension "${ext}" is not allowed. Use one of: ${allowed.join(", ")}`);
	}
};

const validateOutputPath = (filePath: string): void => {
	if (!path.isAbsolute(filePath)) {
		throw new ActionableError(`Output path must be absolute, got "${filePath}"`);
	}
	const dir = path.dirname(filePath);
	if (!fs.existsSync(dir)) {
		throw new ActionableError(`Directory "${dir}" does not exist. Create it first or use another path.`);
	}
};

export interface AndroidMcpServer {
	server: McpServer;
	/** Ends recordings that are still running and removes their files from the device. */
	cleanup: () => void;
}

export const createServer = (): AndroidMcpServer => {
	const server = new McpServer({
		name: "andro-mcp",
		version: SERVER_VERSION,
	});

	const adb = new AdbClient();
	const ui = new UiInspector(adb);
	const screens = new ScreenTester(adb, ui);
	const activeRecordings = new Map<string, ActiveRecording>();
	const startingRecordings = new Set<string>();

	type ZodShape = Record<string, z.ZodType>;

	interface Annotations {
		readOnlyHint?: boolean;
		destructiveHint?: boolean;
		idempotentHint?: boolean;
	}

	const tool = (
		name: string,
		title: string,
		description: string,
		schema: ZodShape,
		annotations: Annotations,
		cb: (args: any) => Promise<string>
	): void => {
		server.registerTool(
			name,
			{ title, description, inputSchema: schema, annotations },
			(async (args: any) => {
				try {
					const response = await cb(args);
					return { content: [{ type: "text", text: response }] };
				} catch (error: any) {
					if (error instanceof ActionableError) {
						return {
							content: [{ type: "text", text: `${error.message}` }],
							isError: true,
						};
					}
					return {
						content: [{ type: "text", text: `Error: ${error.message}` }],
						isError: true,
					};
				}
			}) as any
		);
	};

	const deviceParam = z
		.string()
		.optional()
		.describe(
			"Device id (serial or host:port). Optional -- when omitted, uses ANDRO_MCP_DEVICE env or auto-selects the connected device (physical devices preferred over emulators)."
		);

	const selectorParams: ZodShape = {
		text: z.string().optional().describe("Match by exact visible text"),
		textContains: z.string().optional().describe("Match by substring of visible text (case-insensitive)"),
		resourceId: z
			.string()
			.optional()
			.describe("Match by resource id. Short ids like 'btn_login' are auto-expanded using the foreground app package"),
		contentDesc: z.string().optional().describe("Match by accessibility label / content description (substring, case-insensitive)"),
		className: z.string().optional().describe("Match by class name, e.g. 'android.widget.Button' or just 'Button'"),
	};

	const requireSelector = (selector: ElementSelector): void => {
		if (!ui.hasAnySelector(selector)) {
			throw new ActionableError(
				"At least one selector is required: text, textContains, resourceId, contentDesc, or className."
			);
		}
	};

	// ------------------------------------------------------------------
	// Device management
	// ------------------------------------------------------------------

	tool(
		"android_list_devices",
		"List Devices",
		"List connected Android devices and emulators with name, Android version, and connection type. Auto-discovers wireless-debugging devices via mDNS when the list is empty.",
		{},
		{ readOnlyHint: true },
		async () => {
			const devices = adb.listDevices();
			if (devices.length === 0) {
				return "No devices found. Connect a device via USB (with USB debugging enabled), start an emulator, or use android_connect_wifi.";
			}
			return JSON.stringify({ devices }, null, 2);
		}
	);

	tool(
		"android_connect_wifi",
		"Connect WiFi Device",
		"Connect to an Android device over WiFi ADB. Accepts HOST or HOST:PORT (port defaults to 5555). The device must have wireless debugging or 'adb tcpip 5555' enabled.",
		{
			host: z.string().describe("Device host, e.g. '192.168.1.3' or '192.168.1.3:5555'"),
		},
		{},
		async ({ host }) => {
			const output = adb.connectWifi(host);
			return output;
		}
	);

	tool(
		"android_device_info",
		"Device Info",
		"Get details of a device: model, Android version, SDK level, screen size, orientation, battery level, and the current foreground app.",
		{ device: deviceParam },
		{ readOnlyHint: true },
		async ({ device }) => {
			const id = adb.resolveDevice(device);
			const size = adb.getScreenSize(id);
			const current = adb.getCurrentApp(id);
			let batteryLevel = "unknown";
			try {
				const battery = adb.shell(id, "dumpsys", "battery");
				batteryLevel = battery.match(/level:\s*(\d+)/)?.[1] ?? "unknown";
			} catch {
				// battery info is optional
			}
			const info = {
				id,
				name: adb.getProp(id, "ro.product.model") || id,
				androidVersion: adb.getProp(id, "ro.build.version.release"),
				sdkLevel: adb.getProp(id, "ro.build.version.sdk"),
				screenSize: `${size.width}x${size.height}`,
				orientation: size.width > size.height ? "landscape" : "portrait",
				batteryLevel,
				foregroundApp: current,
			};
			return JSON.stringify(info, null, 2);
		}
	);

	// ------------------------------------------------------------------
	// App management
	// ------------------------------------------------------------------

	tool(
		"android_list_apps",
		"List Apps",
		"List installed apps that have a launcher activity (package names).",
		{ device: deviceParam },
		{ readOnlyHint: true },
		async ({ device }) => {
			const id = adb.resolveDevice(device);
			const packages = adb
				.shell(id, "cmd", "package", "query-activities", "-a", "android.intent.action.MAIN", "-c", "android.intent.category.LAUNCHER")
				.split("\n")
				.map(line => line.trim())
				.filter(line => line.startsWith("packageName="))
				.map(line => line.substring("packageName=".length))
				.filter((value, index, self) => self.indexOf(value) === index)
				.sort();
			return JSON.stringify({ apps: packages }, null, 2);
		}
	);

	tool(
		"android_launch_app",
		"Launch App",
		"Launch an app by package name. Use android_list_apps to find package names.",
		{
			device: deviceParam,
			packageName: z.string().describe("Package name, e.g. 'com.android.settings'"),
		},
		{},
		async ({ device, packageName }) => {
			const id = adb.resolveDevice(device);
			validatePackageName(packageName);
			try {
				adb.shell(id, "monkey", "-p", packageName, "-c", "android.intent.category.LAUNCHER", "1");
			} catch {
				throw new ActionableError(
					`Failed to launch "${packageName}". Check that the app is installed with android_list_apps.`
				);
			}
			return `Launched app ${packageName}`;
		}
	);

	tool(
		"android_terminate_app",
		"Terminate App",
		"Force-stop a running app by package name.",
		{
			device: deviceParam,
			packageName: z.string().describe("Package name of the app to stop"),
		},
		{ destructiveHint: true },
		async ({ device, packageName }) => {
			const id = adb.resolveDevice(device);
			validatePackageName(packageName);
			adb.shell(id, "am", "force-stop", packageName);
			return `Terminated app ${packageName}`;
		}
	);

	tool(
		"android_install_app",
		"Install App",
		"Install an APK file on the device.",
		{
			device: deviceParam,
			apkPath: z.string().describe("Absolute path to the .apk file on this computer"),
			grantPermissions: z.boolean().optional().describe("Grant all runtime permissions at install time (useful for testing)"),
		},
		{},
		async ({ device, apkPath, grantPermissions }) => {
			const id = adb.resolveDevice(device);
			if (!fs.existsSync(apkPath)) {
				throw new ActionableError(`APK file not found at "${apkPath}"`);
			}
			const args = ["install", "-r"];
			if (grantPermissions) {
				args.push("-g");
			}
			args.push(apkPath);
			adb.adb(id, ...args);
			return `Installed app from ${apkPath}`;
		}
	);

	tool(
		"android_uninstall_app",
		"Uninstall App",
		"Uninstall an app from the device by package name.",
		{
			device: deviceParam,
			packageName: z.string().describe("Package name of the app to uninstall"),
		},
		{ destructiveHint: true },
		async ({ device, packageName }) => {
			const id = adb.resolveDevice(device);
			validatePackageName(packageName);
			adb.adb(id, "uninstall", packageName);
			return `Uninstalled app ${packageName}`;
		}
	);

	// ------------------------------------------------------------------
	// Screen observation
	// ------------------------------------------------------------------

	server.registerTool(
		"android_take_screenshot",
		{
			title: "Take Screenshot",
			description:
				"Take a screenshot of the device screen and return it as an image. Use android_list_elements first when you need coordinates of UI elements. Do not cache this result.",
			inputSchema: { device: deviceParam },
			annotations: { readOnlyHint: true },
		},
		(async ({ device }: { device?: string }) => {
			try {
				const id = adb.resolveDevice(device);
				const screenshot = adb.screenshot(id);
				return {
					content: [{ type: "image", data: screenshot.toString("base64"), mimeType: "image/png" }],
				};
			} catch (error: any) {
				return {
					content: [{ type: "text", text: error instanceof ActionableError ? error.message : `Error: ${error.message}` }],
					isError: true,
				};
			}
		}) as any
	);

	tool(
		"android_save_screenshot",
		"Save Screenshot",
		"Take a screenshot and save it to a PNG file on this computer.",
		{
			device: deviceParam,
			saveTo: z.string().describe("Absolute path to save the screenshot to, ending with .png"),
		},
		{},
		async ({ device, saveTo }) => {
			validateFileExtension(saveTo, ALLOWED_SCREENSHOT_EXTENSIONS);
			validateOutputPath(saveTo);
			const id = adb.resolveDevice(device);
			fs.writeFileSync(saveTo, adb.screenshot(id));
			return `Screenshot saved to: ${saveTo}`;
		}
	);

	tool(
		"android_list_elements",
		"List Screen Elements",
		"List UI elements on the current screen with text, accessibility labels, resource ids, and pixel coordinates. Use this to find where to tap. Do not cache this result.",
		{ device: deviceParam },
		{ readOnlyHint: true },
		async ({ device }) => {
			const id = adb.resolveDevice(device);
			const elements = ui.getElements(id).map(el => ({
				type: el.type,
				text: el.text,
				label: el.label,
				identifier: el.identifier,
				focused: el.focused,
				clickable: el.clickable,
				coordinates: {
					x: el.rect.x + Math.floor(el.rect.width / 2),
					y: el.rect.y + Math.floor(el.rect.height / 2),
				},
				rect: el.rect,
			}));
			return JSON.stringify({ elements }, null, 2);
		}
	);

	tool(
		"android_wait_for_element",
		"Wait For Element",
		"Wait until a UI element appears on screen. Use this instead of a fixed sleep when content loads dynamically. Returns element info and center coordinates when found.",
		{
			device: deviceParam,
			...selectorParams,
			timeout: z.coerce.number().min(1).max(120).optional().describe("Max seconds to wait. Defaults to 10."),
		},
		{ readOnlyHint: true },
		async ({ device, timeout, ...selector }) => {
			const id = adb.resolveDevice(device);
			requireSelector(selector);
			const found = await ui.waitForElement(id, selector, (timeout ?? 10) * 1000);
			if (!found) {
				throw new ActionableError(
					`Element not found within ${timeout ?? 10}s for selector ${ui.describeSelector(selector)}. Check the screen with android_list_elements.`
				);
			}
			const center = elementCenter(found);
			return `Element found: ${JSON.stringify({ ...found, center })}`;
		}
	);

	// ------------------------------------------------------------------
	// Interaction
	// ------------------------------------------------------------------

	tool(
		"android_tap",
		"Tap Screen",
		"Tap the screen at x,y pixel coordinates. Use android_list_elements to find element coordinates.",
		{
			device: deviceParam,
			x: z.coerce.number().describe("X coordinate in pixels"),
			y: z.coerce.number().describe("Y coordinate in pixels"),
		},
		{},
		async ({ device, x, y }) => {
			const id = adb.resolveDevice(device);
			adb.shell(id, "input", "tap", `${x}`, `${y}`);
			return `Tapped at (${x}, ${y})`;
		}
	);

	tool(
		"android_tap_element",
		"Tap Element",
		"Find a UI element by selector and tap its center. More reliable than coordinate taps for dynamic layouts. Waits for the element to appear (default 5s).",
		{
			device: deviceParam,
			...selectorParams,
			index: z.coerce.number().min(0).optional().describe("Which match to tap when multiple elements match (0-based). Defaults to 0."),
			timeout: z.coerce.number().min(1).max(60).optional().describe("Max seconds to wait for the element. Defaults to 5."),
		},
		{},
		async ({ device, index, timeout, ...selector }) => {
			const id = adb.resolveDevice(device);
			requireSelector(selector);
			const wantedIndex = index ?? 0;
			const found = await ui.waitForElement(id, selector, (timeout ?? 5) * 1000, wantedIndex);
			if (!found) {
				throw new ActionableError(
					`Element not found within ${timeout ?? 5}s for selector ${ui.describeSelector(selector)} (index ${wantedIndex}). Check the screen with android_list_elements.`
				);
			}
			const center = elementCenter(found);
			adb.shell(id, "input", "tap", `${center.x}`, `${center.y}`);
			return `Tapped element ${ui.describeSelector(selector)} at (${center.x}, ${center.y})`;
		}
	);

	tool(
		"android_double_tap",
		"Double Tap",
		"Double-tap the screen at x,y pixel coordinates.",
		{
			device: deviceParam,
			x: z.coerce.number().describe("X coordinate in pixels"),
			y: z.coerce.number().describe("Y coordinate in pixels"),
		},
		{},
		async ({ device, x, y }) => {
			const id = adb.resolveDevice(device);
			adb.shell(id, "input", "tap", `${x}`, `${y}`);
			await new Promise(resolve => setTimeout(resolve, 100));
			adb.shell(id, "input", "tap", `${x}`, `${y}`);
			return `Double-tapped at (${x}, ${y})`;
		}
	);

	tool(
		"android_long_press",
		"Long Press",
		"Long-press the screen at x,y pixel coordinates.",
		{
			device: deviceParam,
			x: z.coerce.number().describe("X coordinate in pixels"),
			y: z.coerce.number().describe("Y coordinate in pixels"),
			duration: z.coerce.number().min(100).max(10000).optional().describe("Press duration in milliseconds. Defaults to 500."),
		},
		{},
		async ({ device, x, y, duration }) => {
			const id = adb.resolveDevice(device);
			const ms = duration ?? 500;
			adb.shell(id, "input", "swipe", `${x}`, `${y}`, `${x}`, `${y}`, `${ms}`);
			return `Long-pressed at (${x}, ${y}) for ${ms}ms`;
		}
	);

	tool(
		"android_swipe",
		"Swipe Screen",
		"Swipe in a direction. Starts from screen center by default, or from given x,y coordinates.",
		{
			device: deviceParam,
			direction: z.enum(["up", "down", "left", "right"]).describe("Swipe direction"),
			x: z.coerce.number().optional().describe("Start X coordinate. Defaults to screen center."),
			y: z.coerce.number().optional().describe("Start Y coordinate. Defaults to screen center."),
			distance: z.coerce.number().optional().describe("Swipe distance in pixels. Defaults to ~55% of screen for center swipes, 30% for coordinate swipes."),
			duration: z.coerce.number().min(50).max(5000).optional().describe("Swipe duration in milliseconds. Defaults to 500."),
		},
		{},
		async ({ device, direction, x, y, distance, duration }) => {
			const id = adb.resolveDevice(device);
			const size = adb.getScreenSize(id);
			const ms = duration ?? 500;

			let x0: number, y0: number, x1: number, y1: number;

			if (x !== undefined && y !== undefined) {
				const dY = distance ?? Math.floor(size.height * 0.3);
				const dX = distance ?? Math.floor(size.width * 0.3);
				x0 = x1 = x;
				y0 = y1 = y;
				switch (direction) {
					case "up": y1 = Math.max(0, y - dY); break;
					case "down": y1 = Math.min(size.height, y + dY); break;
					case "left": x1 = Math.max(0, x - dX); break;
					case "right": x1 = Math.min(size.width, x + dX); break;
				}
			} else {
				const centerX = size.width >> 1;
				const centerY = size.height >> 1;
				const dY = distance ? Math.floor(distance / 2) : Math.floor(size.height * 0.3);
				const dX = distance ? Math.floor(distance / 2) : Math.floor(size.width * 0.3);
				x0 = x1 = centerX;
				y0 = y1 = centerY;
				switch (direction) {
					case "up": y0 = centerY + dY; y1 = centerY - dY; break;
					case "down": y0 = centerY - dY; y1 = centerY + dY; break;
					case "left": x0 = centerX + dX; x1 = centerX - dX; break;
					case "right": x0 = centerX - dX; x1 = centerX + dX; break;
				}
			}

			adb.shell(id, "input", "swipe", `${x0}`, `${y0}`, `${x1}`, `${y1}`, `${ms}`);
			return `Swiped ${direction} from (${x0}, ${y0}) to (${x1}, ${y1})`;
		}
	);

	tool(
		"android_drag",
		"Drag And Drop",
		"Drag from one point and drop at another (uses a slow swipe that triggers drag behavior).",
		{
			device: deviceParam,
			fromX: z.coerce.number().describe("Start X coordinate"),
			fromY: z.coerce.number().describe("Start Y coordinate"),
			toX: z.coerce.number().describe("End X coordinate"),
			toY: z.coerce.number().describe("End Y coordinate"),
			duration: z.coerce.number().min(100).max(10000).optional().describe("Drag duration in milliseconds. Defaults to 1500."),
		},
		{},
		async ({ device, fromX, fromY, toX, toY, duration }) => {
			const id = adb.resolveDevice(device);
			const ms = duration ?? 1500;
			adb.shell(id, "input", "draganddrop", `${fromX}`, `${fromY}`, `${toX}`, `${toY}`, `${ms}`);
			return `Dragged from (${fromX}, ${fromY}) to (${toX}, ${toY})`;
		}
	);

	tool(
		"android_type_text",
		"Type Text",
		"Type text into the currently focused input field. Tap the field first. ASCII only (adb limitation).",
		{
			device: deviceParam,
			text: z.string().describe("The text to type (ASCII only)"),
			submit: z.boolean().optional().describe("Press ENTER after typing"),
			clear: z.boolean().optional().describe("Clear the field before typing (select-all + delete)"),
		},
		{},
		async ({ device, text, submit, clear }) => {
			const id = adb.resolveDevice(device);
			if (!adb.isAscii(text)) {
				throw new ActionableError(
					"Non-ASCII text is not supported by 'adb shell input text'. Type the ASCII part or use the device keyboard."
				);
			}

			if (clear) {
				try {
					adb.shell(id, "input", "keycombination", "CTRL_LEFT", "A");
					adb.shell(id, "input", "keyevent", "KEYCODE_FORWARD_DEL");
				} catch {
					// keycombination requires Android 11+; fall back to repeated deletes
					adb.shell(id, "input", "keyevent", "KEYCODE_MOVE_END");
					const dels = Array(30).fill("KEYCODE_DEL").join(" ");
					adb.shell(id, `for k in ${dels}; do input keyevent $k; done`);
				}
			}

			for (const chunk of textChunks(text)) {
				adb.shell(id, "input", "text", adb.escapeShellText(chunk));
			}
			if (submit) {
				adb.shell(id, "input", "keyevent", "KEYCODE_ENTER");
			}
			return `Typed text: ${text}${submit ? " (submitted)" : ""}`;
		}
	);

	tool(
		"android_press_key",
		"Press Key",
		"Press a hardware or navigation key. Common keys: BACK, HOME, ENTER, MENU, APP_SWITCH, POWER, VOLUME_UP, VOLUME_DOWN, DELETE, TAB, DPAD_UP/DOWN/LEFT/RIGHT/CENTER. Any Android KEYCODE_* name or numeric keycode also works.",
		{
			device: deviceParam,
			key: z.string().describe("Key name (e.g. 'BACK', 'KEYCODE_CAMERA') or numeric keycode"),
		},
		{},
		async ({ device, key }) => {
			const id = adb.resolveDevice(device);
			const upper = key.trim().toUpperCase();
			let keycode: string;
			if (/^\d+$/.test(upper)) {
				keycode = upper;
			} else if (!/^[A-Z0-9_]+$/.test(upper)) {
				throw new ActionableError(`Invalid key "${key}". Use a KEYCODE_* name or a numeric keycode.`);
			} else {
				keycode = KEYCODE_ALIASES[upper] ?? (upper.startsWith("KEYCODE_") ? upper : `KEYCODE_${upper}`);
			}
			adb.shell(id, "input", "keyevent", keycode);
			return `Pressed key: ${keycode}`;
		}
	);

	tool(
		"android_open_url",
		"Open URL",
		"Open a URL in the default browser on the device.",
		{
			device: deviceParam,
			url: z.string().describe("The http(s) URL to open"),
		},
		{},
		async ({ device, url }) => {
			const allowUnsafe = env("ALLOW_UNSAFE_URLS") === "1";
			if (!allowUnsafe && !url.startsWith("http://") && !url.startsWith("https://")) {
				throw new ActionableError(
					"Only http:// and https:// URLs are allowed. Set ANDRO_MCP_ALLOW_UNSAFE_URLS=1 to allow other schemes (e.g. deep links)."
				);
			}
			const id = adb.resolveDevice(device);
			adb.shell(id, "am", "start", "-a", "android.intent.action.VIEW", "-d", adb.escapeShellText(url));
			return `Opened URL: ${url}`;
		}
	);

	tool(
		"android_open_notifications",
		"Open Notifications",
		"Expand the notification shade to inspect notifications. Use android_list_elements or android_take_screenshot afterwards to read them, and BACK key to close.",
		{ device: deviceParam },
		{},
		async ({ device }) => {
			const id = adb.resolveDevice(device);
			adb.shell(id, "cmd", "statusbar", "expand-notifications");
			return "Notification shade expanded";
		}
	);

	// ------------------------------------------------------------------
	// System
	// ------------------------------------------------------------------

	tool(
		"android_set_orientation",
		"Set Orientation",
		"Set the screen orientation (disables auto-rotate).",
		{
			device: deviceParam,
			orientation: z.enum(["portrait", "landscape"]).describe("Desired orientation"),
		},
		{},
		async ({ device, orientation }) => {
			const id = adb.resolveDevice(device);
			const value = orientation === "portrait" ? 0 : 1;
			adb.shell(id, "settings", "put", "system", "accelerometer_rotation", "0");
			adb.shell(id, "settings", "put", "system", "user_rotation", `${value}`);
			return `Orientation set to ${orientation}`;
		}
	);

	tool(
		"android_start_recording",
		"Start Screen Recording",
		"Start recording the device screen in the background. Stop it with android_stop_recording. Max duration is 180 seconds (Android limit).",
		{
			device: deviceParam,
			timeLimit: z.coerce.number().min(1).max(MAX_RECORDING_SECONDS).optional().describe("Auto-stop after this many seconds. Defaults to 180 (maximum)."),
		},
		{},
		async ({ device, timeLimit }) => {
			const id = adb.resolveDevice(device);
			if (activeRecordings.has(id) || startingRecordings.has(id)) {
				throw new ActionableError(
					`Device "${id}" is already being recorded. Stop it first with android_stop_recording.`
				);
			}

			const devicePath = `/sdcard/android-mcp-recording-${Date.now()}.mp4`;
			startingRecordings.add(id);
			try {
				// `exec` keeps the process id, so the printed one belongs to screenrecord
				// and stopping this recording leaves other recordings alone
				const child = adb.spawnAdb(
					id,
					"shell",
					`echo $$; exec screenrecord --time-limit ${timeLimit ?? MAX_RECORDING_SECONDS} ${devicePath}`
				);
				let output = "";
				let exited = false;
				child.stderr?.on("data", chunk => { output += chunk; });
				child.on("error", () => { exited = true; });
				child.on("close", () => { exited = true; });
				const pid = await new Promise<number | null>(resolve => {
					const timer = setTimeout(() => resolve(null), 15000);
					const done = (value: number | null) => {
						clearTimeout(timer);
						resolve(value);
					};
					let head = "";
					child.stdout?.on("data", chunk => {
						head += chunk;
						const m = head.match(/^\s*(\d+)\r?\n([\s\S]*)/);
						if (m) {
							output += m[2];
							done(Number(m[1]));
						}
					});
					child.on("error", () => done(null));
					child.on("close", () => done(null));
				});
				// a device that cannot record gives up right away
				await new Promise(resolve => setTimeout(resolve, 700));
				if (pid === null || exited) {
					child.kill("SIGKILL");
					adb.tryShell(id, "rm", "-f", devicePath);
					throw new ActionableError(
						`Could not start screen recording on ${id}.${output.trim() ? ` ${output.trim()}` : ""}`
					);
				}
				activeRecordings.set(id, { process: child, pid, devicePath, startedAt: Date.now() });
			} finally {
				startingRecordings.delete(id);
			}

			return `Screen recording started on ${id}. Use android_stop_recording to stop and save it.`;
		}
	);

	tool(
		"android_stop_recording",
		"Stop Screen Recording",
		"Stop the active screen recording, pull the video from the device, and save it as an .mp4 file on this computer.",
		{
			device: deviceParam,
			saveTo: z.string().optional().describe("Absolute path to save the .mp4 to. Defaults to a temporary file."),
		},
		{},
		async ({ device, saveTo }) => {
			const id = adb.resolveDevice(device);
			const recording = activeRecordings.get(id);
			if (!recording) {
				throw new ActionableError(
					`No active recording for device "${id}". Start one with android_start_recording.`
				);
			}
			activeRecordings.delete(id);

			const outputPath = saveTo ?? path.join(os.tmpdir(), `android-recording-${Date.now()}.mp4`);
			if (saveTo) {
				validateFileExtension(saveTo, ALLOWED_RECORDING_EXTENSIONS);
				validateOutputPath(saveTo);
			}

			// ask screenrecord on the device to finalize the file gracefully
			try {
				adb.shell(id, "kill", "-2", `${recording.pid}`);
			} catch {
				// already exited (e.g. time limit reached)
			}

			await new Promise<void>(resolve => {
				const timer = setTimeout(() => {
					recording.process.kill("SIGKILL");
					resolve();
				}, 10000);
				if (recording.process.exitCode !== null) {
					clearTimeout(timer);
					resolve();
					return;
				}
				recording.process.on("close", () => {
					clearTimeout(timer);
					resolve();
				});
			});

			// give the device a moment to flush the mp4 moov atom
			await new Promise(resolve => setTimeout(resolve, 1000));

			try {
				adb.adb(id, "pull", recording.devicePath, outputPath);
			} catch (error: any) {
				throw new ActionableError(
					`Failed to pull recording from device: ${error.message}. The file may still be at ${recording.devicePath} on the device.`
				);
			}
			try {
				adb.shell(id, "rm", recording.devicePath);
			} catch {
				// non-fatal
			}

			const durationSeconds = Math.round((Date.now() - recording.startedAt) / 1000);
			const sizeMB = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(2);
			return `Recording saved to ${outputPath} (${sizeMB} MB, ~${durationSeconds}s)`;
		}
	);

	tool(
		"android_logcat",
		"Read Logcat",
		"Read recent device logs. Useful for debugging apps (Flutter, React Native, native). The 'crash' buffer contains crash reports.",
		{
			device: deviceParam,
			lines: z.coerce.number().min(1).max(2000).optional().describe("Number of recent lines to fetch. Defaults to 200."),
			buffer: z.enum(["main", "system", "crash", "events", "all"]).optional().describe("Log buffer to read. Defaults to 'main'. Use 'crash' for crash reports."),
			filter: z.string().optional().describe("Only return lines containing this text (case-insensitive), e.g. a package name or 'flutter'"),
		},
		{ readOnlyHint: true },
		async ({ device, lines, buffer, filter }) => {
			const id = adb.resolveDevice(device);
			const count = lines ?? 200;
			const buf = buffer ?? "main";
			const args = ["logcat", "-d", "-t", `${count}`];
			if (buf === "all") {
				args.push("-b", "main", "-b", "system", "-b", "crash", "-b", "events");
			} else {
				args.push("-b", buf);
			}
			let output = adb.adb(id, ...args).toString();
			if (filter) {
				const needle = filter.toLowerCase();
				output = output
					.split("\n")
					.filter(line => line.toLowerCase().includes(needle))
					.join("\n");
			}
			if (output.trim() === "") {
				return `No log lines matched (buffer: ${buf}${filter ? `, filter: "${filter}"` : ""}).`;
			}
			return output;
		}
	);

	// ------------------------------------------------------------------
	// Screen sizes
	// ------------------------------------------------------------------

	const screenSet = z.enum(["phones", "tablets", "chromebooks"]);

	/** Asks the user a yes/no question through the client. Anything but a clear yes is a no. */
	const askUser = async (message: string): Promise<boolean> => {
		const answer = await server.server.elicitInput(
			{
				message,
				requestedSchema: {
					type: "object",
					properties: { confirm: { type: "boolean", title: "Yes, run the test" } },
					required: ["confirm"],
				},
			},
			{ timeout: 10 * 60 * 1000 }
		);
		return answer.action === "accept" && answer.content?.confirm === true;
	};

	tool(
		"android_list_screen_profiles",
		"List Screen Profiles",
		"List the screens android_test_screens can try: 20 phones, 20 tablets and 20 Chromebooks, each with size, density and size in dp.",
		{ set: screenSet.optional().describe("Only this set. Defaults to all three.") },
		{ readOnlyHint: true },
		async ({ set }) => {
			const sets = set ? [set as keyof typeof SCREEN_SETS] : (Object.keys(SCREEN_SETS) as Array<keyof typeof SCREEN_SETS>);
			const listed = Object.fromEntries(
				sets.map(name => [
					name,
					SCREEN_SETS[name].map((p, i) => `${i + 1}. ${p.width}x${p.height} at ${p.dpi}dpi (${dpSize(p)}): ${p.note}`),
				])
			);
			return JSON.stringify(listed, null, 2);
		}
	);

	tool(
		"android_test_screens",
		"Test Screen Sizes",
		"Show the current screen of the app on 20 different screens and report layout problems on each: content cut off at the edge, touch targets under 48dp, Flutter overflows, and the app closing. " +
			"Starts with 20 phone screens; set 'tablets' or 'chromebooks' to start there. Open the screen to test first. " +
			"The user is asked before the test starts, and again before it goes on to the tablets and to the Chromebooks. " +
			"The device's own screen changes size while this runs (about 3 seconds per screen) and is put back at the end. Screenshots are saved to saveDir; look at the ones with issues.",
		{
			device: deviceParam,
			set: screenSet.optional().describe("Which 20 screens to start with. Defaults to 'phones'."),
			packageName: z.string().optional().describe("App under test. When given, it is reopened if a size change closes it, and that is reported."),
			saveDir: z.string().optional().describe("Absolute path of a folder for the screenshots. Defaults to a new folder in the temp directory."),
			offset: z.coerce.number().int().min(0).max(19).optional().describe("Skip this many screens of the set. Defaults to 0."),
			limit: z.coerce.number().int().min(1).max(20).optional().describe("Try at most this many screens. Defaults to 20. Use 5 to 10 if your client times out."),
			settle: z.coerce.number().min(300).max(10000).optional().describe("Milliseconds to wait after each size change. Defaults to 1200."),
			confirmed: z.boolean().optional().describe("Only for clients that cannot show a question to the user: true after the user said yes to this test. Never set it on your own."),
		},
		{},
		async ({ device, set, packageName, saveDir, offset, limit, settle, confirmed }) => {
			const id = adb.resolveDevice(device);
			if (packageName) {
				validatePackageName(packageName);
			}
			if (saveDir && !path.isAbsolute(saveDir)) {
				throw new ActionableError(`saveDir must be absolute, got "${saveDir}"`);
			}
			const order = ["phones", "tablets", "chromebooks"] as const;
			const first = (set ?? "phones") as (typeof order)[number];
			const whole = offset === undefined && limit === undefined;
			const question = (name: string): string =>
				`Test ${whole ? 20 : "the chosen"} ${name.replace(/s$/, "")} screens on ${id}? ` +
				"The screen of the device changes size for about a minute and returns to its own size afterwards.";

			const canAsk = server.server.getClientCapabilities()?.elicitation !== undefined;
			if (canAsk) {
				if (!(await askUser(question(first)))) {
					throw new ActionableError("The user chose not to run the screen test. Do not retry.");
				}
			} else if (confirmed !== true) {
				throw new ActionableError(
					`This client cannot show a question, so ask the user yourself: "${question(first)}" ` +
						"Call android_test_screens again with confirmed: true only if they say yes."
				);
			}

			const folder = saveDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "andro-mcp-screens-"));
			const runs = [];
			let physical = "";
			let next: string | undefined;
			for (const name of order.slice(order.indexOf(first))) {
				if (runs.length > 0) {
					// each further set is the user's decision, not the agent's
					if (!whole) {
						break;
					}
					if (!canAsk) {
						next = `Ask the user whether to continue with the 20 ${name.replace(/s$/, "")} screens. If they say yes, call android_test_screens with set "${name}" and confirmed: true.`;
						break;
					}
					if (!(await askUser(`The ${runs[runs.length - 1].set} are done. ${question(name)}`))) {
						next = `The user chose not to continue with the ${name}. Do not run them.`;
						break;
					}
				}
				const run = await screens.run(id, {
					set: name,
					saveDir: folder,
					packageName,
					offset: offset ?? 0,
					limit: limit ?? 20,
					settleMs: settle ?? 1200,
				});
				physical = run.physical;
				runs.push({
					set: name,
					tested: run.results.length,
					withIssues: run.results.filter(r => r.issues.length > 0).length,
					results: run.results,
				});
			}
			return JSON.stringify(
				{
					device: id,
					deviceScreen: physical,
					screenshots: folder,
					note: "The device is back at its own screen size. 'scaled' screens were made smaller with their density, which keeps the layout the same.",
					...(next ? { next } : {}),
					runs,
				},
				null,
				2
			);
		}
	);

	tool(
		"android_reset_screen",
		"Reset Screen Size",
		"Put the device back at its own screen size and density. Use it if a screen test was interrupted and the screen looks wrong.",
		{ device: deviceParam },
		{ idempotentHint: true },
		async ({ device }) => {
			const id = adb.resolveDevice(device);
			screens.reset(id);
			return `Screen size and density of ${id} are back at the device's own.`;
		}
	);

	// ------------------------------------------------------------------
	// Google Play
	// ------------------------------------------------------------------

	const readPackage = (id: string, packageName: string) => {
		validatePackageName(packageName);
		const info = parsePackageDump(adb.shell(id, "dumpsys", "package", packageName), packageName);
		if (!info) {
			throw new ActionableError(`"${packageName}" is not installed on ${id}. Install the release build first.`);
		}
		return info;
	};

	tool(
		"android_store_checklist",
		"Google Play Checklist",
		"Check an installed app against a Google Play release checklist: target API level, release build, sensitive permissions that need a declaration, privacy, content, ads, payments, store listing and developer account. " +
			"Items that can be read from the device are checked; the others stay open until the developer confirms them. Looks for a newer checklist once a week. " +
			"It prepares a release and does not replace Google's review.",
		{
			device: deviceParam,
			packageName: z.string().describe("Package name of the installed app"),
		},
		{ readOnlyHint: true },
		async ({ device, packageName }) => {
			const id = adb.resolveDevice(device);
			const info = readPackage(id, packageName);
			const loaded = await loadChecklist();
			const results = evaluate(loaded.checklist, info, readTicks(packageName));
			return renderChecklist(packageName, info, loaded, results);
		}
	);

	tool(
		"android_store_checklist_tick",
		"Tick Checklist Item",
		"Tick or untick one item of the Google Play checklist that needs the developer. Ask the developer first and put their answer in the note: never tick an item on your own judgment. Items checked on the device cannot be ticked.",
		{
			device: deviceParam,
			packageName: z.string().describe("Package name of the app"),
			id: z.string().describe("Item id from android_store_checklist, e.g. 'privacy-policy'"),
			done: z.boolean().describe("true to tick, false to untick"),
			note: z.string().max(500).optional().describe("What the developer confirmed, e.g. the privacy policy URL. Required when ticking."),
		},
		{},
		async ({ device, packageName, id: itemId, done, note }) => {
			const id = adb.resolveDevice(device);
			const info = readPackage(id, packageName);
			const { checklist } = await loadChecklist();
			const item = requireItem(checklist, itemId);
			if (!needsPerson(item, info)) {
				throw new ActionableError(`"${itemId}" is checked on the device and cannot be ticked. Fix the app and run android_store_checklist again.`);
			}
			if (!done) {
				writeTick(packageName, itemId, null);
				return `Unticked ${itemId}.`;
			}
			if (!note || note.trim().length < 3) {
				throw new ActionableError("A note with what the developer confirmed is required to tick an item.");
			}
			writeTick(packageName, itemId, { note: note.trim(), at: new Date().toISOString(), version: checklist.version });
			return `Ticked ${itemId}: ${item.title}.`;
		}
	);

	const cleanup = (): void => {
		screens.restoreAll();
		for (const [id, recording] of activeRecordings) {
			adb.tryShell(id, "kill", "-2", `${recording.pid}`);
			recording.process.kill("SIGKILL");
			adb.tryShell(id, "rm", "-f", recording.devicePath);
		}
		activeRecordings.clear();
	};

	return { server, cleanup };
};
