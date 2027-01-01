<p align="center">
  <img src="web/public/icon.svg" width="96" alt="Patzer" />
</p>

<h1 align="center">Patzer</h1>

<p align="center">
  <b>Your private Chess.com.</b> Self-hosted, AI-coached, family-friendly.<br/>
  Stockfish + your own LLM (Ollama, LM Studio or vLLM), in one Docker container.
</p>

<p align="center">
  <a href="https://codespaces.new/SikamikanikoBG/patzer?quickstart=1">
    <img src="https://github.com/codespaces/badge.svg" alt="Open in GitHub Codespaces" height="32"/>
  </a>
</p>

<p align="center">
  <a href="https://github.com/SikamikanikoBG/patzer/releases"><img src="https://img.shields.io/github/v/release/SikamikanikoBG/patzer?style=flat-square" alt="release"/></a>
  <a href="https://github.com/SikamikanikoBG/patzer/pkgs/container/patzer"><img src="https://img.shields.io/badge/ghcr.io-patzer-2496ed?style=flat-square&logo=docker&logoColor=white" alt="GHCR"/></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/SikamikanikoBG/patzer?style=flat-square" alt="MIT"/></a>
  <a href="https://github.com/SikamikanikoBG/patzer/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/SikamikanikoBG/patzer/ci.yml?style=flat-square&label=CI" alt="CI"/></a>
  <a href="https://github.com/SikamikanikoBG/patzer/stargazers"><img src="https://img.shields.io/github/stars/SikamikanikoBG/patzer?style=flat-square" alt="stars"/></a>
  <a href="https://discord.gg/2BSadFgTfS"><img src="https://img.shields.io/discord/1586688668079231066?style=flat-square&logo=discord&logoColor=white&label=Discord&color=5865F2" alt="Discord"/></a>
  <a href="https://www.opensourcealternatives.to"><img src="https://www.opensourcealternatives.to/badge-osa.svg" alt="As seen on Open Source Alternatives" width="270" height="20"/></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/analyzer-dark.webp">
    <img src="docs/screenshots/analyzer.webp" width="960" alt="Patzer Game Review: the coach beside a big board on the queen sacrifice of the Opera Game"/>
  </picture>
  <br/>
  <sub><b>Game Review</b> — every move classified, and a coach who walks you through the moments that decided the game. <i>Demo accounts, Morphy's Opera Game.</i></sub>
</p>

## Why Patzer

