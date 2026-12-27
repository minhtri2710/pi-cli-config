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
		hiddenLine: "Disabled here: agents here and below get none of the Pi CLI's config.",
	},
});
