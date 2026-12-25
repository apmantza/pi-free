/**
 * `/toggle-openrouter`: a filter-only free view over Pi's BUILT-IN OpenRouter
 * provider (Standing Invariants, the exception to "never override a provider
 * native to Pi").
 *
 * Recurrences this prevents:
 * - #681 removed pi-free's OpenRouter override because it froze Pi's catalog,
 *   endpoints and refresh. A free view that fetches, wraps requests, sets an
 *   apiKey (defect shape 9, #504) or survives "off" brings that back.
 * - OpenRouter lists $0 routers (`openrouter/auto`, `openrouter/fusion`, …)
 *   that bill the routed model; zero cost alone shows paid models as free
 *   (the #675 shape).
 * - /reload keeps Pi's ModelRuntime, and a session switch may too: an overlay
 *   that outlives its session hides paid models after the user chose "all".
 *
 * Drives pi-free's real entry through Pi's real loader, session runtime,
 * ModelRuntime and request path. Only HTTP (the host boundary) is stubbed;
 * no credentialed call leaves the process.
 */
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
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { removeHome } from "./helpers/remove-home.ts";

const STORED_KEY = "stored-openrouter-fixture";
const PAID_ROUTERS = [
	"openrouter/auto",
	"openrouter/fusion",
	"openrouter/pareto-code",
];

let home: string | undefined;
let owner: Awaited<ReturnType<typeof createAgentSessionRuntime>> | undefined;
let requests: { host: string; path: string; authorization: string | null }[];
let notices: string[];

afterEach(async () => {
	owner?.session.dispose();
	owner = undefined;
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	await removeHome(home);
	home = undefined;
});

async function boot(
	freeJson: Record<string, unknown>,
	modelsJson?: Record<string, unknown>,
	auth: object = { openrouter: { type: "api_key", key: STORED_KEY } },
) {
	vi.resetModules();
	mkdirSync(resolve(".smoke-artifacts"), { recursive: true });
	home = mkdtempSync(resolve(".smoke-artifacts", "openrouter-view-"));
	const agentDir = resolve(home, ".pi/agent");
	mkdirSync(agentDir, { recursive: true });
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
	vi.stubEnv("PI_OFFLINE", "");
	vi.stubEnv("OPENROUTER_API_KEY", undefined);
	vi.stubEnv("OPENROUTER_SHOW_PAID", undefined);
	vi.stubEnv("PI_FREE_ONLY", undefined);
	writeFileSync(resolve(home, ".pi/free.json"), JSON.stringify(freeJson));
	writeFileSync(resolve(agentDir, "auth.json"), JSON.stringify(auth));
	if (modelsJson)
		writeFileSync(resolve(agentDir, "models.json"), JSON.stringify(modelsJson));
	requests = [];
	notices = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const request = new Request(input, init);
			const url = new URL(request.url);
			requests.push({
				host: url.hostname,
				path: url.pathname,
				authorization: request.headers.get("authorization"),
			});
			// Terminal boundary result: assertions read the wire request Pi built.
			return Response.json(
				{ error: { message: "local boundary fixture" } },
				{ status: 400 },
			);
		}),
	);
	const paths = {
		authPath: resolve(agentDir, "auth.json"),
		modelsPath: resolve(agentDir, "models.json"),
		modelsStorePath: resolve(agentDir, "models-store.json"),
	};
	// Pi's own catalog with no extension loaded: the reference every view is
	// judged against (same store, same host build).
	const native = await ModelRuntime.create(paths);
	// Pi loads extensions with jiti `moduleCache: false`: every load (startup,
	// /reload, session switch) gets a fresh pi-free module graph.
	const piFreeEntry = async (
		pi: Parameters<typeof import("../index.ts").default>[0],
	) => {
		vi.resetModules();
		const { default: entry } = await import("../index.ts");
		await entry(pi);
	};
	const settingsManager = SettingsManager.inMemory({
		compaction: { enabled: false },
	});
	// One ModelRuntime shared across session replacement: the strongest
	// shape, since an overlay that is not torn down survives the switch.
	const runtime = await ModelRuntime.create(paths);
	owner = await createAgentSessionRuntime(
		async (options) => {
			const services = await createAgentSessionServices({
				cwd: home as string,
				agentDir,
				settingsManager,
				modelRuntime: runtime,
				resourceLoaderOptions: {
					noExtensions: true,
					noSkills: true,
					noPromptTemplates: true,
					noThemes: true,
					extensionFactories: [piFreeEntry],
					agentsFilesOverride: () => ({ agentsFiles: [] }),
				},
			});
			expect(services.resourceLoader.getExtensions().errors).toEqual([]);
			const result = await createAgentSessionFromServices({
				services,
				sessionManager: options.sessionManager,
				...(options.sessionStartEvent
					? { sessionStartEvent: options.sessionStartEvent }
					: {}),
			});
			return { ...result, services, diagnostics: services.diagnostics };
		},
		{
			cwd: home,
			agentDir,
			sessionManager: SessionManager.inMemory(home),
		},
	);
	const bind = async (next: NonNullable<typeof owner>["session"]) => {
		await next.bindExtensions({
			uiContext: {
				notify: (message: string) => notices.push(message),
			} as never,
		});
	};
	owner.setRebindSession(bind);
	await bind(owner.session);
	return { native, runtime };
}

