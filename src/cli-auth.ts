// The Pi CLI's auth.json: which logins it has. An OAuth login is only named: its tokens never leave this function.
type Login = { readonly kind: "key"; readonly key: string } | { readonly kind: "oauth" };

/** The logins of auth.json `text`, by provider name; `undefined` when it is not whole. */
export function parseLogins(text: string): Record<string, Login> | undefined {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
	const logins: [string, Login][] = [];
	for (const [name, login] of Object.entries(value)) {
		if (login?.type === "oauth") logins.push([name, { kind: "oauth" }]);
		else if (login?.type === "api_key" && typeof login.key === "string" && login.key !== "")
			logins.push([name, { kind: "key", key: login.key }]);
	}
	return Object.fromEntries(logins);
}
