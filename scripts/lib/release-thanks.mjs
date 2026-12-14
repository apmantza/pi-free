// Pure logic for the release "🙏 Thanks" block (scripts/backfill-release-thanks.mjs).
//
// A release's contributors are the merged-PR authors between the previous
// version tag and its own tag. The maintainer and bots are excluded, and each
// contributor is listed once with the PR numbers they shipped.
//
// Split out of the CLI script so tests/release-thanks.test.ts can pin the
// exclusions and the block shape without shelling out to gh (the same shape as
// tlc-coverage.mjs + tlc-coverage.d.mts).

export const isBot = (login, owner) =>
	!login ||
	login === owner ||
	/\[bot\]$/i.test(login) ||
	/^app\//i.test(login) ||
	/dependabot|github-actions|all-contributors|actions-user|renovate/i.test(
		login,
	);

export function thanksBlock(byAuthor) {
	const lines = [...byAuthor.entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(
			([login, nums]) =>
				`- @${login} — ${nums
					.sort((a, b) => a - b)
					.map((n) => `#${n}`)
					.join(", ")}`,
		);
	return `### 🙏 Thanks\n\nThanks to the external contributors in this release:\n\n${lines.join("\n")}`;
}
