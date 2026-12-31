# Andro MCP documentation

Andro MCP is an MCP (Model Context Protocol) server that gives AI agents control of Android devices and emulators through plain ADB, with no companion APK, no extra daemon and no telemetry. Agents can see the screen through screenshots and the UI hierarchy, and act on it: tap, swipe, type, launch apps, read logs and record video. It also tests a screen of your app on 20 phones, 20 tablets and 20 Chromebooks, and checks the app against a Google Play release checklist.

## Contents

- [Try it](#try-it)
- [Features](#features)
- [Platforms and technology](#platforms-and-technology)
- [Source code](#source-code)

## Try it

- To install it yourself, follow the steps in the [README](../README.md).
- Watch the [promo video](../assets/demo.mp4).
- See the screenshots in the [README](../README.md).

## Features

- Screenshots and UI hierarchy so agents can see the screen
- Tap, swipe, type, launch apps, read logs and record video
- Plain ADB: no companion APK, no extra daemon, no telemetry
- Tests one screen on 20 phones, 20 tablets and 20 Chromebooks
- Google Play release checklist

## Platforms and technology

| | |
|---|---|
| Version | 1.2.1 |
| Category | Developer Tools |
| Platforms | Node.js |
| Built with | TypeScript, Node.js, MCP, adb |

## Source code

The source code is in this repository.

Changes are listed in the [changelog](../CHANGELOG.md).