function chatIds(runtime: ModelRuntime): string[] {
	return runtime
		.getModels("openrouter")
		.map((model) => model.id)
		.sort();
}

function nonChat(runtime: ModelRuntime): string[] {
	return (["image", "classifier"] as const)
		.flatMap((type) =>
			runtime
				.getModelsOfType(type, "openrouter")
				.map((model) => `${type}:${model.id}`),
		)
		.sort();
}

function expectNative(native: ModelRuntime, runtime: ModelRuntime): void {
	expect(chatIds(runtime)).toEqual(chatIds(native));
	expect(nonChat(runtime)).toEqual(nonChat(native));
	// No pi-free registration at all: Pi's provider is exactly its own.
	expect(runtime.getRegisteredProviderIds()).not.toContain("openrouter");
}

function expectFreeView(native: ModelRuntime, runtime: ModelRuntime): void {
	const nativeChat = native.getModels("openrouter");
	const visible = runtime.getModels("openrouter");
	const nativeIds = new Set(nativeChat.map((model) => model.id));
	expect(visible.length).toBeGreaterThan(0);
	expect(visible.length).toBeLessThan(nativeChat.length);
	for (const model of visible) {
		expect(nativeIds.has(model.id), model.id).toBe(true);
		expect([model.cost.input, model.cost.output], model.id).toEqual([0, 0]);
	}
	// Every model OpenRouter publishes as `:free` stays visible, except the one
	// that never returns text (#774).
	const noText = "scaledown/toolcall:free";
	expect(runtime.getModel("openrouter", noText)).toBeUndefined();
	const published = nativeChat
		.filter((model) => model.id.endsWith(":free") && model.id !== noText)
		.map((model) => model.id);
	expect(published.length).toBeGreaterThan(0);
	expect(visible.map((model) => model.id)).toEqual(
		expect.arrayContaining(published),
	);
	// $0 routers bill the routed model: never shown as free.
	for (const id of PAID_ROUTERS) {
		expect(nativeIds.has(id), `${id} in Pi's catalog`).toBe(true);
		expect(runtime.getModel("openrouter", id), id).toBeUndefined();
	}
	// Filter-only: Pi's own model metadata passes through untouched.
	for (const model of visible) {
		const original = nativeChat.find((entry) => entry.id === model.id)!;
		expect({ ...model, headers: undefined }, model.id).toEqual({
			...original,
			headers: undefined,
		});
	}
	expect(nonChat(runtime)).toEqual(nonChat(native));
	// No auth, endpoint, header, stream or refresh override: models only.
	expect(
		Object.keys(runtime.getRegisteredProviderConfig("openrouter") ?? {}),
	).toEqual(["models"]);
}