- **Your games stay home.** Single Docker container on a Pi / NAS / old laptop. No cloud, no telemetry, no upsell.
- **Bring your own LLM.** The AI coach runs against your own [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) or [vLLM](https://docs.vllm.ai) host. The coach teaches, but never analyses: Stockfish, chess.js and your own game history work out the facts server-side, so a small local model can't hallucinate moves or pieces.
- **Feels familiar, nothing locked.** Boards, pieces, bots, stats, puzzles and Game Review work the way online players expect, and there is no premium tier.
- **Made for a household, not a stadium.** Multi-user with admin console, per-profile language, kid-mode blunder warnings, "horsey" piece names for the youngest profiles.

## What it is

Patzer is a tiny, self-hosted take on the Chess.com / Lichess workflow you actually use:

- **Game Review** — pull your public Chess.com or Lichess games (or paste a PGN; Chess.com games can sync on their own), analyze with bundled Stockfish, get chess.com-style classifications (Brilliant / Great / Best / Excellent / Good / Book / Inaccuracy / Mistake / Miss / Blunder), accuracy %, estimated Elo, eval graph, key moments, top engine lines, a "What's the threat?" probe, and master-game statistics for the position. The board plays along while the engine works.
- **Play vs Bot** — 15 bots with a face, a rating (250 to 2350) and a style of their own, or plain Stockfish at seven levels (Kid → Stockfish max). All standard time controls, up to six premoves shown on the board, kid-mode blunder warnings.
- **Play vs Friend** — real-time PvP between profiles on the same server over WebSocket, with draw offers, takebacks and one-click rematch. Playing across the internet is a tunnel away — see the [FAQ](docs/FAQ.md#can-i-play-a-friend-who-lives-somewhere-else).
- **Profile & stats** — rating cards with their curves, streaks and awards; your games with the final position, both ratings and how each one ended, as a list or a grid; and your accuracy in openings, tactics, strategy and endgames for each time control and period.
- **Players** — a directory of everyone on your server with a rating leaderboard, live presence, public profiles, your head-to-head, challenge-from-profile, and a "missed invitations" rail.
- **AI Coach (your LLM)** — point at any [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) or [vLLM](https://docs.vllm.ai) host (or, if you have no GPU to spare, the hosted DeepSeek or [Google AI Studio](https://aistudio.google.com/) Gemini API, or any model on [OpenRouter](https://openrouter.ai)). A coach, not a commentator: it explains *why* a move works or fails (what it allows, hangs or wins, and the opponent's best answer), shows the better move and other good ones with what they achieve, connects the mistake to your own recent games ("4 of your last 10 games: leaving a piece unprotected", your weakest phase, positions you missed in the opening trainer) and links a matching Learn lesson. Hints point you at what matters without giving the move away. It never contradicts the engine: an answer that praises a mistake is caught before you see it. Audience-tuned for Kid / Beginner / Intermediate / Advanced.
- **Puzzles** — 4,000 puzzles from the Lichess database with a rating of your own, a puzzle of the day with a streak, and positions from your own games where you went wrong. The same coach explains them.
- **Scout** — look up a Chess.com or Lichess player before you meet them: what they play, where they go wrong, and a bot that plays like them to practise against.
- **Lab** — a sandbox board for open-ended analysis, laid out like Game Review: set a position from a FEN, a PGN or a picture of a board, get the evaluation bar and Stockfish's top lines at the depth you choose, or analyse a whole game — from Game Review or from any position — to its end, in the background, the board following the engine. Your own tries and the engine's alternatives become side lines, shown apart with where they leave the game, which stays the main line; every analysis is remembered while the tab is open.
- **Your board** — 17 boards and 14 piece sets, six of them 3D, two sound sets, light and dark, and whole-app Pixel and Heroes themes. Switches for auto-queen, move confirmation, focus mode, the evaluation bar and more.
- **Family-ready** — multi-user with admin console, open / invite-only / closed sign-up, per-profile language, kid-mode blunder warnings, "horsey" piece names for the youngest profiles.
- **Single sign-on (optional)** — sign in with Authentik, Keycloak or any other OpenID Connect provider: SSO next to passwords or SSO only, admins chosen by a provider group, automatic accounts, and a logout that ends the provider session too. See [docs/OIDC.md](docs/OIDC.md).
- **Learn (beta)** — 71 interactive lessons in four levels, from how the pieces move to tactics, mating patterns and endgames. Stars and progress per profile; kids get the same lessons as a map of worlds ([Kids mode](#kids-mode)).
- **Opening trainer (beta)** — drill 16 built-in main lines or any line from your own repertoire; the moves you miss come back in a daily review queue.
- **Multilingual** — English, Bulgarian, Spanish, German, Russian, Ukrainian, French, Arabic and Persian out of the box, UI *and* coach prompts. Adding a language is one table entry per file — see CONTRIBUTING.
- **Self-hosted, single container** — runs on a Pi, a NAS, an old laptop. Your games never leave home.
- **Phone-friendly** — full-width board, sticky action bar and a swipe-up move list on small screens.
- **Tells you when it's stale** — a self-hosted app can't update itself, but Patzer checks GitHub every six hours and shows a one-line notice when a newer release is out, so you know to pull. Sends nothing about you; switch it off in *Admin → System*.

## Kids mode

Set a profile's level to **Kid** (in *Settings*, or when an admin creates the account) and Patzer changes for that child only:

<table>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/kids-map.webp" alt="Learn for kids: a map of worlds with lessons, stars and stickers"/>
<br/><sub><b>A map, not a course list</b> — every course is a world with a path of lessons. The coach waits at the next one.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/kids-lesson.webp" alt="A kids lesson about how the knight moves"/>
<br/><sub><b>Short and simple</b> — bigger text, simpler words, and every step can be read aloud.</sub>
</td>
</tr>
</table>

- **Stars and stickers** — up to three stars a lesson, and a sticker for finishing a world.
- **Read to me** — for children who don't read yet, in the device's voice or [one you set up](docs/TTS.md), Bulgarian included.
- **Help that comes by itself** — after two wrong tries the lesson shows which piece or square to look at.
- **Kinder games** — a warning before a blunder, and a coach who talks to a child.
- **Nothing locked** — the same lessons and stars as for everyone else, in any order.

## Screenshots

<table>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/home.webp" alt="Home page"/>
<br/><sub><b>Home</b> — start a game, today's puzzle, the next lesson and your last game, one click away.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/play.webp" alt="Choosing a bot to play against"/>
<br/><sub><b>Play</b> — 15 bots from 250 to 2350, plain Stockfish levels, or a friend on your server.</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/game.webp" alt="A game against a bot"/>
<br/><sub><b>The game</b> — a board that fills the screen, clocks beside it, everything else out of the way.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/profile.webp" alt="Player profile with rating curves and recent games"/>
<br/><sub><b>Profile</b> — ratings and their curves, streaks, your theme and your last games.</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/games.webp" alt="List of games with final positions"/>
<br/><sub><b>Your games</b> — from Chess.com, Lichess, bots and friends, searchable, each with its final position.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/stats.webp" alt="Statistics by time control"/>
<br/><sub><b>Stats</b> — openings, tactics, strategy and endgames, for each time control and period.</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/puzzles.webp" alt="A chess puzzle with the coach"/>
<br/><sub><b>Puzzles</b> — rated, by theme, with hints and the coach's explanation.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/learn.webp" alt="Interactive lessons"/>
<br/><sub><b>Learn</b> — 71 interactive lessons in four levels, with stars to collect.</sub>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/settings.webp" alt="Choosing a piece set with a live preview"/>
<br/><sub><b>Settings</b> — boards and piece sets with a live preview, all open.</sub>
</td>
<td width="50%" valign="top">
<img width="100%" src="docs/screenshots/players.webp" alt="Players directory"/>
<br/><sub><b>Players</b> — everyone on your server by rating, with live presence.</sub>
</td>
</tr>
</table>

On a phone:

<p align="center"><img width="100%" src="docs/screenshots/phone.webp" alt="Patzer on a phone: home, Game Review, a puzzle and the games list"/></p>

Light, dark or automatic, per profile.

<sub>All screenshots use anonymized demo data — no real accounts or hostnames.</sub>

## First run in five minutes

Pick **one** of these. The Docker options open <http://localhost:8800>; the Codespaces option opens in your browser. Either way, the first visit walks you through a setup wizard.

**Try it in your browser**

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/SikamikanikoBG/patzer?quickstart=1)

Spins up a temporary Codespace with Patzer + Stockfish pre-installed. Wait ~60 seconds for `npm install` + dev server to start, then click the forwarded port labelled *"Patzer (Vite dev — open this)"*. You get the full app **except** the AI Coach narration (which needs an Ollama host on your network — see below).

**`docker run`**

```bash
docker run -d \
  -p 8800:8800 \
  -v patzer-data:/app/data \
  --name patzer \
  ghcr.io/sikamikanikobg/patzer:latest
```

**`docker compose`**

```yaml
services:
  patzer:
    image: ghcr.io/sikamikanikobg/patzer:latest
    container_name: patzer
    restart: unless-stopped
    ports:
      - "8800:8800"
    volumes:
      - patzer-data:/app/data
volumes:
  patzer-data:
```

**`nix run` (no Docker required)**

```bash
nix run github:SikamikanikoBG/patzer
```

Or from a local clone: `nix run`. Stockfish and Node.js are provisioned automatically. Full guide: [docs/NIX.md](docs/NIX.md).

> **What works without any extras:** play vs Stockfish, play vs friend on the same server,
> move classification, accuracy %, eval graph, opening detection. The setup wizard takes you
> straight to a working board.
>
> **What needs an LLM:** the AI Coach commentary voice. Until you point Patzer at an Ollama, LM Studio or
> vLLM host, the *Coach* panel just shows the engine facts in plain text.
>
> **What needs a Chess.com or Lichess username:** importing your public games for review. Without it
> you can still load PGNs by paste or play live and review from the move list.

You'll want, optionally:

- **For the AI Coach:** an [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) or [vLLM](https://docs.vllm.ai) server reachable from the Patzer container (pick the provider in *Admin → System*). The wizard validates the URL and lists available models for you. Patzer accepts loopback / RFC1918 / `*.local` / `host.docker.internal` Ollama/LM Studio hosts only — public-Internet model proxies aren't supported here. The hosted exceptions are DeepSeek, Google AI Studio (Gemini) and OpenRouter, which you opt into with an API key in *Admin → System*.
- **For Game Review on your own games:** a Chess.com and/or Lichess username (entered later in *Settings*).

To use a different host port, run with `-p 9000:8800` (or set `HOST_PORT=9000` if you're using `docker compose`).

If you're terminating TLS at a reverse proxy, set `COOKIE_SECURE=true` in the container's environment so session cookies aren't shipped over plaintext HTTP.

Running Patzer for yourself alone, on a box only your home network or VPN can reach? `AUTH_MODE=none` turns sign-in off: after the setup wizard, every visitor is the admin it created, with no login screen. Tell it the address you open it at, with `PUBLIC_BASE_URL` or `ALLOWED_HOSTS` (e.g. `ALLOWED_HOSTS=192.168.1.10:8800,chess.lan`); without one, sign-in stays on. Patzer then refuses any request for another host name, and any WebSocket opened by another website, so a web page you visit can't act as you, even by pointing its own domain at your server (DNS rebinding). Behind a reverse proxy, the proxy must pass the original `Host` header through. It is ignored when SSO is configured.

What `AUTH_MODE=none` does **not** protect against:

- **Anyone who can reach the server is the admin**: every device on your Wi-Fi, guests included, and anything on it that is compromised. They can read and delete every game, change Admin → System (including AI provider keys) and create accounts. Never expose it to the Internet, not even behind a port forward "just for a while".
- **Other people in your household.** There is one account; everyone using it shares the games, ratings and settings.
- **Plain HTTP on your network.** Nothing is encrypted unless you put TLS in front, so anyone who can watch your network traffic sees what you do.
- **A public proxy or tunnel in front.** A reverse proxy, Cloudflare Tunnel or Tailscale Funnel that is reachable from outside makes the server reachable from outside, and the host check passes because the proxy uses a name on your list.

To sign in through Authentik, Keycloak or another OpenID Connect provider instead of (or next to) Patzer passwords, see [Single sign-on](docs/OIDC.md). With `OIDC_ONLY=true` a fresh install skips the setup wizard below: the first SSO login creates the admin.

## Compared to alternatives

|                        | Patzer | Lichess Studio | Chess.com Review | Aimchess |
| ---------------------- | :----: | :------------: | :--------------: | :------: |
| Self-hosted            |   ✅   |       ❌        |        ❌         |    ❌    |
| LLM coach (BYO model)  |   ✅   |       ❌        |        ❌         |    ❌    |
| Imports Chess.com      |   ✅   |       ❌        |        ✅         |    ✅    |
| Imports Lichess        |   ✅   |       ✅        |        ❌         |    ✅    |
| Multi-user / family    |   ✅   |       ❌        |        ❌         |    ❌    |
| Multilingual coach     |   ✅   |  partial UI    |        ❌         |    ❌    |
| Free                   |   ✅   |       ✅        |        💳         |    💳    |

## How it's built

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg">
    <img src="docs/diagrams/architecture-light.svg" width="960" alt="Architecture: your browser talks HTTPS/WebSocket to one Docker container running a Hono server, native Stockfish and SQLite; an Ollama or vLLM host on your LAN and Chess.com/Lichess are optional, outside the container"/>
  </picture>
</p>

The coach teaches from facts it is handed and never analyses on its own: the server works out what a move allows, hangs, wins or stops (chess.js, [server/src/coach/tactics.ts](server/src/coach/tactics.ts)), the opponent's best answer and the alternatives (Stockfish), and the player's recurring mistakes ([server/src/coach/memory.ts](server/src/coach/memory.ts)), and the LLM turns that into coaching ([server/src/coach/coaching.ts](server/src/coach/coaching.ts)). Every answer is checked against the engine's verdict before it is shown. Because the model only explains what it is handed, a small local model is enough for a useful coach.

## Local development

Requirements: Node.js ≥ 20.11 (or Nix).

### Standard setup

```bash
git clone https://github.com/SikamikanikoBG/patzer.git
cd patzer
npm install
npm run setup   # downloads Stockfish 17 into ./bin/ (Windows, Linux, macOS)
npm run dev
```

### With Nix (Flakes / nix-shell / direnv)

If you use [Nix](https://nixos.org/), Node.js 22 and Stockfish are provided automatically:

```bash
# One-command start (installs dependencies if needed and launches dev servers):
nix run

# Or run the compiled production bundle:
nix run .#prod

# Or enter the isolated dev shell:
nix develop
# (or with classic nix-shell:)
nix-shell

# Inside the shell:
npm run dev
```

Direnv users can simply run `direnv allow`. See [docs/NIX.md](docs/NIX.md) for full documentation, architectures, options, and troubleshooting.

- Server: <http://localhost:8800>
- Vite dev server (HMR): <http://localhost:5173> — proxies `/api` and `/ws` to the server.

`npm run setup` dispatches to `setup.ps1` (Windows) or `setup.sh` (Linux/macOS) and picks the official
build for your CPU; on an older x86 CPU without AVX2 run `STOCKFISH_ASSET=stockfish-ubuntu-x86-64-sse41-popcnt npm run setup`.
A package-manager Stockfish (`apt install stockfish` / `brew install stockfish`) works too — the server
also looks in `/usr/bin`, `/usr/local/bin`, `/opt/homebrew/bin` and `/usr/games`.

Useful scripts:

```bash
npm run typecheck   # tsc -b across server + web + tests (no emit)
npm test            # vitest — classifier, Glicko, PGN round-trip, explorer, PvP helpers
npm run test:e2e    # boots a real server on a scratch DB and plays a PvP game over two sockets
npm run build       # production build of both workspaces
```

## Deploying to a home server

The published image plus the `docker compose` snippet above is all most people need — add the
[Watchtower](https://containrrr.dev/watchtower/) label and your box tracks releases by itself.
If you'd rather build from source on the target, two equivalent scripts are bundled — `deploy.ps1` for Windows hosts,
`deploy.sh` for Linux / macOS hosts. Both tar the source, scp it to the
target, then run `docker compose build && up -d` over SSH.

Create `.env.deploy` (gitignored) on the workstation you're deploying *from*:

```
HOST=user@192.168.x.x
REMOTE_DIR=/home/user/patzer
SUDO_PASS=... # only if your user is not in the docker group on the target
HOST_PORT=8800
```

Then:

```powershell
# Windows
.\deploy.ps1            # tar source → ssh, build & start
.\deploy.ps1 -NoBuild   # restart without rebuilding
.\deploy.ps1 -Logs      # tail logs after deploy
```

```bash
# Linux / macOS
./deploy.sh             # tar source → ssh, build & start
./deploy.sh --no-build  # restart without rebuilding
./deploy.sh --logs      # tail logs after deploy
```

## Configuration

All user-facing configuration is done **through the UI** and persisted in SQLite. The only environment variables are operational:

| Var | Default | What it does |
|---|---|---|
| `PORT` | `8800` | HTTP listen port |
| `HOST` | `0.0.0.0` | Bind address |
| `DB_PATH` | `./data/chess.db` | SQLite database file |
| `STOCKFISH_PATH` | (auto) | Override Stockfish binary path |
| `LICHESS_EXPLORER_URL` | `https://explorer.lichess.ovh` | Opening-explorer upstream for the *Master games* panel (a self-hosted `lila-openingexplorer` works) |
| `UPDATE_CHECK` | `1` | Set to `0` to disable the six-hourly "a newer release exists" check for the whole deployment (there's also a toggle in *Admin → System*) |
| `SESSION_SECRET` | (auto-generated) | Cookie signing secret. Persisted on first run. |
| `AUTH_MODE` | (sign-in on) | `none` turns sign-in off for a single-person install on a trusted network: every request is the oldest admin account. Needs `PUBLIC_BASE_URL` or `ALLOWED_HOSTS`. Any other value keeps sign-in on; ignored when SSO is configured |
| `ALLOWED_HOSTS` | (empty) | With `AUTH_MODE=none`: comma-separated `host[:port]` names the server answers to, as in the address bar (e.g. `192.168.1.10:8800,chess.lan`); the host of `PUBLIC_BASE_URL` is always included. Requests for any other host get 403 |
| `ADMIN_USERNAME` | (none) | First admin username from the environment; only used on a fresh install (no users yet) to seed the admin and skip the setup wizard — ignored afterwards, so it can never reset an account on a restart. Needs `ADMIN_PASSWORD` or `ADMIN_PASSWORD_FILE`; ignored in SSO-only mode |
| `ADMIN_PASSWORD` | (none) | First admin password (min 10 characters); same one-shot seeding as `ADMIN_USERNAME` |
| `ADMIN_PASSWORD_FILE` | (none) | File the first admin password is read from (Docker secrets); wins over `ADMIN_PASSWORD` when both are set |
| `COOKIE_SECURE`  | `false` | Set to `true` when terminating TLS at a reverse proxy so session cookies are flagged `Secure`. |
| `ENGINE_BACKEND` | `local` | `chessapi` sends Game Review positions to the hosted chess-api.com engine instead of the bundled Stockfish (opt-in — for a Pi or a public demo instance) |
| `CHESSCOM_SYNC_MINUTES` | `15` | How often linked Chess.com accounts are synced, analyzed and reviewed in the background; `0` turns the timer off |
| `COACH_PROVIDER` | (none) | Coach provider from the environment: `ollama`, `lmstudio`, `vllm` (also for any other OpenAI-compatible server), `deepseek`, `gemini` or `openrouter`. Wins over *Admin → System*, where the fields set this way become read-only |
| `COACH_URL` | (none) | Server URL for `COACH_PROVIDER`; optional for `deepseek`, `gemini` and `openrouter`. Ignored without `COACH_PROVIDER` |
| `COACH_MODEL` | (none) | Model for `COACH_PROVIDER`. Ignored without `COACH_PROVIDER` |
| `COACH_API_KEY` | (none) | Key for `COACH_PROVIDER`; not used with `ollama`. The three provider keys below win over it. Ignored without `COACH_PROVIDER` |
| `DEEPSEEK_API_KEY` | (none) | DeepSeek key for the coach; wins over the key saved in *Admin → System* (handy with Docker secrets) |
| `OPENROUTER_API_KEY` | (none) | OpenRouter key for the coach; wins over the key saved in *Admin → System* (handy with Docker secrets) |
| `GEMINI_API_KEY` | (none) | Google AI Studio (Gemini) key for the coach; wins over the key saved in *Admin → System* (handy with Docker secrets) |
| `GEMINI_REASONING_EFFORT` | `none` | Gemini reasoning effort (`none`, `low`, `medium`, `high`); `none` keeps the coach's token budget for the answer. Gemini 2.5 Pro and the 3.x/4.x models can't turn thinking off, so there Patzer asks for the lowest level and widens the budget instead |
| `PUBLIC_BASE_URL` | (request origin) | Public address of the app, e.g. `https://chess.example.com`. Used for links in emails and the SSO callback; set it behind a reverse proxy, and whenever SMTP is on and people reach Patzer by a LAN name or address (without it, reset/verification emails are only sent for `ALLOWED_HOSTS` or loopback hosts — request headers are never trusted for token links). *Admin → System → Public base URL* wins when set |

**Single sign-on** ([full guide](docs/OIDC.md)) is off until `OIDC_ISSUER` and `OIDC_CLIENT_ID` are set:

| Var | Default | What it does |
|---|---|---|
| `OIDC_ISSUER` | (none) | Provider issuer URL, exactly as the provider shows it (keep the trailing `/`) |
| `OIDC_CLIENT_ID` | (none) | Client ID |
| `OIDC_CLIENT_SECRET` | (empty) | Client secret; empty for a public client |
| `OIDC_BUTTON_TEXT` | "Sign in with SSO" | Label of the SSO button on the login page |
| `OIDC_ONLY` | `false` | `true` removes password login, sign-up and password reset, and on a fresh install replaces the setup wizard (the first SSO login is the admin); ignored if SSO isn't configured |
| `OIDC_ADMIN_GROUP` | (none) | Provider group whose members are admins; checked at every SSO login, and until an admin exists only its members can sign in |
| `OIDC_AUTO_PROVISION` | `false` | Create an account for someone the provider lets in who has none yet |
| `OIDC_MATCH_BY` | `none` | Link a first SSO login to an existing account by `username` (case-insensitive) or verified `email`, or `none` |

System settings (coach provider and model, [text-to-speech services](docs/TTS.md), Stockfish path override, who can sign up) live in *Admin → System*; invites in *Admin → Users*.
Per-profile settings (language, audience, coach behavior, TTS voice, sound sets, Chess.com / Lichess usernames) live in *Settings*.

## Play Coach traces

Enable **Settings → Coach → Save my Play Coach traces** to record your own Play Coach conversations. Patzer stores up to 200 requests from the past 30 days in its SQLite database. Traces contain the prompts, visible replies, model timing and token counts when the provider reports them, and any engine checks the Coach ran. They stay on this instance until you download them. Turning the setting off and saving deletes all your stored traces. **Delete my traces** in Settings → Coach removes them immediately without changing the setting.

**Download OTLP traces** exports an [OTLP/HTTP JSON trace request](https://opentelemetry.io/docs/specs/otlp/#otlphttp). Each Coach request has its own trace, with a shared `gen_ai.conversation.id` across messages about the same position. A download contains private conversation content.

After revealing a move with **Hint**, choose **Ask about this hint** and ask the Coach to “explore more” or compare another move. The Coach can check up to three candidate lines and a named legal alternative using its bounded engine search. Its answers distinguish those checks from the original Hint.

## How move classification works

Each played move is compared against the engine's best move at the same position. We compute the **win-percentage drop** using the Lichess sigmoid (`50 + 50 · (2 / (1 + exp(-0.00368208 · cp)) − 1)`) and combine it with real centipawn loss as a guard against lopsided positions:

| Classification | Rule |
| --- | --- |
| Best ★ | the engine's #1 move |
| Excellent ✓ | win-% drop < 2 **and** cp loss < 50 |
| Good · | win-% drop < 5 **and** cp loss < 100 |
| Inaccuracy ?! | win-% drop < 10 |
| Mistake ? | win-% drop < 20 |
| Blunder ?? | win-% drop ≥ 20 |

On top of that ladder: **Forced** (only one legal move) and **Book** (the position is in the bundled ECO table) replace the label; **Brilliant** `!!` is the engine's #1 move that leaves ≥ a minor piece en prise — measured with a static exchange evaluation, net of what the move captured — in a position that isn't already crushing, where the engine line doesn't just win the material back; **Great** `!` is the engine's #1 when the second-best move is ≥ 200 cp worse, or a move that lifts a lost position back to equal; **Miss** flags a mistake-or-worse that threw away a clearly winning eval or a forced mate. Same-sign mate transitions (+M3 → +M2) cost nothing. Per-game accuracy is the Lichess formula `103.1668 · exp(-0.04354 · Δwin%) − 3.1669`, clamped to `[0, 100]`, excluding book and forced moves.

Estimated Elo comes from average centipawn loss on a piecewise curve calibrated against chess.com Game Review (ACPL 8 → 2700, 18 → 2200, 25 → 1900, 35 → 1600, 50 → 1400, 70 → 1200, 100 → 900, 150 → 600), with accuracy nudging it ±20 Elo at most. The per-game *performance rating* additionally blends in the opponent's rating, weighted by how settled that rating is. All of this is unit-tested — see `server/test/classifier.test.ts`.

## Tech

- **Server:** Node 20 · TypeScript · [Hono](https://hono.dev) · [better-sqlite3](https://github.com/WiseLibs/better-sqlite3) · [chess.js](https://github.com/jhlywa/chess.js) · `ws` · native [Stockfish](https://stockfishchess.org/)
- **Web:** React 18 · Vite · Tailwind CSS · [chessground](https://github.com/lichess-org/chessground) · framer-motion · react-i18next · TanStack Query
- **Coach:** [Ollama](https://ollama.com), [LM Studio](https://lmstudio.ai) or [vLLM](https://docs.vllm.ai) (default model: `gemma3:1b`; something like `qwen2.5:7b` gives a nicer voice)
- **Tests:** [vitest](https://vitest.dev) unit suites + an end-to-end PvP run against a real server
- **TTS:** browser Web Speech API (uses installed OS voices), or a service, one for everything or one per language: Piper, Kokoro, Supertonic, Chatterbox and other OpenAI-compatible servers on your own machine, or ElevenLabs, Google Cloud, Azure ([setup](docs/TTS.md))
- **Persistence:** single SQLite file in `./data/`

## Troubleshooting

- **"Stockfish binary not found"** — Patzer no longer falls back to a bare `stockfish` PATH lookup (defense-in-depth: a malicious binary earlier in `$PATH` would otherwise run as the server user). Either install Stockfish into `/usr/games/stockfish`, `/usr/local/bin/stockfish`, `/opt/homebrew/bin/stockfish`, or `bin/stockfish` in the project, or set `STOCKFISH_PATH` (env) / *Admin → System → Stockfish path*.
- **"Ollama unreachable" / "fetch failed"** — inside Docker, `localhost` is the Patzer container itself, not your computer. Two things have to line up:
  1. **Ollama listens on the network.** By default it only answers on its own machine's loopback. Set `OLLAMA_HOST=0.0.0.0` (Windows: a user environment variable, then quit and restart Ollama from the tray; Linux: `sudo systemctl edit ollama` → `Environment="OLLAMA_HOST=0.0.0.0"`, then restart the service).
  2. **Patzer uses an address that reaches it.** Same machine: `http://host.docker.internal:11434` — built into Docker Desktop on Windows/Mac; on Linux uncomment the `extra_hosts` lines in `docker-compose.yml`, or add `--add-host=host.docker.internal:host-gateway` to `docker run`. Another machine: its LAN IP, e.g. `http://192.168.1.20:11434`.

  The setup wizard and *Admin → System* show this hint when the test fails. The setup-time test only allows loopback / RFC1918 / `*.local` / `host.docker.internal` URLs. After setup, change it any time in *Admin → System*.
- **Port 8800 already in use** — `-p 9000:8800` (docker run) or `HOST_PORT=9000 docker compose up -d`.
- **Lost your admin password** — there is no in-app reset yet. Until one ships, edit `chess.db` directly: open `data/chess.db` with `sqlite3` and replace the row's `password_hash` with a `bcryptjs` hash (cost ≥ 12).
- **Cookies dropped behind a reverse proxy** — see `COOKIE_SECURE=true` above. The cookie also requires the same hostname for both the page and the API.
- **Locked out with `OIDC_ONLY=true`** (provider down or misconfigured) — remove `OIDC_ONLY` and restart: password login comes back for accounts that have a password. Accounts created through SSO don't; [docs/OIDC.md](docs/OIDC.md#getting-back-in) shows how to get an admin back in either way. The login page names the reason for a failed SSO sign-in, and [the troubleshooting table](docs/OIDC.md#troubleshooting) explains each one.

## More

- **[Local MCP setup](docs/MCP.md)** — connect Claude Desktop or another stdio MCP client to your saved games and reviews.
- **[Single sign-on](docs/OIDC.md)** — Authentik / Keycloak / OpenID Connect setup, SSO-only installs, admins from a provider group, account matching, logout, troubleshooting.
- **[FAQ](docs/FAQ.md)** — what Patzer is and isn't, Chess.com API legality, playing a friend across the internet, NAT/proxy notes, backup, "I lost my admin password", language additions.
- **[Roadmap](ROADMAP.md)** — what's queued and what's deliberately out of scope.
- **[Changelog](CHANGELOG.md)** — every release, with why-not-just-what entries.

## Community

Questions about running Patzer, setups worth showing off, and release discussion happen on Discord:
**https://discord.gg/2BSadFgTfS**

Bugs go to [issues](https://github.com/SikamikanikoBG/patzer/issues), feature discussion to
[Discussions](https://github.com/SikamikanikoBG/patzer/discussions), and vulnerabilities to
[private reporting](https://github.com/SikamikanikoBG/patzer/security/advisories/new) - as before.

## Contributing

PRs welcome — please read [CONTRIBUTING.md](CONTRIBUTING.md) first. Translations especially encouraged.

Patzer is better for the people who have already sent code — thank you to everyone in [CONTRIBUTORS.md](CONTRIBUTORS.md).

## Security

See [SECURITY.md](SECURITY.md). For vulnerabilities, **don't** open a public issue — use [GitHub's private vulnerability reporting](https://github.com/SikamikanikoBG/patzer/security/advisories/new).

## License

MIT — see [LICENSE](./LICENSE). Note the GPL-3.0 components (chessground, Stockfish) — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
