import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SettingsIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CliConfig, CliMcp } from "./contract.ts";
import { messages } from "./messages.ts";
import { MCP_READ, McpSettings } from "./src/mcp-settings.tsx";
import { SETTINGS_READ, Settings } from "./src/settings.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	thingPage(self, CliConfig, {
		title: messages.message("kindTitle"),
		icon: SettingsIcon,
		views: [],
		configuration: true,
		settings: { component: Settings, read: SETTINGS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	thingPage(self, CliMcp, {
		title: messages.message("mcpTitle"),
		icon: SettingsIcon,
		views: [],
		configuration: true,
		settings: { component: McpSettings, read: MCP_READ },
		hiddenLine: messages.message("mcpHiddenLine"),
	});
});
