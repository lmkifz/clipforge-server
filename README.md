# ClipForge link server

A tiny helper that lets the ClipForge add-on accept **YouTube, Twitch and Kick links**.

Why it exists: browsers are not allowed to download videos from those sites. This server runs the free, open-source
[`yt-dlp`](https://github.com/yt-dlp/yt-dlp) tool, downloads the video for a moment, hands it to the visitor's browser, and
deletes it. The actual clipping, Auto-Clip and text overlays still happen in the visitor's browser.

Free: no paid APIs. You only need a machine to run it on (see "Where to run it").

> **Please only use it for videos you own or have permission to clip** (your own streams and VODs, or content you are
> licensed to use). Downloading other people's videos can break the platforms' terms of service and copyright law.

## What you need

- **Node.js 18+**
- **yt-dlp** - https://github.com/yt-dlp/yt-dlp#installation (e.g. `pip install -U yt-dlp`, `brew install yt-dlp`, or download the binary)
- **ffmpeg** - used by yt-dlp to merge video and audio (`apt install ffmpeg`, `brew install ffmpeg`, ...)

## Run it

```bash
cd clipforge-server
ALLOW_ORIGIN=https://yoursite.com node server.mjs      # use your real website address
```

(Windows PowerShell: `$env:ALLOW_ORIGIN="https://yoursite.com"; node server.mjs`)

It listens on port 8787. Check it: open http://localhost:8787/api/health - you should see `{"ok":true,"ytdlp":"..."}`.
If `ytdlp` is `null`, yt-dlp isn't installed or isn't on the PATH (or set `YTDLP_BIN=/full/path/to/yt-dlp`).

Then tell the add-on where it is:

```html
<div data-clipforge data-server="https://clips-api.yoursite.com"></div>
```

For the real world, put the server behind HTTPS (a reverse proxy such as Caddy or nginx; your website is https, so
the server must be too) and set `TRUST_PROXY=1` so rate limits see visitors' real IPs.

### Docker

```bash
docker build -t clipforge-server .
docker run -d -p 8787:8787 -e ALLOW_ORIGIN=https://yoursite.com --restart unless-stopped clipforge-server
```

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALLOW_ORIGIN` | `*` | Websites allowed to use the server, comma separated. **Set this to your site.** |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | Where it listens |
| `MAX_DURATION_MIN` | `180` | Refuse videos longer than this |
| `MAX_HEIGHT` | `720` | Download at most this resolution (smaller = faster and lighter for the browser) |
| `MAX_FILE_MB` | `1500` | Refuse bigger downloads |
| `MAX_CONCURRENT_JOBS` | `2` | Simultaneous downloads |
| `JOBS_PER_IP_HOUR` | `20` | Downloads per visitor per hour |
| `INFO_PER_IP_HOUR` | `60` | Link lookups per visitor per hour |
| `JOB_TTL_MIN` | `60` | Safety net: delete leftover files after this long |
| `JOB_TIMEOUT_MIN` | `30` | Stop downloads that take longer |
| `COOKIES_FILE` | - | Path to a `cookies.txt` (see below) |
| `TRUST_PROXY` | off | Set `1` behind a reverse proxy |
| `YTDLP_BIN` | `yt-dlp` | Path to yt-dlp |
| `TMP_DIR` | system temp | Where downloads are stored while in use |

## Good to know

- **Where to run it.** A home PC, a cheap VPS, or a Raspberry Pi all work. YouTube in particular often blocks big
  cloud/datacenter IP ranges ("sign in to confirm you're not a bot"). If you see that, run the server from a home
  connection, or export a `cookies.txt` from a browser where you're logged in and set `COOKIES_FILE` (see yt-dlp's
  "How do I pass cookies" docs; use a throwaway account, not your main one).
- **Keep yt-dlp updated.** The platforms change often and yt-dlp releases fixes quickly: `yt-dlp -U` (or `pip install -U yt-dlp`)
  regularly, or when links suddenly stop working. Twitch and Kick support depends on yt-dlp; Kick in particular breaks now and then.
- **Live streams** can't be clipped until they end and the VOD is available. Playlists and channels aren't supported - paste a single video, VOD or clip link.
- **Long VODs are big.** A 2-hour 720p VOD is roughly 1-2 GB, which the visitor's browser has to hold in memory.
  That's why the defaults cap length, size and resolution. Raise them only if your visitors have the RAM.
- **Security built in:** only YouTube/Twitch/Kick HTTPS links are accepted (no other hosts, ports or credentials),
  yt-dlp is never run through a shell, job IDs are random 128-bit values, files are deleted as soon as the browser has
  them, and per-visitor limits plus a concurrency cap protect your machine. `ALLOW_ORIGIN` limits which *websites* can use it
  from a browser, but it is not a password - anyone who knows your server address can call it directly, so keep the
  rate limits on, and don't expose it more widely than you need.

## API (for reference)

```
GET    /api/health
POST   /api/info        { "url": "https://..." }   -> { title, duration, uploader, thumbnail, platform }
POST   /api/jobs        { "url": "https://..." }   -> { id }
GET    /api/jobs/:id                               -> { status: downloading|processing|done|error, progress, error }
GET    /api/jobs/:id/file                          -> the video (supports Range requests)
DELETE /api/jobs/:id                               -> removes it
```
