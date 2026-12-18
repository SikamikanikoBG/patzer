# @patzer/mcp

MCP server for [Patzer](https://github.com/SikamikanikoBG/patzer) — your private, self-hosted Chess.com.

It talks to a running Patzer instance over its API and exposes three read-only tools to any MCP client (Claude Desktop, Claude Code, Cursor, and so on):

| Tool | What it returns |
| --- | --- |
| `list_games` | Recent games saved to the signed-in Patzer account (`limit` 1–200, default 50) |
| `get_game` | One game by ID, with its PGN and any cached Stockfish analysis |
| `get_game_review` | The existing cached AI review for a game; `review: null` when none is available |

## Requirements

- A Patzer instance you can sign into with a username and password. [Run it in one Docker container](https://github.com/SikamikanikoBG/patzer#first-run-in-five-minutes).
- Node.js 20.11 or later.

## Configure

Give the launched process these variables:

| Variable | Required | Notes |
| --- | --- | --- |
| `PATZER_USERNAME` | yes | A Patzer account that can sign in |
| `PATZER_PASSWORD` | yes | Its password |
| `PATZER_URL` | no | Patzer origin, default `http://127.0.0.1:8800`. HTTPS is required unless Patzer is on loopback |

Run it directly:

```sh
npx -y @patzer/mcp
```

Claude Desktop (`claude_desktop_config.json`, then restart the app). The file is in `~/Library/Application Support/Claude/` on macOS and `%APPDATA%\Claude\` on Windows:

```json
{
  "mcpServers": {
    "patzer": {
      "command": "npx",
      "args": ["-y", "@patzer/mcp"],
      "env": {
        "PATZER_URL": "http://127.0.0.1:8800",
        "PATZER_USERNAME": "you",
        "PATZER_PASSWORD": "secret"
      }
    }
  }
}
```

Prefer a file for the secrets: point `--env-file` at one instead of putting them in the config.

## Privacy

The server only ever calls the `PATZER_URL` you set. It stores nothing and contacts no other host.
