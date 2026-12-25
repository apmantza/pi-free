#!/usr/bin/env node
// @ts-nocheck
// Retroactively set every GitHub release body to its curated CHANGELOG section.
//
// The release history may have been created with auto-generated notes, so each
// body is a thin PR-title list. The curated prose already lives in
// CHANGELOG.md; this pushes it into the release bodies so the whole history
// reads meaningfully.
//
//   node scripts/backfill-github-releases.mjs            # DRY RUN (default)
//   node scripts/backfill-github-releases.mjs --apply    # actually edit releases
//   node scripts/backfill-github-releases.mjs --apply --only v2.2.4,v2.1.1
//   node scripts/backfill-github-releases.mjs --apply --full   # full prose
//   node scripts/backfill-github-releases.mjs --repo owner/name --apply
//
// By default the release body is the scannable summary; `--full` writes the
// whole CHANGELOG section instead. Requires the `gh` CLI authenticated.
// Releases without a CHANGELOG section are skipped, never blanked.

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
	extractSection,
	summarizeSection,
	normalizeVersion,
} from "./lib/changelog.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CHANGELOG_PATH = join(__dirname, "..", "CHANGELOG.md");

function parseArgs(argv) {
	const args = { apply: false, full: false, repo: undefined, only: undefined };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--apply") args.apply = true;
		else if (a === "--full") args.full = true;
		else if (a === "--repo") args.repo = argv[++i];
		else if (a === "--only")
			args.only = new Set(
				argv[++i].split(",").map((s) => normalizeVersion(s.trim())),
			);
	}
	return args;
}

function gh(args) {
	return execFileSync("gh", args, { encoding: "utf8" });
}

// Harden PATH so writable directories can't shadow known tools.
// npx/execFileSync resolves binaries through PATH; CI runners and shared
// systems otherwise inherit a modifiable search path.
if (process.platform !== "win32") {
	process.env.PATH =
		"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";
}

function listReleases(repo) {
	const args = ["release", "list", "--limit", "200", "--json", "tagName"];
	if (repo) args.push("--repo", repo);
	const output = gh(args);
	let parsed;
	try {
		parsed = JSON.parse(output);
	} catch (err) {
		throw new Error(
			`Failed to parse 'gh release list' output: ${String(err)}`,
			{ cause: err },
		);
	}
	if (!Array.isArray(parsed)) {
		throw new Error("Unexpected 'gh release list' output: expected JSON array");
	}
	return parsed.map((r) => r.tagName);
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	const changelog = readFileSync(CHANGELOG_PATH, "utf8");

	let tags;
	try {
		tags = listReleases(args.repo);
	} catch (err) {
		console.error("Failed to list releases via `gh`. Is it installed/authed?");
		console.error(String(err.message || err));
		process.exit(1);
	}

	const tmp = mkdtempSync(join(tmpdir(), "pifree-relnotes-"));
	const plan = [];
	for (const tag of tags) {
		if (args.only && !args.only.has(normalizeVersion(tag))) continue;
		const full = extractSection(changelog, tag);
		if (full === null || full.trim().length === 0) {
			plan.push({ tag, action: "skip", reason: "no CHANGELOG section" });
			continue;
		}
		const body = args.full ? full : summarizeSection(full);
		plan.push({ tag, action: "update", body });
	}

	const updates = plan.filter((p) => p.action === "update");
	const skips = plan.filter((p) => p.action === "skip");

	console.log(
		`${args.apply ? "APPLYING" : "DRY RUN"} — ${updates.length} release(s) to update, ${skips.length} skipped.\n`,
	);
	for (const p of skips) console.log(`  skip   ${p.tag}  (${p.reason})`);
	for (const p of updates) {
		const firstLine = p.body.split("\n").find((l) => l.trim()) ?? "";
		console.log(`  update ${p.tag}  ${firstLine.slice(0, 70)}`);
	}

	if (!args.apply) {
		console.log("\nRe-run with --apply to write these release bodies.");
		return;
	}

	let ok = 0;
	for (const p of updates) {
		const notesFile = join(tmp, `${normalizeVersion(p.tag)}.md`);
		writeFileSync(notesFile, p.body + "\n", "utf8");
		const editArgs = ["release", "edit", p.tag, "--notes-file", notesFile];
		if (args.repo) editArgs.push("--repo", args.repo);
		try {
			gh(editArgs);
			ok++;
			console.log(`  ok     ${p.tag}`);
		} catch (err) {
			console.error(`  FAIL   ${p.tag}: ${String(err.message || err)}`);
		}
	}
	console.log(`\nUpdated ${ok}/${updates.length} release bodies.`);
}

main();
