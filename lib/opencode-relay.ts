/**
 * Bun TLS relay for the opencode-free anonymous lane.
 *
 * Upstream regressed enforcement on the anonymous free lane: the lane now
 * discriminates on the TLS/transport fingerprint of the caller (issue bisect:
 * a byte-identical replay of the real CLI request 429s from node and curl,
 * while the same request over bun succeeds). Node's undici cannot change
 * that, so the only path that keeps the anonymous lane usable is making the
 * TLS hop itself with bun.
 *
 * Design: a loopback-only relay child (pattern from pi-claude-code's
 * turn-relay) owns the hop. pi still owns history, tools, SSE parsing; the
 * relay is a byte pipe. Missing bun is a bounded, once-per-process fallback —
 * never a silent auth change (the lane stays anonymous; the Go lane keeps its
 * own credential and never touches this relay).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import type { Socket } from "node:net";
import { posix, win32 } from "node:path";
import { BASE_URL_OPENCODE_FREE } from "../constants.ts";
import { createLogger } from "./logger.ts";

const _logger = createLogger("opencode-relay");

/** Only these path roots may be relayed. Gates fail closed (PRINCIPLES #8). */
export const OPENCODE_RELAY_PATH_RE = /^\/(zen|inference)\/v1(\/|$)/u;

interface BunLookup {
	env?: NodeJS.ProcessEnv;
	platform?: NodeJS.Platform;
	exists?: (path: string) => boolean;
	/** A Bun host's own executable; set only when Pi itself runs on Bun. */
	hostBun?: string | undefined;
}

/**
 * Find the Bun executable: explicit override, PATH, installer defaults, then a
 * Bun-hosted Pi's own binary. Only a real executable counts: Node cannot spawn
 * npm's bun.cmd shim without a shell (#654). Relative PATH entries are skipped
 * so a ./bun in the project directory cannot outrank a real install.
 */
export function resolveBunCommand({
	env = process.env,
	platform = process.platform,
	exists = existsSync,
	hostBun = process.versions.bun ? process.execPath : undefined,
}: BunLookup = {}): string {
	if (env.PI_FREE_OPENCODE_BUN) return env.PI_FREE_OPENCODE_BUN;
	const isWindows = platform === "win32";
	const path = isWindows ? win32 : posix;
	const home = isWindows ? env.USERPROFILE : env.HOME;
	const dirs = [
		...(env.PATH ?? "").split(path.delimiter),
		env.BUN_INSTALL && path.join(env.BUN_INSTALL, "bin"),
		home && path.join(home, ".bun", "bin"),
		isWindows &&
			env.APPDATA &&
			path.join(env.APPDATA, "npm", "node_modules", "bun", "bin"),
	];
	for (const dir of dirs) {
		if (!dir || !path.isAbsolute(dir)) continue;
		const candidate = path.join(dir, isWindows ? "bun.exe" : "bun");
		if (exists(candidate)) return candidate;
	}
	return hostBun ?? "bun";
}

let _lastFailure: string | undefined;

/** Why the relay last failed to serve, or undefined. Never starts the relay. */
export function getOpenCodeRelayFailure(): string | undefined {
	return _lastFailure;
}

/** Failure prefix recorded when a model URL is outside the relay allowlist. */
export const OPENCODE_RELAY_UNSERVED_PREFIX = "opencode-relay does not serve ";

/**
 * The remedy that matches a recorded relay failure.
 *
 * Only a missing executable means Bun is absent. An executable that cannot be
 * launched (EACCES/EPERM), a child that exits, and a readiness timeout all
 * happen with Bun installed, so telling those users to install it sends them
 * the wrong way (PR #656 review).
 */
export function relayRemedy(failure: string | undefined, host = "Pi"): string {
	if (!failure) return "";
	if (failure.startsWith(OPENCODE_RELAY_UNSERVED_PREFIX)) {
		return "Use an opencode.ai /inference/v1 base URL, or set PI_FREE_OPENCODE_RELAY=0 to skip the relay.";
	}
	return failure.includes("ENOENT")
		? `Install Bun from https://bun.sh or set PI_FREE_OPENCODE_BUN to its full path, then restart ${host}.`
		: `Check that the Bun executable named in the failure can run, then restart ${host}.`;
}

