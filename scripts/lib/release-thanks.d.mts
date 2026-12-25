// @ts-nocheck
// Type declarations for release-thanks.mjs (untyped .mjs imported from a .ts
// test file, the same shape as tlc-coverage.d.mts).
//
// Recurrence: release bodies came only from the curated CHANGELOG section, so
// merged-PR authors were never credited; the first automated pass would also
// have credited dependabot alongside the real contributors.

/** Excluded: no author, the maintainer, `*[bot]`, `app/*`, and known bot names. */
export function isBot(login: string | undefined, owner: string): boolean;

/**
 * True only when `gh release view` reported "release not found"; every other
 * failure is the caller's to rethrow, never a silent skip.
 */
export function isMissingReleaseError(stderr: string | undefined): boolean;

/** Map of contributor login → the PR numbers they shipped in this release. */
export type ThanksByAuthor = Map<string, number[]>;

/** Markdown `### 🙏 Thanks` block: logins sorted, PR numbers sorted. */
export function thanksBlock(byAuthor: ThanksByAuthor): string;
