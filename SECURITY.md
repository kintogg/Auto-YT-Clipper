# Security policy

## Supported version

Security fixes are applied to the latest commit on `main`.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting/security-advisory feature
for this repository. Do not include credentials, session cookies, private
media, or active tokens in a public issue.

Include the affected component, impact, reproduction steps using dummy data,
and any suggested mitigation. Maintainers will acknowledge a useful report as
soon as practical.

## Deployment expectations

Auto YouTube Clipper is designed for a single trusted owner. It has not been
designed or audited as a multi-tenant service.

For an internet-facing deployment:

- Set `ALLOW_LOCAL_DEV_AUTH=false`.
- Use a strong admin password and an independent random session token.
- Terminate TLS at nginx or another trusted reverse proxy.
- Keep downloader, renderer, Codex, watchlist, VNC, and browser endpoints on
  loopback or a private network.
- Run the application as an unprivileged service account.
- Restrict `/etc/clippilot/clippilot.env` to root and the service group.
- Keep the YouTube browser profile and Codex authentication directory outside
  the repository and readable only by the service account.
- Keep D1/R2 state, source media, and generated clips private.
- Leave `YOUTUBE_VISIBILITY=private` until the complete workflow is verified.
- Rotate every token and revoke the corresponding Google/Codex session if a
  profile, cookie export, environment file, or build artifact is exposed.

## Sensitive files

The following must never be committed or attached to an issue:

- `.env`, `.dev.vars`, or hosting-secret exports;
- `cookies.txt` and `*.cookies.txt`;
- `.clippilot-youtube-profile/` or any browser user-data directory;
- Codex `auth.json` or other provider credential files;
- SSH/TLS private keys;
- `.wrangler/`, local SQLite files, downloads, renders, and private media;
- production `dist/` output built with secrets embedded by the current Vite
  configuration.

The repository ignore rules cover these common paths, but operators remain
responsible for reviewing commits before publishing them.
