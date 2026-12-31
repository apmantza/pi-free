# pi-free

Free AI model providers for Pi Roam. LLM7 and OpenCode Zen work without an
account. The others need an API key or, for Kilo and Cline, a sign-in; most
give both for free.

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

Auto-fallback, quota display and the `/free-*` commands belong to pi-free's Pi
extension and are not part of this plugin. Keys and settings saved for Pi are
not read here. The two do share a log: catalog and Bun relay problems are
written to `~/.pi/free.log` on the machine Pi Roam runs on, unless
`PI_FREE_FILE_LOG=false` is set.