/** One request through Pi's real dispatcher; returns the wire auth seen. */
async function wireAuth(runtime: ModelRuntime, id: string) {
	const model = runtime.getModel("openrouter", id);
	expect(model, id).toBeDefined();
	requests.length = 0;
	await runtime
		.streamSimple(
			model!,
			{
				messages: [{ role: "user", content: "hi", timestamp: Date.now() }],
			},
			{ maxTokens: 1 },
		)
		.result();
	// pi-free's own detached startup work (opencode-free refresh) shares the
	// stub; judge only requests to this model's host.
	const host = new URL(model!.baseUrl).hostname;
	const sent = requests.filter((request) => request.host === host);
	expect(sent).toHaveLength(1);
	return sent[0]!;
}

async function command(name: string): Promise<void> {
	await owner!.session.prompt(`/${name}`);
}

it("default free view shows exactly Pi's free OpenRouter models and keeps Pi's native auth", async () => {
	const { native, runtime } = await boot({ free_only: true });
	expectFreeView(native, runtime);
	const free = runtime
		.getModels("openrouter")
		.find((model) => model.id.endsWith(":free"))!;
	const wire = await wireAuth(runtime, free.id);
	// Pi resolved the user's stored OpenRouter credential itself.
	expect(wire.authorization).toBe(`Bearer ${STORED_KEY}`);
	expect(
		requests.every((request) => !request.path.endsWith("/models/user")),
	).toBe(true);
});

it("/toggle-openrouter restores Pi's native provider and back, with auth unchanged", async () => {
	const { native, runtime } = await boot({ free_only: true });
	expectFreeView(native, runtime);

	await command("toggle-openrouter");
	expectNative(native, runtime);
	expect(notices.at(-1)).toContain(
		`showing all ${native.getModels("openrouter").length}`,
	);
	// A paid model is Pi's own again and still uses Pi's credential path.
	expect((await wireAuth(runtime, "openrouter/auto")).authorization).toBe(
		`Bearer ${STORED_KEY}`,
	);

	await command("toggle-openrouter");
	expectFreeView(native, runtime);
	expect(notices.at(-1)).toContain(
		`showing ${runtime.getModels("openrouter").length} free`,
	);
});

it("/reload and a session switch keep the chosen view and never leak the overlay", async () => {
	const { native, runtime } = await boot({ free_only: true });

	await owner!.session.reload();
	expectFreeView(native, runtime);
	await owner!.newSession();
	expectFreeView(native, runtime);

	await command("toggle-openrouter");
	expectNative(native, runtime);
	await owner!.session.reload();
	expectNative(native, runtime);
	await owner!.newSession();
	expectNative(native, runtime);

	await command("toggle-openrouter");
	await owner!.newSession();
	expectFreeView(native, runtime);

	// Another pi process sharing ~/.pi/free.json chose "all" while this
	// session showed the free view. /reload keeps Pi's ModelRuntime but loads
	// a fresh pi-free that never registered the overlay: only the old
	// session's shutdown can hand OpenRouter back to Pi.
	writeFileSync(
		resolve(home as string, ".pi/free.json"),
		JSON.stringify({
			free_only: true,
			model_view_overrides: { openrouter: "all" },
		}),
	);
	await owner!.session.reload();
	expectNative(native, runtime);
});

it("/toggle-free switches OpenRouter with every other provider", async () => {
	const { native, runtime } = await boot({ free_only: true });
	expectFreeView(native, runtime);
	// /toggle-free runs its fan-out detached; wait on the condition.
	await command("toggle-free");
	await vi.waitFor(() => expectNative(native, runtime));
	await command("toggle-free");
	await vi.waitFor(() => expectFreeView(native, runtime));
});

it.each([
	["global free-only off", { free_only: false }],
	[
		"an explicit all choice",
		{ free_only: true, model_view_overrides: { openrouter: "all" } },
	],
	[
		"a legacy openrouter_show_paid: true",
		{ free_only: true, openrouter_show_paid: true },
	],
])("leaves Pi's provider untouched under %s", async (_label, freeJson) => {
	const { native, runtime } = await boot(freeJson);
	expectNative(native, runtime);
	expect((await wireAuth(runtime, "openrouter/auto")).authorization).toBe(
		`Bearer ${STORED_KEY}`,
	);
});

