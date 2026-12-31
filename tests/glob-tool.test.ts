/**
 * `glob` tool wiring (issue #544).
 *
 * Recurrence this prevents: OpenCode Zen's free-tier gate requires the request
 * `tools[]` to carry `bash, edit, glob, grep, read`; Pi's file finder is named
 * `find` and its defaults omit `grep`, so an opencode-free request presented
 * fewer than the five and was refused with 403 FreeTierError.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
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
			auth: {
				opencode: { type: "api_key", key: "k" },
				opengateway: { type: "api_key", key: "k" },
			},
		});
		// The user's own `grep` must outlive the opencode-free turn.
		session.setActiveToolsByName(["read", "bash", "edit", "grep"]);
		const before = session.getActiveToolNames();
		expect(session.getAllTools().map(({ name }) => name)).not.toContain("glob");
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

		// Pi before 0.99 passes no executeTool.
		const glob = session.getToolDefinition("glob")!;
		await expect(
			glob.execute("1", { pattern: "*" }, undefined, undefined, {} as never),
		).rejects.toThrow("glob needs Pi 0.99 or newer");
		for (const isError of [true, false]) {
			const ctx = { executeTool: async () => ({ result: {}, isError }) };
			expect(
				await glob.execute("1", {}, undefined, undefined, ctx as never),
			).toEqual({ isError });
		}

		// Recurrence: Pi keeps an edited selection, so the gate's tools stayed
		// active for every provider used afterwards.
		await session.setModel(runtime.getModel("opengateway", "z-ai/glm-5.2")!);
		await session.prompt("hello");
		expect(session.getActiveToolNames()).toEqual(before);
	});
});
