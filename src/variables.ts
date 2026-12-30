// The login shell's variables that keys and headers read, through Pi Roam's shell environment plugin. Values stay in
// this memory.
import { type PiRoamPrincipal, PluginError, type StoreSelf } from "@earendil-works/pi-roam/v1";
import { ShellVariableFollowers } from "@earendil-works/pi-roam/v1/server/shell-env";
import { piCliConfigPlugin } from "../plugin.ts";

export type Variables = {
	/** Follows `names` and no others. */
	follow(names: Iterable<string>): void;
	/** The values of `names`, once each was read; refused when one is not set or can't be read now. */
	read(names: readonly string[], signal: AbortSignal): Promise<ReadonlyMap<string, string>>;
};

export function followVariables(self: StoreSelf<PiRoamPrincipal>): Variables {
	const names = self.writable<readonly string[]>([]);
	const values = new Map<string, string>();
	const stopped = new Set<string>();
	let changed = Promise.withResolvers<void>();
	const tell = () => {
		changed.resolve();
		changed = Promise.withResolvers();
	};
	self.contribute(ShellVariableFollowers, [
		{
			follower: piCliConfigPlugin.id("variables"),
			names,
			changed: async (name, value) => {
				values.set(name, value ?? "");
				tell();
			},
			notFollowed: async (now) => {
				for (const name of stopped) values.delete(name);
				stopped.clear();
				for (const name of now) stopped.add(name);
				tell();
			},
		},
	]);
	return {
		follow: (wanted) => {
			const next = [...new Set(wanted)].sort();
			for (const name of values.keys()) if (!next.includes(name)) values.delete(name);
			if (next.join() !== names.value.join()) names.set(next);
		},
		read: async (wanted, signal) => {
			const ended = new Promise<never>((_, reject) => {
				signal.addEventListener("abort", () => reject(signal.reason), { once: true });
			});
			ended.catch(() => {});
			for (;;) {
				signal.throwIfAborted();
				const bad = wanted.find((name) => stopped.has(name) || values.get(name) === "");
				if (bad !== undefined) {
					const why = stopped.has(bad)
						? "can't be read from the login shell now"
						: "is not set in the login shell";
					throw new PluginError(piCliConfigPlugin.id("variable"), `The variable ${bad} ${why}.`);
				}
				if (wanted.every((name) => values.has(name))) return new Map(values);
				await Promise.race([changed.promise, ended]);
			}
		},
	};
}
