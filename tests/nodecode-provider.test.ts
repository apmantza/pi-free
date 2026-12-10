/**
 * Nodecode native provider, catalog filtering, pricing, and wire-shape tests.
 *
 * Only HTTP is stubbed: `api.nodecode.ai/v1/models` answers the verbatim
 * capture from 2026-12-10, and `models.dev` answers with the real `nodecode`
 * entry (`family: "deepseek-flash"`). Request payloads are built by pi-ai's
 * real OpenAI-completions stream.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import type { Model } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearModelsDevMetaCache } from "../lib/model-metadata.ts";
import { isFreeModel } from "../lib/registry.ts";
import { adaptNodecodeRow } from "../providers/nodecode/nodecode-models.ts";

const CATALOG_FIXTURE = JSON.parse(
	readFileSync(
		new URL("./fixtures/catalogs/nodecode-2026-12-10.json", import.meta.url),
		"utf8",
	),
) as { data: unknown[] };

// Real models.dev nodecode entry (2026-12-10), whose `family: "deepseek-flash"`
// triggers DeepSeek proxy compat during enrichment.
const MODELS_DEV = {
	nodecode: {
		id: "nodecode",
		env: ["NODECODE_API_KEY"],
		npm: "@ai-sdk/openai-compatible",
		api: "https://api.nodecode.ai/v1",
		name: "Nodecode",
		doc: "https://nodecode.ai/docs/cyber",
		models: {
			"nodecode-cyber-v1": {
				id: "nodecode-cyber-v1",
				name: "Cyber v1",
				family: "deepseek-flash",
				attachment: true,
				reasoning: true,
				reasoning_options: [
					{ type: "toggle" },
					{ type: "effort", values: ["low", "high", "max"] },
				],
				tool_call: true,
				structured_output: true,
				modalities: {
					input: ["text", "image"],
					output: ["text"],
				},
				limit: {
					context: 1048576,
					output: 131072,
				},
				cost: {
					input: 0.33,
					output: 1.32,
					cache_read: 0.009,
				},
			},
		},
	},
};

let home: string;
let bodies: Record<string, unknown>[];
let authHeaders: Array<string | null>;

beforeEach(() => {
	clearModelsDevMetaCache();
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "nodecode-"));
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", resolve(home, ".pi/agent"));
	bodies = [];
	authHeaders = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			if (url.hostname === "models.dev") return Response.json(MODELS_DEV);
			if (url.hostname !== "api.nodecode.ai") {
				return new Response(null, { status: 503 });
			}
			if (url.pathname === "/v1/models") {
				const headers = new Headers(
					input instanceof Request ? input.headers : init?.headers,
				);
				authHeaders.push(headers.get("authorization"));
				return Response.json(CATALOG_FIXTURE);
			}
			bodies.push(JSON.parse(String(init?.body ?? "{}")));
			return Response.json({ error: { message: "boundary" } }, { status: 400 });
		}),
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

describe("adaptNodecodeRow", () => {
	it("admits chat models and drops image and classifier rows", () => {
		const admitted = adaptNodecodeRow({
			id: "nodecode-cyber-v1",
			name: "Cyber v1 (security model)",
			kind: "chat",
			context_length: 1048576,
			max_output_tokens: 131072,
			pricing: {
				input_per_million: 0.33,
				output_per_million: 1.32,
				cached_input_per_million: 0.009,
			},
		});
		expect(admitted).toMatchObject({
			id: "nodecode-cyber-v1",
			context_length: 1048576,
			max_completion_tokens: 131072,
			architecture: {
				input_modalities: ["text", "image"],
				output_modalities: ["text"],
			},
		});

		expect(
			adaptNodecodeRow({
				id: "nodecode-decide-v1",
				name: "Decide v1 (classifier model)",
				kind: "chat",
			}),
		).toBeUndefined();

		expect(
			adaptNodecodeRow({
				id: "nodecode-image-v1",
				name: "Image v1 (image model)",
				kind: "image",
			}),
		).toBeUndefined();
	});

	it("omits missing or negative pricing so unpriced rows never leak as free", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: string | URL | Request) => {
				const url = new URL(
					input instanceof Request ? input.url : String(input),
				);
				if (url.hostname === "models.dev") return Response.json({});
				return Response.json({
					data: [
						{
							id: "nodecode-unpriced-v1",
							name: "Unpriced Chat",
							kind: "chat",
							context_length: 131072,
							max_output_tokens: 16384,
							pricing: { input_per_million: -1, output_per_million: null },
						},
						{
							id: "nodecode-blank-price-v1",
							name: "Blank Price Chat",
							kind: "chat",
							context_length: 131072,
							max_output_tokens: 16384,
							pricing: { input_per_million: " ", output_per_million: "  " },
						},
					],
				});
			}),
		);
		const { fetchNodecodeModels } =
			await import("../providers/nodecode/nodecode-models.ts");
		const models = await fetchNodecodeModels("sk-nc-test");
		expect(models).toHaveLength(2);
		for (const model of models) {
			expect(model).toMatchObject({ _pricingKnown: false });
			expect(isFreeModel(model, models)).toBe(false);
		}
	});
});

describe("Nodecode native provider", () => {
	it("publishes only nodecode-cyber-v1 in the paid view and keeps free view empty", async () => {
		vi.stubEnv("NODECODE_API_KEY", "sk-nc-test");
		const { createNativeOpenAIProvider } =
			await import("../lib/native-provider.ts");
		const { nodecodeProviderOptions } =
			await import("../providers/nodecode/nodecode.ts");

		let persisted: { models: unknown[] } | undefined;
		const store = {
			read: async () => persisted,
			write: async (next: typeof persisted) => {
				persisted = next;
			},
			delete: async () => {
				persisted = undefined;
			},
		};

		const handle = createNativeOpenAIProvider(nodecodeProviderOptions);
		await handle.provider.refreshModels?.({
			store,
			allowNetwork: true,
		} as never);

		// GET /v1/models is fetched anonymously so Nodecode returns per-million pricing.
		expect(authHeaders).toEqual([null]);
		expect(handle.stored.all.map((m) => m.id)).toEqual(["nodecode-cyber-v1"]);
		expect(handle.stored.free).toEqual([]);
		expect(handle.stored.all[0]).toMatchObject({
			id: "nodecode-cyber-v1",
			contextWindow: 1048576,
			maxTokens: 131072,
			input: ["text", "image"],
			reasoning: true,
			cost: { input: 0.33, output: 1.32, cacheRead: 0.009, cacheWrite: 0 },
		});
	});

	it("returns [] silently on an aborted refresh signal (convention 15)", async () => {
		const controller = new AbortController();
		controller.abort();
		const { fetchNodecodeModels } =
			await import("../providers/nodecode/nodecode-models.ts");
		const models = await fetchNodecodeModels("sk-nc-test", controller.signal);
		expect(models).toEqual([]);
	});

	it("controls thinking via reasoning_effort only and never emits DeepSeek thinking field", async () => {
		const { fetchNodecodeModels } =
			await import("../providers/nodecode/nodecode-models.ts");
		const { normalizeContext, streamSimpleOpenAICompletions } =
			await import("@earendil-works/pi-ai/compat");

		const models = await fetchNodecodeModels("sk-nc-test");
		expect(models).toHaveLength(1);
		const published = models[0]!;
		expect(
			(published as { modelsDev?: { family?: string } }).modelsDev?.family,
		).toBe("deepseek-flash");

		const cases = [
			{ reasoning: undefined, expected: "none" },
			{ reasoning: "low", expected: "low" },
			{ reasoning: "medium", expected: "medium" },
			{ reasoning: "high", expected: "high" },
			{ reasoning: "xhigh", expected: "max" },
		] as const;

		for (const { reasoning, expected } of cases) {
			bodies.length = 0;
			const model = {
				...published,
				api: "openai-completions",
				provider: "nodecode",
				baseUrl: "https://api.nodecode.ai/v1",
			} as unknown as Model<"openai-completions">;

			await streamSimpleOpenAICompletions(
				model,
				normalizeContext({
					messages: [{ role: "user", content: "hi", timestamp: 0 }],
				}),
				{
					apiKey: "sk-nc-test",
					maxTokens: 16,
					...(reasoning && { reasoning }),
				},
			).result();

			expect(bodies, `${published.id} ${reasoning ?? "off"}`).toHaveLength(1);
			expect(
				bodies[0],
				`${published.id} ${reasoning ?? "off"}`,
			).not.toHaveProperty("thinking");
			expect(
				bodies[0]!.reasoning_effort,
				`${published.id} ${reasoning ?? "off"}`,
			).toBe(expected);
		}
	});

	it("registers native provider and /toggle-nodecode command", async () => {
		const { default: nodecodeProvider } =
			await import("../providers/nodecode/nodecode.ts");
		const commands: string[] = [];
		const providers: string[] = [];
		await nodecodeProvider({
			on: () => {},
			registerCommand: (name: string) => {
				commands.push(name);
			},
			registerProvider: (provider: { id: string }) => {
				providers.push(provider.id);
			},
		} as never);

		expect(providers).toContain("nodecode");
		expect(commands).toContain("toggle-nodecode");
	});
});
