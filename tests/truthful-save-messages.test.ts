/**
 * Commands report what was really saved and really probed (#750).
 *
 * Recurrences this prevents:
 * - updateConfig swallowed a failed write, so /hide-provider, /show-provider,
 *   /toggle-<provider> and /toggle-auto-fallback reported success over an
 *   unchanged free.json, and a refused lock surfaced as a raw extension error.
 * - /probe-<provider> said "All models are accessible" when 5xx, timeout or
 *   network errors left every probe inconclusive.
 *
 * Drives the real entry through Pi's loader and command dispatcher; only HTTP
 * is stubbed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	readConfig,
	readLog,
	REFUSED_LOCK,
	REFUSED_SAVES,
	settledWrites,
} from "./helpers/pi-session.ts";

afterEach(disposePiSession);

/** Chat-probe answer per model id: an HTTP status, or "down" (no response). */
type ProbeAnswers = Record<string, number | "down">;

function stubHttp(answers: ProbeAnswers = {}): void {
	vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url.endsWith("/chat/completions")) {
			const { model } = JSON.parse(String(init?.body)) as { model: string };
			const answer = answers[model] ?? 200;
			if (answer === "down") throw new TypeError("fetch failed");
			return Response.json({ choices: [] }, { status: answer });
		}
		if (url === "https://api.routeway.ai/v1/models") {
			const price = (usd: number) => ({ price_per_million_t: usd });
			return Response.json({
				data: ["a", "b", "c"].map((id) => ({
					id,
					name: id,
					type: "chat.completions",
					pricing: { input: price(1), output: price(1) },
					capabilities: { function_call: true },
				})),
			});
		}
		return new Response("offline fixture", { status: 401 });
	});
}

const NOT_SAVED =
	"not changed: the setting could not be saved (see ~/.pi/free.log)";

describe("a refused save", () => {
	const commands = [
		["/hide-provider opengateway", "opengateway", "opengateway visibility"],
		["/toggle-opengateway", "opengateway", "opengateway view"],
		["/toggle-opencode-free", "opencode-free", "opencode-free view"],
		["/toggle-openrouter", "openrouter", "openrouter view"],
		["/toggle-auto-fallback", "opengateway", "Auto-fallback"],
	] as const;
	const cases = REFUSED_SAVES.flatMap(([label, breakSave]) =>
		commands.map((command) => [...command, label, breakSave] as const),
	);

	it.each(cases)(
		"%s changes nothing in %s and says '%s not changed' when %s",
		async (command, provider, what, _label, breakSave) => {
			stubHttp();
			const { session, runtime, notices } = await bootPiSession({
				config: { free_only: true },
				auth: {
					opencode: { type: "api_key", key: "fixture" },
					opengateway: { type: "api_key", key: "fixture" },
				},
			});
			const visible = () => runtime.getModels(provider).map((m) => m.id);
			await vi.waitFor(() => expect(visible()).not.toEqual([]));
			const before = visible();
			const { clearActions, getRecentActions } =
				await import("../lib/action-log.ts");
			clearActions();
			notices.length = 0;
			breakSave();
			await session.prompt(command);
			expect(notices).toEqual([`${what} ${NOT_SAVED}`]);
			expect(visible()).toEqual(before);
			expect(getRecentActions()).toEqual([]);
			expect(await readLog()).toContain(`${what} not saved`);
		},
	);

	it.runIf(process.platform !== "win32")(
		"/show-provider keeps the provider hidden, and a no-op is not a failure",
		async () => {
			stubHttp();
			const { session, runtime, notices } = await bootPiSession({
				config: { free_only: true, hidden_models: ["opengateway/*"] },
				auth: { opengateway: { type: "api_key", key: "fixture" } },
			});
			REFUSED_LOCK[1]();
			notices.length = 0;
			await session.prompt("/show-provider opengateway");
			await session.prompt("/hide-provider opengateway");
			expect(notices).toEqual([
				`opengateway visibility ${NOT_SAVED}`,
				"opengateway is already hidden",
			]);
			expect(runtime.getModels("opengateway")).toEqual([]);
		},
	);
});

it("/probe-routeway with no models to probe does not claim they are accessible", async () => {
	vi.stubEnv("ROUTEWAY_API_KEY", "fixture");
	vi.stubGlobal(
		"fetch",
		async () => new Response("offline fixture", { status: 401 }),
	);
	const { session, notices } = await bootPiSession({ config: {} });
	notices.length = 0;
	await session.prompt("/probe-routeway");
	expect(notices).toEqual([
		"Probing 0 Routeway models…",
		"Routeway probe: 0 accessible, 0 hidden, 0 inconclusive",
	]);
});

/** Ollama's catalog, which it restores from its cache at startup. */
const ollamaCache = () => ({
	providers: {
		"ollama-cloud": {
			provider: "ollama-cloud",
			models: ["a", "b", "c"].map((id) => ({
				id,
				name: id,
				reasoning: false,
				input: ["text"],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 32_000,
				maxTokens: 4_096,
			})),
			fetchedAt: new Date().toISOString(),
		},
	},
});

