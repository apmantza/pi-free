/**
 * Login and token requests against a real loopback server that never
 * finishes its answer. Kilo reads its host from KILO_API_URL; Cline's host
 * is pinned, so only the URL's origin is rewritten on the way out and the
 * real fetch does the rest.
 */
// @ts-nocheck

import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { AuthInteraction } from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const timeouts = vi.hoisted(() => ({ ms: 0 }));

vi.mock("../constants.ts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../constants.ts")>()),
	KILO_POLL_INTERVAL_MS: 1,
	get DEFAULT_FETCH_TIMEOUT_MS() {
		return timeouts.ms;
	},
	get CLINE_AUTH_REQUEST_TIMEOUT_MS() {
		return timeouts.ms;
	},
	get CLINE_AUTH_REFRESH_TIMEOUT_MS() {
		return timeouts.ms;
	},
}));
vi.mock("../lib/open-browser.ts", () => ({ openBrowser: vi.fn() }));

const SHORT = 200;
const LONG = 30_000;

let server: Server;
let home: string;
let stallPath: string;
let onStall: () => void;

beforeEach(async () => {
	vi.resetModules();
	stallPath = "";
	onStall = () => {};
	server = createServer((req, res) => {
		const path = (req.url ?? "").split("?")[0]!;
		res.writeHead(200, { "Content-Type": "application/json" });
		if (path === stallPath) {
			res.write("{");
			onStall();
			return;
		}
		res.end(
			JSON.stringify({
				code: "DEV",
				verificationUrl: "https://kilo.ai/verify",
				expiresIn: 600,
				redirect_url: "https://auth.cline.bot/login",
			}),
		);
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	home = `${process.cwd()}/.smoke-artifacts/auth-deadline-home-absent`;
	vi.stubEnv("HOME", home);
	vi.stubEnv("USERPROFILE", home);
	vi.stubEnv("KILO_API_URL", origin);
	const realFetch = globalThis.fetch;
	vi.stubGlobal("fetch", (input: string, init?: RequestInit) =>
		realFetch(input.replace("https://api.cline.bot", origin), init),
	);
});

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	server.closeAllConnections();
	server.close();
	await once(server, "close");
});

/** The rejection message, "resolved", or "pending" after a grace period. */
async function outcome(work: Promise<unknown>): Promise<string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const pending = new Promise<string>((resolve) => {
		timer = setTimeout(() => resolve("pending"), 2_500);
	});
	try {
		return await Promise.race([
			work.then(
				() => "resolved",
				(error: Error) => error.message,
			),
			pending,
		]);
	} finally {
		clearTimeout(timer);
	}
}

const expired = () => ({
	type: "oauth" as const,
	access: "a",
	refresh: "r",
	expires: 0,
});

const flows: Record<string, (signal: AbortSignal) => Promise<unknown>> = {
	kilo: async (signal) => {
		const { loginKilo } = await import("../providers/kilo/kilo-auth.ts");
		return loginKilo({ prompt: vi.fn(), notify: vi.fn(), signal });
	},
	cline: async (signal) => {
		const { loginClineNative } =
			await import("../providers/cline/cline-auth.ts");
		const interaction: AuthInteraction = {
			prompt: vi.fn().mockResolvedValue("manual-code"),
			notify: vi.fn(),
			signal,
		};
		return loginClineNative(interaction);
	},
	"cline refresh": async (signal) => {
		const { refreshClineCredential } =
			await import("../providers/cline/cline-auth.ts");
		return refreshClineCredential(expired(), signal);
	},
};

// Recurrence: Kilo's requests had neither bound, so /login hung on a silent
// gateway and ignored Escape; Cline used `signal ?? controller.signal`, so
// passing a signal, which Pi always does, removed the timeout.
describe.each([
	["kilo", "/api/device-auth/codes"],
	["kilo", "/api/device-auth/codes/DEV"],
	["cline", "/api/v1/auth/authorize"],
	["cline", "/api/v1/auth/token"],
	["cline refresh", "/api/v1/auth/refresh"],
])("%s: %s never answers", (flow, path) => {
	it("fails at the timeout although the caller passed a signal", async () => {
		stallPath = path;
		timeouts.ms = SHORT;
		const result = await outcome(flows[flow]!(new AbortController().signal));
		expect(result).toMatch(/timeout|refresh failed/i);
	});

	it("fails on caller abort before the timeout", async () => {
		stallPath = path;
		timeouts.ms = LONG;
		const controller = new AbortController();
		onStall = () => setTimeout(() => controller.abort(), 20);
		const result = await outcome(flows[flow]!(controller.signal));
		expect(result).toMatch(/aborted|cancelled/i);
	});
});

// Recurrence: an 8 s limit discarded a slow answer whose refresh token the
// server had already rotated, and the retry submitted the consumed token.
it("submits a Cline refresh token once when the answer times out", async () => {
	stallPath = "/api/v1/auth/refresh";
	timeouts.ms = SHORT;
	let submissions = 0;
	onStall = () => submissions++;
	const signal = new AbortController().signal;
	expect(await outcome(flows["cline refresh"]!(signal))).toMatch(/timeout/i);
	expect(submissions).toBe(1);
});

it("gives a Cline refresh as long as Pi does", async () => {
	const real =
		await vi.importActual<typeof import("../constants.ts")>("../constants.ts");
	// Pi's DEFAULT_OAUTH_REFRESH_TIMEOUT_MS (pi-ai auth/resolve), not exported.
	expect(real.CLINE_AUTH_REFRESH_TIMEOUT_MS).toBeGreaterThanOrEqual(15_000);
});

it("reports a cancelled Kilo request as Pi's own cancellation", async () => {
	// Pi returns quietly to the login menu only for exactly this message; any
	// other text is shown as a failed login.
	stallPath = "/api/device-auth/codes/DEV";
	timeouts.ms = LONG;
	const controller = new AbortController();
	onStall = () => controller.abort();
	expect(await outcome(flows["kilo"]!(controller.signal))).toBe(
		"Login cancelled",
	);
});

it("gives up on a stalled Kilo balance request", async () => {
	stallPath = "/api/profile/balance";
	timeouts.ms = SHORT;
	const { fetchKiloBalance } = await import("../providers/kilo/kilo-auth.ts");
	expect(await outcome(fetchKiloBalance("t"))).toBe("resolved");
});
