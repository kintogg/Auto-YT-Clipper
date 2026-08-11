# Auto YouTube Clipper

Auto YouTube Clipper (the app is branded **ClipPilot**) is a self-hosted pipeline
that turns permitted YouTube videos and livestreams into captioned vertical
clips. It can watch selected channels, download one bounded source at a time,
find strong moments with an AI provider, render 9:16 MP4s with FFmpeg, and
publish them through a signed-in YouTube Studio browser profile.

> This project is for media you own or are authorized to download, transform,
> and publish. You are responsible for copyright, privacy, platform terms, and
> disclosure requirements in your jurisdiction.

## What it includes

- A private dashboard for sources, jobs, provider settings, and channel watches.
- Single-video yt-dlp intake with durable progress, retries, deduplication, and
  bounded live-video windows.
- Caption-first processing: English VTT/SRT is required for automatic downloads,
  trimmed to the selected media window, and reused for speech-synced burned
  captions.
- Gemini, OpenRouter, or a locally authenticated Codex CLI for moment selection.
- A 1080x1920 FFmpeg renderer for landscape and portrait input.
- Playwright-driven YouTube Studio uploads using a persistent browser profile;
  Google passwords and session cookies are never stored in the application DB.
- Channel AutoPilot for future uploads from an explicit allowlist.
- Optional Trend AutoPilot using the YouTube Data API.
- D1-compatible records and private R2-compatible media storage through the
  Cloudflare Workers local runtime.
- VPS service definitions for the web app, downloader, AI sidecar, renderer,
  watchlist, nginx, and an optional private VNC sign-in flow.

## Architecture

```text
Browser dashboard
       |
       v
Vinext/Workers app ---- D1-compatible database
       |               R2-compatible private media
       |
       +---- yt-dlp sidecar ---- YouTube source + captions
       +---- AI provider ------- clip plan and metadata
       +---- render worker ----- FFmpeg vertical clip
       +---- uploader ---------- signed-in YouTube Studio profile
```

The native sidecars bind to loopback by default and authenticate with separate
random service tokens. Do not expose them directly to the internet.

## Requirements

- Node.js 22.13 or newer and npm.
- FFmpeg on `PATH`.
- A current yt-dlp installation.
- Chrome/Chromium or Playwright Chromium for YouTube uploads.
- At least one analysis provider:
  - a Gemini API key;
  - an OpenRouter API key; or
  - the Codex CLI signed in with an eligible ChatGPT account.

Automatic YouTube publishing additionally requires a Google/YouTube account
signed in through the dedicated local browser profile.

## Quick start

```bash
git clone https://github.com/kintogg/Auto-YT-Clipper.git
cd Auto-YT-Clipper
npm install
cp .env.example .env
npm run env:configure
npm run dev
```

On PowerShell, replace the copy command with:

```powershell
Copy-Item .env.example .env
```

`npm run env:configure` generates service tokens without printing their values,
preserves existing API keys, and selects a safe local configuration. Open the
URL printed by the development server.

Local development uses `ALLOW_LOCAL_DEV_AUTH=true`. Never use that setting on
a shared machine or internet-facing deployment.

## Install native tools

Install yt-dlp using its official package or standalone binary:

```bash
python -m pip install -U "yt-dlp[default,curl-cffi]"
yt-dlp --version
ffmpeg -version
```

If no Chrome installation is available:

```bash
npx playwright install chromium
```

## Choose an AI provider

Set one provider in `.env`, then select it from the dashboard.

### Gemini

```text
AI_PROVIDER_DEFAULT=gemini
GEMINI_API_KEY=your-key
GEMINI_LITE_MODEL=gemini-3.5-flash-lite
GEMINI_MODEL=gemini-3.5-flash-lite
```

Gemini can analyze supplied transcripts and permitted media uploads.

### OpenRouter

```text
AI_PROVIDER_DEFAULT=openrouter
OPENROUTER_API_KEY=your-key
OPENROUTER_LITE_MODEL=qwen/qwen3-14b
OPENROUTER_MODEL=openai/gpt-4.1-mini
```

OpenRouter analysis requires a transcript or caption file.

### Codex CLI

```bash
npm run codex:login
npm run codex:check
npm run codex:serve
```

Leave `CODEX_LITE_MODEL` and `CODEX_MODEL` blank to use the CLI-selected model.
Codex analysis requires a transcript or caption file. The dashboard can start
the official device-auth flow for a headless VPS; only the verification URL and
one-time code pass through ClipPilot.

## Run the local pipeline

