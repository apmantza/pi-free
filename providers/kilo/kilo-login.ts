/** Kilo's device sign-in, for any host's `AuthInteraction`. */

import type {
	AuthInteraction,
	OAuthCredential,
} from "@earendil-works/pi-ai/compat";
import {
	DEFAULT_FETCH_TIMEOUT_MS,
	KILO_POLL_INTERVAL_MS,
	KILO_TOKEN_EXPIRATION_MS,
} from "../../constants.ts";
import { fetchWithTimeout, withSignal } from "../../lib/fetch.ts";
import { KILO_API_BASE } from "./kilo-models.ts";

const DEVICE_AUTH_ENDPOINT = `${KILO_API_BASE}/api/device-auth/codes`;

// =============================================================================
// Device auth
// =============================================================================

interface DeviceAuthResponse {
	/** Fetches the account token once approved: a secret, never shown. */
	code: string;
	/** Its `code` parameter is the one the person sees. */
	verificationUrl: string;
	expiresIn: number;
}

interface DeviceAuthPollResponse {
	status: "pending" | "approved" | "denied" | "expired";
	token?: string;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("Login cancelled"));
			return;
		}
		const timeout = setTimeout(resolve, ms);
		signal?.addEventListener(
			"abort",
			() => {
				clearTimeout(timeout);
				reject(new Error("Login cancelled"));
			},
			{ once: true },
		);
	});
}

/** Pi shows any other message than this one as a failed login. */
function asCancellation(signal?: AbortSignal): (error: unknown) => never {
	return (error) => {
		throw signal?.aborted ? new Error("Login cancelled") : error;
	};
}

async function initiateDeviceAuth(
	signal?: AbortSignal,
): Promise<DeviceAuthResponse> {
	const response = await fetchWithTimeout(
		DEVICE_AUTH_ENDPOINT,
		withSignal(
			{ method: "POST", headers: { "Content-Type": "application/json" } },
			signal,
		),
		DEFAULT_FETCH_TIMEOUT_MS,
	);
	if (!response.ok) {
		throw new Error(
			response.status === 429
				? "Too many pending authorization requests. Please try again later."
				: `Failed to initiate device authorization: ${response.status}`,
		);
	}
	return (await response.json()) as DeviceAuthResponse;
}

async function pollDeviceAuth(
	code: string,
	signal?: AbortSignal,
): Promise<DeviceAuthPollResponse> {
	const response = await fetchWithTimeout(
		`${DEVICE_AUTH_ENDPOINT}/${code}`,
		withSignal({}, signal),
		DEFAULT_FETCH_TIMEOUT_MS,
	);
	if (response.status === 202) return { status: "pending" };
	if (response.status === 403) return { status: "denied" };
	if (response.status === 410) return { status: "expired" };
	if (!response.ok)
		throw new Error(`Failed to poll device authorization: ${response.status}`);
	return (await response.json()) as DeviceAuthPollResponse;
}

/**
 * Run the Kilo device-authorization flow against the native `AuthInteraction`
 * (Pi renders auth_url/device_code/progress events; `signal` cancels). Returns
 * a canonical OAuth credential for the host to store. `openBrowser` is for a
 * host that runs on the person's own machine.
 */
export async function loginKilo(
	interaction: AuthInteraction,
	openBrowser?: (url: string) => void,
): Promise<OAuthCredential> {
	interaction.notify({
		type: "progress",
		message: "Initiating device authorization...",
	});
	const { code, verificationUrl, expiresIn } = await initiateDeviceAuth(
		interaction.signal,
	).catch(asCancellation(interaction.signal));

	const userCode =
		URL.canParse(verificationUrl) &&
		new URL(verificationUrl).searchParams.get("code");
	// Pi opens the browser for `auth_url`, then draws `device_code` over it. A
	// host without `openBrowser` (Pi Roam) shows both, so it gets one.
	if (openBrowser || !userCode)
		interaction.notify({
			type: "auth_url",
			url: verificationUrl,
			...(userCode && { instructions: `Enter code: ${userCode}` }),
		});
	if (userCode)
		interaction.notify({
			type: "device_code",
			userCode,
			verificationUri: verificationUrl,
		});
	openBrowser?.(verificationUrl);
	interaction.notify({
		type: "progress",
		message: "Waiting for browser authorization...",
	});

	const deadline = Date.now() + expiresIn * 1000;
	while (Date.now() < deadline) {
		if (interaction.signal?.aborted) throw new Error("Login cancelled");
		// pi-lens-ignore: await-in-loop
		await abortableSleep(KILO_POLL_INTERVAL_MS, interaction.signal);

		const result = await pollDeviceAuth(code, interaction.signal).catch(
			asCancellation(interaction.signal),
		);
		if (result.status === "approved") {
			if (!result.token)
				throw new Error("Authorization approved but no token received");
			interaction.notify({ type: "progress", message: "Login successful!" });
			return {
				type: "oauth",
				refresh: result.token,
				access: result.token,
				expires: Date.now() + KILO_TOKEN_EXPIRATION_MS,
			};
		}
		if (result.status === "denied")
			throw new Error("Authorization denied by user.");
		if (result.status === "expired")
			throw new Error("Authorization code expired. Please try again.");

		const remaining = Math.ceil((deadline - Date.now()) / 1000);
		interaction.notify({
			type: "progress",
			message: `Waiting for browser authorization... (${remaining}s remaining)`,
		});
	}
	throw new Error("Authentication timed out. Please try again.");
}

/**
 * Native OAuth refresh. Kilo access tokens are long-lived (1 year) with no
 * refresh endpoint, so a still-valid credential is returned as-is and an expired
 * one throws — Pi preserves the stored credential for retry and `/login kilo`
 * re-authenticates. This replaces the legacy `refreshKiloToken` the extension
 * previously had to wire up itself.
 */
export async function refreshKiloCredential(
	credential: OAuthCredential,
	_signal?: AbortSignal,
): Promise<OAuthCredential> {
	if (credential.expires > Date.now()) return credential;
	throw new Error(
		"Kilo token expired. Please run /login kilo to re-authenticate.",
	);
}
