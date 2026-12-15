# Abliterato

**Local and Unrestricted Personal Agents**

Created by [Paraworks LLC](https://paraworks.co). Support: [support@paraworks.co](mailto:support@paraworks.co).
The first-party software is licensed under [GPL version 3 only](LICENSE). You may build, modify, sell and redistribute it under those terms. Model weights have separate licenses. See [licensing and third-party notices](NOTICES.md), especially before offering image generation commercially.

The 2.0 desktop workspace lets you chat with local models, make and revise pictures in the same conversation, and give an agent work to do with your files and apps. Review proposed changes, leave tasks running in the background, and return to their results. Sign in on the website to download. The installed app runs without an account, cloud inference or telemetry. Version 2.0 extends the image generation and editing already available in Abliterato 1.x.

Image generation and editing use [Qwen-Image-2.1](https://huggingface.co/Qwen/Qwen-Image-2.1) and an abliterated text encoder. macOS requires Apple silicon and uses MLX. The Windows x64 and Linux x64 build targets use
a local stable-diffusion.cpp CPU backend, GGUF weights and a bundled runtime. The site
lists a binary only after it has been published; a build target is not a released download.

- [Website](https://abliterato.com), [published downloads](https://abliterato.com/downloads.json), [changelog](https://abliterato.com/changelog)
- Agents and scripts: [docs/agents.md](docs/agents.md) (local MCP + REST server)
- Building and testing: [docs/release.md](docs/release.md)

## What is in this repo

| Path              | What it is                                                                                                       |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| `abimg`, `lib/`   | The engine: Python CLI + unix-socket daemon over [mflux](https://github.com/mflux-community/mflux) (MLX/Metal)    |
| `app/`            | The desktop workspace (Electron): chats, local workers, approvals, schedules, image studio, Setup and packaging |
| `server/`         | Local MCP + REST server on `127.0.0.1:4848` so agents can generate and edit images (`bun run server`)            |
| `web/`            | The landing page, pre-rendered by Bun                                                      |
| `brand/`          | The mark and icon build (`bun run brand`)                                                                        |
| `docs/`           | Agent setup and local build guides                                                                            |
| `bench/`          | Benchmarks and the network audit scripts                                                                         |

Runtime data lives in **`ABIMG_HOME`**. Setup shows the location: the checkout for development, `%APPDATA%\Abliterato` on Windows, `~/.config/Abliterato` on Linux (or `$XDG_CONFIG_HOME/Abliterato`), and `~/Library/Application Support/Abliterato` on macOS.

## Install (users)

Choose a package from [downloads by operating system](https://abliterato.com/#downloads). Use an email link, Google or Discord to sign in or create a download account. In a checkout, `bun run dev` also serves versioned archives from `app/dist/local-downloads/` after sign-in.

| Platform | Open the app |
| --- | --- |
| Windows x64 | Open the `.exe` installer, then choose Abliterato from Start. For an older ZIP, extract it first and open `Abliterato.exe`. |
| Linux x64 | Open the `.deb` with the Debian or Ubuntu package manager, then choose Abliterato from Applications. For an older tar.gz, extract it and run `./Abliterato` from the extracted folder. |
| macOS (Apple silicon only) | Open the DMG, drag Abliterato to Applications, then open it. |

Keep the extracted executable and its resources together. The x64 packages use the CPU and require AVX2 and FMA. Setup checks memory and free space before downloading any weights. Allow about 20 GB free for x64 and 45 GB for Apple silicon. The image models are about 13 GB and 35 GB respectively. Downloads resume and are verified; chat and image work then run locally.

On an x64 Linux desktop without a DEB package manager, the same download contains the relocatable application. In an empty folder, run `ar p /path/to/Abliterato.deb data.tar.xz | tar -xJf - ./opt/abliterato`, then open `./opt/abliterato/Abliterato`. As with the older tarball, portable use needs Electron's system libraries and user-namespace sandbox support.

**macOS command-line installer:**

```sh
curl -fsSL https://abliterato.com/install.sh | bash
```

The script (`web/public/install.sh`) checks the Mac, uses the signed-in browser download from Downloads (or `ABLITERATO_DMG`), verifies it against the release's
SHA-256 in the publisher’s download manifest, copies the app to `/Applications` without sudo and opens it. It ends with
`ABLITERATO_INSTALL_OK <path>`, or a line starting `error:` and a non-zero exit. `ABLITERATO_NO_OPEN=1` skips opening
the app; `ABLITERATO_APP_DIR` picks another folder. Running it again updates the app.

If macOS cannot verify an unnotarized download, press Done and open System Settings → Privacy & Security → **Open Anyway**.

## Develop

Use Bun for the workspace. For a model-free check, install dependencies and follow [the build and test guide](docs/release.md).

For the Apple silicon MLX engine, the checkout setup is:

```sh
bun install                        # JS workspaces: app, web, server
bun run --cwd app fetch:runtime    # uv + CPython 3.13 + the wheelhouse into app/vendor (gitignored)
./setup.sh                         # creates .venv from lib/requirements.lock (offline from the wheelhouse)
./download.sh                      # models + LoRAs from lib/models.json (~35 GB, one time)
./abimg "a red fox in snow, photo" --size 768x768   # first image
./abimg gui                        # the desktop app (packaged build if present, else the dev app)
bun run server                     # MCP + REST on http://127.0.0.1:4848
bun run dev                        # landing page with hot reload
bun run check                      # static checks and the full suite, including Electron and browser journeys
```

### The CLI

```sh
./abimg "a photorealistic portrait of a woman in a Paris cafe, morning light"   # fast default: 4 steps, ~50 s at 1 MP
./abimg "..." --hq                                                              # 40 steps, ~7.5 min
./abimg "a red fox in snow" --size 1344x768 --seed 7 -n 4                       # 4 images, seeds 7..10
./abimg "..." --size 768x768                                                     # draft, ~25 s
./abimg "..." -u                                                                 # + the uncensored DiT LoRA

./abimg edit photo.png "add round tortoiseshell glasses, keep everything else unchanged"
./abimg edit photo.png "change the background to a snowy street at night" --res 768
./abimg edit person.png outfit.png "the person from image 1 wearing the jacket from image 2"
./abimg edit ~/pics "make it a watercolor painting"            # a directory = one edit per image
./abimg edit a.png b.png c.png --each "..."                    # batch over listed files
./abimg "make it a watercolor painting" -i photo.png --strength 0.7
./abimg edit photo.png "replace the cup with a glass of wine" --mask mask.png

./abimg serve    # keep the model loaded (unix socket daemon, exits after 15 idle minutes)
./abimg status
./abimg stop     # frees the 25-40 GB the loaded model holds
./abimg --help
```

Every run writes `outputs/YYYYmmdd-HHMMSS/` with the images and a `run.json` (command, prompt, settings, seeds,
sources, timings, failures). Generations are `seed_<N>.png`, edits `<source>_edit.png`. `-o FILE.png` writes one file,
`-o DIR/` uses that folder. Each PNG also carries its prompt and settings in its metadata.

Sizes: 1024x1024, 768x768, 1152x864, 864x1152, 1344x768, 768x1344. Options: `-q 8` (default DiT quantization; `none`
= bf16), `--lora PATH SCALE` (repeatable), `-g X --neg "..."` (true CFG), `--no-daemon`, `--turbo8`.

### The desktop app

After first-run setup, the app opens to a conversation. Ask a question, attach a picture or text file, or ask for a new picture. **Media & Files** in the chat header collects sent attachments, generated images and recorded file outputs for that conversation. Click an item to preview it, browse in full screen, save an original copy, or jump to its message. Use **Select** to save several files to one folder. **Edit This Image** returns a picture to the composer. The layout follows ChatGPT's desktop app: a collapsible sidebar with search, the chat choice at the top left, and one rounded composer that sits in the middle of an empty chat.

- **First run:** The app downloads the smallest chat option in the catalog first (Qwen3 4B, about 2.5 GB) and checks that it can answer a short prompt without going online. The workspace stays closed until that check succeeds; a downloaded file alone is not enough. While the small option downloads, the app offers the largest chat choice that fits the computer and the picture files; accept to download those in the background, one after another. The choice resumes on the next launch unless paused. Nothing downloads before the person starts it. The same screen is under **Settings › Open Downloads**. On macOS, choosing an app for the first time opens a guide that takes the person to the right System Settings pane and notices the switch by itself.
- **Computer meters:** Under the model pickers, the chat shows memory in use, processor load and free disk space where the models live, read from the operating system every two seconds while visible. Graphics processor load is not shown.
- **Appearance:** **Settings › Appearance** follows the system, or holds light or dark.
- **Models:** Chat and image choices are independent and saved per conversation. Automatic picks the highest-ranked installed chat option within the memory recommendation and prefers the vision model for an attached picture. Apple silicon Setup's existing Qwen3-VL 8B Heretic weights support both chat and image understanding; no second download is needed. The portable engine's installed GGUF encoder can run text chat. Optional Huihui 27B, 9B and 4B GGUF downloads are pinned in `app/src/workspace/catalog.json`, or choose a local GGUF with a supported chat template. The image picker offers Qwen-Image 2.1 Heretic, its Omni fine-tune and compatible local model folders. The image model’s non-commercial license still applies; models vary in quality and capabilities.
- **Starting chat:** The workspace opens only after the small starter option answers a short offline check. The check stays out of the conversation. If its files are damaged, Abliterato checks them and downloads a fresh copy before letting someone in.
- **Conversation formatting:** Messages, replies and task updates use GitHub-flavored Markdown, including while a reply is being written. Code, lists and tables stay formatted when you reopen a chat. Selecting a web link copies its address; web links and embedded images never make a browser request.
- **Sending while busy:** As in OpenCode, a message sent while the assistant is working steers it: it joins the conversation and is read at the next step. Send Later (Option or Alt with Enter) queues it for when the task finishes; queued messages show above the message field and can be removed.
- **Storage:** The first-run screen and **Settings › Storage** show the folder that holds everything Abliterato saves, with Change Location. Choosing a folder restarts the app there and starts fresh; files in the old folder are not moved. The choice is one line in `location.json` at the default location, which the MCP and REST server also reads.
- **One empty chat:** New Chat returns to the empty chat when there is one, and an empty chat is deleted without a confirmation.
- **Self-repair:** If the chat files will not open, the app switches to another installed chat option, or checks the files and downloads them again, and carries on with the same request.
- **Plan mode:** Select **Plan** in the composer to inspect connected files or apps, ask questions and draft steps before acting. Public web reads still need your approval. Edit the draft directly with **Edit Plan** or ask for a revision in chat. **Start This Plan** runs the revision on the card, tracks steps and keeps the usual file, app and internet approvals. Helpers inherit Plan restrictions. Routines in this chat wait until you leave Plan; switching modes alone never starts a draft.
- **Goals:** Plans show what should be true when the work is finished, alongside the steps to get there. Starting the plan tracks those goals. A chat request with several outcomes gets goals automatically and starts without a planning step. Expand **Goals** above the message box to see the result behind a checkmark. You can edit the goals or reply to a blocker in the same chat.
- **Routines:** Ask in chat for something to happen later or regularly. The assistant proposes a routine with its `create_routine` tool; approving it once starts it and turns on background work. `stop_routine` ends it without approval, and Settings has Stop Routine. There is no schedule form.
- **Plain words:** The app avoids technical terms. Chat choices are named Quick, Balanced, Most capable and Sees pictures (the catalog keeps the real names in `detail`), and the technical names, formats and licenses appear only in info buttons and under Settings › Advanced.
- **Tools:** Making and editing pictures are tools the chat model calls; there is no separate image mode. The model is told about every tool (pictures, schedules, files, app controls). A file or app tool used before the person has chosen a folder or app stops with a request to choose one. After you approve a file, app or web tool once, its next eligible review offers **Approve All**. That tool can then run in this chat and its helpers without asking again. New chats and forks start without that permission. Independent `web_request` calls can share one review showing each method, address and anything being sent. The numbered approval button runs only the listed requests; **Approve All** also allows future requests, including sending data to other public sites. Plan and goal work still ask before going online. It can also work in a web browser you choose as a connected app.
- **Files and apps:** Choose a folder in **Settings**. The agent can search filenames, list folders, read short UTF-8 files, draft edits, copy or move files, make folders and send individual files to Trash. Approve the specific proposed change; a file that changed since review must be reviewed again. Choose a running app to inspect controls, press a button or set a text field. macOS uses Accessibility, Windows uses UI Automation, and Linux uses the desktop accessibility bus (system Python 3, PyGObject and AT-SPI). Secure fields and controls an app does not expose aren’t available. App grants expire on restart. These tools are private to the desktop, not remote server endpoints.
- **Background:** Enable **Keep working when I close the window** for a menu-bar/tray worker. Switch chats or close the window during a task; reopen it to review progress and results. **Pause** waits at the next safe step; **Stop** stops the task and its helpers. Long work resumes after an unexpected restart up to three times. If Abliterato was interrupted while carrying out an approved action, it says the outcome is uncertain and never repeats that action automatically. Pending approvals remain visible after a restart and are checked again when applied. A sleeping computer catches up once when awake. **Quit** and **Stop All Tasks** stop running work. Ask in chat to start a routine; there is no schedule form.
- **Private computer:** Open **Computer** in the chat header, then **Start Computer**. This optional feature uses a local Docker daemon running Linux containers. Build the image once with `docker build -t abliterato-computer:1 app/computer` from the checkout, or use **Save Setup File** in the app. That build downloads Chromium and its dependencies; the app never pulls an image. **Open Folder** lets you put pages and inputs in this chat’s workspace and retrieve its outputs. For example, put `form.html` there and ask “Open form.html on your computer and fill in the form.” Watch the browser and command output, use **Take Control** for a field you want to fill yourself, then **Hand Back**. Human keystrokes and screen images are not written to chat. Page text visible after handback is available to the assistant.
- The private browser and shell have no outbound network access. For a public page the assistant can request **one HTML document** through the existing web approval and VPN check. That copy cannot load scripts, fetch page assets or submit a form; opening another address asks again. Shell commands run for up to ten minutes, see only the private workspace as a writable host mount, and cannot read the browser profile. Files and browser storage survive restarts; after restarting the app the browser opens at its workspace home. Disconnect keeps the files; deleting the chat removes them. Helpers, routines, forks and remote clients do not inherit the computer.
- **Helpers:** For work with several substantial independent parts, the assistant can start up to three helpers at once (eight per request). They get their own conversation, can use only the folder and app already chosen for that chat, and yield the single local AI between steps so your messages come first. Results return to the main chat automatically. A helper that wants to change a file, act in an app or go online pauses for your approval in the main chat. Helpers cannot grant themselves access, start routines or delegate more work. Open a helper to read its conversation; it is read-only.
- **Storage:** Chats, helper conversations, approvals, task progress and schedules are in `ABIMG_HOME/workspace-data/workspace.sqlite`; attached copies are stored beside it. Delete Chat removes the chat and its helpers, attachments, transcripts, undo copies and generated image runs. The confirmation lists unchanged files the chat created in the currently connected folder; confirming moves those files to Trash (Recycle Bin on Windows). Original inputs, pre-existing or subsequently changed files, explicit exports and artifacts still used by another chat are kept. Show in Folder writes `workspace-data/attachments/<chat id>/Chat.md`. No cloud backup or sync is performed by Abliterato.

```sh
python3 app/scripts/build-workspace.py  # native workers; requires CMake and a C/C++ compiler
bun run --cwd app start            # dev app against the checkout's runtime
bun run dev:app                    # the same app in watch mode: live restyle, reload and restart on save
bun run dev:app --fresh            # watch mode as a real first run: an empty scratch home and the real downloads
bun run dev:app --fresh --demo     # the same screens with small stand-in downloads and a stand-in chat helper
bun run test:e2e:desktop           # model-free workspace journeys in real Electron
bun run package                    # app/dist/Abliterato.app (ad-hoc signed unless Developer ID env vars are set)
bun run --cwd app dmg              # macOS: versioned disk image
bun run qualify app/dist/Abliterato-2.0.0-macos-arm64.dmg  # use the matching version and target
ABIMG_HOME=$PWD python3 app/test/verify_packaged.py   # the packaged app: a real picture and an edit of it, in a chat
ABIMG_HOME=$PWD bun app/test/workspace-smoke.js       # Apple silicon: real chat, background draw/edit, reopen
```

In packaged builds, Setup uses the bundled CPU engine on x64 or runs Python and MLX directly from the app on Apple silicon. Only the model files are downloaded. The platform manifest pins revisions and hashes. State lives in `ABIMG_HOME/runtime.json`, including which downloads were chosen at first run.

### The server

`bun run server` starts MCP (Streamable HTTP at `/mcp`, stdio via `bun run mcp:stdio`) and REST (`/v1/*`,
`/openapi.json`) on `127.0.0.1:4848`. Tools: `generate_image`, `edit_image`, `get_job`, `cancel_job`, `list_runs`,
`get_run`, `get_image`, `engine_status`, `engine_load`, `engine_unload`. Jobs run one at a time with progress; images
are written to the same `outputs/` the app shows. Setup for Claude Code, Codex, Cursor, Claude Desktop, Gemini CLI and
Zed is in [docs/agents.md](docs/agents.md). Tests: `bun test server/tests`.

### The landing page

`web/` is React 19 pre-rendered to static HTML by `web/build.ts` (Tailwind v4, self-hosted fonts, strict content security policy). `/#downloads` lists builds by operating system; the legacy `/download` route keeps working for existing scripts. `/changelog`
reads `web/public/changelog.json` at build time; `/agents` renders `docs/agents.md`.
See [web/README.md](web/README.md).

## Models

The portable targets use `lib/models-portable.json` (12.75 GB including the abliterated Q4 text encoder, its vision
projector, Q4 diffusion model, matching VAE, and adapters). The main-process downloader enforces the same Hugging Face
allowlist, pinned revisions, checksums and resume behavior. The native library runs inside the guarded engine process.
CPU jobs keep the context for successive outputs in one request; the MLX keep-loaded daemon is Apple-silicon-only.
CPU builds use their installed Q4 weights rather than MLX's configurable quantization. PNG, JPEG, WebP, BMP and TIFF
are accepted; HEIC conversion uses macOS on the MLX path. The M4 measurements below do not apply to CPU builds.

| Part                                  | Source                                                                                                                        | Notes                                                                  |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Image model (7.1B DiT) + VAE          | [Qwen/Qwen-Image-2.1](https://huggingface.co/Qwen/Qwen-Image-2.1)                                                             | one model for text-to-image and editing; Qwen Research License (non-commercial) |
| Text/vision encoder, abliterated      | [pottokao/Qwen-Image-2.1-Text-Encoder-Heretic](https://huggingface.co/pottokao/Qwen-Image-2.1-Text-Encoder-Heretic)          | Heretic directional ablation; two legacy config keys added for mflux   |
| Default 4-step LoRA                   | [lightx2v/Qwen-Image-2.1-Lightning-v2-RL](https://huggingface.co/lightx2v/Qwen-Image-2.1-Lightning-v2-RL)                    | fast mode                                                              |
| `--turbo8` LoRA                       | [Comfy-Org/Qwen-Image-2.1](https://huggingface.co/Comfy-Org/Qwen-Image-2.1)                                                   | re-keyed at setup                                                      |
| Optional uncensored DiT LoRA (`-u`)   | [chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1](https://huggingface.co/chatrlabs/Qwen-Image-2.1-Uncensored-Omni-LoRA-v0.1) | scale 0.5 in fast mode, 1.0 with `--hq`                               |
| Runtime                               | [mflux](https://github.com/mflux-community/mflux) 0.24 on MLX                                                                 | `lib/abimg_engine.py` adds the Lightning LoRA key mapping and scheduler |

The manifest with pinned revisions and hashes is `lib/models.json` (34.9 GB). In an image model the text encoder only
produces embeddings, so abliteration removes the refusal direction from them; the stock pipeline has no safety filter,
and the optional LoRA addresses content the DiT never learned.

## Speed (M4 Pro, 48 GB, 1024², seed 42)

| Config                           | Time   | Peak memory | Notes                                  |
| -------------------------------- | ------ | ----------- | -------------------------------------- |
| default: Lightning v2-RL, 4 steps | ~50 s  | 39 GB       | very close to the 40-step reference     |
| `--size 768x768`                 | ~25 s  | 33 GB       | draft                                  |
| `--hq` (40 steps)                | ~7.5 min | 20 GB     | reference quality                      |
| edit, `--res 1024`               | ~72 s  | 27 GB       | `--res 768`: ~42 s                      |

For a cold CLI image job, add 10-15 s for Python startup and model loading. In the desktop app, **Settings › Pictures › Quality › Draft** uses the four-step model at 768×768 for generation and a 768-pixel resolution budget for edits. **Fast** remains the default at 1024.

The desktop keeps the selected chat model loaded between replies. Matching text in the same conversation can reuse its evaluated prefix; a vision request processes its pictures afresh. On Apple silicon, consecutive compatible picture jobs can also reuse their model. Switching between chat and pictures releases the previous worker. Stop cancels active inference, and an idle worker releases its memory after two minutes or sooner when available memory is low.

## Privacy and offline

- The engine never touches the network: the `abimg` wrapper exports the offline environment and `lib/offline.py`
  installs a socket guard that raises on any non-unix connection or non-localhost DNS lookup. Weights load only from
  local paths; a missing file is an error, never a download.
- The desktop app maps DNS to nothing, cancels every request except its own `app://` and `img://` schemes, uses a
  closed CSP and a sandboxed renderer, and has no auto-update, crash reporting or telemetry. Two pieces of code in the
  main process go online, and nothing else does: the model downloader, which talks only to `huggingface.co` and
  `*.hf.co`, and the assistant's `web_request` tool, which checks every proposed request against the chat’s approval
  settings. Requests that need approval can be reviewed together. The tool refuses addresses on this computer or the
  local network, sends no cookies, and cannot be used by a routine. With **Settings › Internet › Only go online
  through a VPN**, both wait until this computer's default route goes through a VPN and stop if it drops; the app
  cannot tell which VPN is in use.
- The server binds loopback, validates `Host` and `Origin`, sends no CORS headers and makes no outbound requests.
- Verified 2026-11-04: `bench/netcheck/app_netcheck.sh` (lsof + nettop over the app's process tree during a
  generation) found 0 internet sockets and 0 flows; generations and edits also complete unchanged inside
  `sandbox-exec -f bench/netcheck/no-network.sb`, which denies all IP traffic.

## Troubleshooting

- Every run's command, output and exit code is in `ABIMG_HOME/userdata/Abliterato.log` (packaged) or
  `app/.userdata/Abliterato.log` (dev); a failed run shows its error above the Generate button.
- The daemon reports a code version (hash of `lib/*.py`); the app, the CLI and the server restart a daemon that runs
  older code (`./abimg status` shows `stale`).
- `./setup.sh` refuses to overwrite an existing `.venv`; move it away first. A venv must never be moved after creation.
- Generation needs 25-40 GB of free unified memory; below 32 GB expect swapping, use `--size 768x768`.
