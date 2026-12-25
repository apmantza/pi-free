/**
 * Hiding is a view: the fetched catalog keeps hidden models. Real entry,
 * session, commands and free.json; only HTTP is stubbed.
 *
 * Recurrence this prevents (#766): providers dropped hidden models from the
 * fetched catalog, so a model hidden during a refresh stayed missing after it
 * was unhidden, until the next network refresh.
 */
import { afterEach, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	readConfig,
	settledWrites,
} from "./helpers/pi-session.ts";

afterEach(disposePiSession);

// `d` costs money: a catalog of zeros alone reads as "no prices published".
const IDS = ["a", "b", "c", "d"];

async function boot(hidden: string[]) {
	vi.stubEnv("ROUTEWAY_API_KEY", "fixture");
	const probed: string[] = [];
	const price = (id: string) => ({ price_per_million_t: id === "d" ? 1 : 0 });
	vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
		const url = String(input instanceof Request ? input.url : input);
		if (url.endsWith("/chat/completions")) {
			probed.push(JSON.parse(String(init?.body)).model);
			return Response.json({ choices: [] });
		}
		if (url !== "https://api.routeway.ai/v1/models")
			return new Response(null, { status: 401 });
		return Response.json({
			data: IDS.map((id) => ({
				id: `${id}:free`,
				name: id,
				type: "chat.completions",
				pricing: { input: price(id), output: price(id) },
				capabilities: { function_call: true },
			})),
		});
	});
	const { session, runtime, notices } = await bootPiSession({
		config: { free_only: false, hidden_models: hidden },
	});
	const refresh = (allowNetwork: boolean) =>
		runtime.refresh({ allowNetwork, providers: ["routeway"] });
	await refresh(true);
	const visible = () =>
		runtime
			.getAvailableSnapshot()
			.filter((model) => model.provider === "routeway")
			.map((model) => model.id[0])
			.sort();
	return { session, notices, probed, refresh, visible };
}

it("brings an unhidden model back without the network", async () => {
	const { refresh, visible } = await boot(["routeway/b:free"]);
	expect(visible()).toEqual(["a", "c", "d"]);
	const { saveConfig } = await import("../config.ts");
	await saveConfig({ hidden_models: [] });
	await refresh(false);
	expect(visible()).toEqual(IDS);
});

it("brings a provider back that was hidden during a refresh", async () => {
	const { session, visible } = await boot(["routeway/*"]);
	expect(visible()).toEqual([]);
	await session.prompt("/show-provider routeway");
	await settledWrites();
	expect(readConfig().hidden_models).toEqual([]);
	await vi.waitFor(() => expect(visible()).toEqual(IDS), 8000);
});

it("neither probes nor counts a hidden model", async () => {
	const { session, notices, probed } = await boot(["routeway/b:free"]);
	// The session-start probe asks for the visible free models.
	await vi.waitFor(() => expect(probed).toHaveLength(2), 8000);
	notices.length = 0;
	await session.prompt("/probe-routeway");
	expect(notices[0]).toMatch(/^Probing 3 /u);
	expect(probed).not.toContain("b:free");
	notices.length = 0;
	await session.prompt("/free-providers");
	expect(notices[0]).toContain("routeway: 2 free / 1 paid (3 total)");
	notices.length = 0;
	await session.prompt("/toggle-routeway");
	expect(notices[0]).toContain("showing 2 free models");
});

it("hides opencode-free, which Pi lists without a view filter", async () => {
	vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
	const { session, runtime, notices } = await bootPiSession({
		config: { free_only: false, hidden_models: ["opencode-free/big-pickle"] },
		auth: { opencode: { type: "api_key", key: "k" } },
	});
	const listed = () =>
		runtime
			.getAvailableSnapshot()
			.filter((model) => model.provider === "opencode-free")
			.map((model) => model.id);
	await vi.waitFor(() => expect(listed()).not.toEqual([]), 8000);
	const before = listed();
	expect(before).not.toContain("big-pickle");
	notices.length = 0;
	await session.prompt("/toggle-opencode-free");
	expect(notices[0]).toContain(`showing ${listed().length} free models`);
	await session.prompt("/toggle-opencode-free");
	expect(notices[1]).toContain(`showing all ${before.length} models`);
	await session.prompt("/hide-provider opencode-free");
	expect(listed()).toEqual([]);
	await session.prompt("/show-provider opencode-free");
	expect(listed()).toEqual(before);
});

it("re-applies only the provider that was hidden", async () => {
	// Oh My Pi fetches a catalog for each provider re-applied, so hiding one
	// used to cost a request per provider (#791).
	const { session } = await boot([]);
	const { getProviderRegistry } = await import("../lib/registry.ts");
	const reapplied: string[] = [];
	for (const [id, entry] of getProviderRegistry()) {
		const { invalidate } = entry;
		if (!invalidate) continue;
		entry.invalidate = () => {
			reapplied.push(id);
			invalidate();
		};
	}
	await session.prompt("/hide-provider routeway");
	expect(reapplied).toEqual(["routeway"]);
});
