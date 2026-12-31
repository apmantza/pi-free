/**
 * Boot pi-free's real entry through Pi's real loader, session and command
 * dispatcher over a real free.json in a throwaway home. Only HTTP is stubbed,
 * by the caller.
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
import { expect, vi } from "vitest";
import { removeHome } from "./remove-home.ts";

let home: string;
let session: Awaited<ReturnType<typeof createAgentSession>>["session"];

export const piDir = () => resolve(home, ".pi");
const configFile = () => resolve(piDir(), "free.json");
export const readConfig = () => JSON.parse(readFileSync(configFile(), "utf8"));
export const writeConfig = (config: object) =>
	writeFileSync(configFile(), JSON.stringify(config));

export async function bootPiSession(options: {
	config: object;
	auth?: object;
	/** Files to seed under ~/.pi, by name. */
	files?: Record<string, object>;
	/** Resume a session last used with this model. */
	savedModel?: { provider: string; modelId: string };
}) {
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "pi-session-"));
	const agentDir = resolve(piDir(), "agent");
	mkdirSync(agentDir, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	writeConfig(options.config);
	for (const [name, content] of Object.entries(options.files ?? {})) {
		writeFileSync(resolve(piDir(), name), JSON.stringify(content));
	}
	const authPath = resolve(agentDir, "auth.json");
	writeFileSync(authPath, JSON.stringify(options.auth ?? {}));
	vi.resetModules();
	const { default: piFreeEntry } = await import("../../index.ts");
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
	const runtime = await ModelRuntime.create({
		authPath,
		modelsPath: resolve(agentDir, "models.json"),
		modelsStorePath: resolve(agentDir, "models-store.json"),
	});
	const sessionManager = SessionManager.inMemory(home);
	if (options.savedModel) {
		const { provider, modelId } = options.savedModel;
		sessionManager.appendModelChange(provider, modelId);
		sessionManager.appendMessage({
			role: "user",
			content: "hi",
			timestamp: Date.now(),
		});
	}
	const created = await createAgentSession({
		cwd: home,
		agentDir,
		resourceLoader: loader,
		settingsManager,
		modelRuntime: runtime,
		sessionManager,
	});
	session = created.session;
	const notices: string[] = [];
	await session.bindExtensions({
		uiContext: {
			notify: (message: string) => notices.push(message),
		} as never,
	});
	await settledWrites();
	return {
		session,
		runtime,
		notices,
		modelFallbackMessage: created.modelFallbackMessage,
	};
}

/** Wait out every config write already queued, detached ones included. */
export async function settledWrites(): Promise<void> {
	const { withFileLock } = await import("../../lib/atomic-file.ts");
	await withFileLock(configFile(), () => {});
}

/** Ways a config save fails: `[label, break it]`, for `it.each`. */
export const REFUSED_LOCK = [
	"the lock is refused",
	() => chmodSync(piDir(), 0o500),
] as const;
export const REFUSED_WRITE = [
	"the write is refused",
	() => {
		rmSync(configFile());
		mkdirSync(configFile());
	},
] as const;
/** Windows has no directory write bit, so the lock cannot be refused there. */
export const REFUSED_SAVES = [
	...(process.platform === "win32" ? [] : [REFUSED_LOCK]),
	REFUSED_WRITE,
];

export async function readLog(): Promise<string> {
	(await import("../../lib/logger.ts")).flushLogsSync();
	return readFileSync(resolve(piDir(), "free.log"), "utf8");
}

export async function disposePiSession(): Promise<void> {
	session?.dispose();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	chmodSync(piDir(), 0o700);
	await removeHome(home);
}
