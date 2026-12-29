# MCP retrieval

FixProof exposes incident memory to MCP clients (editor agents, other
assistants) over stdio. The server is read-only by construction:
there are no write tools, so memory can only become verified through
the proof protocol and human approval.

## Tools

- `search_incidents`: similar past failures for a repository, with
  trust levels. Rejected patterns are excluded unless explicitly
  requested.
- `get_verified_fix`: the verified fix for an exact recurring
  failure, only when a proven and human-approved pattern matches.
  Returns `found: false` otherwise. It never guesses.
- `list_patterns`: failure patterns for a repository, optionally
  filtered by trust level and capped by `limit` (1 to 50, default 20).
  Required string inputs and limits are validated on every call.

## Run

```bash
npm run mcp
```

With `DATABASE_URL` set, memory is PostgreSQL with pgvector. Without
it, an empty in-memory store is used and the server says so on
stderr, so an empty result is never mistaken for real memory.

Example client configuration:

```json
{
  "mcpServers": {
    "fixproof": {
      "command": "node",
      "args": ["src/mcp/main.ts"],
      "env": { "DATABASE_URL": "postgres://..." }
    }
  }
}
```
