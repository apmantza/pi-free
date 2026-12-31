/** The provider kinds' pages: the form that makes one, and its settings. */

import {
	defineFacet,
	type InputOf,
	Translations,
} from "@earendil-works/pi-roam/v1";
import { type AttemptId, flowOf } from "@earendil-works/pi-roam/v1/auth";
import {
	messages as providersMessages,
	type ProviderId,
} from "@earendil-works/pi-roam/v1/providers";
import {
	ChoiceRow,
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
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm, SignInResume } from "@earendil-works/pi-roam/v1/web/auth";
import {
	ModelsRefreshedRow,
	ModelsRow,
	PromptCacheSettings,
} from "@earendil-works/pi-roam/v1/web/providers";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import {
	OpenRouter,
	OpenRouterFree,
	PROVIDER_KINDS,
	type ProviderKind,
} from "./contract.ts";
import { ComposerLeft, UsageRows } from "./left.tsx";
import { messages } from "./messages.ts";
import { piFreePlugin } from "./plugin.ts";
import type { RoamProvider } from "./providers.ts";

const SETTINGS_READ = [
	"view",
	"left",
	"models",
	"modelsRefreshedAt",
	"promptCache",
] as const;

const OPENROUTER_READ = ["models", "modelsRefreshedAt", "promptCache"] as const;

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

function settingsPart(
	{ name, signIn, usage }: RoamProvider,
	Kind: ProviderKind,
) {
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
		const { view, left, models, modelsRefreshedAt, promptCache } = held.data;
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
					<UsageRows left={left} usage={usage} />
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

/** Which OpenRouter provider to show the free models of; the nearest first. */
function OpenRouterFreeMake({
	workspace,
	onState,
	blocked,
}: MakeProps<InputOf<typeof OpenRouterFree>>) {
	const { t } = useMessages(messages);
	const listed = useThings(workspace, { kind: OpenRouter });
	const rows = listed.kind === "ready" ? listed.rows : [];
	const [chosen, setChosen] = useState<string>();
	const provider = (chosen ?? rows.at(-1)?.thing) as ProviderId | undefined;
	useMakeState(
		onState,
		() =>
			provider !== undefined
				? { kind: "ready", input: { provider } }
				: listed.kind === "loading"
					? { kind: "waiting" }
					: { kind: "missing", line: t("addOpenRouter") },
		[provider, listed.kind, t],
	);
	return (
		<div inert={blocked}>
			<RowNote>
				{t(rows.length > 0 ? "openRouterFreeHint" : "addOpenRouter")}
			</RowNote>
			{rows.length < 2 ? null : (
				<RowList>
					{rows.map(({ thing, name }) => (
						<ChoiceRow
							current={thing === provider}
							Icon={NeurologyIcon}
							key={thing}
							name={name}
							onChoose={() => setChosen(thing)}
						/>
					))}
				</RowList>
			)}
		</div>
	);
}

/** Its key, sign-in and refresh are the OpenRouter provider's own. */
function OpenRouterFreeSettings({
	thing,
	held,
	readOnly,
}: ThingSettingsProps<typeof OpenRouterFree, typeof OPENROUTER_READ>) {
	const { t } = useMessages(messages);
	const manage = readOnly ? undefined : held.can.manage;
	const { models, modelsRefreshedAt, promptCache } = held.data;
	return (
		<>
			<RowNote>{t("openRouterFreeHint")}</RowNote>
			<RowList>
				<ModelsRow models={models.rows} providerName="OpenRouter" />
				<ModelsRefreshedRow refreshedAt={modelsRefreshedAt} />
			</RowList>
			<PromptCacheSettings
				promptCache={promptCache}
				provider={thing}
				set={manage?.setPromptCache}
			/>
		</>
	);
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
	thingPage(self, OpenRouterFree, {
		title: messages.message("openRouterFree"),
		icon: NeurologyIcon,
		configuration: true,
		views: [],
		make: { component: OpenRouterFreeMake },
		settings: { component: OpenRouterFreeSettings, read: OPENROUTER_READ },
	});
	composerPart(self, {
		slot: "below",
		part: piFreePlugin.id("left"),
		component: ComposerLeft,
	});
	self.contribute(Translations, messages.translations);
});
