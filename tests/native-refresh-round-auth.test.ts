/**
 * Session-start refresh rounds with a mix of keyed and unkeyed providers
 * (#749), through the real index.ts on Pi's real loader, session and
 * ModelRuntime. Only `fetch` is stubbed and the retry delays are shortened.
 *
 * Recurrence this prevents: Pi skips the network refresh of a provider whose
 * auth does not resolve, and the nudge read that silence as "superseded". One
 * provider without a key made every round refetch the keyed catalogs four
 * times and record a failure, so the 1-hour quiet TTL never applied. The
 * nudge tests with a stubbed `modelRegistry.refresh` could not see it.
 */
// @ts-nocheck

import {
	existsSync,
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const CREDENTIAL_ENV =
	/(API_KEY|_TOKEN|_SECRET|_KEY$|^AWS_|^GOOGLE_|^AZURE_|^GEMINI_|^VERTEX)/;
const RETRY_DELAYS = new Set([5_000, 15_000, 30_000]);
const KILO_HOST = "api.kilo.ai";
const NOVITA_HOST = "api.novita.ai";

const kiloCatalog = readFileSync(
	new URL("./fixtures/catalogs/kilo-2026-11-14.json", import.meta.url),
	"utf8",
);

let home: string;
let agentDir: string;
const sessions: { dispose(): void }[] = [];
/** Host → answer; a host not listed gets a 401. */
let hosts: Map<string, (signal?: AbortSignal | null) => Promise<Response>>;
let requests: string[];

const never = (signal?: AbortSignal | null) =>
	new Promise<Response>((_resolve, reject) => {
		signal?.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});
const offline = () => Promise.reject(new TypeError("fetch failed"));
const kiloOnline = async () =>
	new Response(kiloCatalog, {
		headers: { "content-type": "application/json" },
	});

beforeEach(() => {
	const artifacts = resolve(".smoke-artifacts");
	mkdirSync(artifacts, { recursive: true });
	home = mkdtempSync(resolve(artifacts, "refresh-round-auth-"));
	agentDir = resolve(home, ".pi/agent");
	mkdirSync(agentDir, { recursive: true });
	for (const name of Object.keys(process.env)) {
		if (CREDENTIAL_ENV.test(name)) vi.stubEnv(name, undefined);
	}
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("PI_OFFLINE", "");
	writeFileSync(resolve(agentDir, "auth.json"), "{}");

	requests = [];
	// Held open: opencode-free would re-register when its endpoint answers.
	hosts = new Map([["opencode.ai", never]]);
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = new URL(input instanceof Request ? input.url : String(input));
			requests.push(url.href);
			const answer = hosts.get(url.hostname);
			return answer
				? answer(init?.signal)
				: new Response("unauthorized", { status: 401 });
		}),
	);
	const realSetTimeout = globalThis.setTimeout;
	vi.stubGlobal("setTimeout", (handler: () => void, delay?: number) =>
		realSetTimeout(
			handler,
			delay !== undefined && RETRY_DELAYS.has(delay) ? 5 : delay,
		),
	);
});