function parseOpenCodeRelayUrl(url: string): URL | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url, "https://opencode.ai");
	} catch {
		return undefined;
	}
	if (parsed.protocol !== "https:" || parsed.hostname !== "opencode.ai") {
		return undefined;
	}
	if (!OPENCODE_RELAY_PATH_RE.test(parsed.pathname)) {
		return undefined;
	}
	return parsed;
}

/** Whether the relay allowlist accepts this upstream baseUrl. */
export function isOpenCodeRelayUrl(url: string): boolean {
	return parseOpenCodeRelayUrl(url) !== undefined;
}

/**
 * Map an upstream model baseUrl to the relay's loopback form. Returns
 * undefined when the URL is not an opencode.ai https URL under an allowlisted
 * path (other hosts or paths pass through untouched by callers).
 */
export function getOpenCodeRelayBaseUrl(
	url: string,
	port: number,
): string | undefined {
	const parsed = parseOpenCodeRelayUrl(url);
	if (!parsed) {
		return undefined;
	}
	let loopback: URL;
	try {
		loopback = new URL(parsed.toString());
	} catch {
		return undefined; // never rethrows on a caller URL
	}
	loopback.protocol = "http:";
	loopback.hostname = "127.0.0.1";
	loopback.port = String(port);
	return loopback.toString().replace(/\/$/u, "");
}

export interface OpenCodeRelay {
	/** The child's ephemeral loopback port, once it has reported one. */
	port(): number | undefined;
	/** Resolves with the port, or rejects on spawn failure/child exit. */
	ready(timeoutMs: number): Promise<number>;
	/** Stop the child (idle TTL or process shutdown). Idempotent. */
	stop(): void;
	/** Notify activity, resetting the idle TTL when no stream is active. */
	touch(): void;
	/** Hold the child through a stream; call the returned release exactly once. */
	acquire(): () => void;
}

interface RelayStartOptions {
	/** Bun executable override (tests set this; default: `resolveBunCommand`). */
	bunCommand?: string;
	/** Child args override: tests substitute a stub script for the real relay. */
	childArgs?: string[];
	/** Idle TTL before the child is stopped. Default 5 minutes. */
	idleTtlMs?: number;
	/**
	 * Other processes send the requests (Pi Roam's session workers), so nothing
	 * here holds the child through one: the child then says how many it has
	 * open, and that holds it. A failed start is also tried again at the next
	 * call, as such a host runs for weeks and Pi does not.
	 */
	remoteRequests?: boolean;
}

type Waiter = { resolve: (port: number) => void; reject: (e: Error) => void };

const relayUpstream = (): string => {
	const raw = process.env.PI_FREE_OPENCODE_RELAY_UPSTREAM;
	return (raw ? raw : "https://opencode.ai").replace(/\/+$/u, "");
};

let _singleton: Relay | undefined;

export function getOpenCodeRelay(options?: RelayStartOptions): OpenCodeRelay {
	if (!_singleton || _singleton.startsAgain()) {
		_singleton = new Relay(options ?? {});
	}
	_singleton.touch();
	return _singleton;
}

/**
 * Hand the current generation off at session shutdown: later callers get a new
 * child, and this one stops as soon as its last in-flight stream releases.
 * Pi re-imports extensions on every /reload (jiti moduleCache:false), so an
 * instance that does not retire its child leaves it to the idle timeout.
 */
export function retireOpenCodeRelay(): void {
	const relay = _singleton;
	_singleton = undefined;
	relay?.retire();
}

/** Test hook: drop the singleton so a test gets a fresh constructor. */
export function resetOpenCodeRelayForTest(): void {
	_singleton?.stop();
	_singleton = undefined;
	_lastFailure = undefined;
}

