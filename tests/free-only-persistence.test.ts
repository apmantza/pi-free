/**
 * Only an explicit /toggle-free writes `free_only`.
 *
 * Recurrences this prevents:
 * - applyGlobalFilter saved the process's in-memory flag on every call, so
 *   startup and /hide-provider overwrote another pi process's /toggle-free
 *   and made a one-run PI_FREE_ONLY permanent.
 * - /toggle-free runs detached and its save was unobserved: a refused lock
 *   became an unhandled rejection, a refused write a success toast.
 *
 * Drives pi-free's real entry through Pi's real loader and command
 * dispatcher over a real free.json; only HTTP is stubbed.
 */
import { afterEach, expect, it, vi } from "vitest";
import {
	bootPiSession,
	disposePiSession,
	readConfig,
	readLog,
	REFUSED_SAVES,
	settledWrites,
	writeConfig,
} from "./helpers/pi-session.ts";

let session: Awaited<ReturnType<typeof bootPiSession>>["session"];
let notices: string[];

afterEach(disposePiSession);

async function boot(freeOnly: boolean, envFreeOnly?: string): Promise<void> {
	vi.stubEnv("PI_FREE_ONLY", envFreeOnly);
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response("offline fixture", { status: 401 })),
	);
	({ session, notices } = await bootPiSession({
		config: { free_only: freeOnly },
	}));
}

async function currentMode(): Promise<boolean> {
	return (await import("../lib/registry.ts")).getGlobalFreeOnly();
}

it("/hide-provider keeps the free_only another process just toggled", async () => {
	await boot(true);
	// Process B's /toggle-free: this process still holds free_only=true.
	writeConfig({ free_only: false });
	await session.prompt("/hide-provider llm7");
	await settledWrites();
	expect(readConfig()).toMatchObject({
		free_only: false,
		hidden_models: ["llm7/*"],
	});
});

it("a PI_FREE_ONLY run never writes the override to free.json", async () => {
	await boot(false, "true");
	expect(await currentMode()).toBe(true);
	const afterStartup = readConfig().free_only;
	await session.prompt("/hide-provider llm7");
	await settledWrites();
	expect({ afterStartup, afterHide: readConfig().free_only }).toEqual({
		afterStartup: false,
		afterHide: false,
	});
});

it.each([
	["without an env override", undefined],
	["under PI_FREE_ONLY=true", "true"],
])(
	"/toggle-free saves the mode it switched to %s",
	async (_label, envFreeOnly) => {
		await boot(true, envFreeOnly);
		await session.prompt("/toggle-free");
		await vi.waitFor(() =>
			expect(notices.join("\n")).toContain("Free-only mode: OFF"),
		);
		await settledWrites();
		expect(readConfig().free_only).toBe(false);
		expect(await currentMode()).toBe(false);
	},
);

it.each(REFUSED_SAVES)(
	"/toggle-free says it was not saved and changes nothing when %s",
	async (_label, breakSave) => {
		await boot(true);
		breakSave();
		const unhandled: unknown[] = [];
		const listener = (reason: unknown) => unhandled.push(reason);
		process.on("unhandledRejection", listener);
		try {
			await session.prompt("/toggle-free");
			await vi.waitFor(() => {
				expect(unhandled).toEqual([]);
				expect(notices).toEqual([
					"Free-only mode not changed: the setting could not be saved (see ~/.pi/free.log)",
				]);
			});
		} finally {
			process.off("unhandledRejection", listener);
		}
		expect(await currentMode()).toBe(true);
		expect(await readLog()).toContain("Free-only mode not saved");
	},
);

it("/toggle-auto-fallback saves each new state", async () => {
	await boot(true);
	for (const [state, saved] of [
		["ON", true],
		["OFF", false],
	] as const) {
		notices.length = 0;
		await session.prompt("/toggle-auto-fallback");
		expect(notices.join("\n")).toContain(`Auto-fallback: ${state}`);
		expect(readConfig().auto_fallback).toBe(saved);
	}
});

it.each([
	["/toggle-free", "Free-only mode: "],
	["/toggle-auto-fallback", "Auto-fallback: "],
])(
	"two quick %s calls switch there and back (#756)",
	async (command, toast) => {
		// Recurrence: both calls read the mode before either had saved it, so
		// both switched the same way and both said so.
		await boot(true);
		notices.length = 0;
		const before = readConfig();
		await Promise.all([session.prompt(command), session.prompt(command)]);
		const toasts = () => notices.filter((notice) => notice.startsWith(toast));
		await vi.waitFor(() => expect(toasts()).toHaveLength(2));
		await settledWrites();
		expect(
			toasts()
				.map((notice) => /ON|OFF/u.exec(notice)?.[0])
				.sort(),
		).toEqual(["OFF", "ON"]);
		expect(readConfig().free_only).toBe(before.free_only);
		expect(readConfig().auto_fallback).toBe(before.auto_fallback);
		expect(await currentMode()).toBe(true);
	},
);

it("/toggle-free still works after one that failed unexpectedly (#756)", async () => {
	// Recurrence this would catch: calls run in a queue, so one that throws
	// would stop every later one in the session.
	await boot(true);
	const push = vi.spyOn(notices, "push").mockImplementationOnce(() => {
		throw new Error("ui is gone");
	});
	await session.prompt("/toggle-free");
	await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(1));
	await session.prompt("/toggle-free");
	await vi.waitFor(() => expect(push).toHaveBeenCalledTimes(2));
	expect(await currentMode()).toBe(true);
	expect(await readLog()).toContain("/toggle-free failed");
});
