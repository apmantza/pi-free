/** The plugin's own texts; the shared ones are Pi Roam's providers plugin's. */

import { piFreePlugin } from "./plugin.ts";

export const messages = piFreePlugin.messages({
	en: {
		tickLook: "See which models are shown and what is left",
		tickReport: "Report what is left",
		keyOptional: "Works without a key. A key of your own is optional.",
		needsBun:
			"Needs no key. OpenCode answers only Bun: install it from https://bun.sh on the machine Pi Roam runs on.",
		keyFrom: (url: string) => `Get a key at ${url}`,
		useKey: "Use an API key",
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
		keyOptional:
			"Funktioniert ohne Schlüssel. Ein eigener Schlüssel ist optional.",
		needsBun:
			"Benötigt keinen Schlüssel. OpenCode antwortet nur Bun: Installiere es von https://bun.sh auf dem Rechner, auf dem Pi Roam läuft.",
		keyFrom: (url: string) => `Schlüssel erhältlich unter ${url}`,
		useKey: "API-Schlüssel verwenden",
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
