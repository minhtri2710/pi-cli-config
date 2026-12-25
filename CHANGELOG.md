# Changelog

## [Unreleased]

- Applies `compaction.modelOverrides`.
- Settings has "Pi CLI config": what applies now, and a switch each for the context file, code mode only, the queue modes and compaction.
- The context file comes with its path.
- Fixed: with code mode only, a subagent spawned with a `schema` could not call its `reply` tool, so it never gave a result.

## [0.1.0]

- Applies `codemode.mode`, the queue modes, compaction and the context file of the Pi CLI's config folder.
