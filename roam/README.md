# pi-free

Free AI model providers for Pi Roam. OpenCode Zen works without an account. The
others need an API key or, for Kilo and Cline, a sign-in; most give both for
free.

Each provider lists only its free models until you turn on **Show paid models**
in its settings. Keys and sign-ins are kept in Pi Roam's secrets.

OpenCode Zen's free models also need [Bun](https://bun.sh) on the machine Pi
Roam runs on. pi-free finds it on `PATH` or where its installer puts it; for
another place, set `PI_FREE_OPENCODE_BUN` to its full path and restart Pi Roam.

**OpenRouter (free models)** shows only the free models of an OpenRouter
provider you already have in Pi Roam, and uses its key. Add OpenRouter first.
Whoever uses the free models also needs access to that provider. It does not
work with an OpenRouter provider whose configuration you changed.

Install it with `pi-roam plugin install npm:pi-free`, then add a provider as
you add Pi Roam's own.

A provider's settings show the limits pi-free knows and, once the provider has
reported it with an answer, what is left. The chat shows the same under the chat
box for the provider in use. AMD Token Lab, SambaNova and Venice are known to
report it. A figure goes after an hour, or after a minute where the provider
names no longer window.

Where the provider reports nothing but publishes a daily limit of requests, both
places show pi-free's own count instead: "about 12 of 50 free requests used
today". It counts each answer to a free model, refusals and retries included,
and not a request that got no answer. It belongs to the key and starts over when
you sign in again, at 00:00 UTC, or, where the provider does not publish that
time, 24 hours after each request, to the full hour. Requests sent with the key
elsewhere are not in it. Requesty allows 200 or 1,000 a day; the count is set
against 200. FastRouter's limit is per model: the chat shows the model in use,
the settings the one used most.

Auto-fallback and the `/free-*` commands belong to pi-free's Pi extension and
are not part of this plugin. Keys and settings saved for Pi are
not read here. The two do share a log: catalog and Bun relay problems are
written to `~/.pi/free.log` on the machine Pi Roam runs on, unless
`PI_FREE_FILE_LOG=false` is set.
