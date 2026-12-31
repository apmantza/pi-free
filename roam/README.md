# pi-free

Free AI model providers for Pi Roam. LLM7 works without an account. The others
need an API key or, for Kilo and Cline, a sign-in; most give both for free.

Each provider lists only its free models until you turn on **Show paid models**
in its settings. Keys and sign-ins are kept in Pi Roam's secrets.

Install it with `pi-roam plugin install npm:pi-free`, then add a provider as
you add Pi Roam's own.

Auto-fallback, quota display and the `/free-*` commands belong to pi-free's Pi
extension and are not part of this plugin. Nothing is shared between the two:
keys saved for Pi are not read here.
