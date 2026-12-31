/**
 * Keeps a credential out of error texts, which a conversation or a log keeps.
 * Pi Roam does this for its own providers and exports nothing a worker could
 * do it with (`withoutSecrets` of its `held-provider.ts`; `redactedAnswer` is
 * the server's), so this follows its rules.
 */

/** The shortest credential that can be cut out without cutting words. */
const SHORTEST = 4;

/** `text` without `key`, however a provider or `fetch` repeats it. */
export function withoutKey(text: string, key: string): string {
	const sent = key.trim();
	if (sent === "") return text;
	if (sent.length < SHORTEST)
		return "The provider refused the request. Its answer is not shown: it could repeat the key.";
	// Cline's token is sent as `workos:<token>`; an error may name either.
	const bare = sent.slice(sent.indexOf(":") + 1);
	let clean = text;
	for (const form of [key, sent, bare])
		if (form.length >= SHORTEST) clean = clean.replaceAll(form, "[redacted]");
	return clean;
}
