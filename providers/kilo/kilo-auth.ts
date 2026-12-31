/**
 * Kilo device authorization flow and native provider auth.
 *
 * Exposes a pi-ai `ProviderAuth` (apiKey + oauth) for the createProvider object
 * form. Pi owns credential persistence (~/.pi/agent/auth.json) and token refresh:
 * `OAuthAuth.refresh` is called under the credential-store lock before any
 * network access, replacing the hand-rolled refresh the legacy `oauth:` config
 * required the extension to own.
 */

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
import { getKiloApiKey } from "../../config.ts";
import { DEFAULT_FETCH_TIMEOUT_MS } from "../../constants.ts";
import { fetchWithTimeout } from "../../lib/fetch.ts";
import { openBrowser } from "../../lib/open-browser.ts";
import { loginKilo as login, refreshKiloCredential } from "./kilo-login.ts";
import { KILO_API_BASE } from "./kilo-models.ts";

export { refreshKiloCredential };

/** Kilo's sign-in, opening the page in this machine's browser. */
export const loginKilo = (interaction: AuthInteraction) =>
	login(interaction, openBrowser);

const PROFILE_ENDPOINT = `${KILO_API_BASE}/api/profile`;

// =============================================================================
// Balance & Rate Limit
// =============================================================================

export async function fetchKiloBalance(token: string): Promise<number | null> {
	try {
		const response = await fetchWithTimeout(
			`${PROFILE_ENDPOINT}/balance`,
			{
				headers: {
					Authorization: `Bearer ${token}`,
					"Content-Type": "application/json",
				},
			},
			DEFAULT_FETCH_TIMEOUT_MS,
		);
		if (!response.ok) return null;
		const data = (await response.json()) as { balance?: number };
		return data.balance ?? null;
	} catch {
		return null;
	}
}

// =============================================================================
// Native ProviderAuth
// =============================================================================

/**
 * Resolve the effective Kilo API key: a natively-stored key (from
 * `interaction.prompt` login) wins, then the ambient `KILO_API_KEY` env var /
 * `~/.pi/free.json` value via the shared config getter. When neither exists,
 * resolve() returns undefined and Pi hides the provider from /model (#530):
 * chat requires a real key or OAuth login — the gateway rejects
 * unauthenticated completions — so a logged-out listing is clutter.
 */
async function resolveKiloApiKey(input: {
	ctx: AuthContext;
	credential?: ApiKeyCredential;
	signal?: AbortSignal;
}): Promise<AuthResult | undefined> {
	const key = input.credential?.key ?? getKiloApiKey();
	if (!key) {
		return undefined;
	}
	return {
		auth: { apiKey: key },
		source: input.credential?.key ? "stored API key" : "KILO_API_KEY",
	};
}

export const kiloApiKeyAuth: ApiKeyAuth = {
	name: "Kilo API key",
	async login(interaction: AuthInteraction): Promise<ApiKeyCredential> {
		const key = await interaction.prompt({
			type: "secret",
			message: "Kilo API key",
		});
		return { type: "api_key", key };
	},
	resolve: resolveKiloApiKey,
};

export const kiloOAuthAuth: OAuthAuth = {
	name: "Kilo",
	loginLabel: "Sign in with Kilo",
	login: loginKilo,
	refresh: refreshKiloCredential,
	async toAuth(credential: OAuthCredential): Promise<ModelAuth> {
		return { apiKey: credential.access };
	},
};

/** Native auth for the Kilo provider: API key and OAuth device flow. */
export const kiloAuth: ProviderAuth = {
	apiKey: kiloApiKeyAuth,
	oauth: kiloOAuthAuth,
};
