// Code mode only: the model is offered `codemode`, and beside it only what scripts can't call (`handoff`). The tools it hides stay active, so scripts call them; the
// prompt says how, since their declarations no longer reach the model.
import {
	type Agent,
	CODEMODE_TOOL_NAME,
	type Message,
	type Tool,
	type ToolRegistration,
	toCodemodeIdentifier,
} from "@earendil-works/pi-roam/v1/worker";

/** Never hidden: code mode itself, and a one-shot subagent's `reply`, which Pi Roam takes only from the model's own call. */
const OFFERED: ReadonlySet<string> = new Set([CODEMODE_TOOL_NAME, "reply"]);

/** The offered tools scripts can call too. None without code mode: hidden, nothing would reach them. */
export function hiddenTools(agent: Pick<Agent, "tools" | "callable">): readonly ToolRegistration[] {
	if (!agent.tools.some(({ name }) => name === CODEMODE_TOOL_NAME)) return [];
	const callable = new Set(agent.callable.map(({ name }) => name));
	return agent.tools.filter(({ name }) => !OFFERED.has(name) && callable.has(name));
}

/**
 * `messages` without the declarations of the tools the prompt lists at that point (`hiddenToolsText`); the same array when it
 * never lists any. Each message depends only on those up to it, so a later change leaves what was sent, and the provider's
 * prompt cache, as it was.
 */
export function withoutDeclarations(messages: readonly Message[]): readonly Message[] {
	if (!messages.some((message) => message.role === "system" && message.sections?.codemode_only)) return messages;
	const active = new Map<string, Tool>();
	let offered = new Set<string>();
	let listed = "";
	return messages.flatMap((message, at): Message[] => {
		if (message.role !== "system") return [message];
		const { toolsAdded = [], toolsRemoved = [], ...rest } = message;
		for (const { name } of toolsRemoved) active.delete(name);
		for (const tool of toolsAdded) active.set(tool.name, tool);
		if (rest.sections && "codemode_only" in rest.sections) listed = rest.sections.codemode_only ?? "";
		const now = [...active.values()].filter((tool) => !listed.includes(entryOf(tool)));
		const names = new Set(now.map(({ name }) => name));
		const changed = new Set([...toolsRemoved, ...toolsAdded].map(({ name }) => name));
		const added = now.filter(({ name }) => !offered.has(name) || changed.has(name));
		const removed = [...offered].filter((name) => !names.has(name) || changed.has(name)).map((name) => ({ name }));
		offered = names;
		const says = rest.content.length > 0 || Object.keys(rest.sections ?? {}).length > 0;
		// A later message that only changed hidden tools says nothing now.
		if (at > 0 && !says && added.length === 0 && removed.length === 0) return [];
		return [
			{
				...rest,
				...(added.length > 0 && { toolsAdded: added }),
				...(removed.length > 0 && { toolsRemoved: removed }),
			},
		];
	});
}

/** A hidden tool as the prompt lists it. */
const entryOf = (tool: Tool) =>
	`## tools.${toCodemodeIdentifier(tool.name)}(args)\n${tool.description}\nargs (JSON Schema): ${JSON.stringify(tool.parameters)}`;

/** What the prompt says of the hidden tools. */
export function hiddenToolsText(tools: readonly ToolRegistration[]): string {
	return [
		`Code mode only: \`${CODEMODE_TOOL_NAME}\` is the one way to call the tools below. Never call them directly, also where other instructions name them as tools: write a script that calls \`await tools.<name>(args)\`. Combine calls in one script, independent ones with \`Promise.all\`.`,
		...tools.map(entryOf),
	].join("\n\n");
}
