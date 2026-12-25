/**
 * Setup registers each provider once.
 *
 * Recurrence this prevents (#763): with free-only mode on, the default, setup
 * ended by registering every provider again. Pi does not dedupe, so each start
 * did all of that work twice.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it } from "vitest";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

afterEach(disposePiSession);

it("registers each provider once in free-only mode", async () => {
	// Boots a throwaway home first, so the entry reads no real config.
	await bootPiSession({ config: { free_only: true } });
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
	expect(ids.length).toBeGreaterThan(20);
	expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
});
