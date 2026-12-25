/**
 * `glob` tool wiring (issue #544).
 *
 * Recurrence this prevents: OpenCode Zen's free-tier gate requires the request
 * `tools[]` to carry `bash, edit, glob, grep, read`; Pi's file finder is named
 * `find` and its defaults omit `grep`, so an opencode-free request presented
 * fewer than the five and was refused with 403 FreeTierError.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { addOpenCodeFreeGateTools } from "../lib/glob-tool.ts";
import { bootPiSession, disposePiSession } from "./helpers/pi-session.ts";

describe("glob in a session", () => {
	afterEach(disposePiSession);

	it("is inactive until an opencode-free turn, and then runs Pi's find", async () => {
		// Recurrence (#764): the tool was built from an import of the host that
		// fails in a real install, so it was missing there without a word.
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => new Response(null, { status: 503 })),
		);
		const { session, runtime } = await bootPiSession({
			config: { free_only: false },
			auth: { opencode: { type: "api_key", key: "k" } },
		});
		expect(session.getActiveToolNames()).not.toContain("glob");
		await session.setModel(runtime.getModel("opencode-free", "big-pickle")!);

		const {
			fauxAssistantMessage,
			fauxToolCall,
			createAssistantMessageEventStream,
		} = await import("@earendil-works/pi-ai/compat");
		const replies = [
			fauxAssistantMessage([fauxToolCall("glob", { pattern: "*.none" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage("done"),
		];
		session.agent.streamFunction = () => {
			const message = replies.shift()!;
			const stream = createAssistantMessageEventStream();
			stream.push({
				type: "done",
				reason: message.stopReason as "stop" | "toolUse",
				message,
			});
			return stream;
		};
		const calls: unknown[] = [];
		session.subscribe((event) => {
			if (event.type === "tool_execution_start") {
				calls.push([event.toolName, event.args]);
			}
		});
		await session.prompt("find files");
		expect(session.getActiveToolNames()).toEqual(
			expect.arrayContaining(["bash", "edit", "glob", "grep", "read"]),
		);
		expect(calls).toEqual([
			["glob", { pattern: "*.none" }],
			["find", { pattern: "*.none" }],
		]);
		const reply = session.messages.find((m) => m.role === "toolResult");
		// Whatever find answers here, it was reachable.
		expect(JSON.stringify(reply)).not.toMatch(/not found|not callable/u);
	});
});

describe("addOpenCodeFreeGateTools", () => {
	it("adds glob, grep and find for opencode-free, preserving the current selection", () => {
		const event = {
			systemPromptOptions: { selectedTools: ["read", "bash", "edit"] },
		};
		addOpenCodeFreeGateTools(event, "opencode-free");
		expect(event.systemPromptOptions.selectedTools).toEqual([
			"read",
			"bash",
			"edit",
			"glob",
			"grep",
			"find",
		]);
	});

	it("is idempotent across repeated turns", () => {
		const event = {
			systemPromptOptions: { selectedTools: ["read", "bash", "edit"] },
		};
		addOpenCodeFreeGateTools(event, "opencode-free");
		addOpenCodeFreeGateTools(event, "opencode-free");
		expect(event.systemPromptOptions.selectedTools).toEqual([
			"read",
			"bash",
			"edit",
			"glob",
			"grep",
			"find",
		]);
	});

	it("does not touch other providers", () => {
		const event = { systemPromptOptions: { selectedTools: ["read"] } };
		addOpenCodeFreeGateTools(event, "zenmux");
		addOpenCodeFreeGateTools(event, undefined);
		expect(event.systemPromptOptions.selectedTools).toEqual(["read"]);
	});
});