For automatic URL intake, analysis, rendering, and upload, run these in separate
terminals:

```bash
npm run dev
npm run downloader:serve
npm run codex:serve       # only when Codex is selected
npm run renderer:serve
npm run watchlist:serve   # only for Channel AutoPilot
```

Set these values in `.env` when automatic publishing is desired:

```text
AUTO_RENDER_UPLOAD=true
CLIPPILOT_AUTO_UPLOAD=true
YOUTUBE_VISIBILITY=private
RENDER_CAPTION_MODE=always
```

Publishing defaults to **private**. Change visibility only after testing your
account, captions, titles, and rights workflow.

### Use the dashboard

1. Open **Settings** and select an available AI provider and Lite/Quality mode.
2. Paste one permitted YouTube video URL, or upload a local source you own.
3. For manual link sources, supply a transcript/caption file when the provider
   cannot analyze media directly.
4. Start analysis and follow the durable job status.
5. Download the plan/subtitles, render manually, or allow the render worker to
   publish the highest-ranked moment.

Equivalent watch, Shorts, live, and `youtu.be` URLs are canonicalized so the
same source cannot be submitted twice.

## Channel AutoPilot

Start the watchlist service and add a channel in **Settings -> Channel
AutoPilot**. A `UC...` channel ID works with YouTube's public upload feed. An
`@handle` requires `YOUTUBE_DATA_API_KEY` so it can be resolved to a channel ID.

The newest upload at the time a channel is added becomes the baseline; the app
processes only later uploads. Livestreams wait until the configured 60-90 minute
window exists. The monitor handles only one resource-intensive download at a
time by default.

## Manual rendering and upload

```bash
npm run render:clips -- \
  --input ./source.mp4 \
  --plan ./clip-plan.json \
  --source-captions ./source.en.vtt \
  --output ./renders
```

The renderer produces H.264/AAC MP4 clips and SRT sidecars. Captions are burned
by default. Use `--no-burn` only when you intentionally want captionless video.

Verify the saved YouTube session and upload a clip:

```bash
npm run youtube:upload -- --check-auth --headless
npm run youtube:upload -- \
  --file ./renders/clip-01.mp4 \
  --plan ./clip-plan.json \
  --moment 0 \
  --visibility private
```

The first non-headless run opens a dedicated browser profile. Sign into YouTube
Studio normally and close the window. The ignored
`.clippilot-youtube-profile/` directory is then reused by later uploads.

## Configuration

`.env.example` documents every supported setting. The important groups are:

| Group | Purpose |
| --- | --- |
| `CLIPPILOT_*` | authentication, public URL, and upload behavior |
| `GEMINI_*`, `OPENROUTER_*`, `CODEX_*` | AI provider credentials/models |
| `YTDLP_*` | downloader binary, cookies, limits, and timeouts |
| `RENDER_*`, `FFMPEG_PATH` | rendering behavior and worker limits |
| `YOUTUBE_*` | browser profile and upload visibility |
| `WATCHLIST_*` | selected-channel monitor |
| `TREND_AUTOPILOT_*` | optional discovery service |

Never commit `.env`, exported cookies, browser profiles, Codex credentials,
private keys, D1/R2 state, or render/download working directories. The supplied
`.gitignore` excludes these by default.

## Cloudflare/Sites bindings

The app expects logical bindings named `DB` and `MEDIA`, declared in
`.openai/hosting.json`. Replace the placeholder `project_id` with the ID from
your own Sites project before deploying there. Configure secrets through your
hosting environment; do not add them to `hosting.json`.

The hosted web runtime cannot execute yt-dlp, FFmpeg, Codex CLI, or a persistent
browser. Run those sidecars on a trusted machine/VPS and connect them with HTTPS
and the matching service tokens.

## VPS deployment

See [docs/VPS_DEPLOYMENT.md](docs/VPS_DEPLOYMENT.md) for the Ubuntu/Debian
deployment flow, systemd services, nginx/TLS setup, and private YouTube sign-in.

The checked-in deployment files use `clips.example.com`. Replace that example
hostname with your own domain before enabling nginx.

## Tests

```bash
npm run lint
npm test
```

`npm test` performs a production build and runs the renderer, downloader,
watchlist, uploader, provider, and UI tests.

## Security model

This is a single-owner, self-hosted application—not a multi-tenant SaaS.
Production deployments should use HTTPS, disable local development auth, keep
all sidecars on loopback/private networking, restrict the environment file,
and use a dedicated YouTube browser profile. Read [SECURITY.md](SECURITY.md)
before exposing the dashboard.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
