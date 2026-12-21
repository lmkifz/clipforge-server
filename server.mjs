// ClipForge link server: fetches a YouTube / Twitch / Kick video with yt-dlp so the browser add-on can clip it.
// No npm dependencies. Needs: Node 18+, yt-dlp, ffmpeg (yt-dlp uses ffmpeg to merge video + audio).
import http from 'node:http'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const env = process.env
const CFG = {
  port: Number(env.PORT || 8787),
  host: env.HOST || '0.0.0.0',
  ytdlp: env.YTDLP_BIN || 'yt-dlp',
  allowOrigin: (env.ALLOW_ORIGIN || '*').split(',').map((s) => s.trim()).filter(Boolean),
  maxDurationMin: Number(env.MAX_DURATION_MIN || 180),   // refuse longer videos
  maxHeight: Number(env.MAX_HEIGHT || 720),              // download at most this resolution
  maxFileMB: Number(env.MAX_FILE_MB || 1500),            // refuse bigger downloads
  maxJobs: Number(env.MAX_CONCURRENT_JOBS || 2),         // simultaneous downloads
  perIpPerHour: Number(env.JOBS_PER_IP_HOUR || 20),      // downloads per visitor per hour
  infoPerIpPerHour: Number(env.INFO_PER_IP_HOUR || 60),  // link lookups per visitor per hour
  ttlMin: Number(env.JOB_TTL_MIN || 60),                 // delete finished files after this long
  jobTimeoutMin: Number(env.JOB_TIMEOUT_MIN || 30),
  tmp: env.TMP_DIR || path.join(os.tmpdir(), 'clipforge-jobs'),
  cookies: env.COOKIES_FILE || '',                       // optional cookies.txt (helps when YouTube asks to "sign in")
  trustProxy: env.TRUST_PROXY === '1',
}

// Only these sites are accepted.
const ALLOWED = ['youtube.com', 'youtu.be', 'twitch.tv', 'kick.com']
const PLATFORM = (h) => (/youtu/.test(h) ? 'YouTube' : /twitch/.test(h) ? 'Twitch' : 'Kick')

class UserError extends Error { constructor(msg, code = 400) { super(msg); this.code = code } }

/* ---------------- helpers ---------------- */
function checkUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 500) throw new UserError('Paste a valid video link.')
  let u
  try { u = new URL(raw.trim()) } catch { throw new UserError('That does not look like a link. Paste the full address (https://...).') }
  if (u.protocol !== 'https:') throw new UserError('Links must start with https://')
  if (u.username || u.password || (u.port && u.port !== '443')) throw new UserError('That link is not supported.')
  const host = u.hostname.toLowerCase()
  if (!ALLOWED.some((d) => host === d || host.endsWith(`.${d}`))) throw new UserError('Only YouTube, Twitch and Kick links are supported.')
  return u.toString()
}

function friendly(stderr) {
  const s = String(stderr)
  const rules = [
    [/private video|this video is private/i, 'This video is private.'],
    [/sign in to confirm|not a bot|cookies/i, 'The platform is asking this server to sign in or prove it is not a bot. See "Cookies" in the server README.'],
    [/age[- ]restricted|confirm your age/i, 'This video is age-restricted and cannot be fetched.'],
    [/members[- ]only|join this channel/i, 'This video is for channel members only.'],
    [/subscriber|subscribers[- ]only/i, 'This video is for subscribers only.'],
    [/unavailable|removed|does not exist|not found|404/i, 'This video is unavailable or was removed.'],
    [/live event will begin|is live|currently live/i, 'This is a live stream. Wait until it ends and the recording (VOD) is available.'],
    [/larger than max-filesize|file is larger/i, `This video is too large (limit ${CFG.maxFileMB} MB).`],
    [/geo|not available in your country/i, 'This video is not available in the server\'s country.'],
    [/unsupported url/i, 'That link is not a video page. Paste the link to a single video, VOD or clip.'],
  ]
  for (const [re, msg] of rules) if (re.test(s)) return msg
  const last = s.split('\n').map((l) => l.trim()).filter(Boolean).pop() || ''
  return `Could not fetch this video. ${last.replace(/^ERROR:\s*/i, '').slice(0, 160)}`.trim()
}

function run(args, { timeoutMs = 60000, maxBytes = 20e6 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(CFG.ytdlp, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new UserError('The platform took too long to respond. Try again.', 504)) }, timeoutMs)
    p.stdout.on('data', (d) => { out += d; if (out.length > maxBytes) p.kill('SIGKILL') })
    p.stderr.on('data', (d) => { err += d; if (err.length > 1e6) err = err.slice(-1e5) })
    p.on('error', (e) => { clearTimeout(t); reject(new UserError(e.code === 'ENOENT' ? 'The server is missing yt-dlp. See the server README.' : String(e.message), 500)) })
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }) })
  })
}const common = () => [   '--ignore-config',   '--verbose',   '--socket-timeout', '20',   '--js-runtimes', 'node',   '--remote-components', 'ejs:github',   '--extractor-args',   'youtube:player_client=mweb;youtubepot-bgutilscript:script_path=/opt/bgutil-ytdlp-pot-provider/server/build/generate_once.js',   ...(CFG.cookies ? ['--cookies', CFG.cookies] : []) ]

