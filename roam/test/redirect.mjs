/**
 * Sends every request that leaves this machine to the test's stub instead,
 * which reads the original host from a header. Imported by the test and, over
 * `NODE_OPTIONS`, by the session workers, which are processes of their own.
 */

import process from "node:process";

const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
	const request = new Request(input, init);
	const url = new URL(request.url);
	if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
		return real(request);
	const sent = new Request(
		new URL(url.pathname + url.search, process.env.PI_FREE_TEST_STUB),
		request,
	);
	sent.headers.set("x-stub-host", url.host);
	return real(sent, { redirect: "manual" });
};
