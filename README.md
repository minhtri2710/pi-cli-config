# Pi CLI config

Applies your [Pi CLI](https://pi.dev) settings to Pi Roam, and makes the providers of its `models.json` usable there. It reads `~/.pi/agent` (or `PI_CODING_AGENT_DIR`) on the
machine Pi Roam's server runs on, and never writes there.

| Pi CLI | In Pi Roam | Read |
|---|---|---|
| `codemode.mode: "only"` | `read`, `write`, `edit`, `bash` and other tools scripts can call are no longer offered to the model; the prompt says how to call them from `codemode` | each request |
| `AGENTS.override.md`, else `AGENTS.md`, else `CLAUDE.md` (also as `AGENTS.MD`, `CLAUDE.MD`) | a prompt section of every agent | each request |
| `steeringMode`, `followUpMode` | the same queue modes | when a session's worker starts |
| `compaction.enabled`, `reserveTokens`, `keepRecentTokens` | the same thresholds | when a session's worker starts |
| `compaction.modelOverrides` | the same thresholds for that model, of every model provider whose type is the key's first part (`claude-code/…`, `anthropic/…`) | when a session's worker starts |
| `models.json`, once switched on | a model provider for each entry | within about a second of an edit |
| API keys of `auth.json`, once switched on | the key of an entry of `models.json` without its own | each request |
| `mcp.json`, each server once switched on at a place | an MCP server at that place | within about a second of an edit |

A setting that is absent leaves Pi Roam's own default. When `settings.json` can't be read as a session's worker starts,
its queue modes and compaction apply from the first request at which it can.

It applies to every session of the Pi, whoever's it is, unless switched off or disabled at a place: on a shared Pi, the
text of your `AGENTS.md` reaches the model for everyone.

## Settings

Settings has a page "Pi CLI config". It shows what the files say now and has a switch each for the context file, code
mode only, the queue modes and compaction. All are on at first; a part switched off leaves Pi Roam's own setting, in
running sessions too. Only an Admin of the Pi can switch them.

Everyone who can open a session can see the page: the full paths of the two files, the thresholds and the names of the
models they are set for. The text of the context file is not shown there. With the models switched on, it
also shows the names of the entries of `models.json` and what became of each.

## Models of models.json

Off at first. Switch on "Use the models of models.json" on the page, and each entry of the file becomes a model provider
in Pi, by its name in the file. The file stays the only source: edits are followed, an entry taken out takes its model
provider away, and switching off takes all of them away.

**On a shared Pi, the CLI's keys serve everyone**: every person whose sessions get models from this Pi can use these model
providers, at the cost of whoever's keys are in the file.

Only an owner of the Pi can switch this on or off, not every Admin: it lends out the owner's keys and runs the owner's
key commands. A switch stays on when the owner who set it is no longer an owner.

- **Keys** stay in the file. Pi Roam's server holds them in memory, and a session's worker gets the key for the request it
  sends. The plugin writes them to no secrets, settings, database or log. When a request fails, the key, the headers and
  the parts of the address that could be a key are taken out of the error before the session keeps it. Not caught: a key
  the provider sends back changed (a part of it, or encoded), one that is in the model's own answer, and path parts of
  the address under 8 characters. A `$NAME` is read from the login shell, a `!command` is run (10 seconds at most) for
  each request, and neither result is kept. While a command runs, its text is in the machine's process list, as with the Pi CLI: don't write a
  key into the command itself.
- **Addresses** with a user name or password in them (`https://name:key@host`) are refused: put the key into `apiKey` or
  `headers`. Don't put a key into the host name either: errors name the host.
- **While you edit**, a request goes out only when its model and its key come from the same reading of the file. Otherwise
  it fails, and nothing is sent: send it again. That covers what `models.json` says itself. What a `$NAME` or `!command`
  gives can change apart from the file: change it first and the address later, and requests in between send the new key to
  the old address; the other way round, the old key goes to the new address. Switch the models off while you change both.
- **Same address**: an entry whose host and port a model provider in Pi already has is not added, and that provider is
  left as it is. `localhost`, `127.0.0.1` and `[::1]` count as one host. This is compared before an entry is first added
  or moves to another address; after changing the other provider, save `models.json` again. When a provider's address
  can't be read, it is tried again every 30 seconds. Not compared: model providers in projects, and one that lists no
  models.
- **A file that is missing or half written** changes nothing: what was read last stays in use. An entry that became
  invalid stays in use in its last good form. After a restart it has no models until it is valid again. The page names
  each such entry and the place of what is wrong, never its values or a name it doesn't know.
- **Not used**: an entry without a key (see below for `auth.json`); one with an `api` other than
  `openai-completions`, `openai-responses`, `anthropic-messages`, `google-generative-ai` or `mistral-conversations`;
  `$NAME` or `!command` in a single model's `headers`.

## API keys of auth.json

Off at first, with a switch of its own, for an owner of the Pi only. It goes off with the models of `models.json`, and
stays off until switched on again. An entry of `models.json` without an `apiKey` then uses the API key that
`auth.json` has under the same name; an entry's own key comes first. The file is read again for each request that needs
a key, and the plugin keeps the key nowhere.

**On a shared Pi, these keys serve everyone too**, like those of `models.json`.

- **OAuth logins** are not used: their tokens are not sent, refreshed or written. With this switched on, the page names
  them, for you to sign in to in Pi Roam. Everyone who can see the page sees these names.
- **Changing a key and its address**: both files are read for each request, so once both are saved they are used together.
  Save `auth.json` first and the address in `models.json` later, and requests in between send the new key to the old
  address; the other way round, the old key goes to the new address. Switch this off while you change both. While
  `models.json` is broken, a key that changed since is not sent.
- While `auth.json` can't be read, requests that need it fail, and work again once it is whole.
- An API key for a built-in provider without an entry in `models.json` is not used: sign in to that provider in Pi Roam.

## MCP servers of mcp.json

Off at first. Settings has a page "Pi CLI MCP servers" at Global, and an Admin of a project adds one there with
**+ New → Pi CLI MCP servers**. Each page is for the agents at its place and below:

1. Switch on "Use MCP servers of mcp.json".
2. Switch on each server you want there. The page says of every server in the file whether it is in use and, if not, why.

So a server everyone needs goes on at Global, and one that only a project needs goes on in that project alone.

Each server switched on becomes an MCP server of Pi Roam's own at that place, with its own page for its connection,
sign-in and tools. `mcp.json` stays the source and is only read: edits are followed, and a server taken out of the file,
or switched off, goes from Pi Roam with its sign-in. Back in the file, it waits to be switched on again. The
file is followed at each edit and every half minute: a command or address changed on such a server's own page is set back,
and one deleted there is made again. Change the file, or switch it off on this page, instead.

- **Who can switch**: an Admin of the place, checked at each change. A server that is a program runs on the machine of Pi
  Roam's server, as the account it runs as, so switching one on also needs the right to use that machine from there.
  Agents can neither see nor switch these pages. Everyone who can open the place sees the names of the servers and the
  path of the file, never a command, an address or a value.
- **Credentials are not copied.** A server with `headers`, `oauth` or `auth`, a `${NAME}`, or something that looks like a
  credential in its address, command or name is not used, and the page says where. That includes every `--header` and
  every `NAME=value` in capitals. Add it in Pi Roam by hand and sign in there. The look is a guess: it can refuse a
  harmless value, and a credential that looks like an ordinary word is not caught. What is taken is kept in Pi Roam's database and shown on the server's own page.
- **`env`** is not used either: Pi Roam's MCP servers have no environment variables of their own.
- **Same name**: where an MCP server with the same name already applies, yours or one from a place above, that one stays
  and the page says so. This is compared when a server is added; one you make later, and the servers of
  `~/.config/pi/mcp.json`, are not compared.
- **An address that becomes a program** in the file is taken away until someone switches it on again. A new address or a
  new command is followed without asking: whoever can write `mcp.json` decides what runs.
- **A file that is missing or half written** changes nothing, and the page says so. A server whose entry can no longer be
  used stays in its last good form. `timeout` and `protocol` are not applied, and `cwd` must be a full path.
- **Moving the page** to another place switches it off, within about half a minute. In an archived place nothing changes
  until it is back; then the file is followed again, also within half a minute.
- **Before you remove this plugin** or go back to a version without this page, switch the servers off: those in use stay
  in Pi Roam as ordinary MCP servers.

## Limits

- `only` hides tools, as in the Pi CLI; it does not block them. A model that calls `bash` directly anyway still runs it.
- Tools scripts can't call, such as `handoff`, stay offered, and so does a one-shot subagent's `reply`.
- `reserveTokens` counts back from the context window Pi Roam lists for the model: one larger than that window compacts at
  every turn.
- `modelOverrides` of a compatible endpoint don't apply: Pi Roam gives them all one type, not the Pi CLI's provider name.
- Not applied: the default model, a project's `.pi/mcp.json`, extensions, packages and a project's `.pi/settings.json`.
- Skills in `~/.agents/skills` need nothing: Pi Roam reads them itself.

## Develop

```sh
npm install --ignore-scripts
# types and tests come from Pi Roam's own package: link the one your Pi runs
mkdir -p node_modules/@earendil-works
ln -sfn "<pi-roam package folder>" node_modules/@earendil-works/pi-roam
npm run check && npm test
```
