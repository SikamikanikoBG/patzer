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
- Node.js 20.11 or later, or Docker/Podman.

## Configure

Give the launched process these variables:

| Variable | Required | Notes |
| --- | --- | --- |
| `PATZER_USERNAME` | yes | A Patzer account that can sign in |
| `PATZER_PASSWORD` | yes | Its password |
| `PATZER_URL` | no | Patzer origin, default `http://127.0.0.1:8800`. HTTPS is required unless Patzer is on loopback |

## Run it

From a checkout of this repository:

```sh
npm ci --prefix integrations/mcp
npm run build --prefix integrations/mcp
node --env-file=patzer-mcp.env integrations/mcp/dist/stdio.js
```

Or as a container, if you would rather not keep a Node install around:

```sh
docker build -f integrations/mcp/Dockerfile -t patzer-mcp .
docker run -i --rm --env-file patzer-mcp.env --network host patzer-mcp
```

`--network host` (or `--add-host=host.docker.internal:host-gateway`) is what lets the container reach Patzer on your machine; `PATZER_URL` inside the container should then be `http://127.0.0.1:8800`. A published image is built from `integrations/mcp/Dockerfile` by the `Publish MCP image` workflow as `ghcr.io/sikamikanikobg/patzer-mcp`.

Claude Desktop (`claude_desktop_config.json`, then restart the app). The file is in `~/Library/Application Support/Claude/` on macOS and `%APPDATA%\Claude\` on Windows:

```json
{
  "mcpServers": {
    "patzer": {
      "command": "/absolute/path/to/node",
      "args": [
        "--env-file=/absolute/path/to/patzer-mcp.env",
        "/absolute/path/to/patzer/integrations/mcp/dist/stdio.js"
      ]
    }
  }
}
```

With the container instead:

```json
{
  "mcpServers": {
    "patzer": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "--env-file", "/absolute/path/to/patzer-mcp.env", "--network", "host", "ghcr.io/sikamikanikobg/patzer-mcp:latest"]
    }
  }
}
```

Put the Patzer variables in the env file as `NAME=value` lines and restrict that file to your user. Prefer the env file over putting the password in the config.

## Registering with the MCP Registry

`server.json` in this directory is the entry for the [official MCP Registry](https://modelcontextprotocol.io/registry). Ownership of the OCI package is proven by the `io.modelcontextprotocol.server.name` label in `Dockerfile`, which must match `name` in `server.json`; if you change one, change the other.

## Privacy

The server only ever calls the `PATZER_URL` you set. It stores nothing and contacts no other host.
