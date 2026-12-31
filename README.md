<p align="center"><img src=".github/showcase/logo.png" width="112" alt="andro-mcp logo"></p>

# andro-mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 18+](https://img.shields.io/badge/Node.js-18%2B-green.svg)](https://nodejs.org)
[![MCP](https://img.shields.io/badge/protocol-Model%20Context%20Protocol-8A2BE2)](https://modelcontextprotocol.io)

An MCP (Model Context Protocol) server that gives AI agents full control of Android devices and emulators through plain ADB — no companion APK, no extra daemon, no telemetry.

It also tests a screen of your app on 20 phones, 20 tablets and 20 Chromebooks, and checks the app against a Google Play release checklist.

![An agent uses andro-mcp while the adb log shows each command](.github/showcase/demo.gif)

> Formerly `android-mcp`. The tools keep their `android_` names, and the old `ANDROID_MCP_*` variables still work.

With this server, agents like Claude Code, Claude Desktop, or Cursor can **see** the screen (screenshots + UI hierarchy) and **act** on it (tap, swipe, type, launch apps, read logs, record video) on any device that `adb` can reach.

```
You: "Open Settings, turn on dark mode, and show me a screenshot"
Agent: launches the app, navigates by reading the UI hierarchy,
       taps the right elements, and returns a screenshot — hands-free.
```

## What it looks like

| Every adb command, as it runs | 20 screens in one call | Google Play checklist |
|---|---|---|
| ![andro-mcp log](.github/showcase/adb-log.png) | ![Screen test](.github/showcase/screen-test.png) | ![Store checklist](.github/showcase/store-checklist.png) |

The pictures and the demo show real output of andro-mcp, drawn in a macOS-style window. They were made with a simulated device, so they are not photos of a Mac or a phone.

## Why another Android MCP?

This project merges the best ideas of two excellent servers into one dependency-light TypeScript implementation:

| Inspiration | What was adopted |
|---|---|
| [mobile-mcp](https://github.com/mobile-next/mobile-mcp) | App management, uiautomator-based element listing, screenshots, screen recording, orientation control |
| [Android-MCP](https://github.com/CursorTouch/Android-MCP) | WiFi ADB + mDNS auto-discovery, selector-based taps, wait-for-element, smart default-device selection |

Differences by design:

- **ADB only.** No uiautomator2 server APK on the device, no `mobilecli` binary on the host.
- **Zero telemetry.** Nothing about you, your apps or your devices leaves the computer. The only request andro-mcp makes by itself is a download of its own checklist file from this repository, at most once a week ([details](#google-play-checklist)).
- **Android-first.** No iOS code paths to carry around.
- **Agent-friendly errors.** Failures return actionable messages that tell the agent what to try next.

## Requirements

- **Node.js 18+**
- **Android platform-tools** (`adb`) — auto-detected from `ANDROID_HOME`, `~/Library/Android/sdk` (macOS), or `%LOCALAPPDATA%\Android\Sdk` (Windows), with `PATH` as fallback
- An Android device with **USB debugging** or **wireless debugging** enabled, or a running **emulator**

## Installation

From npm ([npmjs.com/package/andro-mcp](https://www.npmjs.com/package/andro-mcp)):

```bash
claude mcp add android -- npx -y andro-mcp
```

From source:

```bash
git clone https://github.com/qalvinahmad/andro-mcp.git
cd andro-mcp
npm install
npm run build
```

### Claude Code

```bash
claude mcp add android -- node /path/to/andro-mcp/dist/index.js
```

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "android": {
      "command": "node",
      "args": ["/path/to/andro-mcp/dist/index.js"]
    }
  }
}
```

### Cursor / other MCP clients

Any client that speaks MCP over stdio works the same way: run `node /path/to/andro-mcp/dist/index.js` as the server command.

### Environment variables (all optional)

| Variable | Purpose |
|---|---|
| `ANDRO_MCP_DEVICE` | Default device id used when a tool call omits `device` |
| `ANDRO_MCP_ALLOW_UNSAFE_URLS` | Set to `1` to allow non-http(s) URLs (e.g. deep links) in `android_open_url` |
| `ANDRO_MCP_LOG` | Set to `0` to stop writing the adb log |
| `ANDRO_MCP_OFFLINE` | Set to `1` to never look for a newer checklist |
| `ANDRO_MCP_HOME` | Folder for the adb log, the checklist and ticked items. Default `~/.andro-mcp` |
| `ANDROID_HOME` | Android SDK location, used to locate `adb` |

## Device selection

Every tool accepts an optional `device` parameter. When omitted, the server resolves the target in this order:

1. `ANDRO_MCP_DEVICE` environment variable
2. The only online device, if exactly one is connected
3. The first **physical** device (USB or WiFi preferred over emulators)

`android_list_devices` also auto-connects wireless-debugging peers advertised via mDNS (`adb mdns services`) when the device list is empty — devices on the same network appear without any manual `adb connect`.

## Capabilities — 31 tools

### Device management

| Tool | Description | Key parameters |
|---|---|---|
| `android_list_devices` | List connected devices with name, Android version, connection type (usb/wifi/emulator), and state. Auto-discovers mDNS wireless peers. | — |
| `android_connect_wifi` | Connect over WiFi ADB. Port defaults to 5555. | `host` |
| `android_device_info` | Model, Android version, SDK level, screen size, orientation, battery level, foreground app. | `device?` |

### App management

| Tool | Description | Key parameters |
|---|---|---|
| `android_list_apps` | List installed apps that have a launcher activity. | `device?` |
| `android_launch_app` | Launch an app by package name. | `packageName` |
| `android_terminate_app` | Force-stop a running app. | `packageName` |
| `android_install_app` | Install an APK, optionally granting all runtime permissions. | `apkPath`, `grantPermissions?` |
| `android_uninstall_app` | Uninstall an app. | `packageName` |

### Screen observation

| Tool | Description | Key parameters |
|---|---|---|
| `android_take_screenshot` | Screenshot returned inline as an image the agent can see. | `device?` |
| `android_save_screenshot` | Screenshot saved to a local `.png` file. | `saveTo` |
| `android_list_elements` | UI hierarchy: element type, text, accessibility label, resource id, focus/clickable state, and center tap coordinates. | `device?` |
| `android_wait_for_element` | Poll until an element appears — use instead of fixed sleeps for dynamic content. | selector, `timeout?` |

### Interaction

| Tool | Description | Key parameters |
|---|---|---|
| `android_tap` | Tap at pixel coordinates. | `x`, `y` |
| `android_tap_element` | Find an element by selector and tap its center. Waits up to `timeout` (default 5 s) for it to appear. | selector, `index?`, `timeout?` |
| `android_double_tap` | Double-tap at coordinates. | `x`, `y` |
| `android_long_press` | Long-press at coordinates. | `x`, `y`, `duration?` |
| `android_swipe` | Directional swipe from screen center or from given coordinates. | `direction`, `x?`, `y?`, `distance?`, `duration?` |
| `android_drag` | Drag and drop between two points. | `fromX`, `fromY`, `toX`, `toY`, `duration?` |
| `android_type_text` | Type into the focused field (ASCII), optionally clearing it first and/or submitting with ENTER. | `text`, `submit?`, `clear?` |
| `android_press_key` | Press a key: `BACK`, `HOME`, `ENTER`, `APP_SWITCH`, `VOLUME_UP`, any `KEYCODE_*` name, or a numeric keycode. | `key` |
| `android_open_url` | Open an http(s) URL in the default browser. | `url` |
| `android_open_notifications` | Expand the notification shade. | `device?` |

### System

| Tool | Description | Key parameters |
|---|---|---|
| `android_set_orientation` | Force portrait/landscape (disables auto-rotate). | `orientation` |
| `android_start_recording` | Start background screen recording (max 180 s, Android limit). | `timeLimit?` |
| `android_stop_recording` | Stop recording, pull the `.mp4` to this computer. | `saveTo?` |
| `android_logcat` | Read recent logs with buffer selection (`main`/`system`/`crash`/`events`/`all`) and substring filter. Great for debugging Flutter/React Native crashes. | `lines?`, `buffer?`, `filter?` |

### Screen sizes

| Tool | Description | Key parameters |
|---|---|---|
| `android_test_screens` | Show the current screen of the app on 20 phones, then tablets and Chromebooks, and report layout problems on each. Asks the user before each set. | `set?`, `packageName?`, `saveDir?`, `offset?`, `limit?` |
| `android_list_screen_profiles` | List the 60 screens with size, density and size in dp. | `set?` |
| `android_reset_screen` | Put the device back at its own size and density. | `device?` |

### Google Play

| Tool | Description | Key parameters |
|---|---|---|
| `android_store_checklist` | Check an installed app against the release checklist. | `packageName` |
| `android_store_checklist_tick` | Tick an item the developer has confirmed. | `packageName`, `id`, `done`, `note` |

### Element selectors

`android_tap_element` and `android_wait_for_element` accept any combination of:

| Selector | Matching |
|---|---|
| `text` | Exact visible text |
| `textContains` | Substring of visible text, case-insensitive |
| `resourceId` | Full id (`com.app:id/btn_login`) or short id (`btn_login`, auto-expanded using the foreground app package) |
| `contentDesc` | Substring of accessibility label, case-insensitive |
| `className` | Full class (`android.widget.Button`) or suffix (`Button`) |

## Test on 20 phones, 20 tablets and 20 Chromebooks

Open the screen you want to check, then ask the agent to test it. The test runs by itself, and you decide each step:

1. andro-mcp asks you before it starts with the 20 phones.
2. When the phones are done, it asks whether to go on with the 20 tablets.
3. When the tablets are done, it asks whether to go on with the 20 Chromebooks.

A no ends the test there and keeps the results so far. The question comes from your MCP client, so the agent cannot answer it for you. In a client that cannot show questions, the agent has to ask you in the chat and gets one set per yes.

`android_test_screens` gives the connected device the size and density of each screen in turn, and for each one saves a screenshot and reports:

- text or buttons cut off at the edge of the screen
- touch targets smaller than 48dp
- Flutter layout overflows from the log
- the app closing when the size changes

| Set | Screens |
|---|---|
| `phones` (first) | 20 phone screens from 320dp to 448dp wide, 16:9 to 22:9, including the cover screen of a foldable |
| `tablets` | 20 tablet screens from 600dp wide, 4:3 to 16:10, portrait and landscape, including the inner screen of a foldable |
| `chromebooks` | 20 laptop screens from 1280x720 to 4K, 16:9, 16:10 and 3:2 |

The screens are sizes and densities found on real devices. They are not copies of one model each: a layout depends on the size in dp and the shape, and those are what the sets vary. `android_list_screen_profiles` shows all 60.

What to know before you run it:

- **The phone's own screen changes while the test runs**, about 3 seconds per screen, and returns to its size at the end, also when the client disconnects. If it ever stays wrong, call `android_reset_screen` or run `adb shell wm size reset; adb shell wm density reset`.
- Android accepts at most twice the real screen in each direction. Larger screens are scaled down together with their density, so the size in dp and the layout stay the same. The report marks them `scaled`.
- It changes the size of the screen, not the device: a Chromebook's keyboard, mouse and windows are not simulated. Use a real device or emulator for those.
- Some MCP clients stop a tool after a minute. Use `limit` and `offset` to test in parts.

## Google Play checklist

`android_store_checklist` goes through 40 points that Google Play asks of an app, grouped as technical requirements, privacy and data, permissions that need a declaration, content and behaviour, and store listing and account.

- Points that can be read from the installed app are checked: the target API level, release build, and each sensitive permission the app requests.
- The other points stay open until the developer confirms them, for example that the privacy policy is linked or that the Data safety form is correct. The agent ticks one with `android_store_checklist_tick` and must give the developer's answer as a note. Ticks are saved per app in `~/.andro-mcp/store`.
- Every open or failed point links to Google's own page.

Keeping it current:

- The checklist is the file [`checklist/play-store.json`](checklist/play-store.json), dated by its last edit. Once a week andro-mcp downloads that file from this repository and uses it if it is newer. The request carries nothing about you or your app, and `ANDRO_MCP_OFFLINE=1` turns it off.
- A downloaded checklist is used only if every field has the expected shape and every link goes to Google.
- When the checklist changes, points ticked before are shown as "confirm again".
- A checklist older than 120 days says so in its output.

The checklist helps you prepare a release. It is not legal advice and it does not replace Google's review: Google Play changes its policies several times a year and decides for itself. Read the linked page before you rely on a point.

## Watch adb in real time

Every adb command the server runs is written to `~/.andro-mcp/adb.log` with its time, result and duration. To follow it while an agent works, run this in a second terminal:

```bash
node /path/to/andro-mcp/dist/index.js log
```

Typed text is hidden in the log, because it may be a password. `ANDRO_MCP_LOG=0` turns the log off.

## Usage examples

Prompts you can give an agent once the server is connected:

- *"List my devices and take a screenshot of the current screen."*
- *"Open the Settings app and toggle dark mode."*
- *"Install ~/Downloads/app-release.apk with all permissions granted, launch it, and check logcat for errors."*
- *"Fill in the login form: tap the field with resource id `email`, type `user@example.com`, then tap the Login button."*
- *"Record the screen while you walk through the onboarding flow, then save the video to my desktop."*
- *"My Flutter app crashed — read the crash buffer and tell me why."*
- *"Open the checkout screen and test it on the 20 phone screens. Show me the screenshots with problems."*
- *"Test this screen on tablets and Chromebooks too."*
- *"Run the Google Play checklist for com.example.shop and tell me what is left to do."*

## How it works (spec)

```
┌──────────────┐   stdio (JSON-RPC / MCP)   ┌─────────────┐   adb CLI   ┌─────────────┐
│  MCP client   │ ◄────────────────────────► │  andro-mcp  │ ◄─────────► │   device /  │
│ (Claude, ...) │                            │  (Node.js)  │             │   emulator  │
└──────────────┘                            └─────────────┘             └─────────────┘
```

- **Transport:** stdio, stateless — one server process per client session.
- **Screenshots:** `adb exec-out screencap -p`, returned as PNG (inline base64 image or file). Warnings that some devices print before the image are dropped.
- **UI hierarchy:** `adb exec-out uiautomator dump /dev/tty`, parsed with `fast-xml-parser`, retried up to 10× when the bridge returns a null root. Elements with no size or no useful text/id are filtered out.
- **Input:** `adb shell input` (tap/swipe/text/keyevent/draganddrop). Text is shell-escaped; only ASCII is supported by `input text`, and non-ASCII input returns an actionable error instead of typing garbage. `%s` is typed as text, not as the space `input text` would make of it.
- **Recording:** `adb shell screenrecord` spawned in the background; stop sends `SIGINT` to the process id of that recording, waits for the file to finalize, then `adb pull`s it. Other recordings on the device keep running. A recording that is still running when the client disconnects is ended and its file removed from the device.
- **Foreground app detection:** `dumpsys activity activities` (`ResumedActivity`, covering both pre- and post-Android-13 formats) with `dumpsys window` (`mFocusedApp`) as fallback.
- **Screen size and orientation:** read as the screen is turned now, so swipes stay on screen in landscape.
- **Errors:** every failure is returned with `isError`, with a message that says what to try next.
- **Screen tests:** `wm size` and `wm density`, with the earlier values put back afterwards.
- **Checklist:** `dumpsys package` for the target API level, build flags and requested permissions.
- **Safety rails:** package names validated against `[a-zA-Z0-9_.]`, output paths must be absolute with allowed extensions, URLs restricted to http(s) unless explicitly overridden.

### Project layout

```
src/
├── index.ts    entry point — stdio transport, `log` command
├── server.ts   MCP server + 31 tool registrations
├── adb.ts      adb discovery/execution, device resolution, WiFi + mDNS connect
├── ui.ts       uiautomator dump parsing, selector matching, wait-for-element
├── screens.ts  the 60 screens, the screen test and its layout checks
├── store.ts    Google Play checklist: loading, checks and ticks
└── config.ts   environment variables, home folder, adb log
checklist/
└── play-store.json   the checklist itself
```

## Development

```bash
npm run watch      # rebuild on change
npm run inspector  # test tools interactively with MCP Inspector
npm test           # build, then run the tests against a fake adb (no device needed)
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| Screen looks stretched or tiny after a test | Call `android_reset_screen`, or run `adb shell wm size reset` and `adb shell wm density reset`. |
| `adb not found` | Install Android platform-tools and/or set `ANDROID_HOME`. |
| `No Android devices connected` | Enable USB debugging (or wireless debugging), accept the RSA prompt on the device, check `adb devices`. |
| Screenshot is black | The screen is off — send `android_press_key` with `WAKEUP` first. |
| `Failed to dump UI hierarchy` | The foreground screen is secure (password field, DRM). Use `android_take_screenshot` instead. |
| Non-ASCII text fails | `adb shell input text` is ASCII-only. Type the ASCII portion or use the device keyboard. |
| WiFi connect fails | Ensure wireless debugging or `adb tcpip 5555` is active and the host is reachable. |

## Tech stack

TypeScript · Node.js · MCP · adb

## Documentation

- [Documentation](docs/README.md): features, platforms and how to try it
- [Changelog](CHANGELOG.md): what changed and when

## Contributing

Issues and pull requests are welcome. Keep changes small and focused:

1. Fork and create a feature branch.
2. `npm test` must pass.
3. Verify against a real device or emulator where possible (MCP Inspector makes this easy).
4. Describe the behavior change in the PR.

## From the developer of Hub

andro-mcp is made by the developer of **Hub**, a set of tools for running and testing Flutter apps on real phones. They are published and you can try them:

<p>
  <a href="https://github.com/qalvinahmad/hub"><img src="https://raw.githubusercontent.com/qalvinahmad/hub/main/.github/showcase/hub-promo.gif" width="560" alt="Hub: run a Flutter app on a phone by scanning a QR code"></a>
</p>

<p>
  <a href="https://github.com/qalvinahmad/hub"><img src="https://img.shields.io/badge/Open-hub%20(Flutter%20CLI)-2142e8?style=for-the-badge&logo=github" alt="Open the hub repository"></a>
  <a href="https://github.com/qalvinahmad/hub-macos"><img src="https://img.shields.io/badge/Open-Hub%20for%20macOS-2142e8?style=for-the-badge&logo=github" alt="Open the Hub for macOS repository"></a>
  <a href="https://github.com/qalvinahmad/hub-android"><img src="https://img.shields.io/badge/Open-Hub%20for%20Android-2142e8?style=for-the-badge&logo=github" alt="Open the Hub for Android repository"></a>
</p>

- [**hub**](https://github.com/qalvinahmad/hub): a command line tool, on pub.dev as [`hub_flutter`](https://pub.dev/packages/hub_flutter). Type `flutter run hub`, scan the QR code, and the build installs on the phone.
- [**Hub for macOS**](https://github.com/qalvinahmad/hub-macos): a Mac app that pairs Android phones over Wi-Fi and shows their logs. Download it from its [releases](https://github.com/qalvinahmad/hub-macos/releases/latest).
- [**Hub for Android**](https://github.com/qalvinahmad/hub-android): the phone app that installs each new build.

## Publishing

`npm publish` runs the tests first. The workflow in `.github/workflows/publish.yml` publishes when a GitHub release is published; it needs the repository secret `NPM_TOKEN`.

## Trademarks

Android, Google Play and Chromebook are trademarks of Google LLC. andro-mcp is an independent project and is not affiliated with or endorsed by Google.

## License

[MIT](LICENSE) © Alvin Ahmad ([@qalvinahmad](https://github.com/qalvinahmad))

## Previews

| | |
|---|---|
| ![](assets/previews/preview-1.png) | ![](assets/previews/preview-2.png) |
| ![](assets/previews/preview-3.png) | ![](assets/previews/preview-4.png) |
| ![](assets/previews/preview-5.png) | ![](assets/previews/preview-6.png) |

[Watch the demo video](assets/demo.mp4)
