/**
 * A stand-in for every provider's server: their catalogs (recorded ones where
 * `tests/fixtures` has one), a chat answer in either protocol, and Kilo's and
 * Cline's sign-ins.
 */

import { readFileSync } from "node:fs";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

export const ANSWER = "Hi from the stub.";
export const GOOD_KEY = "test-good-key";
export const NEXT_KEY = "test-next-key";

const recorded = (name: string): unknown =>
	JSON.parse(
		readFileSync(
			new URL(`../../tests/fixtures/${name}`, import.meta.url),
			"utf8",
		),
	);

/** A row most gateways' mappers read, priced unless `price` is 0. */
const row = (id: string, price: number) => ({
	id,
	name: id,
	object: "model",
	type: "chat",
	api: "chat",
	category_type: "LLM",
	context_length: 100_000,
	context_window: 100_000,
	max_output_tokens: 9000,
	supported_endpoint_types: ["openai"],
	supported_parameters: ["tools", "reasoning"],
	supports_tool_calling: true,
	capabilities: ["tools", "chat", "text"],
	input_modalities: ["text"],
	architecture: {
		modality: "text->text",
		input_modalities: ["text"],
		output_modalities: ["text"],
	},
	pricing: { prompt: String(price), completion: String(price) },
	input_price: price,
	output_price: price,
	min_prompt_price: price,
	min_completion_price: price,
});
const GENERIC = {
	data: [
		row("deepseek/deepseek-v4-flash", 0.000001),
		row("minimax/minimax-m3:free", 0),
		row("openai/gpt-oss-120b-free", 0),
	],
};
const mergeModel = (model: string, price: number) => ({
	model,
	display_name: model,
	vendors: {
		v: {
			availability_status: "available",
			context_window: 100_000,
			max_output_tokens: 8000,
			capabilities: { input: ["text"], output: ["text", "tool_use"] },
			pricing: { input_per_million: price, output_per_million: price },
		},
	},
});

/** A row of OpenCode's catalog; its prices are per million tokens. */
const zen = (id: string, price: number, type = "chat") => ({
	id,
	type,
	cost: { text: { input: { price }, output: { price } } },
});

/** Catalogs by host; `GENERIC` for the rest. */
const CATALOGS: Record<string, unknown> = {
	"opencode.ai": {
		data: [
			zen("big-pickle", 0),
			zen("claude-next-free", 0),
			zen("gpt-5.4", 2),
			zen("jev-free", 0, "decision"),
		],
	},
	"openrouter.ai": {
		data: [
			row("z-ai/glm-5.3:free", 0),
			row("openrouter/auto", 0),
			row("z-ai/glm-5", 0.000001),
		],
	},
	"api-gateway.merge.dev": {
		data: [mergeModel("nvidia/nemotron", 0), mergeModel("openai/gpt-5", 1)],
	},
	"api.cline.bot": recorded("catalogs/cline-models-2026-11-14.json"),
	"api.commandcode.ai": recorded("commandcode-catalog-2026-11-14.json"),
	"api.deepinfra.com": recorded("catalogs/deepinfra-2026-11-14.json"),
	"api.fastrouter.ai": recorded("catalogs/fastrouter-2026-11-14.json"),
	"api.kilo.ai": recorded("catalogs/kilo-2026-11-14.json"),
	"api.novita.ai": recorded("catalogs/novita-2026-11-15.json"),
	"api.routeway.ai": recorded("catalogs/routeway-2026-11-15.json"),
	"api.sambanova.ai": recorded("catalogs/sambanova-2026-11-15.json"),
	"api.trustedrouter.com": recorded("catalogs/trustedrouter-2026-11-26.json"),
	"api.venice.ai": recorded("catalogs/venice-2026-11-15.json"),
	"api.xkiro.com": recorded("catalogs/xkiro-2026-11-15.json"),
	"router.requesty.ai": recorded("catalogs/requesty-2026-11-15.json"),
	"zenmux.ai": recorded("catalogs/zenmux-2026-12-25.json"),
};
const CLINE_FREE = recorded("catalogs/cline-recommended-2026-11-14.json");

export interface Chat {
	readonly at: number;
	readonly url: string;
	readonly key: string | undefined;
	readonly headers: IncomingMessage["headers"];
	readonly body: {
		readonly model: string;
		readonly messages: { readonly role: string }[];
		readonly [field: string]: unknown;
	};
}

/** What a test sets and reads; `reset` before each. */
export const stub = {
	/** The models Agnes lists; it alone refuses a key it does not know. */
	agnes: [] as string[],
	/** The keys Agnes was asked with. */
	asked: [] as string[],
	/** The hosts asked for a catalog, Agnes aside. */
	listed: [] as string[],
	/** What a catalog's answer waits for, Agnes aside. */
	held: undefined as Promise<void> | undefined,
	chats: [] as Chat[],
	answer: ANSWER,
	/** Headers its chat answers carry. */
	headers: {} as Record<string, string>,
	/** Refusals the next chat requests get, in order. */
	refusals: [] as { code: string; message: string }[],
	/** The error the next answers break off with, instead of ending. */
	breakOff: undefined as string | undefined,
	/** Chat answers wait for this after their first part. */
	hold: undefined as Promise<void> | undefined,
	/** Cline's token refreshes so far, and whether they are refused. */
	refreshes: 0,
	refuseRefresh: false,
	reset(): void {
		stub.agnes = ["agnes-3.0-flash", "agnes-2.5-pro", "agnes-image-1"];
		stub.asked = [];
		stub.listed = [];
		stub.held = undefined;
		stub.chats = [];
		stub.answer = ANSWER;
		stub.headers = {};
		stub.refusals = [];
		stub.breakOff = undefined;
		stub.hold = undefined;
		stub.refreshes = 0;
		stub.refuseRefresh = false;
	},
};

