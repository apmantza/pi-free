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
 * while `find` is active. Added per turn to opencode-free requests only.
 */
export const OPENCODE_FREE_GATE_TOOLS = ["glob", "grep", "find"] as const;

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

/** Register `glob`, inactive until {@link addOpenCodeFreeGateTools} selects it. */
export function registerGlobTool(pi: ExtensionAPI): void {
	// Stripped test doubles may not implement tool registration.
	pi.registerTool?.({
		name: GLOB_TOOL_NAME,
		label: GLOB_TOOL_NAME,
		description:
			"Search for files by glob pattern. Returns matching file paths relative to the search directory. Respects .gitignore.",
		parameters: GLOB_PARAMETERS,
		defaultActive: false,
		execute: async (_id, args, signal, onUpdate, ctx) => {
			const { result, isError } = await ctx.executeTool("find", args, {
				...(signal && { signal }),
				...(onUpdate && { onUpdate }),
			});
			return { ...result, isError };
		},
	});
}

/**
 * On opencode-free turns, add the missing gate tool names to this run's
 * selected tools. This mutates `systemPromptOptions.selectedTools` for the run
 * only (Pi rebuilds it each turn), so no other provider's request changes.
 */
export function addOpenCodeFreeGateTools(
	event: { systemPromptOptions: { selectedTools: string[] } },
	providerId: string | undefined,
): void {
	if (providerId !== PROVIDER_OPENCODE_FREE) return;
	const selected = event.systemPromptOptions.selectedTools;
	for (const name of OPENCODE_FREE_GATE_TOOLS) {
		if (!selected.includes(name)) selected.push(name);
	}
}