/**
 * PI_FREE_OPENCODE_RELAY="0" turns the bun TLS relay off (anonymous direct
 * lane only). Default on: the anonymous free lane rejects non-bun TLS
 * fingerprints upstream (~2 req/day), and bun restores full service.
 */
const relaysAnonymousLane = (): boolean =>
	process.env.PI_FREE_OPENCODE_RELAY !== "0";

/**
 * The relay cannot start synchronously (the child reports its port from
 * stdout), but the stream plumbing already runs inside an async body — so
 * awaiting the bind here keeps the streaming contract intact. When the relay
 * is unavailable (missing bun, bind failure) the request falls through to the
 * direct anonymous lane untouched: the failure is the upstream's own
 * fingerprint gate, never a new error class we invent. A missing executable
 * rejects at once, so this window only bounds a slow or hung start, where
 * waiting beats the direct lane's 429. A start that misses it is retired, so
 * later turns do not wait again.
 */
const relayWindowMs = 10_000;

/** Where a request goes, and why not through the relay if it should. */
export interface RelayRoute {
	baseUrl: string;
	release?: () => void;
	relayFailure?: string;
}

export async function openCodeRelayRoute(
	original: string,
	options?: RelayStartOptions,
): Promise<RelayRoute> {
	if (!relaysAnonymousLane()) {
		return { baseUrl: original };
	}
	// Do not start a child for a URL its allowlist rejects. Surface the skip so
	// an upstream 429 is not mistaken for an exhausted free quota (#819).
	if (!isOpenCodeRelayUrl(original)) {
		return {
			baseUrl: original,
			relayFailure: `${OPENCODE_RELAY_UNSERVED_PREFIX}${original}`,
		};
	}
	const relay = getOpenCodeRelay(options);
	const release = relay.acquire();
	try {
		const port = await relay.ready(relayWindowMs);
		return {
			baseUrl: getOpenCodeRelayBaseUrl(original, port) ?? original,
			release,
		};
	} catch (error) {
		release();
		// Direct lane. A repeat caller's rejection only says "not running".
		return {
			baseUrl: original,
			relayFailure: getOpenCodeRelayFailure() ?? String(error),
		};
	}
}

/**
 * Start the relay ahead of the first turn, so a cold start does not delay that
 * turn and a missing Bun is known before its 429. Resolves with why the relay
 * cannot serve, if anything. The idle TTL bounds a child no turn ever uses.
 */
export async function prewarmOpenCodeRelay(): Promise<string | undefined> {
	const { release, relayFailure } = await openCodeRelayRoute(
		BASE_URL_OPENCODE_FREE,
	);
	release?.();
	return relayFailure;
}

class Relay implements OpenCodeRelay {
	private child: ChildProcess | undefined;
	private boundPort: number | undefined;
	private idleTimer: ReturnType<typeof setTimeout> | undefined;
	private readonly idleTtlMs: number;
	private readonly bunCommand: string;
	private readonly childArgs: string[];
	private readonly waiters = new Set<Waiter>();
	private stopped = false;
	private retiring = false;
	private activeRequests = 0;
	private readonly remoteRequests: boolean;
	/** The requests the child has open, as it last said (`remoteRequests`). */
	private openInChild = 0;

	constructor(options: RelayStartOptions) {
		this.remoteRequests = options.remoteRequests ?? false;
		this.idleTtlMs = options.idleTtlMs ?? 5 * 60_000;
		this.bunCommand = options.bunCommand ?? resolveBunCommand();
		this.childArgs = options.childArgs ?? ["-e", OPENCODE_RELAY_SCRIPT];
		this.spawnChild();
	}

	private settleWaiter(port: number | undefined, error?: Error): void {
		for (const waiter of this.waiters) {
			if (error !== undefined) {
				waiter.reject(error);
			} else if (port !== undefined) {
				waiter.resolve(port);
			}
		}
		this.waiters.clear();
	}

