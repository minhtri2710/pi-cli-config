import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { SettingsIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { CliConfig } from "./contract.ts";
import { messages } from "./messages.ts";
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
});
