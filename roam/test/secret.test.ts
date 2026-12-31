import assert from "node:assert/strict";
import { it } from "node:test";
import { withoutKey } from "../secret.ts";

// A provider's 429 that repeated the key reached the conversation. The rest of
// that path is tested in providers.test.ts; these are the keys it cannot use.
for (const [name, text, key, expected] of [
	["every copy", "k-123456, k-123456", "k-123456", "[redacted], [redacted]"],
	[
		"a key saved with spaces",
		"Bearer k-123456.",
		" k-123456\n",
		"Bearer [redacted].",
	],
	[
		"a prefixed token",
		"workos:tok1 tok1",
		"workos:tok1",
		"[redacted] [redacted]",
	],
	["a colon at the end", "abcd: x", "abcd:", "[redacted] x"],
	["no key", "refused", "", "refused"],
] as const)
	it(`cuts out ${name}`, () => assert.equal(withoutKey(text, key), expected));

it("shows nothing when the key is too short to cut out", () => {
	assert.doesNotMatch(withoutKey("bad key qz!", "qz!"), /qz!|bad key/);
});
