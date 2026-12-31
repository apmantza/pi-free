/** The provider kinds' pages: the form that makes one, and its settings. */

import {
	defineFacet,
	type InputOf,
	Translations,
} from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import { messages as providersMessages } from "@earendil-works/pi-roam/v1/providers";
import {
	ErrorLine,
	type MakeProps,
	NeurologyIcon,
	RefreshIcon,
	RowList,
	RowNote,
	SwitchRow,
	thingPage,
	type ThingSettingsProps,
	useAction,
	useMakeState,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import {
	ModelsRefreshedRow,
	ModelsRow,
	PromptCacheSettings,
} from "@earendil-works/pi-roam/v1/web/providers";
import { useState } from "react";
import { PROVIDER_KINDS, type ProviderKind } from "./contract.ts";
import { messages } from "./messages.ts";
import type { RoamProvider } from "./providers.ts";

const SETTINGS_READ = [
	"view",
	"models",
	"modelsRefreshedAt",
	"promptCache",
] as const;

/** The built-in kinds' make step, which an optional key may leave empty. */
function makeForm({ name, signIn, keyUrl }: RoamProvider, Kind: ProviderKind) {
	if (signIn === "none") {
		return function Make({ onState }: MakeProps<InputOf<ProviderKind>>) {
			const { t } = useMessages(messages);
			useMakeState(onState, () => ({ kind: "ready", input: {} }), []);
			return <RowNote>{t("needsBun")}</RowNote>;
		};
	}
	const optional = signIn === "optional-key";
	return function Make({ onState, blocked }: MakeProps<InputOf<ProviderKind>>) {
		const { t } = useMessages(messages);
		const { t: shared } = useMessages(providersMessages);
		const [attempt, setAttempt] = useState<AttemptId>();
		useMakeState(
			onState,
			() =>
				attempt !== undefined
					? { kind: "ready", input: { attempt } }
					: optional
						? { kind: "ready", input: {} }
						: { kind: "missing", line: shared("finishSignIn") },
			[attempt, shared],
		);
		return (
			<div inert={blocked}>
				{optional ? <RowNote>{t("keyOptional")}</RowNote> : null}
				<SignInResume value="started-here">
					<SignInForm
						flow={flowOf(Kind)}
						name={name}
						onDone={setAttempt}
						onUndone={() => setAttempt(undefined)}
						press="choices"
					/>
				</SignInResume>
				{keyUrl === undefined ? null : (
					<RowNote>{t("keyFrom", keyUrl)}</RowNote>
				)}
			</div>
		);
	};
}

function settingsPart({ name, signIn }: RoamProvider, Kind: ProviderKind) {
	// Its paid models need a key it never takes.
	const keyless = signIn === "none";
	return function Settings({
		thing,
		held,
		readOnly,
	}: ThingSettingsProps<ProviderKind, typeof SETTINGS_READ>) {
		const { t } = useMessages(messages);
		const { t: shared } = useMessages(providersMessages);
		const configure = readOnly ? undefined : held.can.configure;
		const manage = readOnly ? undefined : held.can.manage;
		const configuring = useAction(held.can.configure);
		const managing = useAction(held.can.manage);
		const { view, models, modelsRefreshedAt, promptCache } = held.data;
		return (
			<>
				<RowList>
					<ModelsRow models={models.rows} providerName={name} />
					<ModelsRefreshedRow
						refreshedAt={modelsRefreshedAt}
						refresh={
							manage === undefined
								? undefined
								: {
										run: () =>
											void managing.run((ctx) => manage.refreshModels({}, ctx)),
										pending: managing.pending,
									}
						}
					/>
					{keyless ? null : (
						<SwitchRow
							checked={view === "all"}
							description={t("showPaidHint")}
							disabled={configure === undefined || configuring.pending}
							label={t("showPaid")}
							onChange={(paid) =>
								void configuring.run(async (ctx) =>
									configure?.setView({ view: paid ? "all" : "free" }, ctx),
								)
							}
						/>
					)}
					{keyless || manage === undefined ? null : (
						<SignInForm
							flow={flowOf(Kind)}
							Icon={RefreshIcon}
							label={
								signIn === "optional-key" ? t("useKey") : shared("signInAgain")
							}
							name={name}
							onDone={(attempt) =>
								void managing.run((ctx) => manage.signInAgain({ attempt }, ctx))
							}
							press="row"
						/>
					)}
				</RowList>
				<ErrorLine text={managing.error ?? configuring.error} />
				<PromptCacheSettings
					promptCache={promptCache}
					provider={thing}
					set={manage?.setPromptCache}
				/>
			</>
		);
	};
}

export default defineFacet((_host, self) => {
	for (const { provider, Kind } of PROVIDER_KINDS) {
		thingPage(self, Kind, {
			title: providersMessages.message("providerText", provider.name),
			icon: NeurologyIcon,
			configuration: true,
			views: [],
			make: { component: makeForm(provider, Kind) },
			settings: {
				component: settingsPart(provider, Kind),
				read: SETTINGS_READ,
			},
		});
	}
	self.contribute(Translations, messages.translations);
});
