# Changelog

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
