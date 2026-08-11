# VPS deployment

This guide describes a single-owner Ubuntu/Debian deployment. Adjust package
names and paths for other distributions. Use a domain you control in place of
`clips.example.com`.

## 1. Provision the host

Recommended starting point:

- 2 or more CPU cores;
- 4 GB RAM (plus swap for builds);
- 25 GB or more disk, depending on source retention;
- Ubuntu 24.04 or current Debian;
- a DNS record pointing your domain to the VPS.

Install the native dependencies:

```bash
sudo apt update
sudo apt install -y curl git ffmpeg nginx python3 python3-venv \
  xvfb x11vnc novnc websockify certbot
```

Install Node.js 22 or newer using your preferred trusted distribution channel.

Create a dedicated service account and directories:

```bash
sudo useradd --system --create-home --home-dir /opt/clippilot \
  --shell /usr/sbin/nologin clippilot
sudo install -d -o clippilot -g clippilot /opt/clippilot/app
sudo install -d -o clippilot -g clippilot /var/lib/clippilot/downloads
sudo install -d -o clippilot -g clippilot /var/lib/clippilot/render-jobs
sudo install -d -o root -g clippilot -m 0750 /etc/clippilot
```

## 2. Install the application

Clone as the service user and install locked dependencies:

```bash
sudo -u clippilot git clone \
  https://github.com/kintogg/Auto-YT-Clipper.git /opt/clippilot/app
cd /opt/clippilot/app
sudo -u clippilot npm ci
```

Install yt-dlp in a dedicated virtual environment:

```bash
sudo -u clippilot python3 -m venv /opt/clippilot/venv
sudo -u clippilot /opt/clippilot/venv/bin/pip install -U \
  "yt-dlp[default,curl-cffi]"
```

Install Playwright Chromium:

```bash
sudo -u clippilot env HOME=/opt/clippilot \
  npx --prefix /opt/clippilot/app playwright install chromium
```

## 3. Generate production configuration

The configuration script creates an admin password and independent random
tokens for the internal services:

```bash
sudo bash /opt/clippilot/app/deploy/vps/configure-secrets.sh \
  /opt/clippilot/app https://clips.example.com
```

The initial password is written to `/root/clippilot-initial-password`. Read it
once, store it in a password manager, then remove that file after confirming
login.

Edit `/etc/clippilot/clippilot.env` to choose an AI provider and add only the
credentials you need. Keep permissions at `0640 root:clippilot`.

The Vite/Workers build snapshots server variables into its server artifact, so
build only on the trusted host with the production environment loaded. Never
publish `dist/`:

```bash
cd /opt/clippilot/app
set -a
source /etc/clippilot/clippilot.env
set +a
sudo -u clippilot --preserve-env npm run build
```

## 4. Install systemd services

```bash
sudo cp /opt/clippilot/app/deploy/vps/clippilot-*.service /etc/systemd/system/
sudo cp /opt/clippilot/app/deploy/vps/clippilot-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now clippilot-app clippilot-downloader \
  clippilot-codex clippilot-renderer clippilot-watchlist
sudo systemctl enable --now clippilot-cert-renew.timer
```

Check the services:

```bash
systemctl --no-pager --full status \
  clippilot-app clippilot-downloader clippilot-codex \
  clippilot-renderer clippilot-watchlist
```

## 5. Configure nginx and TLS

Copy the example HTTP configuration, replace every `clips.example.com` with
your domain, and validate nginx:

```bash
sudo cp /opt/clippilot/app/deploy/vps/nginx-http.conf \
  /etc/nginx/sites-available/clippilot
sudo sed -i 's/clips\.example\.com/your.domain.example/g' \
  /etc/nginx/sites-available/clippilot
sudo ln -s /etc/nginx/sites-available/clippilot \
  /etc/nginx/sites-enabled/clippilot
sudo nginx -t
sudo systemctl reload nginx
```

Issue a certificate using the Certbot workflow appropriate for your DNS and
nginx setup. Then install `deploy/vps/nginx-https.conf`, replace the example
domain there too, run `nginx -t`, and reload nginx.

Do not expose ports 4317-4321, 5900, or 6080 through the public firewall.

## 6. Sign into an AI provider

For Codex CLI, give the service account a temporary interactive shell and run
the official login flow:

```bash
sudo -u clippilot env HOME=/opt/clippilot \
  /opt/clippilot/app/node_modules/.bin/codex login --device-auth
```

Alternatively, use Gemini or OpenRouter keys in the protected environment file.

## 7. Sign into YouTube Studio

The uploader uses `/var/lib/clippilot/youtube-upload-profile`. For a headless
host, the included Xvfb, browser, VNC, and noVNC units provide a temporary
localhost-only sign-in session.

Enable the temporary services, then forward port 6080 through SSH from your
computer:

```bash
sudo systemctl start clippilot-youtube-display \
  clippilot-youtube-browser clippilot-youtube-vnc \
  clippilot-youtube-novnc
ssh -L 6080:127.0.0.1:6080 your-user@your.domain.example
```

Open `http://127.0.0.1:6080`, sign into YouTube Studio, verify the profile, and
stop all four temporary services. Never expose noVNC directly to the internet.

Verify the saved session:

```bash
sudo -u clippilot env HOME=/opt/clippilot bash -lc '
  set -a
  source /etc/clippilot/clippilot.env
  set +a
  cd /opt/clippilot/app
  npm run youtube:upload -- --check-auth --headless
'
```

## 8. Operate and update

Inspect logs without printing the environment file:

```bash
journalctl -u clippilot-app -u clippilot-downloader \
  -u clippilot-codex -u clippilot-renderer \
  -u clippilot-watchlist --since today
```

Before updating, back up the private D1/R2 state and environment outside the
repository. Pull a reviewed release, run `npm ci`, rebuild with the protected
environment loaded, and restart the services.

Monitor disk usage. Completed uploads and terminal caption failures are cleaned
automatically, but interrupted native processes and retained diagnostics can
still consume space.
