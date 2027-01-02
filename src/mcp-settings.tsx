// The settings page part of a place's MCP servers: one switch for all, one per server of the Pi CLI's mcp.json.
import {
	ErrorLine,
	RowList,
	RowNote,
	SwitchRow,
	TextRow,
	type ThingSettingsProps,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import type { CliMcp, McpView } from "../contract.ts";
import { messages } from "../messages.ts";

export const MCP_READ = ["view"] as const;

export function McpSettings({ held, readOnly }: ThingSettingsProps<typeof CliMcp, typeof MCP_READ>) {
	const { t } = useMessages(messages);
	const { run, pending, error } = useAction(held);
	const { view } = held.data;
	const { setOn, choose } = (readOnly ? undefined : held.can.edit) ?? {};
	const became = ({ program, state, detail }: McpView["servers"][number]): string => {
		const what = t(program ? "program" : "address");
		switch (state) {
			case "off":
				return `${what} ${t("mcpOff")}`;
			case "used":
				return `${what} ${t("mcpUsed")}`;
			case "kept":
				return t("mcpKept");
			case "changed":
				return `${what} ${t("mcpChanged")}`;
			case "sameName":
				return t("mcpSameName", detail);
			case "oldPlace":
				return t("mcpOldPlace");
			case "notMade":
				return t("mcpNotMade");
			case "secret":
				return t("mcpSecret", detail);
			case "env":
				return t("mcpEnv");
			case "disabled":
				return t("mcpDisabled");
			case "invalid":
				return t("mcpInvalid", detail);
		}
	};
	return (
		<>
			<RowNote>{t("mcpNote")}</RowNote>
			<RowList>
				<SwitchRow
					checked={view.on}
					description={view.unread ? t("mcpUnread") : undefined}
					disabled={pending}
					label={t("useMcp")}
					onChange={setOn && ((on) => run((ctx) => setOn({ on }, ctx)))}
				/>
				<TextRow empty="" text={view.file} whole />
			</RowList>
			<ErrorLine text={error} />
			{view.servers.length === 0 ? (
				<RowNote>{view.unread ? "" : t("noServers")}</RowNote>
			) : (
				<RowList>
					{view.servers.map((server) => (
						<SwitchRow
							checked={server.chosen}
							description={became(server)}
							// One that can't be used can only be switched off.
							disabled={pending || !view.on || (!server.chosen && server.state !== "off")}
							key={server.name}
							label={server.name}
							onChange={
								choose &&
								((on) => run((ctx) => choose({ name: server.name, program: server.program, on }, ctx)))
							}
						/>
					))}
				</RowList>
			)}
			{setOn === undefined ? <RowNote>{t("mcpAdminsOnly")}</RowNote> : null}
		</>
	);
}