it("keeps a priced model out of the free view even when its id says :free", async () => {
	// Recurrence: the #675 shape (a priced model stamped free from its label,
	// bai's ended promotions). A user price in models.json stands in for an
	// OpenRouter `:free` id that stops being $0; Pi's catalog carries it.
	const priced = "google/gemma-4-31b-it:free";
	const { native, runtime } = await boot(
		{ free_only: true },
		{
			providers: {
				openrouter: {
					modelOverrides: { [priced]: { cost: { input: 0.1, output: 0.2 } } },
				},
			},
		},
	);
	expect(native.getModel("openrouter", priced)?.cost.input).toBe(0.1);
	expect(runtime.getModel("openrouter", priced)).toBeUndefined();
	expect(
		runtime.getModel("openrouter", "google/gemma-4-26b-a4b-it:free"),
	).toBeDefined();
	await command("toggle-openrouter");
	expectNative(native, runtime);
});

/** Unhandled rejections raised while `work` runs (detached command bodies). */
async function captureUnhandled(work: () => Promise<void>): Promise<unknown[]> {
	const seen: unknown[] = [];
	const listener = (reason: unknown) => seen.push(reason);
	process.on("unhandledRejection", listener);
	try {
		await work();
	} finally {
		process.off("unhandledRejection", listener);
	}
	return seen;
}

it("/toggle-free still toasts and stays handled when Pi refuses the OpenRouter registration", async () => {
	// Recurrence (review of #699): /toggle-free runs its body detached
	// (`void`), so a throw from the OpenRouter step after the flag was saved
	// skipped the toast and recordAction and became an unhandled rejection.
	// Real trigger: an empty `openrouter` entry in models.json makes Pi reject
	// every extension registration for that id (Pi itself keeps its built-in).
	const { native, runtime } = await boot(
		{ free_only: false },
		{ providers: { openrouter: {} } },
	);
	expectNative(native, runtime);
	const unhandled = await captureUnhandled(async () => {
		await command("toggle-free");
		await vi.waitFor(() =>
			expect(notices.some((n) => n.startsWith("Free-only mode: ON"))).toBe(
				true,
			),
		);
	});
	expect(unhandled).toEqual([]);
	expect(notices.some((n) => n.startsWith("openrouter: could not"))).toBe(true);
	expectNative(native, runtime);
});

const REFUSED = { providers: { openrouter: {} } };
const refusals = () =>
	notices.filter((n) => n.startsWith("openrouter: could not"));

it("says once per run that the host refused the free view, and in the toggle", async () => {
	// Recurrence (#800): Oh My Pi refuses the view at every start. Only the log
	// said so, while paid models stayed listed under the free view.
	const { native, runtime } = await boot({ free_only: true }, REFUSED);
	expectNative(native, runtime);
	expect(refusals()).toHaveLength(1);
	await owner!.newSession();
	expect(refusals()).toHaveLength(1);
	await command("toggle-openrouter");
	expect(notices.at(-1)).toContain("showing all");
	await command("toggle-openrouter");
	expect(refusals()).toHaveLength(2);
	expectNative(native, runtime);
	// Its models are still listed, so /free-usage must not call them hidden.
	const { isOpenRouterPaidModel } =
		await import("../lib/openrouter-free-view.ts");
	expect(isOpenRouterPaidModel("openrouter/auto")).toBe(false);
});

it("says it on Oh My Pi too, whose session start gives no reason", async () => {
	// Recurrence (#800): this host refuses every time, so a check for the
	// reason "startup" alone would keep it silent there.
	const { setupOpenRouterFreeView } =
		await import("../lib/openrouter-free-view.ts");
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	setupOpenRouterFreeView({
		on: (event: string, handler: never) => handlers.set(event, handler),
		registerCommand: () => {},
		registerProvider: () => {
			throw new Error('Provider openrouter: "baseUrl" is required');
		},
	} as never);
	const paid = {
		id: "x/paid",
		name: "Paid",
		provider: "openrouter",
		cost: { input: 1, output: 1 },
	};
	const notify = vi.fn();
	await handlers.get("session_start")!(
		{ type: "session_start" },
		{
			ui: { notify },
			modelRegistry: {
				getAll: () => [paid],
				getAvailable: () => [paid],
				refreshDiscoverableProviders: async () => {},
			},
		},
	);
	await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
});

