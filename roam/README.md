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

Where the provider publishes a daily limit of requests and does not report how
much of it is left, both places show pi-free's own count: "about 12 of 50 free
requests used today". It counts each answer to a free model, refusals and
retries included, and not a request that got no answer. If the provider reports
a limit for less than a day, the settings show both and the chat shows the
count: a used-up day ends the work, a used-up minute passes.

The count starts over at 00:00 UTC. Where the provider does not publish that
time, a request counts for 24 hours, to the full hour. It belongs to the
sign-in, so it also starts over, too low, when you sign in again or remove the
provider and add it again, even with the same key. Requests sent with the key
elsewhere are not in it. Requesty allows 200 or 1,000 a day; the count is set
against 200. FastRouter's limit is per model: the chat shows the model in use,
the settings the one used most. Merge and SambaNova show no count: Merge's
catalog does not mark its Free plan's models, and SambaNova has no free ones.

Auto-fallback and the `/free-*` commands belong to pi-free's Pi extension and
are not part of this plugin. Keys and settings saved for Pi are
not read here. The two do share a log: catalog and Bun relay problems are
written to `~/.pi/free.log` on the machine Pi Roam runs on, unless
`PI_FREE_FILE_LOG=false` is set.
