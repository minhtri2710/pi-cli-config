# Pi CLI config

Applies your [Pi CLI](https://pi.dev) settings to Pi Roam. It reads `~/.pi/agent` (or `PI_CODING_AGENT_DIR`) on the
machine Pi Roam's server runs on, and never writes there.

| Pi CLI | In Pi Roam | Read |
|---|---|---|
| `codemode.mode: "only"` | `read`, `write`, `edit`, `bash` and other tools scripts can call are no longer offered to the model; the prompt says how to call them from `codemode` | each request |
| `AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md` | a prompt section of every agent | each request |
| `steeringMode`, `followUpMode` | the same queue modes | when a session's worker starts |
| `compaction.enabled`, `reserveTokens`, `keepRecentTokens` | the same thresholds | when a session's worker starts |
| `compaction.modelOverrides` | the same thresholds for that model, of every model provider whose type is the key's first part (`claude-code/…`, `anthropic/…`) | when a session's worker starts |

A setting that is absent leaves Pi Roam's own default.

It applies to every session of the Pi, whoever's it is: on a shared Pi, the text of your `AGENTS.md` reaches the
model for everyone.

## Limits

- `only` hides tools, as in the Pi CLI; it does not block them. A model that calls `bash` directly anyway still runs it.
- Tools scripts can't call, such as `handoff`, stay offered, and so does a one-shot subagent's `reply`.
- `reserveTokens` counts back from the context window Pi Roam lists for the model: one larger than that window compacts at
  every turn.
- `modelOverrides` of a compatible endpoint don't apply: Pi Roam gives them all one type, not the Pi CLI's provider name.
- Not applied: the default model, `models.json`, `mcp.json`, `auth.json`, extensions, packages and a project's `.pi/settings.json`.
- Skills in `~/.agents/skills` need nothing: Pi Roam reads them itself.

## Develop

```sh
npm install --ignore-scripts
# types and tests come from Pi Roam's own package: link the one your Pi runs
mkdir -p node_modules/@earendil-works
ln -sfn "<pi-roam package folder>" node_modules/@earendil-works/pi-roam
npm run check && npm test
```
