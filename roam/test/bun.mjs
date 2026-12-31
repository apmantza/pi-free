#!/usr/bin/env node
/**
 * Stands in for Bun running `lib/opencode-relay.ts`'s script: forwards what it
 * gets to OpenCode (over `redirect.mjs`, so to the stub), names itself in a
 * header, and ends with its parent.
 */

import { createServer } from "node:http";
import process from "node:process";

const server = createServer(async (request, response) => {
	const parts = [];
	for await (const part of request) parts.push(part);
	const { host: _host, connection: _connection, ...headers } = request.headers;
	delete headers["content-length"];
	delete headers["transfer-encoding"];
	const answer = await fetch(`https://opencode.ai${request.url}`, {
		method: request.method,
		headers: { ...headers, "x-relay": String(process.pid) },
		body: Buffer.concat(parts),
	});
	response.writeHead(answer.status, {
		"content-type": answer.headers.get("content-type") ?? "",
	});
	response.end(Buffer.from(await answer.arrayBuffer()));
});
server.listen(0, "127.0.0.1", () => {
	console.log(`PORT=${server.address().port}`);
});
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
