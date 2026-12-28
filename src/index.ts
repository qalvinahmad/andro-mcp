#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { createServer } from "./server.js";

const main = async (): Promise<void> => {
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
	console.error("android-mcp server running on stdio");
};

main().catch(error => {
	console.error("Fatal error:", error);
	process.exit(1);
});