/* ---------------- http plumbing ---------------- */
function cors(req, res) {
  const origin = req.headers.origin
  if (CFG.allowOrigin.includes('*')) res.setHeader('Access-Control-Allow-Origin', '*')
  else if (origin && CFG.allowOrigin.includes(origin)) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin') }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range')
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges, Content-Type')
}
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)) }
function readJson(req) {
  return new Promise((resolve, reject) => {
    let b = ''
    req.on('data', (d) => { b += d; if (b.length > 4096) { reject(new UserError('Request too large.', 413)); req.destroy() } })
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')) } catch { reject(new UserError('Invalid request.')) } })
    req.on('error', reject)
  })
}
const hits = new Map()
function limited(ip, bucket, max) {
  const k = `${bucket}:${ip}`, now = Date.now()
  const list = (hits.get(k) || []).filter((t) => now - t < 3600e3)
  if (list.length >= max) { hits.set(k, list); return true }
  list.push(now); hits.set(k, list); return false
}
const clientIp = (req) => (CFG.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || 'unknown'

/* ---------------- info ---------------- */
async function info(rawUrl) {
  const url = checkUrl(rawUrl)
  const { code, out, err } = await run([...common(), '--extractor-args', 'youtube:player_client=web,mweb,tv', '-J', '--no-playlist', '--skip-download', '--', url], { timeoutMs: 45000 })
  if (code !== 0) {
  console.error('[yt-dlp info error]', { code, stderr: err })
  throw new UserError(friendly(err))
}
  let d
  try { d = JSON.parse(out) } catch { throw new UserError('Could not read information about this video.') }
  if (d._type === 'playlist') throw new UserError('Playlists and channels are not supported. Paste the link to a single video, VOD or clip.')
  if (d.is_live) throw new UserError('This is a live stream. Wait until it ends and the recording (VOD) is available.')
  const duration = Number(d.duration) || 0
  if (duration && duration > CFG.maxDurationMin * 60) throw new UserError(`This video is ${Math.round(duration / 60)} minutes long. The limit on this server is ${CFG.maxDurationMin} minutes.`)
  return { title: String(d.title || 'video').slice(0, 120), duration, uploader: String(d.uploader || d.channel || '').slice(0, 80), thumbnail: d.thumbnail || null, platform: PLATFORM(new URL(url).hostname) }
}

/* ---------------- download jobs ---------------- */
const jobs = new Map()
const busy = () => [...jobs.values()].filter((j) => j.status === 'downloading' || j.status === 'processing').length
const H = () => CFG.maxHeight
const FORMAT = () => `bv*[height<=${H()}][vcodec^=avc1]+ba[acodec^=mp4a]/b[height<=${H()}][ext=mp4]/bv*[height<=${H()}]+ba/b[height<=${H()}]/b`
const MIME = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime' }

function removeJob(job) {
  try { job.proc?.kill('SIGKILL') } catch { /* already gone */ }
  fs.rmSync(job.dir, { recursive: true, force: true })
  jobs.delete(job.id)
}

function startJob(rawUrl) {
  const url = checkUrl(rawUrl)
  if (busy() >= CFG.maxJobs) throw new UserError('The server is busy with other downloads. Try again in a minute.', 429)
  const id = randomBytes(16).toString('hex')
  const dir = path.join(CFG.tmp, id)
  fs.mkdirSync(dir, { recursive: true })
  const job = { id, dir, status: 'downloading', progress: 0, error: null, file: null, size: 0, created: Date.now(), proc: null }
  jobs.set(id, job)

  const args = [...common(), '--no-playlist', '--newline',
    '--progress-template', 'download:%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s',
    '-f', FORMAT(), '--merge-output-format', 'mp4', '--max-filesize', `${CFG.maxFileMB}M`,
    '-N', '4', '--retries', '3', '--fragment-retries', '3', '-o', path.join(dir, 'video.%(ext)s'), '--', url]
  const p = spawn(CFG.ytdlp, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  job.proc = p
  let err = ''
  const timer = setTimeout(() => { job.error = `The download took longer than ${CFG.jobTimeoutMin} minutes and was stopped.`; p.kill('SIGKILL') }, CFG.jobTimeoutMin * 60e3)
  let buf = ''
  p.stdout.on('data', (d) => {
    buf += d
    const lines = buf.split('\n'); buf = lines.pop()
    for (const l of lines) {
      const m = /^download:(\d+)\|(\d+|NA)\|(\d+|NA)/.exec(l.trim())
      if (m) { const total = Number(m[2]) || Number(m[3]) || 0; if (total) job.progress = Math.max(job.progress, Math.min(0.97, Number(m[1]) / total)) }
      else if (/\[(Merger|VideoRemuxer|Fixup\w*)\]/.test(l)) { job.status = 'processing'; job.progress = Math.max(job.progress, 0.97) }
    }
  })
  p.stderr.on('data', (d) => { err += d; if (err.length > 1e5) err = err.slice(-5e4) })
  p.on('error', (e) => { job.status = 'error'; job.error = e.code === 'ENOENT' ? 'The server is missing yt-dlp. See the server README.' : String(e.message) })
  p.on('close', (code) => {
    clearTimeout(timer)
    if (!jobs.has(id)) return // cancelled
    if (job.status === 'error') return
    if (code !== 0) { job.status = 'error'; job.error ||= friendly(err); return }
    const f = fs.readdirSync(dir).filter((n) => n.startsWith('video.') && !/\.(part|ytdl|temp)$/.test(n)).map((n) => path.join(dir, n))
      .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0]
    if (!f) { job.status = 'error'; job.error = 'The download finished but no video file was produced.'; return }
    job.file = f; job.size = fs.statSync(f).size
    if (job.size > 2 * 1024 ** 3) { job.status = 'error'; job.error = 'The video is over 2 GB, which is too large to clip in a browser.'; return }
    job.status = 'done'; job.progress = 1
  })
  return job
}

function serveFile(req, res, job) {
  const size = job.size, ext = path.extname(job.file).toLowerCase()
  const base = { 'Content-Type': MIME[ext] || 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' }
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
  let start = 0, end = size - 1, code = 200
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(Number(m[2]), size - 1) } else { start = Math.max(0, size - Number(m[2])) }
    if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end() }
    code = 206
  }
  res.writeHead(code, { ...base, 'Content-Length': end - start + 1, ...(code === 206 ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}) })
  if (req.method === 'HEAD') return res.end()
  const s = fs.createReadStream(job.file, { start, end })
  res.on('close', () => s.destroy())
  s.pipe(res)
}

