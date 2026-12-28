#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { adbLogPath, followAdbLog } from "./config.js";
import { createServer, SERVER_VERSION } from "./server.js";

const USAGE = `andro-mcp ${SERVER_VERSION}

  andro-mcp            start the MCP server on stdio (what MCP clients run)
  andro-mcp log        show every adb command the server runs, as it runs
  andro-mcp --version

The log is ${adbLogPath()}. Typed text is hidden in it. ANDRO_MCP_LOG=0 turns it off.`;

const main = async (): Promise<void> => {
	const command = process.argv[2];
	if (command === "log") {
		followAdbLog(text => process.stdout.write(text));
		return;
	}
	if (command === "--version" || command === "-v") {
		console.log(SERVER_VERSION);
		return;
	}
	if (command !== undefined) {
		console.log(USAGE);
		process.exitCode = command === "--help" || command === "-h" ? 0 : 64;
		return;
	}

	const { server, cleanup } = createServer();
	const transport = new StdioServerTransport();

	// a recording must not keep running on the device once the client is gone
	let closing = false;
	const shutdown = (): void => {
		if (closing) {
			return;
		}
		closing = true;
		cleanup();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
	process.stdin.on("end", shutdown);
	server.server.onclose = shutdown;

	await server.connect(transport);
	console.error("andro-mcp server running on stdio");
};

main().catch(error => {
	console.error("Fatal error:", error);
	process.exit(1);
});