	private spawnChild(): void {
		if (this.stopped) return;
		let child: ChildProcess;
		try {
			child = spawn(this.bunCommand, this.childArgs, {
				env: {
					...process.env,
					// Read the upstream override live: tests (and a user pointing
					// the relay elsewhere) must not be pinned to import-time.
					PI_FREE_OPENCODE_RELAY_UPSTREAM: relayUpstream(),
					// A Bun-compiled host runs as plain Bun instead of its own entry.
					BUN_BE_BUN: "1",
					...(this.remoteRequests && { PI_FREE_OPENCODE_RELAY_REPORT: "1" }),
				},
				// The child's stdin is a lifetime fence: parent death closes the
				// pipe even when an exit hook cannot run (e.g. SIGKILL).
				stdio: ["pipe", "pipe", "pipe"],
			});
		} catch (error) {
			this.fail(error instanceof Error ? error : new Error(String(error)));
			return;
		}
		this.child = child;

		let stdoutBuf = "";
		child.stdout?.on("data", (chunk: Buffer) => {
			stdoutBuf += chunk.toString();
			if (this.remoteRequests && this.boundPort !== undefined) {
				const lines = stdoutBuf.split("\n");
				stdoutBuf = lines.pop() ?? "";
				const open = lines.filter((line) => line.startsWith("OPEN=")).at(-1);
				if (open === undefined) return;
				this.openInChild = Number(open.slice("OPEN=".length));
				this.armIdleTimer();
				return;
			}
			const match = /PORT=(\d+)/u.exec(stdoutBuf);
			if (match && this.boundPort === undefined) {
				this.boundPort = Number(match[1]);
				_lastFailure = undefined;
				this.armIdleTimer();
				this.settleWaiter(this.boundPort);
			}
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			_logger.debug("opencode-relay child stderr", {
				text: chunk.toString().slice(0, 500),
			});
		});
		child.on("error", (error) => this.fail(error));
		child.on("exit", (code, signal) => {
			this.boundPort = undefined;
			const exit = `opencode-relay child exited (code ${code ?? "?"}, signal ${signal ?? "?"})`;
			this.settleWaiter(undefined, new Error(exit));
			if (!this.stopped) {
				_lastFailure = exit;
				this.stop();
				// A retired generation's late exit must not drop its replacement.
				if (_singleton === this) _singleton = undefined;
				// One record per session: the next getOpenCodeRelay() call starts
				// a fresh child; repeated exits in a loop stay one line.
				_logger.warn(
					"[opencode-relay] relay child exited unexpectedly; opencode-free falls back to the direct anonymous lane until the next turn restarts it",
				);
			}
		});
		// Pipes/child must not keep an otherwise idle parent alive. The child
		// watches stdin EOF, so normal drain and abrupt parent death stop it.
		child.unref();
		(child.stdout as Socket | null)?.unref();
		(child.stderr as Socket | null)?.unref();
	}

	private fail(error: Error): void {
		_lastFailure = error.message;
		_logger.warn(
			"[opencode-relay] cannot start bun relay; opencode-free uses the direct anonymous lane, which upstream answers with 429. Install Bun or set PI_FREE_OPENCODE_BUN to its full path.",
			{ command: this.bunCommand, error: error.message },
		);
		this.settleWaiter(undefined, error);
		// Cache the unavailable generation: later turns fall back immediately,
		// rather than retrying a missing executable and logging on every turn.
		this.stop();
	}

	private armIdleTimer(): void {
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		if (this.stopped || this.activeRequests + this.openInChild > 0) return;
		if (this.retiring) {
			this.stop();
			return;
		}
		this.idleTimer = setTimeout(() => {
			this.stop();
			if (_singleton === this) _singleton = undefined;
		}, this.idleTtlMs);
		// Unref: a TTL'd relay must never hold pi's process open.
		this.idleTimer.unref?.();
	}

	port(): number | undefined {
		return this.boundPort;
	}

	/** Whether the next caller gets a new child instead of this failed one. */
	startsAgain(): boolean {
		return this.remoteRequests && this.stopped;
	}