/* ---------------- routes ---------------- */
const server = http.createServer(async (req, res) => {
  cors(req, res)
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }
  const url = new URL(req.url, 'http://x'), p = url.pathname, ip = clientIp(req)
  try {
    if (p === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true, ytdlp: ytdlpVersion, maxDurationMin: CFG.maxDurationMin, maxHeight: CFG.maxHeight })
    if (p === '/api/info' && req.method === 'POST') {
      if (limited(ip, 'info', CFG.infoPerIpPerHour)) throw new UserError('Too many requests. Try again later.', 429)
      return send(res, 200, await info((await readJson(req)).url))
    }
    if (p === '/api/jobs' && req.method === 'POST') {
      const body = await readJson(req)
      checkUrl(body.url)
      if (limited(ip, 'jobs', CFG.perIpPerHour)) throw new UserError('Download limit reached for now. Try again later.', 429)
      const j = startJob(body.url)
      return send(res, 202, { id: j.id })
    }
    const m = /^\/api\/jobs\/([a-f0-9]{32})(\/file)?$/.exec(p)
    if (m) {
      const job = jobs.get(m[1])
      if (!job) throw new UserError('That download no longer exists. Please start again.', 404)
      if (m[2] && (req.method === 'GET' || req.method === 'HEAD')) {
        if (job.status !== 'done') throw new UserError('The video is not ready yet.', 409)
        return serveFile(req, res, job)
      }
      if (!m[2] && req.method === 'GET') return send(res, 200, { status: job.status, progress: Number(job.progress.toFixed(3)), error: job.error, size: job.size })
      if (!m[2] && req.method === 'DELETE') { removeJob(job); return send(res, 200, { ok: true }) }
    }
    throw new UserError('Not found.', 404)
  } catch (e) {
    if (e instanceof UserError) return send(res, e.code, { error: e.message })
    console.error(e)
    send(res, 500, { error: 'Unexpected server error.' })
  }
})

// housekeeping: expire old jobs and rate-limit records
setInterval(() => {
  const now = Date.now()
  for (const j of jobs.values()) if (now - j.created > CFG.ttlMin * 60e3) removeJob(j)
  for (const [k, v] of hits) { const keep = v.filter((t) => now - t < 3600e3); keep.length ? hits.set(k, keep) : hits.delete(k) }
}, 60e3).unref()

let ytdlpVersion = null
fs.rmSync(CFG.tmp, { recursive: true, force: true }); fs.mkdirSync(CFG.tmp, { recursive: true })
const shutdown = () => { for (const j of [...jobs.values()]) removeJob(j); process.exit(0) }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown)

server.listen(CFG.port, CFG.host, async () => {
  console.log(`ClipForge link server on http://${CFG.host}:${CFG.port}`)
  try { ytdlpVersion = (await run(['--version'], { timeoutMs: 10000 })).out.trim() || null } catch { ytdlpVersion = null }
    try {
    const test = await run(
      ['--verbose', '--skip-download', '--no-warnings', 'https://www.youtube.com/watch?v=pIRnaDRKios'],
      { timeoutMs: 30000 }
    )
    console.log('[YouTube diagnostic]', test.code, test.err)
  } catch (e) {
    console.error('[YouTube diagnostic failed]', e.message)
  }
  if (CFG.allowOrigin.includes('*')) console.log('NOTE: ALLOW_ORIGIN is "*" (any website can use this server). Set ALLOW_ORIGIN=https://yoursite.com for production.')
})
