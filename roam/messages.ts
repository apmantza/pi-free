/** The plugin's own texts; the shared ones are Pi Roam's providers plugin's. */

import { piFreePlugin } from "./plugin.ts";

export const messages = piFreePlugin.messages({
	en: {
		tickLook: "See which models are shown",
		keyOptional: "Works without a key. A key of your own is optional.",
		keyFrom: (url: string) => `Get a key at ${url}`,
		useKey: "Use an API key",
		showPaid: "Show paid models",
		showPaidHint:
			"Off: only the models the provider gives free are listed and can be used.",
		keyMissing: (name: string) => `${name} needs an API key.`,
		listFailed: (name: string, reason: string) =>
			`${name} did not list its models: ${reason}`,
	},
	de: {
		tickLook: "Sehen, welche Modelle angezeigt werden",
		keyOptional:
			"Funktioniert ohne Schlüssel. Ein eigener Schlüssel ist optional.",
		keyFrom: (url: string) => `Schlüssel erhältlich unter ${url}`,
		useKey: "API-Schlüssel verwenden",
		showPaid: "Kostenpflichtige Modelle anzeigen",
		showPaidHint:
			"Aus: Nur die kostenlosen Modelle des Anbieters werden gelistet und sind nutzbar.",
		keyMissing: (name: string) => `${name} benötigt einen API-Schlüssel.`,
		listFailed: (name: string, reason: string) =>
			`${name} hat keine Modelle gelistet: ${reason}`,
	},
});
