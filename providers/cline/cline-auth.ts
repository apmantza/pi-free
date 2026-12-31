/** Cline's native Pi auth: an API key, or the sign-in in cline-login.ts. */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
	ApiKeyAuth,
	ApiKeyCredential,
	AuthContext,
	AuthInteraction,
	AuthResult,
	ModelAuth,
	OAuthAuth,
	OAuthCredential,
	ProviderAuth,
} from "@earendil-works/pi-ai/compat";
import { getClineApiKey } from "../../config.ts";
import {
	loginClineNative,
	refreshClineCredential,
	toApiKey,
} from "./cline-login.ts";

export * from "./cline-login.ts";

// =============================================================================
// Cline CLI credential fallback
// =============================================================================

/** Cline CLI's provider settings store (auth.json on other platforms). */
const CLINE_CLI_PROVIDERS_PATH = join(
	homedir(),
	".cline",
	"data",
	"settings",
	"providers.json",
);

/**
 * Best-effort read of the durable Cline API key from the Cline CLI's
 * `providers.json` (structure: `providers["cline"]/["cline-pass"].settings.apiKey`).
 * Used only as a fallback so `cline auth` users get zero-config login in
 * pi-free without re-entering a key. Silently returns undefined on any error
 * (missing/malformed file) — credential failures must never break auth.
 *
 * NOTE: the CLI also stores short-lived WorkOS `settings.auth.accessToken`s;
 * those are deliberately NOT read here because refreshing them is owned by
 * Pi's native OAuth lifecycle, not the apiKey.resolve path.
 */
export function readClineCliApiKey(
	providersPath: string = CLINE_CLI_PROVIDERS_PATH,
): string | undefined {
	try {
		if (!providersPath || !existsSync(providersPath)) return undefined;
		const raw = JSON.parse(readFileSync(providersPath, "utf8")) as {
			providers?: Record<
				string,
				{ settings?: { apiKey?: unknown } } | undefined
			>;
		};
		for (const name of ["cline-pass", "cline"] as const) {
			const apiKey = raw.providers?.[name]?.settings?.apiKey;
			if (typeof apiKey === "string" && apiKey.length > 0) return apiKey;
		}
	} catch {
		// Best-effort: malformed or unreadable CLI config must not fail auth.
	}
	return undefined;
}

/**
 * Resolve the effective Cline API key: a natively-stored key wins, then the
 * ambient `CLINE_API_KEY` env var / `~/.pi/free.json` value, then the Cline
 * CLI's durable API key (`~/.cline/data/settings/providers.json`).
 *
 * Without any of them resolve() returns undefined, so Pi hides Cline until
 * `/login cline` or a key exists (#697). The catalog endpoint is public, but
 * chat needs a credential: a keyless resolve listed 18 models whose every
 * turn failed "No API key for provider: cline". An OAuth login reaches Pi
 * through `clineOAuthAuth`, not this resolver.
 */
async function resolveClineApiKey(input: {
	ctx: AuthContext;
	credential?: ApiKeyCredential;
	signal?: AbortSignal;
}): Promise<AuthResult | undefined> {
	const key = input.credential?.key ?? getClineApiKey() ?? readClineCliApiKey();
	if (!key) return undefined;
	return {
		auth: { apiKey: key },
		source: input.credential?.key
			? "stored API key"
			: getClineApiKey()
				? "CLINE_API_KEY"
				: "Cline CLI",
	};
}

export const clineApiKeyAuth: ApiKeyAuth = {
	name: "Cline API key",
	async login(interaction: AuthInteraction): Promise<ApiKeyCredential> {
		const key = await interaction.prompt({
			type: "secret",
			message: "Cline API key",
		});
		return { type: "api_key", key };
	},
	resolve: resolveClineApiKey,
};

export const clineOAuthAuth: OAuthAuth = {
	name: "Cline",
	loginLabel: "Sign in with Cline",
	login: loginClineNative,
	refresh: refreshClineCredential,
	async toAuth(credential: OAuthCredential): Promise<ModelAuth> {
		return { apiKey: toApiKey(credential) };
	},
};

/** Native auth for the Cline provider: API key and OAuth (callback-server flow). */
export const clineAuth: ProviderAuth = {
	apiKey: clineApiKeyAuth,
	oauth: clineOAuthAuth,
};
