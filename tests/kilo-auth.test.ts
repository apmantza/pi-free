/**
 * Tests for the Kilo native auth (apiKey + OAuth device flow).
 */

import type {
	AuthInteraction,
	OAuthCredential,
} from "@earendil-works/pi-ai/compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGetKiloApiKey = vi.hoisted(() =>
	vi.fn((): string | undefined => undefined),
);
const mockOpenBrowser = vi.hoisted(() => vi.fn());

vi.mock("../config.ts", () => ({
	getKiloApiKey: () => mockGetKiloApiKey(),
}));

vi.mock("../lib/open-browser.ts", () => ({
	openBrowser: (...args: unknown[]) => mockOpenBrowser(...args),
}));

// Shrink the device-flow poll interval so login tests don't wait seconds.
vi.mock("../constants.ts", async () => {
	const actual =
		await vi.importActual<Record<string, unknown>>("../constants.ts");
	return {
		...actual,
		KILO_POLL_INTERVAL_MS: 1,
		KILO_TOKEN_EXPIRATION_MS: 365 * 24 * 60 * 60 * 1000,
	};
});

import {
	fetchKiloBalance,
	kiloApiKeyAuth,
	kiloAuth,
	kiloOAuthAuth,
	loginKilo,
	refreshKiloCredential,
} from "../providers/kilo/kilo-auth.ts";
import { kiloDefinition } from "../providers/kilo/kilo-definition.ts";

const authCtx = {
	env: async () => undefined,
	fileExists: async () => false,
};

