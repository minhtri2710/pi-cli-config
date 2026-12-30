// An OpenAI-compatible endpoint on this machine: it answers "Hello." and keeps each request's headers; a key with "bad"
// in it is refused with an answer that quotes it.
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export async function fakeEndpoint() {
	const requests: { url: string; headers: IncomingHttpHeaders; model: string }[] = [];
	const server = createServer(async (request, response) => {
		let body = "";
		for await (const chunk of request) body += chunk;
		requests.push({ url: request.url ?? "", headers: request.headers, model: JSON.parse(body || "{}").model });
		const key = request.headers.authorization ?? "";
		if (key.includes("bad")) {
			response.writeHead(401, { "content-type": "application/json" });
			response.end(JSON.stringify({ error: { message: `No such key: ${key}, ${request.headers["x-team"]}` } }));
			return;
		}
		response.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta: object, finish: string | null) =>
			response.write(
				`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
			);
		chunk({ role: "assistant", content: "Hello." }, null);
		chunk({}, "stop");
		response.end("data: [DONE]\n\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/v1`, requests, close: () => server.close() };
}