	ready(timeoutMs: number): Promise<number> {
		if (this.stopped || !this.child) {
			return Promise.reject(new Error("opencode-relay is not running"));
		}
		if (this.boundPort !== undefined) return Promise.resolve(this.boundPort);
		return new Promise<number>((resolve, reject) => {
			const timer = setTimeout(() => {
				// Retire it like a missing executable: only one turn pays this wait.
				this.fail(
					new Error(
						`opencode-relay did not become ready within ${timeoutMs}ms`,
					),
				);
			}, timeoutMs);
			// A readiness caller is active work: keep this bounded deadline
			// referenced until the child reports a port or failure.
			const waiter: Waiter = {
				resolve: (port) => {
					clearTimeout(timer);
					resolve(port);
				},
				reject: (error) => {
					clearTimeout(timer);
					reject(error);
				},
			};
			this.waiters.add(waiter);
		});
	}

	retire(): void {
		this.retiring = true;
		this.armIdleTimer();
	}

	touch(): void {
		if (this.boundPort !== undefined) this.armIdleTimer();
	}

	acquire(): () => void {
		this.activeRequests += 1;
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		return () => {
			this.activeRequests -= 1;
			this.armIdleTimer();
		};
	}

	stop(): void {
		this.stopped = true;
		this.boundPort = undefined;
		if (this.idleTimer) clearTimeout(this.idleTimer);
		this.idleTimer = undefined;
		this.settleWaiter(undefined, new Error("opencode-relay stopped"));
		const child = this.child;
		this.child = undefined;
		// One that could not start has no pid, and on Windows its kill() throws.
		if (child?.pid !== undefined && child.exitCode === null) {
			child.kill();
		}
	}
}

/**
 * The relay child script, run as `bun -e <script>`. Prints `PORT=<n>` on
 * stdout so the parent knows the ephemeral loopback port. Only paths matching
 * ALLOW are forwarded (fail-closed gate); the response body is streamed
 * verbatim so SSE chunks pass through without buffering. With
 * PI_FREE_OPENCODE_RELAY_REPORT it also prints `OPEN=<n>`, the requests it has
 * open, when one arrives and, looked at each second, when that changes: Bun
 * counts one until its answer or its client's connection ended.
 */
export const OPENCODE_RELAY_SCRIPT = `
const UP = (process.env.PI_FREE_OPENCODE_RELAY_UPSTREAM || "https://opencode.ai").replace(/\\/+$/, "");
const ALLOW = /^\\/(zen|inference)\\/v1(\\/|$)/;
let told = 0;
let looking;
const report = () => {
  const open = server.pendingRequests;
  if (open !== told) console.log("OPEN=" + (told = open));
  if (open === 0) looking = clearInterval(looking);
  else looking ??= setInterval(report, 1000);
};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  // The default 10 s closes a slow model's silent response. pi owns deadlines.
  idleTimeout: 0,
  async fetch(req) {
    if (process.env.PI_FREE_OPENCODE_RELAY_REPORT) report();
    const u = new URL(req.url);
    if (!ALLOW.test(u.pathname)) {
      return new Response(undefined, { status: 404 });
    }
    const h = new Headers();
    req.headers.forEach((v, k) => {
      if (k !== "host" && k !== "connection") h.set(k, v);
    });
    return fetch(UP + u.pathname + u.search, {
      method: req.method,
      headers: h,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      redirect: "manual",
      // This is a byte pipe: retain encoded bytes and their encoding header.
      decompress: false,
    }).catch((e) =>
      new Response(JSON.stringify({ type: "error", error: { type: "relay", message: String(e && e.message || e) } }), { status: 502, headers: { "content-type": "application/json" } })
    );
  },
});
// The OS closes this parent-owned pipe on every kind of parent termination.
process.stdin.on("end", () => { server.stop(true); process.exit(0); });
process.stdin.resume();
console.log("PORT=" + server.port);
`;