const json = (
	response: ServerResponse,
	value: unknown,
	status = 200,
	headers = {},
) => {
	response.writeHead(status, {
		...headers,
		"content-type": "application/json",
	});
	response.end(JSON.stringify(value));
};

const events = (response: ServerResponse, list: [string, object][]) => {
	response.writeHead(200, {
		...stub.headers,
		"content-type": "text/event-stream",
	});
	for (const [event, data] of list)
		response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
};

async function chatCompletion(response: ServerResponse): Promise<void> {
	const chunk = (delta: object, finish_reason: string | null) => ({
		id: "1",
		object: "chat.completion.chunk",
		created: 0,
		model: "m",
		choices: [{ index: 0, delta, finish_reason }],
	});
	events(response, [
		["message", chunk({ role: "assistant", content: stub.answer }, null)],
	]);
	await stub.hold;
	const last =
		stub.breakOff === undefined
			? chunk({}, "stop")
			: { error: { code: "insufficient_quota", message: stub.breakOff } };
	response.write(`data: ${JSON.stringify(last)}\n\n`);
	response.end("data: [DONE]\n\n");
}

function anthropicMessage(response: ServerResponse): void {
	const usage = { input_tokens: 1, output_tokens: 1 };
	events(response, [
		[
			"message_start",
			{
				type: "message_start",
				message: {
					id: "1",
					type: "message",
					role: "assistant",
					model: "m",
					content: [],
					stop_reason: null,
					usage,
				},
			},
		],
		[
			"content_block_start",
			{
				type: "content_block_start",
				index: 0,
				content_block: { type: "text", text: "" },
			},
		],
		[
			"content_block_delta",
			{
				type: "content_block_delta",
				index: 0,
				delta: { type: "text_delta", text: stub.answer },
			},
		],
		["content_block_stop", { type: "content_block_stop", index: 0 }],
		[
			"message_delta",
			{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage },
		],
		["message_stop", { type: "message_stop" }],
	]);
	response.end();
}

/** What Cline's token endpoints answer; valid for an hour. */
const clineTokens = (accessToken: string) => ({
	success: true,
	data: {
		accessToken,
		refreshToken: `${accessToken}-refresh`,
		expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
	},
});

const server = createServer(async (request, response) => {
	let text = "";
	for await (const chunk of request) text += chunk;
	const host = String(request.headers["x-stub-host"]);
	const url = new URL(request.url!, `https://${host}`);
	const path = url.pathname;
	const bearer = request.headers.authorization?.slice("Bearer ".length);

	if (host === "models.dev") return json(response, {}, 503);
	// Pi Roam's own catalogs: none newer than the ones it ships.
	if (host === "pi.dev") return json(response, {}, 404);
	if (path.endsWith("/chat/completions") || path.endsWith("/messages")) {
		stub.chats.push({
			at: Date.now(),
			url: `https://${host}${path}`,
			key: bearer ?? (request.headers["x-api-key"] as string | undefined),
			headers: request.headers,
			body: JSON.parse(text),
		});
		const refusal = stub.refusals.shift();
		if (refusal !== undefined) {
			return json(response, { error: refusal }, 429, stub.headers);
		}
		return path.endsWith("/messages")
			? anthropicMessage(response)
			: chatCompletion(response);
	}
	if (host === "apihub.agnes-ai.com") {
		stub.asked.push(bearer ?? "");
		return bearer === GOOD_KEY || bearer === NEXT_KEY
			? json(response, { data: stub.agnes.map((id) => ({ id })) })
			: json(response, { error: { message: `Invalid key ${bearer}` } }, 401);
	}
	if (path === "/api/device-auth/codes")
		return json(response, {
			code: "poll-token",
			verificationUrl: "https://kilo.example/device?code=ABCD-1234",
			expiresIn: 60,
		});
	if (path === "/api/device-auth/codes/poll-token")
		return json(response, { status: "approved", token: "kilo-account" });
	if (path.endsWith("/auth/authorize"))
		return json(response, {
			redirect_url: url.searchParams.get("callback_url"),
		});
	if (path.endsWith("/auth/token"))
		return json(response, clineTokens(`cline-${JSON.parse(text).code}`));
	if (path.endsWith("/auth/refresh")) {
		stub.refreshes += 1;
		return stub.refuseRefresh
			? json(response, { error: "revoked" }, 401)
			: json(response, clineTokens(`cline-fresh-${stub.refreshes}`));
	}
	if (path.endsWith("/api/show"))
		return json(response, {
			capabilities: ["completion", "tools"],
			model_info: { "a.context_length": 65_536 },
		});
	if (path.includes("recommended")) return json(response, CLINE_FREE);
	stub.listed.push(host);
	await stub.held;
	return json(response, CATALOGS[host] ?? GENERIC);
});

/** Starts it, for this process's requests and its workers'. */
export async function startStub(): Promise<void> {
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const redirect = new URL("./redirect.mjs", import.meta.url).href;
	process.env.PI_FREE_TEST_STUB = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	process.env.NODE_OPTIONS = `--import=${redirect}`;
	await import(redirect);
}

export const stopStub = () => {
	server.close();
	server.closeAllConnections();
};
