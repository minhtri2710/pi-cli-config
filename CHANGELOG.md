# Changelog

## [Unreleased]

- Applies `compaction.modelOverrides`.
- Fixed: with code mode only, a subagent spawned with a `schema` could not call its `reply` tool, so it never gave a result.
- Fixed: when `codemode.mode` became `only` while a request was being prepared, that request hid the tools without
  saying how to call them.

## [0.1.0]

- Applies `codemode.mode`, the queue modes, compaction and the context file of the Pi CLI's config folder.
