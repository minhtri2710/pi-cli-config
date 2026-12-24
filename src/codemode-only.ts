// Code mode only: the model is offered `codemode`, and beside it only what scripts can't call (`handoff`). The tools it hides stay active, so scripts call them; the
// prompt says how, since their declarations no longer reach the model.
import {
	type Agent,
	CODEMODE_TOOL_NAME,
	type Message,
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

/** `messages` without the declarations of the tools `hidden` names; the same array when none has one. */
export function withoutDeclarations(messages: readonly Message[], hidden: ReadonlySet<string>): readonly Message[] {
	let changed = false;
	const kept = messages.flatMap((message, at): Message[] => {
		if (message.role !== "system") return [message];
		const { toolsAdded, toolsRemoved, ...rest } = message;
		const added = toolsAdded?.filter(({ name }) => !hidden.has(name));
		const removed = toolsRemoved?.filter(({ name }) => !hidden.has(name));
		if (added?.length === toolsAdded?.length && removed?.length === toolsRemoved?.length) return [message];
		changed = true;
		const says = rest.content.length > 0 || Object.keys(rest.sections ?? {}).length > 0;
		// A later message that only changed hidden tools says nothing now.
		if (at > 0 && !says && !added?.length && !removed?.length) return [];
		return [
			{ ...rest, ...(added?.length && { toolsAdded: added }), ...(removed?.length && { toolsRemoved: removed }) },
		];
	});
	return changed ? kept : messages;
}

/** What the prompt says of the hidden tools. */
export function hiddenToolsText(tools: readonly ToolRegistration[]): string {
	return [
		`Code mode only: \`${CODEMODE_TOOL_NAME}\` is the one way to call the tools below. Never call them directly, also where other instructions name them as tools: write a script that calls \`await tools.<name>(args)\`. Combine calls in one script, independent ones with \`Promise.all\`.`,
		...tools.map(
			(tool) =>
				`## tools.${toCodemodeIdentifier(tool.name)}(args)\n${tool.description}\nargs (JSON Schema): ${JSON.stringify(tool.parameters)}`,
		),
	].join("\n\n");
}
