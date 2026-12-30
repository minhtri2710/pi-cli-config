import { piCliConfigPlugin } from "./plugin.ts";

export const messages = piCliConfigPlugin.messages({
	en: {
		kindTitle: "Pi CLI config",
		tickRead: "See what applies",
		tickEdit: "Switch parts on and off",
		note: "These parts of the Pi CLI's config apply to the agents here. Off: Pi Roam's own setting applies.",
		agentsFile: "Global AGENTS.md",
		codeMode: "Code mode only",
		queueModes: "Queue modes",
		compaction: "Compaction",
		byModel: "Compaction by model",
		source: "Settings file",
		sourceNote:
			"Change values in this file. Queue modes and compaction are read from it when a session's worker starts, the rest at each request.",
		reading: "Reading the Pi CLI's config…",
		noFile: "No AGENTS.md in the Pi CLI's config folder.",
		unreadFile: (file: string) => `${file} can't be read. A session keeps the text it last read, if any.`,
		unset: "Not set in the Pi CLI: Pi Roam's own applies.",
		unreadable: "The settings file can't be read. Agents keep the last values that could be.",
		providerTitle: "Pi CLI model provider",
		noEntry: "The Pi CLI's models.json has no usable entry for this model provider now.",
		ownersOnly:
			"Only an owner of this Pi can switch this: it lends out the keys of the Pi CLI, and runs its key commands.",
		notMade: "Not added: this Pi's policy doesn't allow it, or making it failed.",
		noSignIn: "Its key and models come from the Pi CLI's models.json: change them there.",
		models: "Model providers",
		useModels: "Use the models of models.json",
		useModelsNote: "Everyone whose agents get models from this Pi can use them, with the keys in that file.",
		modelsUnread: "models.json is missing or not whole. What was read last stays in use.",
		used: "In use.",
		kept: (why: string) => `Its last good form is in use. Now invalid: ${why}`,
		invalid: (why: string) => `Not used, invalid: ${why}`,
		noKey: "Not used: it has no key.",
		oauth: "Not used: the Pi CLI is signed in to it with OAuth. Sign in to it in Pi Roam.",
		useAuth: "Use the API keys of auth.json",
		useAuthNote:
			"For entries of models.json without a key of their own. Everyone who can use them then uses these keys.",
		authUnread: "auth.json can't be read. Requests that need its keys fail until it can be.",
		oauthLogins: "OAuth logins, not used",
		oauthNote: "Sign in to these in Pi Roam to use them here.",
		sameAddress: (other: string) => `Not added: the model provider "${other}" here has the same address.`,
		unchecked: (other: string) =>
			`Not added: the address of the model provider "${other}" here can't be read to compare.`,
		hiddenLine: "Disabled here: agents here and below get none of the Pi CLI's config.",
	},
});
