// Exercise the real Pi boundary and SDK settlement notification; only HTTP is stubbed.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";

let home: string | undefined;
let session: Awaited<ReturnType<typeof createAgentSession>>["session"];
let httpServer: Server | undefined;

afterEach(async () => {
	session?.dispose();
	(await import("../lib/logger.ts")).flushLogsSync();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	if (home) rmSync(home, { recursive: true, force: true });
	if (httpServer) {
		await new Promise<void>((done, reject) =>
			httpServer!.close((error) => (error ? reject(error) : done())),
		);
		httpServer = undefined;
	}
});

async function runFallback(
	options: {
		abort?: boolean;
		budget?: number;
		autoContinue?: boolean;
		secondFails?: boolean;
		firstStatus?: number;
		providerContinues?: boolean;
		toolBeforeFailure?: boolean;
		pending?: "context-only" | "follow-up";
		pickModelAfterDeferral?: "c" | "back-to-a";
		abortOnModelSelect?: boolean;
		abortAfter503?: boolean;
		stall?: "watchdog" | "escape";
		restore?: "manual" | "auto_next_turn";
		/** Models that answer 429 besides `a`. */
		alsoFails?: string[];
		/** `free.json` contents. */
		config?: Record<string, unknown>;
		/** Runs before each model request, e.g. to move the clock. */
		onRequest?: (model: string) => void;
		/** Pick `c` from inside the host's model_select for our switch to `b`. */
		pickDuringSwitch?: boolean;
	} = {},
) {
	vi.resetModules();
	mkdirSync(".smoke-artifacts", { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts/auto-fallback-"));
	const cwd = home;
	const agentDir = resolve(cwd, ".pi/agent");
	mkdirSync(agentDir, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("AUTO_FALLBACK", "true");
	vi.stubEnv("AUTO_FALLBACK_SCOPE", "provider");
	vi.stubEnv(
		"AUTO_FALLBACK_AUTO_CONTINUE",
		String(options.autoContinue ?? true),
	);
	vi.stubEnv("AUTO_FALLBACK_AUTO_CONTINUE_MAX", String(options.budget ?? 3));
	vi.stubEnv("FALLBACK_NOTIFY", "silent");
	vi.stubEnv(
		"AUTO_FALLBACK_STALL_TIMEOUT_MS",
		options.stall === "watchdog" ? "50" : "0",
	);
	vi.stubEnv("FALLBACK_RESTORE", options.restore ?? "manual");
	const provider = "fallback-fixture";
	writeFileSync(
		resolve(home, ".pi/free.json"),
		JSON.stringify(options.config ?? {}),
	);
	const toolPath = resolve(cwd, "tool-fixture.txt");
	if (options.toolBeforeFailure)
		writeFileSync(toolPath, "tool result to preserve");
	const completion = (chunk: object) =>
		new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	let localRequestCount = 0;
	const events: string[] = [];
	const requestBodies: {
		model: string;
		messages: { role: string; content: unknown }[];
	}[] = [];
	let localBaseUrl = "https://fallback-fixture.invalid/v1";
	if (options.abortAfter503) {
		httpServer = createServer((request, response) => {
			localRequestCount++;
			const chunks: Buffer[] = [];
			request.on("data", (chunk: Buffer) => chunks.push(chunk));
			request.on("end", () => {
				const body = JSON.parse(
					Buffer.concat(chunks).toString(),
				) as (typeof requestBodies)[number];
				requestBodies.push(body);
				events.push(`request:${body.model}`);
				response.writeHead(503, { "content-type": "application/json" });
				response.end(
					JSON.stringify({ error: { message: "service unavailable" } }),
				);
			});
		});
		await new Promise<void>((done) => httpServer!.listen(0, "127.0.0.1", done));
		const address = httpServer.address();
		if (!address || typeof address === "string")
			throw new Error("Local HTTP fixture did not bind a TCP port");
		localBaseUrl = `http://127.0.0.1:${address.port}/v1`;
	}
	const fixtureFetch = vi.fn(async (input: unknown, init?: RequestInit) => {
		const body =
			input instanceof Request ? await input.text() : String(init?.body);
		const request = JSON.parse(body) as (typeof requestBodies)[number];
		requestBodies.push(request);
		events.push(`request:${request.model}`);
		options.onRequest?.(request.model);
		if (options.stall && request.model === "a") {
			// First delta arrives, then the stream goes silent until aborted.
			const signal = input instanceof Request ? input.signal : init?.signal;
			const chunk = {
				id: "fixture-stall",
				choices: [{ index: 0, delta: { content: "partial" } }],
			};
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(
							new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`),
						);
						signal?.addEventListener("abort", () =>
							controller.error(signal.reason),
						);
					},
				}),
				{ headers: { "content-type": "text/event-stream" } },
			);
		}
		if (options.toolBeforeFailure && requestBodies.length === 1) {
			return completion({
				id: "fixture-tool",
				choices: [
					{
						index: 0,
						delta: {
							tool_calls: [
								{
									index: 0,
									id: "call_fixture",
									type: "function",
									function: {
										name: "read",
										arguments: JSON.stringify({ path: toolPath }),
									},
								},
							],
						},
						finish_reason: "tool_calls",
					},
				],
			});
		}
		if (
			(request.model === "a" &&
				!events.includes("continue:a") &&
				!(options.pending === "follow-up" && requestBodies.length > 2)) ||
			(request.model === "b" && options.secondFails) ||
			options.alsoFails?.includes(request.model)
		) {
			return Response.json(
				{
					error: {
						message:
							options.firstStatus === 401
								? "invalid api key"
								: "rate limit exceeded",
					},
				},
				{
					status: request.model === "a" ? (options.firstStatus ?? 429) : 429,
				},
			);
		}
		return completion({
			id: "fixture",
			choices: [
				{
					index: 0,
					delta: { content: "resumed" },
					finish_reason: "stop",
				},
			],
		});
	});
	if (!options.abortAfter503) vi.stubGlobal("fetch", fixtureFetch);
	const { createAutoFallback } = await import("../lib/auto-fallback/index.ts");
	const { registerWithGlobalToggle } = await import("../lib/registry.ts");
	const settingsManager = SettingsManager.inMemory({
		retry: {
			enabled: true,
			maxRetries: 1,
			baseDelayMs: 1,
			provider: { maxRetries: 0 },
		},
		compaction: { enabled: false },
	});
	const runtime = await ModelRuntime.create({
		authPath: resolve(agentDir, "auth.json"),
		modelsPath: resolve(agentDir, "models.json"),
		modelsStorePath: resolve(agentDir, "models-store.json"),
	});
	const models = ["a", "b", "c"].map<ProviderModelConfig>((id) => ({
		id,
		name: `Fixture ${id}`,
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 8192,
		maxTokens: 1024,
	}));
	runtime.registerProvider(provider, {
		baseUrl: localBaseUrl,
		api: "openai-completions",
		models,
	});
	runtime.setRuntimeApiKey(provider, "fixture");
	registerWithGlobalToggle(
		provider,
		{ all: models, free: models },
		() => {},
		true,
	);
	let markSelectStarted!: () => void;
	let releaseModelSelect!: () => void;
	const selectStarted = new Promise<void>((done) => {
		markSelectStarted = done;
	});
	const modelSelectGate = new Promise<void>((done) => {
		releaseModelSelect = done;
	});
	let boundarySignal: AbortSignal | undefined;
	let pendingSent = false;
	let pickedDuringSwitch = false;
	async function boot(sessionManager: SessionManager) {
		const handle = createAutoFallback();
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			extensionFactories: [
				(pi) => {
					pi.on("model_select", async (event) => {
						if (
							!options.pickDuringSwitch ||
							pickedDuringSwitch ||
							event.model.id !== "b"
						)
							return;
						pickedDuringSwitch = true;
						await pi.setModel(runtime.getModel(provider, "c")!);
					});
					pi.on("model_select", async (event, ctx) => {
						if (!options.abortOnModelSelect || event.model.id !== "b") return;
						boundarySignal = ctx.signal;
						events.push("model-select:waiting");
						markSelectStarted();
						await modelSelectGate;
						events.push("model-select:released");
					});
					pi.on("agent_before_settle", (event) => {
						if (event.outcome !== "error") return;
						if (options.pending && !pendingSent) {
							pendingSent = true;
							pi.sendMessage(
								{
									customType: "pending-fixture",
									content: options.pending,
									display: false,
								},
								{
									triggerTurn: options.pending === "follow-up",
									deliverAs: "followUp",
								},
							);
						}
						if (!options.providerContinues) return;
						return {
							entries: [
								...event.entries,
								{
									type: "custom_message" as const,
									customType: "provider-continue",
									content: "Continue on this model.",
									display: false,
								},
							],
							continue: true,
						};
					});
				},
				(pi) => handle.register(pi),
				(pi) => {
					if (!options.abortAfter503) return;
					pi.on("after_provider_response", async (event) => {
						if (event.status !== 503 || localRequestCount !== 1) return;
						events.push("response:503:barrier");
						markSelectStarted();
						await modelSelectGate;
						events.push("response:503:released");
					});
				},
				(pi) => {
					pi.on("agent_before_settle", async (event, ctx) => {
						if (
							options.pickModelAfterDeferral &&
							pendingSent &&
							ctx.model?.id === "a"
						) {
							await pi.setModel(runtime.getModel(provider, "c")!);
							if (options.pickModelAfterDeferral === "back-to-a")
								await pi.setModel(runtime.getModel(provider, "a")!);
						}
						if (!event.continue) return;
						events.push(`continue:${ctx.model?.id}`);
						if (options.abort) ctx.abort();
					});
				},
			],
			agentsFilesOverride: () => ({ agentsFiles: [] }),
		});
		await resourceLoader.reload();
		expect(resourceLoader.getExtensions().errors).toEqual([]);
		({ session } = await createAgentSession({
			cwd,
			agentDir,
			resourceLoader,
			settingsManager,
			modelRuntime: runtime,
			sessionManager,
		}));
		await session.bindExtensions({});
		session.subscribe((event) => {
			if (event.type === "agent_settled")
				events.push(`settled:${event.aborted}`);
			if (
				options.stall === "escape" &&
				event.type === "message_update" &&
				!events.includes("escape")
			) {
				events.push("escape");
				void session.abort();
			}
		});
		return handle;
	}

	const handle = await boot(
		SessionManager.create(cwd, resolve(agentDir, "sessions")),
	);
	await session.setModel(runtime.getModel(provider, "a")!);
	const run = session.prompt("finish the task");
	if (options.abortAfter503) {
		await Promise.race([
			selectStarted,
			run.then(() => {
				throw new Error("Pi did not reach the HTTP 503 barrier");
			}),
		]);
		const abort = session.abort();
		releaseModelSelect();
		await abort;
		events.push("abort:returned");
	}
	if (options.abortOnModelSelect) {
		await Promise.race([
			selectStarted,
			run.then(() => {
				if (!events.includes("model-select:waiting"))
					throw new Error("Fallback did not select b");
			}),
		]);
		const abort = session.abort().then(() => {
			events.push("abort:returned");
		});
		try {
			// Drain runnable callbacks without releasing the selection handler.
			await new Promise<void>((done) => setImmediate(done));
			expect(boundarySignal).toBeUndefined();
			expect(session.isIdle).toBe(false);
			expect(events.at(-1)).toBe("model-select:waiting");
		} finally {
			releaseModelSelect();
			await abort;
		}
	}
	await run;
	await session.waitForIdle();
	return {
		events,
		requestBodies,
		status: handle.getStatus(),
		localRequestCount,
		pick: (id: string) => session.setModel(runtime.getModel(provider, id)!),
		async reopen() {
			const path = session.sessionManager.getSessionFile();
			expect(path).toBeDefined();
			session.dispose();
			await boot(SessionManager.open(path!));
		},
	};
}

it("exhausts same-model retries, then continues on the fallback before SDK settlement without replay", async () => {
	const { events, requestBodies, status } = await runFallback();
	expect(events).toEqual([
		"request:a",
		"request:a",
		"continue:b",
		"request:b",
		"settled:false",
	]);
	expect(status).toMatchObject({ switchCount: 1, blacklistSize: 0 });
	expect(session.messages.at(-1)).toMatchObject({
		role: "assistant",
		model: "b",
		stopReason: "stop",
	});
	expect(
		session.messages.filter((message) => message.role === "user"),
	).toHaveLength(1);
	const userMessages = requestBodies
		.at(-1)!
		.messages.filter(({ role }) => role === "user");
	expect(userMessages).toEqual([
		{ role: "user", content: [{ type: "text", text: "finish the task" }] },
	]);
});

// Recurrence (#766): hidden models stay in the stored catalog, and fallback
// picked from it without asking whether the user hid the model.
it("does not fall back to a hidden model", async () => {
	const { events } = await runFallback({
		config: { hidden_models: ["fallback-fixture/b"] },
	});
	expect(events).toContain("continue:c");
	expect(events).not.toContain("request:b");
});

it("continues from a tool result without reinserting the user prompt", async () => {
	const { events, requestBodies } = await runFallback({
		toolBeforeFailure: true,
	});
	expect(events).toEqual([
		"request:a",
		"request:a",
		"request:a",
		"continue:b",
		"request:b",
		"settled:false",
	]);
	const messages = requestBodies
		.at(-1)!
		.messages.filter(({ role }) => role !== "system");
	expect(messages.map(({ role }) => role)).toEqual([
		"user",
		"assistant",
		"tool",
	]);
	expect(JSON.stringify(messages.at(-1))).toContain("tool result to preserve");
});

it.each([false, true])(
	"keeps canceled fallback instructions out of the next provider payload (reopen: %s)",
	async (shouldReopen) => {
		const { events, requestBodies, reopen, status } = await runFallback({
			abort: true,
		});
		expect(events).toEqual([
			"request:a",
			"request:a",
			"continue:b",
			"settled:true",
		]);
		expect(status).toMatchObject({ switchCount: 1, blacklistSize: 1 });

		if (shouldReopen) await reopen();
		// The attempt remains auditable in raw history after cancellation.
		const failures = session.sessionManager
			.getEntries()
			.filter(
				(entry) =>
					entry.type === "message" &&
					entry.message.role === "assistant" &&
					entry.message.stopReason === "error",
			);
		expect(failures).toHaveLength(2);
		await session.prompt("fresh input after cancellation");
		await session.waitForIdle();
		expect(events.slice(4)).toEqual(["request:b", "settled:false"]);
		const messages = requestBodies
			.at(-1)!
			.messages.filter(({ role }) => role !== "system");
		expect(messages).toEqual([
			{ role: "user", content: [{ type: "text", text: "finish the task" }] },
			{
				role: "user",
				content: [{ type: "text", text: "fresh input after cancellation" }],
			},
		]);
		expect(JSON.stringify(session.sessionManager.getEntries())).not.toContain(
			"Continue the interrupted task.",
		);
	},
);

it.each([1, 1.5])(
	"still switches for future input when continuation budget %s runs out",
	async (budget) => {
		const { events, status } = await runFallback({
			budget,
			secondFails: true,
		});
		expect(events).toEqual([
			"request:a",
			"request:a",
			"continue:b",
			"request:b",
			"request:b",
			"settled:false",
		]);
		expect(status).toMatchObject({ switchCount: 2, blacklistSize: 2 });
		expect(session.model?.id).toBe("c");
	},
);

it("switches but does not request continuation when auto-continue is off", async () => {
	const { events, status } = await runFallback({ autoContinue: false });
	expect(events).toEqual(["request:a", "request:a", "settled:false"]);
	expect(status.switchCount).toBe(1);
	expect(session.model?.id).toBe("b");
});

it("does not switch under a provider's already requested continuation", async () => {
	const { events, status } = await runFallback({ providerContinues: true });
	expect(events).toEqual([
		"request:a",
		"request:a",
		"continue:a",
		"request:a",
		"settled:false",
	]);
	expect(status).toMatchObject({ switchCount: 0, blacklistSize: 0 });
});

it("switches for future input when pending context does not trigger a request", async () => {
	const { events, status, requestBodies } = await runFallback({
		pending: "context-only",
	});
	expect(events).toEqual(["request:a", "request:a", "settled:false"]);
	expect(status).toMatchObject({ switchCount: 1, blacklistSize: 1 });
	expect(session.model?.id).toBe("b");
	await session.prompt("new input");
	expect(events.slice(3)).toEqual(["request:b", "settled:false"]);
	expect(requestBodies.at(-1)?.messages).toContainEqual({
		role: "user",
		content: [{ type: "text", text: "context-only" }],
	});
});

it.each(["c", "back-to-a"] as const)(
	"does not switch at settlement over a newer model selection (%s)",
	async (pickModelAfterDeferral) => {
		const { events, status } = await runFallback({
			pending: "context-only",
			pickModelAfterDeferral,
		});
		expect(events).toEqual(["request:a", "request:a", "settled:false"]);
		expect(status.switchCount).toBe(0);
		expect(session.model?.id).toBe(pickModelAfterDeferral === "c" ? "c" : "a");
	},
);

it("discards a deferred failure if a queued follow-up starts another run", async () => {
	const { events, status } = await runFallback({ pending: "follow-up" });
	expect(events).toEqual([
		"request:a",
		"request:a",
		"request:a",
		"settled:false",
	]);
	expect(status).toMatchObject({ switchCount: 0, blacklistSize: 0 });
});

it("suppresses the next request when Escape arrives during an awaited model_select handler", async () => {
	const { events } = await runFallback({ abortOnModelSelect: true });
	expect(events).toEqual([
		"request:a",
		"request:a",
		"model-select:waiting",
		"model-select:released",
		"continue:b",
		"settled:true",
		"abort:returned",
	]);
	// Host model selection already committed before its handlers ran.
	expect(session.model?.id).toBe("b");
});

it("does not switch or continue when canceled after a real HTTP 503 reaches Pi", async () => {
	const { events, status, localRequestCount } = await runFallback({
		abortAfter503: true,
	});
	expect(events).toEqual([
		"request:a",
		"response:503:barrier",
		"response:503:released",
		"settled:true",
		"abort:returned",
	]);
	expect(localRequestCount).toBe(1);
	expect(status).toMatchObject({ switchCount: 0, blacklistSize: 0 });
	expect(session.model?.id).toBe("a");
});

it("leaves unrecoverable errors alone", async () => {
	const { events, status } = await runFallback({ firstStatus: 401 });
	expect(events).toEqual(["request:a", "settled:false"]);
	expect(status.switchCount).toBe(0);
});

// #728 + #737: the watchdog aborts the RUN, so Pi skips agent_before_settle and
// reports settlement as aborted. Ignoring every aborted settlement would drop
// the stall fallback silently.
it("falls back when the stall watchdog aborts a silent stream", async () => {
	const { events, status } = await runFallback({ stall: "watchdog" });
	await vi.waitFor(() => expect(events).toContain("settled:false"));
	expect(events).toEqual([
		"request:a",
		"settled:true",
		"request:b",
		"settled:false",
	]);
	expect(status).toMatchObject({ switchCount: 1, lastSwitchReason: "stall" });
	expect(session.model?.id).toBe("b");
});

it("stays silent when the user cancels a streaming response", async () => {
	const { events, status } = await runFallback({ stall: "escape" });
	expect(events).toEqual(["request:a", "escape", "settled:true"]);
	expect(status).toMatchObject({ switchCount: 0, blacklistSize: 0 });
	expect(session.model?.id).toBe("a");
});

/** Move the wall clock forward without waiting. */
function advanceClock(ms: number) {
	const realNow = Date.now.bind(Date);
	vi.spyOn(Date, "now").mockImplementation(() => realNow() + ms);
}

// Recurrence: createBlacklist() ran without options, so both blacklist settings
// were parsed and documented but the 10 min / 3 strike defaults always applied.
// `a` fails, then `b` fails after the clock moves; whether `a` is eligible again
// shows which limits the running extension used.
it("applies a blacklist TTL changed while the session is running", async () => {
	let moved = false;
	const { events } = await runFallback({
		budget: 1,
		secondFails: true,
		onRequest: (model) => {
			if (model !== "b" || moved) return;
			moved = true;
			vi.stubEnv("AUTO_FALLBACK_BLACKLIST_TTL_MS", "30000");
			advanceClock(60_000);
		},
	});
	expect(events).toContain("request:b");
	expect(session.model?.id).toBe("a");
});

it("bans a model for the session at the configured strike count", async () => {
	let moved = false;
	const { events } = await runFallback({
		budget: 1,
		secondFails: true,
		config: { auto_fallback_blacklist_max: 1 },
		onRequest: (model) => {
			if (model !== "b" || moved) return;
			moved = true;
			advanceClock(11 * 60_000); // past the default TTL
		},
	});
	expect(events).toContain("request:b");
	expect(session.model?.id).toBe("c");
});

// Recurrence: our own second switch looked like a user pick and cleared the
// marker, so recovery restored `b`, the model that had just failed.
it("restores the user's original pick after a chained fallback", async () => {
	const { events, status } = await runFallback({
		restore: "auto_next_turn",
		secondFails: true,
	});
	expect(events.slice(-3)).toEqual([
		"continue:c",
		"request:c",
		"settled:false",
	]);
	expect(status.switchCount).toBe(2);
	await vi.waitFor(() => expect(session.model?.id).not.toBe("c"));
	expect(session.model?.id).toBe("a");
});

// Recurrence guard for that fix: if user picks stop clearing the marker,
// recovery drags the user back to a model they left on purpose.
it("restores the user's newer pick, not the one before it", async () => {
	const { pick } = await runFallback({
		restore: "auto_next_turn",
		autoContinue: false,
		alsoFails: ["c"],
	});
	expect(session.model?.id).toBe("b");
	await pick("c");
	await session.prompt("fails on c");
	expect(session.model?.id).toBe("b");
	await session.prompt("succeeds on b");
	await vi.waitFor(() => expect(session.model?.id).not.toBe("b"));
	expect(session.model?.id).toBe("c");
});

// Recurrence guard: Pi awaits model_select handlers inside setModel, so a pick
// can land before our switch returns. Arming the marker after the switch would
// overwrite that pick with the model that failed before it.
it("keeps a user pick made while our own switch is still landing", async () => {
	const { events } = await runFallback({
		restore: "auto_next_turn",
		pickDuringSwitch: true,
		alsoFails: ["c"],
	});
	expect(events.slice(-3)).toEqual([
		"continue:b",
		"request:b",
		"settled:false",
	]);
	await vi.waitFor(() => expect(session.model?.id).not.toBe("b"));
	expect(session.model?.id).toBe("c");
});