beforeEach(() => {
	vi.clearAllMocks();
	mockGetKiloApiKey.mockReturnValue(undefined);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("provider auth shape", () => {
	it("exposes both apiKey and oauth auth", () => {
		expect(kiloAuth.apiKey).toBe(kiloApiKeyAuth);
		expect(kiloAuth.oauth).toBe(kiloOAuthAuth);
		expect(kiloApiKeyAuth.name).toBe("Kilo API key");
		expect(kiloOAuthAuth.name).toBe("Kilo");
	});
});

describe("apiKey.resolve", () => {
	it("prefers a natively-stored key", async () => {
		mockGetKiloApiKey.mockReturnValue("sk-ambient");
		const result = await kiloApiKeyAuth.resolve({
			ctx: authCtx,
			credential: { type: "api_key", key: "sk-stored" },
			signal: new AbortController().signal,
		} as never);
		expect(result).toEqual({
			auth: { apiKey: "sk-stored" },
			source: "stored API key",
		});
	});

	it("falls back to the ambient KILO_API_KEY / config value", async () => {
		mockGetKiloApiKey.mockReturnValue("sk-ambient");
		const result = await kiloApiKeyAuth.resolve({
			ctx: authCtx,
			signal: new AbortController().signal,
		} as never);
		expect(result).toEqual({
			auth: { apiKey: "sk-ambient" },
			source: "KILO_API_KEY",
		});
	});

	it("resolves undefined without a key so Pi hides the provider (#530)", async () => {
		mockGetKiloApiKey.mockReturnValue(undefined);
		const result = await kiloApiKeyAuth.resolve({
			ctx: authCtx,
			signal: new AbortController().signal,
		} as never);
		expect(result).toBeUndefined();
	});
});

describe("apiKey.login", () => {
	it("prompts for a secret key and returns an api_key credential", async () => {
		const interaction = {
			prompt: vi.fn().mockResolvedValue("sk-prompted"),
			notify: vi.fn(),
			signal: new AbortController().signal,
		};
		const cred = await kiloApiKeyAuth.login?.(interaction);
		expect(interaction.prompt).toHaveBeenCalledWith(
			expect.objectContaining({ type: "secret" }),
		);
		expect(cred).toEqual({ type: "api_key", key: "sk-prompted" });
	});
});

describe("oauth.toAuth / refresh", () => {
	it("derives request auth from the access token", async () => {
		const cred: OAuthCredential = {
			type: "oauth",
			refresh: "r",
			access: "access-123",
			expires: Date.now() + 1000,
		};
		expect(await kiloOAuthAuth.toAuth(cred)).toEqual({ apiKey: "access-123" });
	});

	it("refresh returns a still-valid credential unchanged", async () => {
		const cred: OAuthCredential = {
			type: "oauth",
			refresh: "r",
			access: "a",
			expires: Date.now() + 10_000,
		};
		await expect(refreshKiloCredential(cred)).resolves.toBe(cred);
	});

	it("refresh throws on an expired credential (re-login path)", async () => {
		const cred: OAuthCredential = {
			type: "oauth",
			refresh: "r",
			access: "a",
			expires: Date.now() - 10_000,
		};
		await expect(refreshKiloCredential(cred)).rejects.toThrow(/expired/i);
	});
});

describe("oauth device-flow login", () => {
	// As Kilo answers: `code` is the secret that fetches the account token, and
	// the code a person compares is only in the URL.
	const POLL_TOKEN = "pt0Lkq2VxR9mB7cYw4ZsE1uHn6JfT8aGdQ5iXo3KvMr";
	const VERIFY = "https://app.kilo.ai/device-auth";
	const WITH_CODE = `${VERIFY}?code=BJE7-RZ8C`;

	function stubFetch(
		pollResponses: Array<{ status: string; token?: string }>,
		verificationUrl = WITH_CODE,
	): void {
		let polls = 0;
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: unknown, init?: { method?: string }) => {
				const url = String(input);
				const method = init?.method;
				if (method === "POST" && url.includes("/device-auth/codes")) {
					return {
						ok: true,
						status: 200,
						json: async () => ({
							code: POLL_TOKEN,
							verificationUrl,
							expiresIn: 600,
						}),
					};
				}
				// Poll endpoint.
				const resp = pollResponses[Math.min(polls, pollResponses.length - 1)];
				polls++;
				return {
					ok: true,
					status: 200,
					json: async () => resp,
				};
			}),
		);
	}

	it("runs the device flow and returns an oauth credential", async () => {
		stubFetch([{ status: "approved", token: "kilo-token" }]);
		const events: Array<{ type: string }> = [];
		const interaction: AuthInteraction = {
			prompt: vi.fn(),
			notify: (e) => {
				events.push(e);
			},
		};

		const cred = await loginKilo(interaction);

		expect(cred.type).toBe("oauth");
		expect(cred.access).toBe("kilo-token");
		expect(cred.refresh).toBe("kilo-token");
		expect(cred.expires).toBeGreaterThan(Date.now());
		// Pi was told the auth url + device code so it can render them.
		expect(events.some((e) => e.type === "auth_url")).toBe(true);
		expect(events.some((e) => e.type === "device_code")).toBe(true);
		expect(mockOpenBrowser).toHaveBeenCalledWith(WITH_CODE);
	});

	const shown = async (login: typeof loginKilo): Promise<unknown[]> => {
		const events: Array<{ type: string }> = [];
		await login({ prompt: vi.fn(), notify: (event) => events.push(event) });
		expect(fetch).toHaveBeenLastCalledWith(
			expect.stringMatching(new RegExp(`/${POLL_TOKEN}$`)),
			expect.anything(),
		);
		// The poll token was shown as the code to enter.
		expect(JSON.stringify(events)).not.toContain(POLL_TOKEN);
		return events.filter(({ type }) => type !== "progress");
	};
	const deviceCode = {
		type: "device_code",
		userCode: "BJE7-RZ8C",
		verificationUri: WITH_CODE,
	};

	it("shows the URL's code, never the poll token", async () => {
		stubFetch([{ status: "approved", token: "kilo-token" }]);
		expect(await shown(loginKilo)).toEqual([
			{
				type: "auth_url",
				url: WITH_CODE,
				instructions: "Enter code: BJE7-RZ8C",
			},
			deviceCode,
		]);
	});

	// Pi Roam draws a step for each event, so its page offered the link twice.
	it("shows the link once to a host that opens no browser itself", async () => {
		stubFetch([{ status: "approved", token: "kilo-token" }]);
		expect(await shown(kiloDefinition.oauth!.login)).toEqual([deviceCode]);
	});

	it.each([VERIFY, `${VERIFY}?code=`])(
		"shows only the link when it has no code: %s",
		async (url) => {
			for (const login of [loginKilo, kiloDefinition.oauth!.login]) {
				stubFetch([{ status: "approved", token: "kilo-token" }], url);
				expect(await shown(login)).toEqual([{ type: "auth_url", url }]);
			}
		},
	);

	it("rejects when the user denies authorization", async () => {
		stubFetch([{ status: "denied" }]);
		const interaction: AuthInteraction = { prompt: vi.fn(), notify: vi.fn() };
		await expect(loginKilo(interaction)).rejects.toThrow(/denied/i);
	});
});

describe("balance helper", () => {
	it("returns null on failure", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => ({ ok: false, status: 500 })),
		);
		expect(await fetchKiloBalance("t")).toBeNull();
	});
});
