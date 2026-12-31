#!/usr/bin/env node
/**
 * Stands in for Bun running `lib/opencode-relay.ts`'s script: forwards what it
 * gets to OpenCode (over `redirect.mjs`, so to the stub), names itself in a
 * header, says how many requests are open when asked to, and ends with its
 * parent. `tests/opencode-relay.test.ts` runs the script itself on Bun.
 */

import { createServer } from "node:http";
import process from "node:process";

/** Like the real script, it forwards to known addresses only. */
const ADDRESSES = ["chat/completions", "messages", "responses"].flatMap(
	(path) =>
		["zen", "inference"].map(
			(root) => `https://opencode.ai/${root}/v1/${path}`,
		),
);

let open = 0;
const count = (change) => {
	open += change;
	if (process.env.PI_FREE_OPENCODE_RELAY_REPORT === "1")
		console.log(`OPEN=${open}`);
};

const server = createServer(async (request, response) => {
	count(1);
	response.on("close", () => count(-1));
	const parts = [];
	for await (const part of request) parts.push(part);
	const { host: _host, connection: _connection, ...headers } = request.headers;
	delete headers["content-length"];
	delete headers["transfer-encoding"];
	const [path] = request.url.split("?");
	const address = ADDRESSES.find((each) => each.endsWith(`.ai${path}`));
	if (!address) return void response.writeHead(404).end();
	const answer = await fetch(address, {
		method: request.method,
		headers: { ...headers, "x-relay": String(process.pid) },
		body: Buffer.concat(parts),
	});
	response.writeHead(answer.status, {
		"content-type": answer.headers.get("content-type") ?? "",
		"x-relay": String(process.pid),
	});
	for await (const part of answer.body) response.write(part);
	response.end();
});
server.listen(0, "127.0.0.1", () => {
	console.log(`PORT=${server.address().port}`);
});
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
