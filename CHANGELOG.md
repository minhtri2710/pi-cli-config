# Changelog

## [Unreleased]

- Makes the entries of the Pi CLI's `models.json` usable as model providers, following edits. Off until switched on in
  Settings; on a shared Pi, everyone can then use them.
- Uses the API keys of the Pi CLI's `auth.json` for entries of `models.json` without one, once switched on. OAuth logins
  are only named.
- Uses the servers of the Pi CLI's `mcp.json`, each once an Admin switches it on at Global or in a project. Entries with
  credentials or environment variables are only named.
- Applies `compaction.modelOverrides`.
- Settings has "Pi CLI config": what applies now, and a switch each for the context file, code mode only, the queue modes and compaction.
- The context file comes with its path.
- Fixed: with code mode only, a subagent spawned with a `schema` could not call its `reply` tool, so it never gave a result.
- Fixed: when `codemode.mode` became `only` while a request was being prepared, that request hid the tools without
  saying how to call them.
- Fixed: with a `settings.json` that could not be read when a session's worker started, the queue modes and compaction
  were not applied until its next start; now they are from the first request that finds the file whole.
- Fixed: with a context file that can't be read, the settings page showed none of the values. Now it names that file and
  shows the rest.
- Fixed: a pipe in place of `settings.json` or a context file stopped the server or a session's worker. Now it counts as a
  file that can't be read.
- Fixed: with code mode only, a tool that went away, or a change of mode, changed what earlier requests had sent, so the
  model provider's prompt cache was lost. Now only the change is sent.
- Needs Pi Roam 1.11.

## [0.1.0]

- Applies `codemode.mode`, the queue modes, compaction and the context file of the Pi CLI's config folder.
