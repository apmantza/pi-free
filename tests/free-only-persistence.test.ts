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
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";

let home: string;
let session: Awaited<ReturnType<typeof createAgentSession>>["session"];
let notices: string[];

const piDir = () => resolve(home, ".pi");
const configFile = () => resolve(piDir(), "free.json");
const readConfig = () => JSON.parse(readFileSync(configFile(), "utf8"));

afterEach(async () => {
	session?.dispose();
	(await import("../lib/logger.ts")).flushLogsSync();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	chmodSync(piDir(), 0o700);
	rmSync(home, { recursive: true, force: true });
});

async function boot(freeOnly: boolean, envFreeOnly?: string): Promise<void> {
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "free-only-"));
	const agentDir = resolve(piDir(), "agent");
	mkdirSync(agentDir, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("PI_FREE_ONLY", envFreeOnly);
	writeFileSync(configFile(), JSON.stringify({ free_only: freeOnly }));
	writeFileSync(resolve(agentDir, "auth.json"), "{}");
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response("offline fixture", { status: 401 })),
	);
	vi.resetModules();
	const { default: piFreeEntry } = await import("../index.ts");
	const settingsManager = SettingsManager.inMemory({});
	const loader = new DefaultResourceLoader({
		cwd: home,
		agentDir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		extensionFactories: [piFreeEntry],
		agentsFilesOverride: () => ({ agentsFiles: [] }),
	});
	await loader.reload();
	expect(loader.getExtensions().errors).toEqual([]);
	({ session } = await createAgentSession({
		cwd: home,
		agentDir,
		resourceLoader: loader,
		settingsManager,
		modelRuntime: await ModelRuntime.create({
			authPath: resolve(agentDir, "auth.json"),
			modelsPath: resolve(agentDir, "models.json"),
			modelsStorePath: resolve(agentDir, "models-store.json"),
		}),
		sessionManager: SessionManager.inMemory(home),
	}));
	notices = [];
	await session.bindExtensions({
		uiContext: {
			notify: (message: string) => notices.push(message),
		} as never,
	});
	await settledWrites();
}

/** Wait out every config write already queued, detached ones included. */
async function settledWrites(): Promise<void> {
	const { withFileLock } = await import("../lib/atomic-file.ts");
	await withFileLock(configFile(), () => {});
}

async function currentMode(): Promise<boolean> {
	return (await import("../lib/registry.ts")).getGlobalFreeOnly();
}

it("/hide-provider keeps the free_only another process just toggled", async () => {
	await boot(true);
	// Process B's /toggle-free: this process still holds free_only=true.
	writeFileSync(configFile(), JSON.stringify({ free_only: false }));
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

it.each([
	// The lock directory cannot be created, so the save rejects. Windows has
	// no directory write bit.
	...(process.platform === "win32"
		? []
		: [["the lock is refused", () => chmodSync(piDir(), 0o500)] as const]),
	[
		"the write is refused",
		() => {
			rmSync(configFile());
			mkdirSync(configFile());
		},
	] as const,
])(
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
		(await import("../lib/logger.ts")).flushLogsSync();
		expect(readFileSync(resolve(piDir(), "free.log"), "utf8")).toContain(
			"/toggle-free: free-only mode not saved",
		);
	},
);
