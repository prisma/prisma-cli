# Agent install

`prisma agent install` adds the Prisma remote MCP connection and its enrollment
skill to the current project (or workspace root when run inside a monorepo
workspace member). It does not sign in, create an API token, or use the CLI's
human credentials. OAuth sign-in happens in the MCP client.

The default configures Codex, Claude Code, Pi, and Cursor. `--client codex`,
`--client claude`, `--client pi`, or `--client cursor` installs only that client.
Skill directories use the CLI's shared `AGENT_SKILL_DIRS` layout so
`prisma skills sync` keeps the enrollment skill up to date alongside other
Prisma skills:

- Codex: `.codex/config.toml` and `.agents/skills`
- Claude Code: `.mcp.json` and `.claude/skills`
- Pi: `.pi/mcp.json` and `.agents/skills` (Pi natively discovers `.agents/skills`)
- Cursor: `.cursor/mcp.json` and `.cursor/skills`

Projects that already run `prisma skills sync` should keep their `prisma`
dependency on a version that ships `prisma-agent-enrollment`, and if the
workspace root `prisma.config.ts` sets `skills.agents`, include the matching
skill agent (`agents` for Codex or Pi, `claude` for Claude Code, `cursor` for
Cursor) so `skills sync` retains and upgrades the enrollment skill instead of
pruning it.

`--url` selects another HTTPS MCP endpoint, such as a preview server, or a
loopback HTTP endpoint (`http://localhost`, `http://127.0.0.1`, `http://[::1]`)
for local development. Credentials, query parameters, and fragments are rejected.
The production default is `https://mcp.prisma.io/mcp`. No authorization headers
are written. The client handles credential storage and refresh.

The command preserves other MCP servers, comments, and unrelated configuration.
An existing Prisma connection with another URL, headers, or different transport
is refused. Invalid configuration, a symlinked MCP config target, an unmanaged
enrollment skill, or a skill symlink pointing outside the project or into
`node_modules` are also refused. It checks every target before writing any file.
Repeating the command with the same endpoint is safe. Codex configurations that
use an inline `mcp_servers` table must be converted to normal TOML tables before
installation. The command validates the proposed configuration before writing it.

Human output lists the configured clients and the next sign-in step. JSON output
returns the project root, endpoint, clients, and changed file paths. Each MCP
config file is written to a temporary file in the same directory and renamed
only after the write succeeds, preserving existing permissions. Skill trees are
written through the shared `lib/skills` copier. Some client files can remain
unchanged if a later file fails; the error says to correct the filesystem
problem and rerun the command. Both unit tests and the built-binary filesystem
test verify installation without requiring a platform credential.

New MCP connections enroll a persistent agent with access to the workspace
selected during OAuth sign-in. The sponsor can change the workspace list in
Console. The skill prefers native MCP Events for approvals when the client
supports them, and otherwise uses a bounded status check every five seconds.

Pi requires a version with native remote MCP and OAuth support. Run `pi mcp login prisma`
after trusting the project configuration, then `/reload` in an existing session.
See [Pi MCP setup](https://pi.dev/docs/latest/mcp).
