// The settings page part: a switch per part of the Pi CLI's config, each with the values it applies.
import {
	ErrorLine,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	TextRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import type { CliConfig, EntryStatus, Found, Switches } from "../contract.ts";
import { messages } from "../messages.ts";

export const SETTINGS_READ = ["switches", "models", "owner"] as const;

const PARTS = ["agentsFile", "codeMode", "queueModes", "compaction"] as const;

export function Settings({ held, readOnly }: ThingSettingsProps<typeof CliConfig, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const { overlap, error } = useAction(held);
	const saving = useAction(held);
	const [found, setFound] = useState<Found>();
	const find = held.can.read?.found;
	const set = readOnly ? undefined : held.can.edit?.set;
	useEffect(() => {
		if (!find) return;
		let current = true;
		overlap((ctx) => find({}, ctx)).then((result) => {
			if (current && result.kind === "done") setFound(result.value);
		});
		return () => {
			current = false;
		};
	}, [find, overlap]);

	const describe = (part: keyof Switches): string => {
		if (found === undefined) return error === undefined ? t("reading") : "";
		if (part === "agentsFile" && found.unreadAgentsFile !== undefined) return t("unreadFile", found.unreadAgentsFile);
		if (part === "agentsFile") return found.agentsFile ?? t("noFile");
		if (found.settings === undefined) return t("unreadable");
		return valuesOf(part, found.settings) || t("unset");
	};
	const { models } = held.data;
	const { owner } = held.data;
	const setAuth = readOnly || !owner ? undefined : held.can.edit?.setAuth;
	const setModels = readOnly || !owner ? undefined : held.can.edit?.setModels;
	const became = ({ state, detail }: EntryStatus): string =>
		state === "used" || state === "noKey" || state === "oauth" || state === "notMade" ? t(state) : t(state, detail);
	const byModel = found?.settings?.byModel ?? [];
	return (
		<>
			<RowNote>{t("note")}</RowNote>
			<RowList>
				{PARTS.map((part) => (
					<SwitchRow
						checked={held.data.switches[part]}
						description={describe(part)}
						disabled={saving.pending}
						key={part}
						label={t(part)}
						onChange={set && ((on) => saving.run((ctx) => set({ [part]: on }, ctx)))}
					/>
				))}
			</RowList>
			<ErrorLine text={saving.error ?? error} />
			{byModel.length === 0 ? null : (
				<>
					<RowHeading>{t("byModel")}</RowHeading>
					<RowList>
						<TextRow
							empty=""
							text={byModel.map(({ model, ...tokens }) => `${model}: ${listed(tokens)}`).join("\n")}
							whole
						/>
					</RowList>
				</>
			)}
			<RowHeading>{t("models")}</RowHeading>
			<RowList>
				<SwitchRow
					checked={models.on}
					description={models.on && models.unread ? t("modelsUnread") : undefined}
					disabled={saving.pending}
					label={t("useModels")}
					onChange={setModels && ((on) => saving.run((ctx) => setModels({ on }, ctx)))}
				/>
				<TextRow empty="" text={models.file} whole />
				{models.entries.map((entry) => (
					<ValueRow description={became(entry)} key={entry.name} label={entry.name} />
				))}
			</RowList>
			<RowNote>{t("useModelsNote")}</RowNote>
			{owner ? null : <RowNote>{t("ownersOnly")}</RowNote>}
			{models.on ? (
				<>
					<RowList>
						<SwitchRow
							checked={models.auth}
							description={models.authUnread ? t("authUnread") : undefined}
							disabled={saving.pending}
							label={t("useAuth")}
							onChange={setAuth && ((on) => saving.run((ctx) => setAuth({ on }, ctx)))}
						/>
						<TextRow empty="" text={models.authFile} whole />
						{models.oauth.length === 0 ? null : (
							<ValueRow description={`${models.oauth.join(", ")}. ${t("oauthNote")}`} label={t("oauthLogins")} />
						)}
					</RowList>
					<RowNote>{t("useAuthNote")}</RowNote>
				</>
			) : null}
			{found === undefined ? null : (
				<>
					<RowHeading>{t("source")}</RowHeading>
					<RowList>
						<TextRow empty="" text={found.settingsFile} whole />
					</RowList>
					<RowNote>{t("sourceNote")}</RowNote>
				</>
			)}
		</>
	);
}

/** The values a switch applies, by their names in settings.json; `""` when none is set. */
function valuesOf(part: Exclude<keyof Switches, "agentsFile">, settings: NonNullable<Found["settings"]>): string {
	const { codemodeOnly, steeringMode, followUpMode, compaction } = settings;
	if (part === "codeMode") return codemodeOnly ? "codemode.mode: only" : "";
	return listed(part === "queueModes" ? { steeringMode, followUpMode } : { ...compaction });
}

function listed(values: Readonly<Record<string, string | number | boolean | undefined>>): string {
	return Object.entries(values)
		.flatMap(([name, value]) => (value === undefined ? [] : [`${name}: ${value}`]))
		.join(", ");
}
