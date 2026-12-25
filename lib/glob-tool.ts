/**
 * `glob` tool — Pi's built-in file finder exposed under the name OpenCode Zen's
 * free tier requires.
 *
 * Zen's free-tier gate needs the request's `tools[]` to carry the lowercase
 * names `bash`, `edit`, `glob`, `grep`, `read` (issue #544). Pi's file finder
 * is named `find`, and its default roster is `read, write, edit, bash`, so a
 * request presents at most three of the five. Registering `glob` as a rename of
 * the built-in `find` definition satisfies the gate without a second search
 * implementation.
 *
 * Each call runs Pi's own `find` through `ctx.executeTool()`, so Pi owns the
 * search backend, its limits and its permission checks. Never import the host
 * package for this: in a real install it is not resolvable from here, and the
 * tool then silently went missing (#764).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PROVIDER_OPENCODE_FREE } from "../constants.ts";

export const GLOB_TOOL_NAME = "glob";

/**
 * Names missing from Pi's default active roster (`read`, `write`, `edit`,
 * `bash`): the gate wants `glob` and `grep`, and `glob` can only run `find`
 * while `find` is active.
 */
const OPENCODE_FREE_GATE_TOOLS = [GLOB_TOOL_NAME, "grep", "find"] as const;

/**
 * Every name the free-tier gate requires in `tools[]`. Requests built outside
 * an agent turn (compaction and branch summaries) carry no tools at all, so the
 * OpenCode stream declares these itself with tool choice "none".
 */
export const OPENCODE_FREE_REQUIRED_TOOLS = [
	"bash",
	"edit",
	"glob",
	"grep",
	"read",
] as const;

/** The arguments of Pi's `find`, which checks them again on each call. */
const GLOB_PARAMETERS = {
	type: "object",
	properties: {
		pattern: {
			type: "string",
			description:
				"Glob pattern relative to the search directory, e.g. 'src/**/*.ts'. Without '/', e.g. '*.ts', it matches file names at any depth",
		},
		path: {
			type: "string",
			description: "Directory to search in (default: current directory)",
		},
		limit: { type: "number", description: "Maximum number of results" },
	},
	required: ["pattern"],
};

function registerGlobTool(pi: ExtensionAPI): void {
	// Stripped test doubles may not implement tool registration.
	pi.registerTool?.({
		name: GLOB_TOOL_NAME,
		label: GLOB_TOOL_NAME,
		description:
			"Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore.",
		parameters: GLOB_PARAMETERS,
		defaultActive: false,
		execute: async (_id, args, _signal, onUpdate, ctx) => {
			// Pi before 0.99 cannot run a tool from a tool. The gate still needs
			// the name there, so say what to do instead.
			if (typeof ctx.executeTool !== "function")
				throw new Error("glob needs Pi 0.99 or newer. Use the find tool.");
			const { result, isError } = await ctx.executeTool("find", args, {
				...(onUpdate && { onUpdate }),
			});
			return { ...result, isError };
		},
	});
}

/**
 * Present the gate's tool names on opencode-free turns, and take back the ones
 * added here on the next turn with another provider: Pi keeps an edited
 * `selectedTools` as the session's active tools. `glob` is registered on the
 * first such turn, so nobody else is offered it, on any Pi version.
 */
export function setupOpenCodeFreeGateTools(pi: ExtensionAPI): void {
	let registered = false;
	const added = new Set<string>();
	pi.on("before_agent_start", (event, ctx) => {
		const options = event.systemPromptOptions;
		if (ctx.model?.provider !== PROVIDER_OPENCODE_FREE) {
			if (added.size === 0) return;
			// Not through `selectedTools`: Pi offers its base list there, which
			// already lacks these names, so filtering it changes nothing.
			pi.setActiveTools(pi.getActiveTools().filter((name) => !added.has(name)));
			added.clear();
			return;
		}
		if (!registered) registerGlobTool(pi);
		registered = true;
		for (const name of OPENCODE_FREE_GATE_TOOLS) {
			if (options.selectedTools.includes(name)) continue;
			options.selectedTools.push(name);
			added.add(name);
		}
	});
}
