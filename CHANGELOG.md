# Changelog

## [Unreleased]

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
- Needs Pi Roam 1.11: code mode only reads the agent in a hook, which 1.10 can't.

## [0.1.0]

- Applies `codemode.mode`, the queue modes, compaction and the context file of the Pi CLI's config folder.
