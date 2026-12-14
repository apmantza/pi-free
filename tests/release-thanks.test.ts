/**
 * Release thanks block tests (scripts/lib/release-thanks.mjs).
 *
 * Recurrence: release bodies came only from the curated CHANGELOG section, so
 * merged-PR authors were never credited — 11 released versions carried external
 * contributions and no thanks block. The first automated pass would have
 * credited dependabot seven times alongside the real contributors (@jperla,
 * @ilteoood), so these cases pin the exclusions and the block shape.
 */

import { describe, expect, it } from "vitest";

import { isBot, thanksBlock } from "../scripts/lib/release-thanks.mjs";

const OWNER = "apmantza";

describe("isBot", () => {
	const excluded: Array<[string | undefined, string]> = [
		["dependabot[bot]", "dependabot"],
		["github-actions[bot]", "github-actions"],
		["renovate[bot]", "renovate"],
		["all-contributors[bot]", "all-contributors"],
		["actions-user", "actions-user"],
		["app/dependabot", "app/ installation token"],
		[OWNER, "the maintainer"],
		["", "a PR with no author"],
		[undefined, "a PR with no author (deleted account)"],
	];

	it.each(excluded)("excludes %s (%s)", (login) => {
		expect(isBot(login, OWNER)).toBe(true);
	});

	it.each(["jperla", "ilteoood", "AngriestBird", "vskrch"])(
		"keeps real contributor %s",
		(login) => {
			expect(isBot(login, OWNER)).toBe(false);
		},
	);
});

describe("thanksBlock", () => {
	it("sorts logins alphabetically and PR numbers numerically", () => {
		const byAuthor = new Map([
			["jperla", [713, 700]],
			["ilteoood", [712]],
		]);

		expect(thanksBlock(byAuthor)).toBe(
			[
				"### 🙏 Thanks",
				"",
				"Thanks to the external contributors in this release:",
				"",
				"- @ilteoood — #712",
				"- @jperla — #700, #713",
			].join("\n"),
		);
	});

	it("renders a single contributor with their PR number", () => {
		expect(thanksBlock(new Map([["jperla", [713]]]))).toContain(
			"- @jperla — #713",
		);
	});
});
