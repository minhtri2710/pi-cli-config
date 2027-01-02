// The Pi CLI's mcp.json: which servers it names, and which of them Pi Roam can take. An entry that holds a credential,
// or may hold one, is refused whole: what leaves this file is how a server without one is reached, and reasons that never
// quote a value.
import { isFullPath } from "@earendil-works/pi-roam/v1";
import type { McpTransportInput } from "@earendil-works/pi-roam/v1/mcp";
import { validateMcpServerConfig } from "@earendil-works/pi-roam/v1/server";

export type CheckedServer =
	| { readonly kind: "ok"; readonly transport: McpTransportInput }
	/** `secret`: `detail` is where its credential is. `invalid`: what is wrong with it. */
	| { readonly kind: "env" | "disabled" | "secret" | "invalid"; readonly detail: string };

const KNOWN = ["type", "url", "command", "args", "cwd", "env", "enabled", "description", "timeout", "protocol"];
const CREDENTIALS = ["headers", "oauth", "auth"];

/** The servers of mcp.json `text`, by name, each checked; `undefined` when it is not whole. */
export function readServers(text: string): ReadonlyMap<string, CheckedServer> | undefined {
	const entries = parseServers(text);
	if (entries === undefined) return undefined;
	return new Map(
		Object.entries(entries).map(([name, raw], at) =>
			// The name itself is shown: a key pasted as one is not.
			holdsSecret(name)
				? [`(entry ${at + 1})`, { kind: "invalid", detail: "its name looks like a credential" }]
				: [name, checkServer(name, raw)],
		),
	);
}

function parseServers(text: string): Record<string, unknown> | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!isObject(value)) return undefined;
	const servers = value.mcpServers ?? {};
	return isObject(servers) ? servers : undefined;
}

/** Whether Pi Roam can take server `name`'s entry `raw`, and how it is reached. */
function checkServer(name: string, raw: unknown): CheckedServer {
	const invalid = (detail: string): CheckedServer => ({ kind: "invalid", detail });
	const secret = (detail: string): CheckedServer => ({ kind: "secret", detail });
	if (name.length > 100) return invalid("its name is longer than 100 characters");
	if (!isObject(raw)) return invalid("the entry must be an object");
	if (raw.enabled === false) return { kind: "disabled", detail: "" };
	for (const field of CREDENTIALS) if (raw[field] !== undefined) return secret(field);
	if (isObject(raw.env) && Object.keys(raw.env).length > 0) return { kind: "env", detail: "" };
	if (Object.keys(raw).some((field) => !KNOWN.includes(field)))
		return invalid("it has a field this plugin doesn't know");
	const checked = validateMcpServerConfig(name, raw);
	if (checked.kind === "invalid") return invalid(checked.error);
	if (checked.kind === "http") {
		const { url } = checked.config;
		if (holdsSecret(url)) return secret("url");
		return { kind: "ok", transport: { kind: "http", url } };
	}
	const { command, args = [], cwd } = checked.config;
	if (holdsSecret(command)) return secret("command");
	if (holdsSecret(args.join(" "))) return secret("args");
	if (cwd !== undefined && holdsSecret(cwd)) return secret("cwd");
	if (cwd !== undefined && !isFullPath(cwd)) return invalid("cwd must be a full path");
	return { kind: "ok", transport: { kind: "stdio", command, args, ...(cwd === undefined ? {} : { folder: cwd }) } };
}

/** Words of a name that say its value is a credential: `--api-key`, `GITHUB_TOKEN`, `accessToken`. */
const SECRET_WORDS = new Set(
	(
		"key keys token tokens secret secrets pass passwd password passphrase pwd pat auth authorization bearer " +
		"credential credentials cred creds sig signature cookie cookies jwt"
	).split(" "),
);
const SECRET_START = /^(sk-|sk_|pk_|rk_|gh[a-z]_|github_pat_|glpat-|xox[a-z]-|AKIA|AIza|eyJ|ya29\.|npm_|hf_)/;

function isSecretName(name: string): boolean {
	const words = name
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/);
	return words.some((word) => SECRET_WORDS.has(word) || /(key|pass|token|secret|password)$/.test(word));
}

/**
 * Whether `text` (a whole command line or address) holds a credential, names one, sets an environment variable, or has a
 * variable (`${NAME}`) in it, which Pi Roam expands nowhere. A guess: it rather refuses too much.
 */
function holdsSecret(raw: string): boolean {
	const text = `${raw} ${decoded(raw)}`;
	if (/\$\{[^}]*\}/.test(text)) return true;
	// me:pw@host with a scheme (the password may hold any sign) and without one, but for a package (npm:name@1).
	if (/:\/\/([^/?#\s]*|[^\s@/]*:\S*)@/.test(text)) return true;
	if (/(^|[\s"'=])(?!(npm|jsr):)[^\s:/@"'=]+:(?!\/\/)[^\s@]+@\S/.test(text)) return true;
	// A header's scheme, a header or a login as an option, NAME=value.
	if (/\b(bearer|basic)\s+\S/i.test(text)) return true;
	if (/(^|[\s"'])(-H|--headers?\b|(-u|--user|--login)[=\s]*["']?[^\s:]+:\S)/.test(text)) return true;
	if (/(^|[\s"';=])[A-Z_][A-Z0-9_]*=/.test(text)) return true;
	const options = [...text.matchAll(/(?:^|[\s"'])--?([\w-]+)/g)];
	const fields = [...text.matchAll(/([\w.-]+)["']?\s*[=:]/g)];
	if ([...options, ...fields].some(([, name = ""]) => isSecretName(name))) return true;
	return text.split(/[\s=,;:&?#/"'@]+/).some(looksSecret);
}

/** Whether `word` looks like a key: a known start, or a long run of letters and digits no one would write by hand. */
function looksSecret(word: string): boolean {
	if (SECRET_START.test(word) && word.length >= 12) return true;
	if (/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.test(word)) return true;
	if (word.split(/[^A-Za-z0-9]+/).some((run) => run.length >= 20 && /[a-z]/i.test(run) && /\d/.test(run))) return true;
	return word.length >= 20 && /^[\w+.~-]+$/.test(word) && /[a-z]/.test(word) && /[A-Z]/.test(word) && /\d/.test(word);
}

/** `text` without its percent signs, also those of an address inside an address. */
function decoded(text: string): string {
	let now = text;
	for (let round = 0; round < 3; round++) {
		try {
			now = decodeURIComponent(now);
		} catch {
			return now;
		}
	}
	return now;
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