afterEach(async () => {
	for (const session of sessions.splice(0)) session.dispose();
	(await import("../lib/logger.ts")).flushLogsSync();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

const statePath = () => resolve(home, ".pi/free-refresh-sync.json");
const lockPath = () => resolve(home, ".pi/free-refresh-sync.lock");
const syncState = () =>
	existsSync(statePath())
		? JSON.parse(readFileSync(statePath(), "utf8"))
		: undefined;

/**
 * Start one Pi process' session over the shared home. The session-start
 * captures of openrouter and opencode-free re-register both, which supersedes
 * the first attempt. `quiet` holds those two registrations back, so a test can
 * count the attempts of an undisturbed round.
 */
async function startSession(
	options: {
		quiet?: boolean;
		beforeStart?: (runtime: ModelRuntime) => void;
	} = {},
) {
	vi.resetModules();
	const { default: piFreeEntry } = await import("../index.ts");
	const settingsManager = SettingsManager.inMemory({});
	const runtime = await ModelRuntime.create({
		authPath: resolve(agentDir, "auth.json"),
		modelsPath: resolve(agentDir, "models.json"),
		modelsStorePath: resolve(agentDir, "models-store.json"),
	});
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
	const { session } = await createAgentSession({
		cwd: home,
		agentDir,
		resourceLoader: loader,
		settingsManager,
		modelRuntime: runtime,
		sessionManager: SessionManager.inMemory(home),
	});
	sessions.push(session);
	if (options.quiet) {
		vi.spyOn(runtime, "registerProvider").mockImplementation(() => {});
	}
	options.beforeStart?.(runtime);
	const refresh = vi.spyOn(runtime, "refresh");
	requests.length = 0;
	await session.bindExtensions({});
	return {
		runtime,
		attempts: () =>
			refresh.mock.calls.filter(
				([refreshOptions]) => refreshOptions?.allowNetwork === true,
			).length,
		/** The round is over once its lease (the lock file) is gone. */
		roundEnded: () =>
			vi.waitFor(() => expect(existsSync(lockPath())).toBe(false), {
				timeout: 15_000,
				interval: 5,
			}),
	};
}

const requestsTo = (host: string) =>
	requests.filter((href) => new URL(href).hostname === host).length;

const SUCCESS = {
	version: 1,
	lastSuccessAt: expect.any(Number),
	lastFailureAt: null,
};
const FAILURE = {
	version: 1,
	lastSuccessAt: null,
	lastFailureAt: expect.any(Number),
};

it("one attempt and a success when the keyed provider fetches and the others have no key", async () => {
	vi.stubEnv("KILO_API_KEY", "fixture-kilo");
	hosts.set(KILO_HOST, kiloOnline);
	const round = await startSession({ quiet: true });
	await round.roundEnded();
	expect({
		attempts: round.attempts(),
		kiloFetches: requestsTo(KILO_HOST),
		state: syncState(),
	}).toEqual({ attempts: 1, kiloFetches: 1, state: SUCCESS });
}, 30_000);

it("one attempt and a failure when every keyed provider is offline", async () => {
	vi.stubEnv("KILO_API_KEY", "fixture-kilo");
	vi.stubEnv("NOVITA_API_KEY", "fixture-novita");
	hosts.set(KILO_HOST, offline);
	hosts.set(NOVITA_HOST, offline);
	const round = await startSession({ quiet: true });
	await round.roundEnded();
	expect({ attempts: round.attempts(), state: syncState() }).toEqual({
		attempts: 1,
		state: FAILURE,
	});
}, 30_000);

it("records nothing without any key, so the next start after adding one fetches", async () => {
	// A success here would keep every process from fetching for an hour after
	// the user adds a key; a failure, for five minutes.
	const keyless = await startSession({ quiet: true });
	await keyless.roundEnded();
	expect({
		attempts: keyless.attempts(),
		kiloFetches: requestsTo(KILO_HOST),
		state: syncState(),
	}).toEqual({ attempts: 1, kiloFetches: 0, state: undefined });

	vi.stubEnv("KILO_API_KEY", "fixture-kilo");
	hosts.set(KILO_HOST, kiloOnline);
	const keyed = await startSession({ quiet: true });
	await keyed.roundEnded();
	expect(requestsTo(KILO_HOST)).toBe(1);
	expect(syncState()).toEqual(SUCCESS);
}, 30_000);

/** Hang the first request to `host` and re-register `id`, so Pi aborts it. */
function supersedeFirstRequest(
	host: string,
	id: string,
	then: () => Promise<Response>,
) {
	const seen: { runtime?: ModelRuntime } = {};
	let first = true;
	hosts.set(host, (signal) => {
		if (!first) return then();
		first = false;
		const provider = seen.runtime?.getRegisteredNativeProvider(id);
		if (provider) seen.runtime?.registerNativeProvider(provider);
		return never(signal);
	});
	return (runtime: ModelRuntime) => {
		seen.runtime = runtime;
	};
}

it("still retries a keyed provider whose refresh was superseded", async () => {
	// A real start, captures included: they leave Pi's auth snapshot stale,
	// and it then reports every provider as unconfigured, Kilo and LLM7 too.
	vi.stubEnv("KILO_API_KEY", "fixture-kilo");
	const round = await startSession({
		beforeStart: supersedeFirstRequest(KILO_HOST, "kilo", kiloOnline),
	});
	await round.roundEnded();
	expect(round.attempts()).toBeGreaterThan(1);
	expect(requestsTo(KILO_HOST)).toBeGreaterThan(1);
	expect(syncState()).toEqual(SUCCESS);
}, 30_000);

it("retries when a key appears during the round", async () => {
	hosts.set(KILO_HOST, kiloOnline);
	const round = await startSession({
		quiet: true,
		beforeStart: (runtime) => {
			const refresh = runtime.refresh.bind(runtime);
			vi.spyOn(runtime, "refresh").mockImplementation(async (options) => {
				const result = await refresh(options);
				if (options?.allowNetwork) vi.stubEnv("KILO_API_KEY", "fixture-kilo");
				return result;
			});
		},
	});
	await round.roundEnded();
	expect({ attempts: round.attempts(), state: syncState() }).toEqual({
		attempts: 2,
		state: SUCCESS,
	});
}, 30_000);

it("does not run a key command to find out whether it is configured", async () => {
	// Resolving auth live runs a models.json `!command` key again each time
	// (it may prompt); the only runs allowed are Pi's own, one per attempt.
	const script = resolve(home, "key.mjs");
	const log = resolve(home, "key-runs.txt");
	writeFileSync(
		script,
		`import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "run\\n");
console.log("fixture-inferx");
`,
	);
	writeFileSync(
		resolve(agentDir, "models.json"),
		JSON.stringify({
			providers: { inferx: { apiKey: `!node "${script}"` } },
		}),
	);
	const round = await startSession({
		beforeStart: supersedeFirstRequest("model.inferx.net", "inferx", offline),
	});
	await round.roundEnded();
	expect(round.attempts()).toBeGreaterThan(1);
	const runs = readFileSync(log, "utf8").trim().split("\n").length;
	expect(runs).toBe(round.attempts());
}, 30_000);
