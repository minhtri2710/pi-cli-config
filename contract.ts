// The plugin's things in Pi: which parts of the Pi CLI's config apply and what they are now, and a model provider per
// entry of its models.json, and which servers of its mcp.json a place uses. The values stay in the Pi CLI's files.
import {
	admin,
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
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

/**
 * What became of an entry of models.json: `used`; `kept` (now invalid, its last good form in use); `invalid`;
 * `noKey`; `oauth` (auth.json has only an OAuth login for it); `sameAddress` (a model provider in Pi has its address: that one stays, none is made); `unchecked` (a model
 * provider's address can't be read to compare); `notMade` (Pi refused it, such as by its policy). `detail`: what is wrong with it, or the other provider's name.
 */
export const EntryStatus = obj({
	name: str(),
	state: oneOf("used", "kept", "invalid", "noKey", "oauth", "sameAddress", "unchecked", "notMade"),
	detail: str(),
});
export type EntryStatus = Static<typeof EntryStatus>;

/**
 * The models of models.json: whether they are used, the file, whether it can't be read now, and its entries. The same of
 * auth.json, whose API keys serve entries without one, with the names of its OAuth logins, which are not used.
 */
export const Models = obj({
	on: bool(),
	file: str(),
	unread: bool(),
	entries: arr(EntryStatus),
	auth: bool(),
	authFile: str(),
	authUnread: bool(),
	oauth: arr(str()),
});
export type Models = Static<typeof Models>;

const CliConfigV1 = piCliConfigPlugin.thing("settings", {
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

/** Version 2: the models of models.json. */
export const CliConfig = CliConfigV1.evolve((e) =>
	e
		.addState("models", Models)
		// Whether the caller is an owner of this Pi: only they switch the models and keys.
		.addState("owner", bool())
		.addMethod("setModels", obj({ on: bool() }), nul())
		.addMethod("setAuth", obj({ on: bool() }), nul())
		.changeTick("read", { gives: ["switches", "found", "models", "owner"] })
		.changeTick("edit", { gives: ["read", "set", "setModels", "setAuth"] }),
);

/**
 * A server of mcp.json at a place: whether it is a program on this machine (else an address), whether it is switched on
 * there, and what became of it. `off`: it could be used; `used`; `kept`: its entry can't be used now, its last good
 * form is in use; `changed`: it became a program since it was switched on; `sameName`: another MCP server there has its
 * name (`detail`), which stays; `oldPlace`: still at the archived place the thing was moved from; `notMade`: Pi
 * refused it, such as by its policy. Not usable: `secret`, `detail` the field that holds or may hold a credential;
 * `env`; `disabled` in the file; `invalid`, `detail` what is wrong.
 */
export const McpServerRow = obj({
	name: str(),
	program: bool(),
	chosen: bool(),
	state: oneOf(
		"off",
		"used",
		"kept",
		"changed",
		"sameName",
		"oldPlace",
		"notMade",
		"secret",
		"env",
		"disabled",
		"invalid",
	),
	detail: str(),
});

/** The servers of mcp.json at a place: whether any are used, the file, whether it can't be read now, and each server. */
export const McpView = obj({ on: bool(), file: str(), unread: bool(), servers: arr(McpServerRow) });
export type McpView = Static<typeof McpView>;

/**
 * Which servers of mcp.json the agents at a place and below get: one at Global, more where people make one. People's
 * only: no agent sees or switches it, since a server may be a program on this machine.
 */
export const CliMcp = piCliConfigPlugin.thing("mcp", {
	version: 1,
	seed: { name: "Pi CLI MCP servers", input: {} },
	make: { atLeast: admin, for: "people" },
	placeAtLeast: admin,
	input: obj({}),
	state: { view: McpView },
	methods: {
		setOn: method(obj({ on: bool() })),
		/** `program`: what the caller was shown the server as. */
		choose: method(obj({ name: str({ max: 100 }), program: bool(), on: bool() })),
	},
	ticks: {
		read: { label: messages.message("tickRead"), for: "people", gives: ["view"], atLeast: viewer },
		// No rung: Admin's.
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "setOn", "choose"] },
	},
});

/** An entry of models.json as a model provider: made and removed by this plugin only. */
export const CliProvider = piCliConfigPlugin.thing("provider", {
	implements: ModelProvider,
	version: 2,
	ticks: {},
	input: obj({}),
});
