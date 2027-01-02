// A made-up MCP server over its input and output, with one tool: `echo`.
import { createInterface } from "node:readline";

for await (const line of createInterface({ input: process.stdin })) {
	const { id, method, params } = JSON.parse(line);
	if (id === undefined) continue;
	const tool = {
		name: "echo",
		description: "Says the text back.",
		inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
	};
	const results: Record<string, unknown> = {
		initialize: {
			protocolVersion: params?.protocolVersion,
			capabilities: { tools: {} },
			serverInfo: { name: "fake", version: "1.0.0" },
		},
		"tools/list": { tools: [tool] },
		"tools/call": { content: [{ type: "text", text: `fake says ${params?.arguments?.text}` }] },
		ping: {},
	};
	const result = results[method];
	const answer = result === undefined ? { error: { code: -32601, message: "no such method" } } : { result };
	process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...answer })}\n`);
}
