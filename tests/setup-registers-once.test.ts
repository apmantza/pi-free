/**
 * Setup registers each provider once.
 *
 * Recurrence this prevents (#763): with free-only mode on, the default, setup
 * ended by registering every provider again. Pi does not dedupe, so each start
 * did all of that work twice. That second pass was also all that registered
 * opencode-free from its saved catalog, so `pi --model opencode-free/…` relies
 * on setup doing it.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

afterEach(disposePiSession);

const CATALOG = {
	savedAt: "2026-12-25T00:00:00.000Z",
	providers: {
		"opencode-free": {
			baseUrl: "https://opencode.ai/zen/v1",
			api: "opencode-dynamic",
			allModels: [
				{
					id: "saved-free",
					name: "Saved Free",
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128_000,
					maxTokens: 4096,
				},
			],
		},
	},
};

it.each([true, false])(
	"registers each provider once, opencode-free too, with free_only %s",
	async (freeOnly) => {
		// Boots a throwaway home first, so the entry reads no real config.
		await bootPiSession({
			config: { free_only: freeOnly },
			files: { "opencode-catalog-cache.json": CATALOG },
		});
		// A fresh process: the boot above has already registered its providers.
		vi.resetModules();
		const { default: piFreeEntry } = await import("../index.ts");
		const ids: string[] = [];
		const host = new Proxy({} as Record<string, unknown>, {
			get: (_target, name) =>
				name === "registerProvider"
					? (provider: string | { id: string }) =>
							ids.push(typeof provider === "string" ? provider : provider.id)
					: () => undefined,
		});
		await piFreeEntry(host as unknown as ExtensionAPI);
		expect(ids).toContain("opencode-free");
		expect(ids.length).toBeGreaterThan(20);
		expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
	},
);
