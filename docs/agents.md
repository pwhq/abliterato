# Abliterato for agents

This guide connects an external assistant to the image engine. In the 2.0 personal agent workspace you can chat directly in Abliterato without starting this server.

## Install the app

[Choose a download for your operating system and processor](https://abliterato.com/#downloads) and sign in in your browser. On Windows x64, open the `.exe` installer. On Debian or Ubuntu x64, open the `.deb` with your package manager, then choose Abliterato from Applications. For older ZIP or tar.gz downloads, extract the whole archive and open Abliterato from the extracted folder. On macOS, you need Apple silicon (M1 or later); open the disk image and drag Abliterato to Applications.

On macOS only, you can use the command-line installer instead:

```sh
curl -fsSL https://abliterato.com/install.sh | bash
```

The macOS installer verifies the DMG saved in Downloads and opens the app. Set `ABLITERATO_DMG` to the file path if you saved it elsewhere. If the file is missing, the installer opens the browser download; run the command again after saving the file. On every platform, use Setup to start the model download yourself. Setup shows the required space (about 13 GB of model files on x64 or 35 GB on Apple silicon).

For agents reading the command output: `ABLITERATO_INSTALL_OK` means the app is installed. If a line starts with `error:`, stop and show the message to the person.

## Run the server

Finish Setup, then start the server that came with the app:

| Platform | Command |
| --- | --- |
| Windows (PowerShell, per-user installer) | `& "$env:LOCALAPPDATA\Programs\Abliterato\resources\engine\abliterato-server.exe"` |
| Linux (DEB installation) | `/opt/abliterato/resources/engine/abliterato-server` |
| macOS (installed in Applications) | `/Applications/Abliterato.app/Contents/Resources/engine/abliterato-server` |

Leave it running while you use your assistant. For clients that start their own server, use the absolute path to that executable and pass `--stdio`.

With older ZIP and tar.gz builds, the server is under `resources/engine` in the extracted app folder.

From a local source checkout, you can use [Bun](https://bun.sh) instead. You’ll need the engine installed in the checkout or through the desktop app:

```sh
cd /path/to/abliterato
bun install
bun run server
# Abliterato server 1.0.0
#   http://127.0.0.1:4848  (MCP: http://127.0.0.1:4848/mcp, REST: http://127.0.0.1:4848/openapi.json)
```

The server accepts connections from your computer by default. It supports MCP (Streamable HTTP and stdio) and REST. If you only need to connect an assistant, skip to **Connect a client** below.

### Files and settings

Images are saved in `<home>/outputs/<run id>/`. On a Mac, `<home>` is `~/Library/Application Support/Abliterato`, or the repo directory for a developer checkout. Portable packages use `%APPDATA%\Abliterato` on Windows and `$XDG_CONFIG_HOME/Abliterato` (normally `~/.config/Abliterato`) on Linux. Only the Apple silicon engine can stay loaded between requests.

| Variable                  | Default     | Meaning                                                                                        |
| ------------------------- | ----------- | ---------------------------------------------------------------------------------------------- |
| `ABLITERATO_PORT`         | `4848`      | Port to listen on.                                                                             |
| `ABLITERATO_BIND`         | `127.0.0.1` | Address to bind. Anything but loopback requires `ABLITERATO_TOKEN`.                            |
| `ABLITERATO_TOKEN`        | unset       | When set, every request except `/`, `/mark.png` and `/v1/health` needs `Authorization: Bearer`. |
| `ABLITERATO_ALLOWED_HOSTS`| unset       | Extra `Host` values to accept (comma separated), e.g. `workstation.local` when bound to the LAN. |
| `ABIMG_HOME`              | auto        | Where the engine's runtime data lives (`.venv`, `models`, `outputs`).                          |

Stdio alternative (for clients that spawn a process instead of connecting to a URL):

```sh
bun run mcp:stdio          # from the repo
bun run /path/to/abliterato/server/src/stdio.ts
```

### How long things take

Measured on an M4 Pro with 48 GB. The first run after the engine was idle for 15 minutes adds 10-15 s to load the model.

| Job                                | Time per image |
| ---------------------------------- | -------------- |
| Generate, fast, 1024×1024 (default) | about 50 s     |
| Generate, fast, 768×768            | about 25 s     |
| Generate, hq (40 steps)            | about 7.5 min  |
| Edit, res 1024                     | about 75 s     |
| Edit, res 768                      | about 45 s     |

Sizes: `1024x1024`, `768x768`, `1152x864`, `864x1152`, `1344x768`, `768x1344`. The loaded model holds 25-40 GB of
unified memory and unloads after 15 idle minutes.

## Workflow for agents

1. `generate_image` with a prompt (and a size). By default the call waits for the result and streams progress
   notifications, so a fast image comes back in about a minute with the paths, REST URLs and resource URIs of the
   PNGs.
2. `get_image` to look at a result. It returns a downscaled JPEG (768 px by default) as inline image content, which is
   what you want in a conversation. Ask for `format: "png"` with a large `max_size` only when exact pixels matter.
3. `edit_image` to change an existing image by absolute path: "add round glasses, keep everything else". A folder input
   edits every image inside it; several files with `combine: "references"` make one image from all of them.
4. For hq images or many at once, call with `wait: false` and poll `get_job` (it long-polls with `timeout_s`). If any
   call times out, the job is still running: `get_job` with no arguments lists it.
5. `engine_status`, `engine_load` and `engine_unload` manage the model daemon. You do not need them to generate.

`uncensored: true` adds the uncensored LoRA. In fast mode that means scale 0.5 and softer images; it is best with
`quality: "hq"`.

## Connect a client

Every client below ends with the same check: list the tools and call `engine_status`. The HTTP endpoint is
`http://127.0.0.1:4848/mcp`; the server must be running (`bun run server`). The stdio form spawns the server itself and
needs absolute paths.

### Claude Code

```sh
claude mcp add --transport http abliterato http://127.0.0.1:4848/mcp
# or, without a running server (Claude Code spawns it):
claude mcp add abliterato -- bun run /path/to/abliterato/server/src/stdio.ts
```

Add `--scope user` to make it available in every project. Inside this repo, `.mcp.json` already registers the stdio
form for anyone who opens it with Claude Code.

Timeouts: Claude Code's per-call limit is `MCP_TOOL_TIMEOUT` (milliseconds, in Claude Code's own environment, about
28 hours when unset), and a per-server `timeout` field in `.mcp.json` overrides it. The defaults are long enough for hq
runs, so no change is needed; `wait: false` plus `get_job` is the safe path for very long batches regardless.

### Codex CLI

Stdio:

```sh
codex mcp add abliterato -- bun run /path/to/abliterato/server/src/stdio.ts
```

Or in `~/.codex/config.toml` (Streamable HTTP, no authentication needed on loopback):

```toml
[mcp_servers.abliterato]
url = "http://127.0.0.1:4848/mcp"
startup_timeout_sec = 20
tool_timeout_sec = 900
```

`tool_timeout_sec` defaults to 60, which is shorter than a 1024×1024 fast image; raise it as above or use
`wait: false`.

### Cursor

`~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "abliterato": { "url": "http://127.0.0.1:4848/mcp" }
  }
}
```

Stdio form: `{ "command": "bun", "args": ["run", "/path/to/abliterato/server/src/stdio.ts"] }`.

### Claude Desktop

`~/Library/Application Support/Claude/claude_desktop_config.json` (Claude menu → Settings → Developer → Edit Config).
Claude Desktop spawns the process without your shell's PATH, so use the absolute path to `bun` (`which bun`):

```json
{
  "mcpServers": {
    "abliterato": {
      "command": "/Users/you/.bun/bin/bun",
      "args": ["run", "/path/to/abliterato/server/src/stdio.ts"]
    }
  }
}
```

Quit and reopen Claude Desktop; the server appears under "Manage connectors". Logs: `~/Library/Logs/Claude/mcp-server-abliterato.log`.

### Gemini CLI

```sh
gemini mcp add --transport http abliterato http://127.0.0.1:4848/mcp
# stdio:
gemini mcp add abliterato bun run /path/to/abliterato/server/src/stdio.ts
```

Gemini's default request timeout is 600 000 ms; pass `--timeout 900000` for hq runs.

### Zed

`settings.json`:

```json
{
  "context_servers": {
    "abliterato": { "url": "http://127.0.0.1:4848/mcp" }
  }
}
```

or `{ "command": "bun", "args": ["run", "/path/to/abliterato/server/src/stdio.ts"] }`.

### Windsurf and others

Any client that supports Streamable HTTP can use `http://127.0.0.1:4848/mcp`; any client that spawns stdio servers can
run `bun run /path/to/abliterato/server/src/stdio.ts`. Windsurf's configuration moved under the Devin docs in 2026 and
the key names were not verified here; use its MCP settings UI and pick the matching transport.

### Ask your assistant to connect

Start the server, then paste this into an assistant that can change its own MCP settings:

> Connect to my running Abliterato server. Add `http://127.0.0.1:4848/mcp` as an MCP server named `abliterato` using Streamable HTTP. Check the connection with `engine_status`. If the server isn’t running, tell me before trying to make an image.

## REST quick start

The OpenAPI document is at `/openapi.json`; every operation names its MCP twin in `x-mcp-tool`.

```sh
# queue a job (202)
curl -s -X POST http://127.0.0.1:4848/v1/generate \
  -H 'content-type: application/json' \
  -d '{"prompt":"a red fox in snow, photo","size":"768x768"}'

# poll until done (wait= long-polls up to 120 s for a change)
curl -s "http://127.0.0.1:4848/v1/jobs/<id>?wait=60"

# the image, or a 512 px JPEG preview
curl -s -o fox.png "http://127.0.0.1:4848/v1/runs/<run_id>/images/seed_7.png"
curl -s -o fox.jpg "http://127.0.0.1:4848/v1/runs/<run_id>/images/seed_7.png?w=512"

# edit by path, or upload files
curl -s -X POST http://127.0.0.1:4848/v1/edit -H 'content-type: application/json' \
  -d '{"prompt":"add round tortoiseshell glasses, keep everything else","inputs":["/absolute/path/to/me.png"]}'
curl -s -X POST http://127.0.0.1:4848/v1/edit -F 'input={"prompt":"make it night"}' -F files=@photo.jpg

# library and engine
curl -s "http://127.0.0.1:4848/v1/runs?limit=10"
curl -s http://127.0.0.1:4848/v1/engine
curl -s -X POST http://127.0.0.1:4848/v1/engine/unload -H 'content-type: application/json' -d '{}'
```

Progress as server-sent events:

```sh
curl -N "http://127.0.0.1:4848/v1/jobs/<id>/events"
# event: snapshot   data: {full job}
# event: progress   data: {"type":"progress","done":1,"total":2,"eta":"50s",...}
# event: image      data: {"type":"image","image":{"name":"seed_7.png","url":"/v1/runs/.../seed_7.png",...}}
# event: end        data: {"type":"end","job":{...}}
```

Send `Last-Event-ID` to resume a stream. Errors are `{ "error": "...", "fields": { "size": "..." } }` with the usual
status codes (400 invalid input, 404 unknown job/run/image, 409 already finished, 413 too large, 415 wrong content type).

## Troubleshooting

- **403 "Host header is not allowed" / "Cross-origin requests are refused"**: the request came through a hostname the
  server does not know or from a browser page. Use `127.0.0.1`/`localhost`, or add the host to
  `ABLITERATO_ALLOWED_HOSTS`. The server never sends CORS headers on purpose.
- **401**: `ABLITERATO_TOKEN` is set; send `Authorization: Bearer <token>`.
- **The job sits in `waiting_for_engine`**: the daemon is finishing a run for someone else (the desktop app, or a job you
  cancelled). It picks up your job next.
- **`engine_status` says `stale`**: the engine code changed since the daemon started; the next run restarts it (adds
  the model load).
- **"no images were produced"**: the engine's own reason is in `errors` and `failures` (unreadable input, out of
  memory). Try `768x768` or `res: 768`.
- **Runs appear in the desktop app**: expected, both write to the same `outputs/` folder. Deleting a run in the app
  moves it to the Trash; the server then reports it as missing.
