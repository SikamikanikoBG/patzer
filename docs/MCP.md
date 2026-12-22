# Local MCP setup

The Patzer MCP server runs as a local stdio process started by your MCP client. It uses your Patzer account to list saved games (`list_games`), read game details and cached analysis (`get_game`), and retrieve an existing review (`get_game_review`). A missing or stale review returns `review: null`.

Keep your Patzer instance running and use an account that can sign in with a username and password. From a checkout of this repository with Node.js 20.11 or later, run:

```sh
npm ci --prefix integrations/mcp
npm run build --prefix integrations/mcp
```

Set `PATZER_USERNAME` and `PATZER_PASSWORD` in the environment of the launched process, or keep them in a private env file outside the checkout. `PATZER_URL` defaults to `http://127.0.0.1:8800`. Set it to your Patzer origin if you use a different port or host. Non-loopback hosts require HTTPS.

## Claude Desktop

Add this entry to `claude_desktop_config.json`, using the absolute paths to Node, your env file, and the compiled script. Merge the entry into `mcpServers` if it already exists. Restart Claude Desktop to load the tools. The config file is in `~/Library/Application Support/Claude/` on macOS or `%APPDATA%\Claude\` on Windows.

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

Put the Patzer variables in the env file as `NAME=value` lines and restrict that file to your user. For another MCP client, select stdio and use the same command and arguments. If the client injects the environment variables itself, omit the `--env-file` argument.

## Running it in a container

If you would rather not keep a Node.js install on the machine that runs the MCP client, the server builds as its own small stdio container. Build it from the repository root (the TypeScript config reaches one level up, so the context has to be the root):

```sh
docker build -f integrations/mcp/Dockerfile -t patzer-mcp .
docker run -i --rm --env-file patzer-mcp.env --network host patzer-mcp
```

The container needs a route to your Patzer instance, so pass `--network host` or `--add-host=host.docker.internal:host-gateway` and keep `PATZER_URL` at `http://127.0.0.1:8800`. In an MCP client, set `command` to `docker` and pass the same `run` arguments.

The `Publish MCP image` workflow builds the same file to `ghcr.io/sikamikanikobg/patzer-mcp`. `integrations/mcp/server.json` is the entry for the official MCP Registry, which proves ownership of the image from the `io.modelcontextprotocol.server.name` label baked into it — the label and the server name have to stay in step.