describe("Ollama's session-start probe", () => {
	// Recurrence: /reload while it ran made the re-register throw Pi's
	// stale-context error, and a finished probe was recorded as failed.
	it("is not recorded as failed when the session is reloaded meanwhile", async () => {
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const answers: ProbeAnswers = { b: 403 };
		vi.stubEnv("OLLAMA_API_KEY", "fixture");
		stubHttp(answers);
		const answer = globalThis.fetch;
		let probes = 0;
		vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
			if (String(input).endsWith("/chat/completions")) {
				probes++;
				await gate;
			}
			return answer(input as string, init);
		});
		const { session } = await bootPiSession({
			config: { free_only: false, hidden_models: [] },
			files: { "provider-cache.json": ollamaCache() },
		});
		await vi.waitFor(() => expect(probes).toBe(3));
		await session.reload();
		release();
		await vi.waitFor(async () =>
			expect(await readLog()).toContain("session ended before re-register"),
		);
		await settledWrites();
		const { getStartupSummary } = await import("../lib/startup-timing.ts");
		await vi.waitFor(() =>
			expect(
				getStartupSummary().detachedSessionWork.map((task) => task.label),
			).toContain("ollama-cloud-probe"),
		);
		expect(readConfig().hidden_models).toEqual(["ollama-cloud/b"]);
		expect(getStartupSummary().sessionStartFailures).toEqual([]);
	});
});

describe.each([
	{ provider: "routeway", command: "/probe-routeway", label: "Routeway" },
	{ provider: "ollama-cloud", command: "/probe-ollama", label: "Ollama" },
])("$command", ({ provider, command, label }) => {
	/** Ollama's catalog comes from its cache, Routeway's from HTTP. */
	const gone = provider === "ollama-cloud" ? 403 : 404;

	async function probeSession() {
		vi.stubEnv("ROUTEWAY_API_KEY", "fixture");
		vi.stubEnv("OLLAMA_API_KEY", "fixture");
		const answers: ProbeAnswers = {};
		stubHttp(answers);
		const { session, runtime, notices } = await bootPiSession({
			config: { free_only: false, hidden_models: [] },
			files: {
				"provider-cache.json": ollamaCache(),
			},
		});
		if (provider === "routeway") {
			await runtime.refresh({ allowNetwork: true, providers: [provider] });
		}
		/** What the model picker lists. */
		const visible = () =>
			runtime
				.getAvailableSnapshot()
				.filter((m) => m.provider === provider)
				.map((m) => m.id)
				.sort();
		// Pi lists Ollama's models only after an asynchronous refresh. On a busy
		// machine that outlasts waitFor's default of one second (#771).
		await vi.waitFor(() => expect(visible()).toEqual(["a", "b", "c"]), 8000);
		// The session-start probes answer 200 and hide nothing; let them end.
		const { getStartupSummary } = await import("../lib/startup-timing.ts");
		const autoProbe =
			provider === "routeway"
				? "routeway-auto-probe-detached"
				: "ollama-cloud-probe";
		await vi.waitFor(() =>
			expect(
				getStartupSummary().detachedSessionWork.map((task) => task.label),
			).toContain(autoProbe),
		);
		const probe = async (next: ProbeAnswers, count = 3) => {
			Object.assign(answers, next);
			notices.length = 0;
			await session.prompt(command);
			expect(notices.shift()).toContain(`Probing ${count} `);
			return notices.join("\n---\n");
		};
		return { probe, visible };
	}

	it("claims all are accessible only when every probe was conclusive", async () => {
		const { probe, visible } = await probeSession();
		expect(await probe({})).toBe(`All ${label} models are accessible ✅`);
		expect(await probe({ a: 503, b: "down", c: 500 })).toBe(
			`${label} probe: 0 accessible, 0 hidden, 3 inconclusive\nInconclusive models were left unchanged: the server did not give a usable answer.`,
		);
		expect(await probe({ a: 200, b: "down", c: 200 })).toContain(
			`${label} probe: 2 accessible, 0 hidden, 1 inconclusive`,
		);
		expect(visible()).toEqual(["a", "b", "c"]);
		expect(readConfig().hidden_models).toEqual([]);
	});

	it("counts accessible, hidden and inconclusive, and hides only the broken one", async () => {
		const { probe, visible } = await probeSession();
		expect(await probe({ a: 200, b: gone, c: 503 })).toBe(
			`${label} probe: 1 accessible, 1 hidden, 1 inconclusive\nHidden:\nb\nInconclusive models were left unchanged: the server did not give a usable answer.`,
		);
		expect(readConfig().hidden_models).toEqual([`${provider}/b`]);
		expect(visible()).toEqual(["a", "c"]);
	});

	it.each(REFUSED_SAVES)(
		"says the broken models were not hidden when %s",
		async (_label, breakSave) => {
			const { probe, visible } = await probeSession();
			breakSave();
			expect(await probe({ b: gone, c: 503 })).toBe(
				`${label} probe: 1 accessible, 0 hidden, 1 inconclusive\nNot hidden: the setting could not be saved (see ~/.pi/free.log):\nb\nInconclusive models were left unchanged: the server did not give a usable answer.`,
			);
			expect(visible()).toEqual(["a", "b", "c"]);
		},
	);

	it.runIf(process.platform !== "win32")(
		"a hidden model is not probed again, so a refused lock is not a failure",
		async () => {
			const { probe } = await probeSession();
			await probe({ b: gone });
			REFUSED_LOCK[1]();
			expect(await probe({ b: gone }, 2)).toBe(
				`All ${label} models are accessible ✅`,
			);
			expect(await probe({ b: gone, c: gone }, 2)).toBe(
				`${label} probe: 1 accessible, 0 hidden, 0 inconclusive\nNot hidden: the setting could not be saved (see ~/.pi/free.log):\nc`,
			);
		},
	);
});
