/** The plugin's own texts; the shared ones are Pi Roam's providers plugin's. */

import { formatNumber, formatTime } from "@earendil-works/pi-roam/v1";
import { piFreePlugin } from "./plugin.ts";
import type { DailyLimit, RoamProvider } from "./providers.ts";
import type { Figure, Used } from "./usage.ts";

type Usage = NonNullable<RoamProvider["usage"]>;

const USD = { style: "currency", currency: "USD" } as const;
const CENTS = { minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
const CLOCK = { hour: "numeric", minute: "2-digit" } as const;

const amount = (value: number, unit: Figure["unit"]): string =>
	unit === "usd"
		? formatNumber(value, USD)
		: unit === "diem"
			? `${formatNumber(value, CENTS)} DIEM`
			: formatNumber(value);
const amounts = (figures: readonly Figure[]) =>
	figures.map(({ remaining, unit }) => amount(remaining, unit)).join(" + ");
/** Known limits as one line; those a provider does not have are left out. */
const line = (...limits: (string | false | undefined)[]) =>
	limits.filter(Boolean).join(" · ");
const span = (limit: number | readonly [number, number], to: string) =>
	typeof limit === "number"
		? formatNumber(limit)
		: limit.map((end) => formatNumber(end)).join(to);

export const messages = piFreePlugin.messages({
	en: {
		tickLook: "See which models are shown and what is left",
		tickReport: "Report what is left",
		limits: "Known limits",
		limitsText: (usage: Usage) =>
			line(
				usage.needsBalance && "needs a balance",
				usage.requestsPerMinute !== undefined &&
					`${span(usage.requestsPerMinute, " to ")} requests a minute`,
				usage.requestsPerDay !== undefined &&
					`${span(usage.requestsPerDay, " to ")} requests a day`,
				usage.allowance,
				usage.resets &&
					`starts over ${usage.resets === "daily" ? "every day" : "every month"}`,
			),
		leftLabel: "Left",
		left: (figures: readonly Figure[]) => {
			const [first] = figures;
			if (first === undefined || first.limit === null)
				return `${amounts(figures)} balance`;
			const { remaining, limit, unit, window } = first;
			const of = `${amount(remaining, unit)} of ${amount(limit, unit)}`;
			return `${of}${unit === "requests" ? " requests" : ""} left${
				window === null ? "" : window === "day" ? " today" : " this month"
			}`;
		},
		usedLabel: "Used",
		used: ({ limit, atLeast, utcDay }: DailyLimit, { used, model }: Used[0]) =>
			`about ${formatNumber(used)} of ${atLeast ? "at least " : ""}${formatNumber(limit)} free requests used ${
				utcDay ? "today" : "in the last 24 hours"
			}${model === "" ? "" : ` (${model})`}`,
		usedHint: "counted by pi-free; use of the key elsewhere is not included",
		reportedAt: (at: number) => `reported at ${formatTime(at, CLOCK)}`,
		needsBun:
			"Needs no key. OpenCode answers only Bun: install it from https://bun.sh on the machine Pi Roam runs on.",
		keyFrom: (url: string) => `Get a key at ${url}`,
		showPaid: "Show paid models",
		showPaidHint:
			"Off: only the models the provider gives free are listed and can be used.",
		keyMissing: (name: string) => `${name} needs an API key.`,
		openRouterFree: "OpenRouter (free models)",
		openRouterFreeHint:
			"Shows only the free models of an OpenRouter provider you already have, with its key.",
		addOpenRouter: "Add OpenRouter first, then this one.",
		noOpenRouter:
			"You have no access to the OpenRouter provider these models come from.",
		listFailed: (name: string, reason: string) =>
			`${name} did not list its models: ${reason}`,
	},
	de: {
		tickLook: "Sehen, welche Modelle angezeigt werden und was übrig ist",
		tickReport: "Melden, was übrig ist",
		limits: "Bekannte Limits",
		limitsText: (usage: Usage) =>
			line(
				usage.needsBalance && "braucht Guthaben",
				usage.requestsPerMinute !== undefined &&
					`${span(usage.requestsPerMinute, " bis ")} Anfragen pro Minute`,
				usage.requestsPerDay !== undefined &&
					`${span(usage.requestsPerDay, " bis ")} Anfragen pro Tag`,
				usage.allowance,
				usage.resets &&
					`beginnt ${usage.resets === "daily" ? "jeden Tag" : "jeden Monat"} neu`,
			),
		leftLabel: "Übrig",
		left: (figures: readonly Figure[]) => {
			const [first] = figures;
			if (first === undefined || first.limit === null)
				return `${amounts(figures)} Guthaben`;
			const { remaining, limit, unit, window } = first;
			const of = `${amount(remaining, unit)} von ${amount(limit, unit)}`;
			return `${
				window === null ? "" : window === "day" ? "Heute " : "Diesen Monat "
			}${window === null ? "Noch" : "noch"} ${of}${
				unit === "requests" ? " Anfragen" : ""
			}`;
		},
		usedLabel: "Verbraucht",
		used: ({ limit, atLeast, utcDay }: DailyLimit, { used, model }: Used[0]) =>
			`${utcDay ? "heute" : "in den letzten 24 Stunden"} etwa ${formatNumber(used)} von ${
				atLeast ? "mindestens " : ""
			}${formatNumber(limit)} kostenlosen Anfragen verbraucht${
				model === "" ? "" : ` (${model})`
			}`,
		usedHint:
			"von pi-free gezählt; anderswo mit dem Schlüssel gesendete Anfragen fehlen",
		reportedAt: (at: number) => `gemeldet um ${formatTime(at, CLOCK)}`,
		needsBun:
			"Benötigt keinen Schlüssel. OpenCode antwortet nur Bun: Installiere es von https://bun.sh auf dem Rechner, auf dem Pi Roam läuft.",
		keyFrom: (url: string) => `Schlüssel erhältlich unter ${url}`,
		showPaid: "Kostenpflichtige Modelle anzeigen",
		showPaidHint:
			"Aus: Nur die kostenlosen Modelle des Anbieters werden gelistet und sind nutzbar.",
		keyMissing: (name: string) => `${name} benötigt einen API-Schlüssel.`,
		openRouterFree: "OpenRouter (kostenlose Modelle)",
		openRouterFreeHint:
			"Zeigt nur die kostenlosen Modelle eines vorhandenen OpenRouter-Anbieters und verwendet dessen Schlüssel.",
		addOpenRouter: "Füge zuerst OpenRouter hinzu, dann diesen Anbieter.",
		noOpenRouter:
			"Du hast keinen Zugriff auf den OpenRouter-Anbieter dieser Modelle.",
		listFailed: (name: string, reason: string) =>
			`${name} hat keine Modelle gelistet: ${reason}`,
	},
});