it("says nothing about a refused free view to a user without OpenRouter", async () => {
	await boot({ free_only: true }, REFUSED, {});
	expect(refusals()).toEqual([]);
});

it("/toggle-free resumed on a replaced session finishes quietly (#509)", async () => {
	// Recurrence (review of #699): another pi process holds ~/.pi/free.json's
	// lock (#611), so /toggle-free waits on it; the user starts a new session
	// meanwhile; the detached body then resumes on a stale ctx.
	await boot({ free_only: true });
	const lock = resolve(home as string, ".pi/free.json.lock");
	mkdirSync(lock);
	writeFileSync(
		resolve(lock, "info.json"),
		JSON.stringify({ pid: process.pid, time: Date.now() }),
	);
	const log = resolve(home as string, ".pi/free.log");
	const unhandled = await captureUnhandled(async () => {
		await command("toggle-free");
		await owner!.newSession();
		rmSync(lock, { recursive: true, force: true });
		await vi.waitFor(
			() =>
				expect(existsSync(log) ? readFileSync(log, "utf-8") : "").toContain(
					"session changed during /toggle-free",
				),
			{ timeout: 5000 },
		);
	});
	expect(unhandled).toEqual([]);
});

/**
 * Oh My Pi's side of the view, at its registry boundary. As measured on
 * 19.8.14: a `{ models }` registration is refused, `fetchDynamicModels`
 * replaces the host's rows once the list is asked for again, and an
 * unregistered provider gets its own rows back only then too.
 */
async function ompHost(view: "free" | "all", stuck = false) {
	const { setupOpenRouterFreeView } =
		await import("../lib/openrouter-free-view.ts");
	const row = (id: string, price: number, more = {}) => ({
		id,
		name: id,
		provider: "openrouter",
		kind: "chat",
		cost: { input: price, output: price },
		compat: { a: 1 },
		...more,
	});
	const native = [
		row("x/a:free", 0),
		row("x/paid", 1),
		row("x/image", 0, { kind: "image" }),
		row("other", 1, { provider: "mistral" }),
	];
	let listed = native;
	let fetchList: (() => Promise<typeof native>) | undefined;
	let settle = () => {};
	const settled = new Promise<void>((done) => {
		settle = done;
	});
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const configs: object[] = [];
	const notify = vi.fn();
	const refresh = vi.fn(async (ids: string[], _strategy: string) => {
		expect(ids).toEqual(["openrouter"]);
		if (stuck) return;
		const own = await fetchList?.();
		// Its own list comes from OpenRouter, ours from memory.
		if (!own) await new Promise((done) => setTimeout(done, 50));
		listed = own
			? [...own, ...native.filter((m) => m.provider !== "openrouter")]
			: native;
	});
	const ctx = {
		ui: { notify },
		modelRegistry: {
			getAll: (kind = "chat") =>
				listed.filter((m) => kind === "all" || m.kind === kind),
			getAvailable: () => listed,
			awaitInitialBackgroundRefresh: () => settled,
			refreshDiscoverableProviders: refresh,
		},
	};
	let toggle: ((args: string, ctx: unknown) => Promise<void>) | undefined;
	setupOpenRouterFreeView({
		on: (event: string, handler: never) => handlers.set(event, handler),
		registerCommand: (_name: string, spec: { handler: typeof toggle }) => {
			toggle = spec.handler;
		},
		registerProvider: (_id: string, config: { models?: unknown } & object) => {
			if (config.models) throw new Error('"baseUrl" is required');
			configs.push(config);
			fetchList = (config as { fetchDynamicModels: typeof fetchList })
				.fetchDynamicModels;
		},
		unregisterProvider: () => {
			fetchList = undefined;
		},
	} as never);
	const { saveConfig } = await import("../config.ts");
	await saveConfig({ model_view_overrides: { openrouter: view } });
	return {
		configs,
		notify,
		refresh,
		settle: () => settle(),
		ids: () => listed.map((m) => m.id),
		rows: () => listed,
		start: () => handlers.get("session_start")!({}, ctx) as Promise<void>,
		shutdown: () => handlers.get("session_shutdown")!({}, ctx),
		toggle: () => toggle!("", ctx),
	};
}

