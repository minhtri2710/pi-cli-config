// The requests of the Pi CLI's model providers, on a session's worker: through pi-ai's code of the model's API. A server
// or a transport may echo a key, and an error's text is kept in the conversation: every key and header value, and the
// address's path and query, are taken out of it first.
import type { Provider } from "@earendil-works/pi-roam/v1";
import { COMPATIBLE_APIS } from "@earendil-works/pi-roam/v1/providers";
import {
	type AssistantMessageEvent,
	anthropicMessagesApi,
	googleGenerativeAIApi,
	lazyStream,
	mistralConversationsApi,
	openAICompletionsApi,
	openAIResponsesApi,
	type ProviderStreams,
	type SimpleStreamOptions,
} from "@earendil-works/pi-roam/v1/worker";
import { boundTo, MODEL_PREFIX } from "./cli-models.ts";

const WITHHELD = "The provider refused the request. Its answer isn't shown: it could quote a short key or header.";

export function cliProvider(): Provider {
	const apis: Record<string, ProviderStreams> = {
		"openai-completions": openAICompletionsApi(),
		"openai-responses": openAIResponsesApi(),
		"anthropic-messages": anthropicMessagesApi(),
		"google-generative-ai": googleGenerativeAIApi(),
		"mistral-conversations": mistralConversationsApi(),
	};
	const through =
		(how: "stream" | "streamSimple"): Provider["stream"] =>
		(model, context, options) =>
			lazyStream(
				model,
				async () => {
					const { env = {}, ...rest } = (options ?? {}) as SimpleStreamOptions;
					// The key's reading of the file and the model's: they part for a moment when the file is edited.
					const [[name, form]] = Object.entries(boundTo([model])) as [[string, string]];
					if (env[name] !== form)
						throw new Error(
							"The Pi CLI's models.json changed since this model was read: nothing was sent. Send it again.",
						);
					const headers = { ...model.headers, ...rest.headers };
					const own = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith(MODEL_PREFIX)));
					return clean(
						apis[model.api]![how](model, context, { ...rest, env: own }),
						[rest.apiKey, ...Object.values(headers)],
						partsOf(model.baseUrl),
					);
				},
				undefined,
				options?.signal,
			);
	return {
		id: "pi-cli",
		name: "Pi CLI",
		auth: { apiKey: { name: "API key", resolve: async () => undefined } },
		chatApis: COMPATIBLE_APIS,
		getModels: () => [],
		stream: through("stream"),
		streamSimple: through("streamSimple"),
	};
}

/** The parts of address `url` a key could be, in the spellings an error may have. */
function partsOf(url: string): string[] {
	const { pathname, search, searchParams } = new URL(url);
	const parts = [
		...pathname.split("/").filter((part) => part.length >= 8),
		search,
		// A name without a value (`?KEY`, `?KEY==`); other names are ordinary words of an error.
		...[...searchParams].flatMap(([name, value]) => (/^=*$/.test(value) ? [name] : [])),
		...searchParams.values(),
	];
	return parts.flatMap((part) => [part, encodeURIComponent(part), decoded(part)]).filter((part) => part.length >= 4);
}

function decoded(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

async function* clean(
	events: AsyncIterable<AssistantMessageEvent>,
	sent: readonly unknown[],
	address: readonly string[],
): AsyncGenerator<AssistantMessageEvent> {
	const values = sent.filter((value) => typeof value === "string" && value.trim() !== "") as string[];
	const short = values.some((value) => value.trim().length < 4);
	const secrets = [...new Set([...values.flatMap((value) => [value, value.trim()]), ...address])].sort(
		(a, b) => b.length - a.length,
	);
	const text = (from: string) =>
		short ? WITHHELD : secrets.reduce((now, secret) => now.replaceAll(secret, "[redacted]"), from);
	for await (const event of events) {
		if (event.type !== "error") {
			yield event;
			continue;
		}
		// What a failed request's diagnostics hold is the same error, with its stack.
		const { diagnostics: _, errorMessage, ...error } = event.error;
		yield { ...event, error: { ...error, ...(errorMessage !== undefined && { errorMessage: text(errorMessage) }) } };
	}
}
