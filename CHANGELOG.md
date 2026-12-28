# Changelog

## 1.2.1

- The repository is now `qalvinahmad/andro-mcp`. Links, the npm page and the address of the published checklist point there.

## 1.2.0

- `android_test_screens` asks the user before it starts, and again before it continues with the tablets and with the Chromebooks. One call now runs phones, tablets and Chromebooks in turn, as far as the user says yes.
- In a client that cannot show questions, the agent must ask in the chat and pass `confirmed: true`, and gets one set per call.
- The result lists one entry per set under `runs`.
- Ready for npm: `npx -y andro-mcp`, tests before every publish, and a workflow that publishes a GitHub release to npm.
- README: links to Hub, by the same developer.

## 1.1.0

- Renamed to **andro-mcp**. The tools keep their `android_` names. `ANDRO_MCP_*` variables replace `ANDROID_MCP_*`, which still work.
- `android_test_screens`: shows the current screen on 20 phones (default), 20 tablets or 20 Chromebooks and reports content cut off at the edge, touch targets under 48dp, Flutter overflows and the app closing. The device gets its own size back afterwards, also when the client disconnects.
- `android_list_screen_profiles` lists the 60 screens, and `android_reset_screen` puts the device back at its own size.
- `android_store_checklist`: 40 points Google Play asks of an app. The target API level, release build and sensitive permissions are checked on the device; the developer confirms the rest.
- `android_store_checklist_tick` ticks a point with the developer's answer as a note. Ticks are asked again when the checklist changes.
- The checklist is looked up in this repository once a week, so it can change without a new version. `ANDRO_MCP_OFFLINE=1` turns that off.
- `andro-mcp log` shows every adb command as it runs. Typed text is hidden.
- Logo, demo and pictures in the README.

## 1.0.1

- Update `@modelcontextprotocol/sdk` to 1.32 and `zod` to 4, which clears every `npm audit` finding.
- `android_type_text` types `%s` as text. It used to become a space.
- Screenshots work on devices that print a warning before the image.
- Swipes, `android_device_info` and the orientation follow the way the screen is turned now, also with auto-rotate on.
- Failures are marked as errors (`isError`) for the MCP client.
- `android_stop_recording` stops only its own recording, and `android_start_recording` reports a device that cannot record.
- A recording that is still running when the client disconnects is ended and removed from the device.
- Add tests that run against a fake adb, and CI on Linux, macOS and Windows.

## 1.0.0

- Initial release with 26 tools.