it("on Oh My Pi hides the paid models and hands the host no key or endpoint (#800)", async () => {
	// Recurrence: that host refuses `{ models }` without an endpoint and a key,
	// so its paid OpenRouter models stayed listed under the free view.
	await boot({ free_only: true });
	const host = await ompHost("free");
	// Startup must not wait for the host's own list.
	await host.start();
	expect(host.configs).toEqual([]);
	host.settle();
	await vi.waitFor(() =>
		expect(host.ids()).toEqual(["x/a:free", "x/image", "other"]),
	);
	expect(host.configs.map((config) => Object.keys(config))).toEqual([
		["fetchDynamicModels"],
	]);
	// Without the settings the host resolved, one of them changed per row.
	expect(host.rows()[0]).toMatchObject({ compat: { a: 1 } });
	expect(host.notify).not.toHaveBeenCalled();
	const { isOpenRouterPaidModel } =
		await import("../lib/openrouter-free-view.ts");
	expect(isOpenRouterPaidModel("x/paid")).toBe(true);

	// A subagent ends its session on the list it shares with the main one.
	await host.shutdown();
	await host.refresh(["openrouter"], "online");
	expect(host.ids()).not.toContain("x/paid");

	await host.toggle();
	expect(host.ids()).toContain("x/paid");
	expect(host.notify.mock.lastCall?.[0]).toContain("showing all 2 models");
	await host.toggle();
	expect(host.ids()).not.toContain("x/paid");
	expect(host.notify.mock.lastCall?.[0]).toContain("showing 1 free models");
	expect(host.refresh.mock.calls.every(([, how]) => how === "online")).toBe(
		true,
	);
});

it("on Oh My Pi keeps the view chosen while the host still loads (#800)", async () => {
	// Recurrence: a view read before the wait would undo a toggle made during it.
	await boot({ free_only: true });
	const host = await ompHost("free");
	await host.start();
	const toggled = host.toggle();
	await vi.waitFor(async () => {
		const { resolveModelView } = await import("../lib/registry.ts");
		expect(resolveModelView("openrouter")).toBe("all");
	});
	host.settle();
	await toggled;
	expect(host.configs).toEqual([]);
	expect(host.ids()).toContain("x/paid");
});

it("on Oh My Pi says so when the paid models stay listed (#800)", async () => {
	// Recurrence: a failed refresh is only logged, so the view would claim to
	// hide models that are still there.
	await boot({ free_only: true });
	const host = await ompHost("free", true);
	host.settle();
	await host.start();
	await vi.waitFor(() => expect(host.notify).toHaveBeenCalledTimes(1));
	expect(host.notify.mock.calls[0]?.[0]).toContain("could not apply");
	const { isOpenRouterPaidModel } =
		await import("../lib/openrouter-free-view.ts");
	expect(isOpenRouterPaidModel("x/paid")).toBe(false);
	// One refusal must not block every later toggle.
	await host.toggle();
	expect(host.notify.mock.lastCall?.[0]).toContain("showing all 2 models");
});

it("on Oh My Pi ends in the view chosen last when toggles overlap (#800)", async () => {
	// Recurrence (review of 95ba612): the answer to "all" arrived after the
	// free view was back, and listed the paid models under it.
	await boot({ free_only: true });
	const host = await ompHost("free");
	host.settle();
	await host.start();
	await vi.waitFor(() => expect(host.ids()).not.toContain("x/paid"));
	const all = host.toggle();
	await vi.waitFor(() => expect(host.refresh).toHaveBeenCalledTimes(2));
	await Promise.all([all, host.toggle()]);
	expect(host.notify.mock.calls.map(([text]) => text)).toEqual([
		expect.stringContaining("showing all 2 models"),
		expect.stringContaining("showing 1 free models"),
	]);
	expect(host.ids()).not.toContain("x/paid");
});

it("keeps the free view on Pi with oh_my_pi_compat set (#800)", async () => {
	// Recurrence (review of 95ba612): that setting switched to Oh My Pi's form,
	// which Pi accepts and ignores, so every paid model was listed.
	const { native, runtime } = await boot({
		free_only: true,
		oh_my_pi_compat: true,
	});
	expectFreeView(native, runtime);
});
