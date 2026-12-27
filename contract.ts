// The plugin's one thing in Pi: which parts of the Pi CLI's config apply, and what they are now. The values stay in the
// Pi CLI's files.
import { arr, bool, int, method, obj, oneOf, opt, type Static, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { piCliConfigPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const Switches = obj({ agentsFile: bool(), codeMode: bool(), queueModes: bool(), compaction: bool() });
export type Switches = Static<typeof Switches>;

export const ALL_ON: Switches = { agentsFile: true, codeMode: true, queueModes: true, compaction: true };

const QueueMode = oneOf("all", "one-at-a-time");
const Tokens = { reserveTokens: opt(int()), keepRecentTokens: opt(int()) };

/** What the Pi CLI's files say now; an absent field is not set there. */
export const Found = obj({
	/** The full path of the context file. */
	agentsFile: opt(str()),
	/** The full path of the context file that can't be read. */
	unreadAgentsFile: opt(str()),
	settingsFile: str(),
	/** Absent when settings.json can't be read. */
	settings: opt(
		obj({
			codemodeOnly: bool(),
			steeringMode: opt(QueueMode),
			followUpMode: opt(QueueMode),
			compaction: opt(obj({ enabled: opt(bool()), ...Tokens })),
			byModel: arr(obj({ model: str(), ...Tokens })),
		}),
	),
});
export type Found = Static<typeof Found>;

export const CliConfig = piCliConfigPlugin.thing("settings", {
	version: 1,
	seed: { name: "Pi CLI config", input: {} },
	input: obj({}),
	state: { switches: Switches },
	methods: {
		found: method(obj({}), Found),
		/** Sets the switches given; the others stay. */
		set: method(
			obj({ agentsFile: opt(bool()), codeMode: opt(bool()), queueModes: opt(bool()), compaction: opt(bool()) }),
		),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["switches", "found"], atLeast: viewer },
		// No rung: Admin's, since it changes every session's agents.
		edit: { label: messages.message("tickEdit"), gives: ["read", "set"] },
	},
});
