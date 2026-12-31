/**
 * What is left of a provider's free use (`usage.ts`), or pi-free's own count
 * of it (`count.ts`), in its settings and under the chat box of a conversation
 * that uses it, and the limits pi-free knows.
 */

import { Meter } from "@earendil-works/elanor-react";
import type { ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import {
	locatedThing,
	useHeld,
	useLocate,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { PROVIDER_KINDS, type ProviderKind } from "./contract.ts";
import styles from "./left.module.css";
import { messages } from "./messages.ts";
import { dailyLimit, type RoamProvider } from "./providers.ts";
import type { Left, Used } from "./usage.ts";

type Reported = NonNullable<Left>;

/** Pi's status bar warns at the same shares (`formatQuotaStatus`). */
const semanticOf = (share: number) =>
	share <= 0.1 ? "negative" : share <= 0.25 ? "warning" : "neutral";

/** Filled to `value`, coloured by the share that is `left`. */
function ShareMeter({ left, value }: { left: number; value: number }) {
	return (
		// Hidden from assistive technology: the words beside it say it.
		<Meter.Root
			aria-hidden
			className={styles.meter}
			render={<span />}
			semantic={semanticOf(left)}
			value={value * 100}
		>
			<Meter.Track className={styles.track} render={<span />}>
				<Meter.Indicator render={<span />} />
			</Meter.Track>
		</Meter.Root>
	);
}

/** The figure as a meter; nothing for a balance, which has no limit. */
function LeftMeter({ figures: [figure] }: Pick<Reported, "figures">) {
	if (figure === undefined || figure.limit === null) return null;
	const share = figure.remaining / figure.limit;
	return <ShareMeter left={share} value={share} />;
}

/** The count as a meter that fills up, as its words say what is used. */
function UsedMeter({ used, limit }: { used: number; limit: number }) {
	const share = Math.min(1, used / limit);
	return <ShareMeter left={1 - share} value={share} />;
}

/**
 * The settings' rows: the known limits, what is left once reported, and
 * the count; of limits per model, the model's that is used most.
 */
export function UsageRows({
	usage,
	left,
	used: [most],
}: {
	usage: RoamProvider["usage"];
	left: Left;
	used: Used;
}) {
	const { t } = useMessages(messages);
	const daily = dailyLimit(usage);
	return (
		<>
			{usage === undefined ? null : (
				<ValueRow
					data={{ "data-pi-free": "limits" }}
					description={t("limitsText", usage)}
					label={t("limits")}
				/>
			)}
			{left === null ? null : (
				<ValueRow
					control={<LeftMeter figures={left.figures} />}
					data={{ "data-pi-free": "left" }}
					description={`${t("left", left.figures)} · ${t("reportedAt", left.at)}`}
					label={t("leftLabel")}
				/>
			)}
			{daily === undefined || most === undefined ? null : (
				<ValueRow
					control={<UsedMeter limit={daily.limit} used={most.used} />}
					data={{ "data-pi-free": "used" }}
					description={`${t("used", daily, most)} · ${t("usedHint")}`}
					label={t("usedLabel")}
				/>
			)}
		</>
	);
}

/** Under the chat box: what is left at the provider the conversation uses. */
export function ComposerLeft({
	where: { workspace, session, conversation },
}: ComposerButtonProps) {
	const choice = useHeld(
		ConversationChoice,
		session === undefined || conversation === undefined
			? undefined
			: { session, conversation },
		["model"],
	);
	const model = choice.kind === "ready" ? choice.held.data.model : undefined;
	const thing = model?.provider;
	const row = locatedThing(
		useLocate(thing && { kind: "thing", workspace, thing }),
	);
	const made = PROVIDER_KINDS.find(({ Kind }) => Kind.name === row?.kind);
	return thing === undefined || made === undefined ? null : (
		<ProviderLeft
			key={thing}
			Kind={made.Kind}
			model={model!.model}
			name={row!.name}
			thing={thing}
			usage={made.provider.usage}
			workspace={workspace}
		/>
	);
}

function ProviderLeft({
	Kind,
	model,
	name,
	thing,
	usage,
	workspace,
}: {
	Kind: ProviderKind;
	model: string;
	name: string;
	thing: ThingId;
	usage: RoamProvider["usage"];
	workspace: WorkspaceId;
}) {
	const { t } = useMessages(messages);
	// Not ready for a person who may not see the provider: nothing is drawn.
	const held = useHeld(Kind.contract, { workspace, thing }, ["left", "used"]);
	if (held.kind !== "ready") return null;
	const { left, used } = held.held.data;
	const daily = dailyLimit(usage);
	const count = used.find((each) => each.model === "" || each.model === model);
	// First: a figure beside a count is only a minute's (`count.ts`).
	if (daily !== undefined && count !== undefined)
		return (
			<span
				className={styles.left}
				data-pi-free="composer-left"
				title={t("usedHint")}
			>
				{name}
				<UsedMeter limit={daily.limit} used={count.used} />
				{t("used", daily, count)}
			</span>
		);
	return left === null ? null : (
		<span
			className={styles.left}
			data-pi-free="composer-left"
			title={t("reportedAt", left.at)}
		>
			{name}
			<LeftMeter figures={left.figures} />
			{t("left", left.figures)}
		</span>
	);
}
