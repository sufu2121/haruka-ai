const http = require('http');
const https = require('https');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '0.0.0.0';
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.jsonl');

const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_PUBLISHABLE_KEY || '').trim();
const ADMIN_PIN = (process.env.ADMIN_PIN || '4123').trim();

// Empirically verified low-latency live models on Google Gemini API
const FAST_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.6-flash'
];

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/mpeg',
  'audio/mp3',
  'audio/aac',
  'audio/x-m4a'
]);

const DEFAULT_VOICEVOX_URL = 'http://127.0.0.1:50021';

const DEFAULT_CONFIG = {
  apiKey: '',
  model: FAST_MODELS[0],
  speechRate: 1.15,
  voicevoxEnabled: true,
  voicevoxUrl: DEFAULT_VOICEVOX_URL
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
};

const COMPRESSIBLE_EXTS = new Set(['.html', '.css', '.js', '.json', '.svg']);

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'microphone=(self), camera=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin'
};

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com",
  "font-src 'self' https://cdn.jsdelivr.net https://fonts.gstatic.com data:",
  "img-src 'self' data:",
  "media-src 'self' blob: data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'"
].join('; ');

if (!IS_CLOUD) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// ---------- Memory-Bounded True LRU Cache for TTS Audio ----------
class ByteBoundedLru {
  constructor(maxEntries = 300, maxBytes = 32 * 1024 * 1024) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    this.totalBytes = 0;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return null;
    const buf = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, buf);
    return buf;
  }

  set(key, buf) {
    if (!Buffer.isBuffer(buf) || buf.length > this.maxBytes) return;
    if (this.map.has(key)) {
      this.totalBytes -= this.map.get(key).length;
      this.map.delete(key);
    }
    while (
      this.map.size >= this.maxEntries ||
      (this.totalBytes + buf.length > this.maxBytes && this.map.size > 0)
    ) {
      const oldestKey = this.map.keys().next().value;
      const oldestBuf = this.map.get(oldestKey);
      this.totalBytes -= oldestBuf.length;
      this.map.delete(oldestKey);
    }
    this.map.set(key, buf);
    this.totalBytes += buf.length;
  }
}

const ttsCache = new ByteBoundedLru(300, 32 * 1024 * 1024);
const ttsInFlight = new Map();
const staticAssetCache = new Map();
const writeQueues = new Map();

const voicevoxCircuit = {
  available: null,
  checkedAt: 0,
  ttlMs: 30000
};

// ---------- Rate Limiting & Admin PIN Brute-Force Lockout ----------
const rateBuckets = new Map();
const pinLockouts = new Map();
const PIN_MAX_FAILS = 5;
const PIN_LOCK_WINDOW_MS = 10 * 60 * 1000;
const GLOBAL_PIN_MAX_FAILS = 15;
const GLOBAL_PIN_WINDOW_MS = 5 * 60 * 1000;
let globalPinState = { fails: 0, windowStart: 0, lockedUntil: 0 };

function getClientIp(req) {
  if (IS_CLOUD) {
    const cfIp = req.headers['cf-connecting-ip'] || req.headers['true-client-ip'];
    if (typeof cfIp === 'string' && cfIp.trim()) {
      return cfIp.trim().slice(0, 64);
    }
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      // Use rightmost proxy-appended IP so client-forged leftmost XFF headers cannot spoof IP
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
    }
  }
  return String(req.socket?.remoteAddress || 'unknown').slice(0, 64);
}

function checkRateLimit(ip, bucket, maxReq, windowMs) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  let entry = rateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    if (rateBuckets.size > 5000) rateBuckets.clear();
    entry = { count: 1, resetAt: now + windowMs };
    rateBuckets.set(key, entry);
    return { allowed: true, retryAfterSec: 0 };
  }
  entry.count += 1;
  if (entry.count > maxReq) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function constantTimePinMatch(candidate, secret) {
  const a = crypto.createHash('sha256').update(String(candidate)).digest();
  const b = crypto.createHash('sha256').update(String(secret)).digest();
  return crypto.timingSafeEqual(a, b);
}

function verifyAdminPin(req, parsedUrl) {
  const ip = getClientIp(req);
  const now = Date.now();

  if (now < globalPinState.lockedUntil) {
    const waitSec = Math.ceil((globalPinState.lockedUntil - now) / 1000);
    return { ok: false, status: 429, message: `보안 잠금 상태입니다. ${waitSec}초 후 다시 시도해 주세요.` };
  }

  const lock = pinLockouts.get(ip);
  if (lock && now < lock.lockedUntil) {
    const waitSec = Math.ceil((lock.lockedUntil - now) / 1000);
    return { ok: false, status: 429, message: `비밀번호 입력 횟수를 초과했습니다. ${waitSec}초 후 다시 시도해 주세요.` };
  }

  const candidate = String(req.headers['x-admin-pin'] || parsedUrl.searchParams.get('pin') || '').trim();
  if (!candidate) {
    return { ok: false, status: 401, message: '관리자 비밀번호 4자리가 필요합니다.' };
  }

  if (constantTimePinMatch(candidate, ADMIN_PIN)) {
    pinLockouts.delete(ip);
    globalPinState = { fails: 0, windowStart: 0, lockedUntil: 0 };
    return { ok: true, status: 200, message: '' };
  }

  // Track global distributed brute-force attempts (defeats multi-IP botnet rotation)
  if (now - globalPinState.windowStart >= GLOBAL_PIN_WINDOW_MS) {
    globalPinState = { fails: 1, windowStart: now, lockedUntil: 0 };
  } else {
    globalPinState.fails += 1;
    if (globalPinState.fails >= GLOBAL_PIN_MAX_FAILS) {
      globalPinState.lockedUntil = now + GLOBAL_PIN_WINDOW_MS;
    }
  }

  const fails = (lock && now - lock.firstFailAt < PIN_LOCK_WINDOW_MS ? lock.fails : 0) + 1;
  const nextLock = {
    fails,
    firstFailAt: lock && now - lock.firstFailAt < PIN_LOCK_WINDOW_MS ? lock.firstFailAt : now,
    lockedUntil: fails >= PIN_MAX_FAILS ? now + PIN_LOCK_WINDOW_MS : 0
  };
  if (pinLockouts.size > 2000) pinLockouts.clear();
  pinLockouts.set(ip, nextLock);

  if (nextLock.lockedUntil > now || globalPinState.lockedUntil > now) {
    return { ok: false, status: 429, message: '비밀번호 5회 오류로 잠금되었습니다.' };
  }
  return { ok: false, status: 401, message: '관리자 비밀번호가 올바르지 않습니다.' };
}

// Periodic cleanup of expired rate-limit & lockout buckets
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of rateBuckets) {
    if (now >= v.resetAt) rateBuckets.delete(k);
  }
  for (const [k, v] of pinLockouts) {
    if (now >= v.firstFailAt + PIN_LOCK_WINDOW_MS && now >= v.lockedUntil) pinLockouts.delete(k);
  }
}, 120000).unref();

// ---------- Input Sanitizers & SSRF Guards ----------
function stripControlChars(str, maxLen = 1000) {
  return String(str || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim()
    .slice(0, maxLen);
}

// Strictly allow ONLY local loopback HTTP URLs for VOICEVOX to prevent SSRF
function sanitizeVoicevoxUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || DEFAULT_VOICEVOX_URL).trim());
    if (u.protocol !== 'http:') return DEFAULT_VOICEVOX_URL;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return DEFAULT_VOICEVOX_URL;
    if (u.username || u.password) return DEFAULT_VOICEVOX_URL;
    const port = Number(u.port) || 50021;
    if (port < 1 || port > 65535) return DEFAULT_VOICEVOX_URL;
    return `http://${u.hostname}:${port}`;
  } catch (_) {
    return DEFAULT_VOICEVOX_URL;
  }
}

function sanitizeApiKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return '';
  if (k.length > 200 || /[\s\x00-\x1F\x7F]/.test(k)) return '';
  return k;
}

function resolveValidModel(modelName) {
  return FAST_MODELS.includes(modelName) ? modelName : FAST_MODELS[0];
}

function verifySameOriginPost(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser CLI or same-origin without Origin header
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    return Boolean(reqHost && originHost === reqHost);
  } catch (_) {
    return false;
  }
}

// ---------- File Persistence & In-Memory Hot Config Cache ----------
function cloneDefault(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function readJsonFileSync(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), 'utf8');
      return cloneDefault(fallback);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return cloneDefault(fallback);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return cloneDefault(fallback);
    }
    return { ...cloneDefault(fallback), ...parsed };
  } catch (err) {
    console.error(`[readJsonFileSync] ${path.basename(filePath)}:`, err.message);
    return cloneDefault(fallback);
  }
}

function writeJsonFileAsync(filePath, data) {
  const prev = writeQueues.get(filePath) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
    const serialized = JSON.stringify(data, null, 2);
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      await fs.promises.writeFile(tmpPath, serialized, 'utf8');
      await fs.promises.rename(tmpPath, filePath);
    } catch (_) {
      await fs.promises.writeFile(filePath, serialized, 'utf8');
      fs.promises.unlink(tmpPath).catch(() => {});
    }
  });
  writeQueues.set(filePath, next);
  return next;
}

// In-memory config cache eliminates blocking readFileSync on every API/TTS call
let cachedLocalConfig = IS_CLOUD ? cloneDefault(DEFAULT_CONFIG) : (() => {
  const loaded = readJsonFileSync(CONFIG_FILE, DEFAULT_CONFIG);
  loaded.apiKey = sanitizeApiKey(loaded.apiKey);
  loaded.model = resolveValidModel(loaded.model);
  loaded.speechRate = Math.min(1.6, Math.max(0.75, Number(loaded.speechRate) || 1.15));
  loaded.voicevoxEnabled = loaded.voicevoxEnabled !== false;
  loaded.voicevoxUrl = sanitizeVoicevoxUrl(loaded.voicevoxUrl);
  return loaded;
})();

function getEffectiveConfig() {
  const envKey = sanitizeApiKey(process.env.GEMINI_API_KEY);
  if (IS_CLOUD) {
    return {
      saved: cloneDefault(DEFAULT_CONFIG),
      effectiveKey: envKey,
      envConfigured: Boolean(envKey)
    };
  }
  const effectiveKey = cachedLocalConfig.apiKey || envKey;
  return {
    saved: cachedLocalConfig,
    effectiveKey,
    envConfigured: Boolean(envKey)
  };
}

function resolveRequestApiKey(body) {
  const clientKey = sanitizeApiKey(body?.apiKey);
  if (typeof body?.apiKey === 'string' && body.apiKey.trim() && !clientKey) {
    const err = new Error('API 키 형식이 올바르지 않습니다.');
    err.statusCode = 400;
    throw err;
  }
  const { saved, effectiveKey: serverKey } = getEffectiveConfig();
  return {
    apiKey: clientKey || serverKey,
    savedConfig: saved
  };
}

function buildCloudConfigPayload() {
  const envConfigured = Boolean(sanitizeApiKey(process.env.GEMINI_API_KEY));
  return {
    apiKey: '',
    hasApiKey: envConfigured,
    envConfigured,
    isCloud: true,
    model: FAST_MODELS[0],
    speechRate: 1.15,
    voicevoxEnabled: false,
    voicevoxUrl: ''
  };
}

// ---------- HTTP Helpers ----------
function sendJson(res, statusCode, payload, extraHeaders = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let tooLarge = false;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        tooLarge = true;
        chunks.length = 0; // Free buffered memory immediately
        // Hard-sever socket only if client keeps flooding >512KB past limit
        if (total > maxBytes + 512 * 1024) {
          settled = true;
          const err = new Error('요청 데이터가 허용 크기를 초과했습니다.');
          err.statusCode = 413;
          reject(err);
          req.destroy();
        }
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (tooLarge) {
        const err = new Error('요청 데이터가 허용 크기를 초과했습니다.');
        err.statusCode = 413;
        return reject(err);
      }
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        if (!text) return resolve({});
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('올바른 JSON 객체 형식이 아닙니다.');
          err.statusCode = 400;
          return reject(err);
        }
        resolve(parsed);
      } catch (_) {
        const err = new Error('잘못된 JSON 요청입니다.');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const KEEP_ALIVE_HTTP_AGENT = new http.Agent({ keepAlive: true, maxSockets: 16, keepAliveMsecs: 30000 });
const KEEP_ALIVE_HTTPS_AGENT = new https.Agent({ keepAlive: true, maxSockets: 32, keepAliveMsecs: 30000 });

function requestBuffer(targetUrl, options = {}, redirectDepth = 0) {
  const timeoutMs = options.timeout || 12000;
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (e) {
      return reject(e);
    }
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const headers = { ...(options.headers || {}) };
    const bodyBuf = options.body
      ? (Buffer.isBuffer(options.body) ? options.body : Buffer.from(String(options.body), 'utf8'))
      : null;
    if (bodyBuf) {
      headers['Content-Length'] = bodyBuf.length;
    } else {
      delete headers['Content-Length'];
      delete headers['content-length'];
    }

    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers,
        agent: isHttps ? KEEP_ALIVE_HTTPS_AGENT : KEEP_ALIVE_HTTP_AGENT
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location && redirectDepth < 3) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          const nextOpts = status === 303 ? { ...options, method: 'GET', body: undefined } : options;
          requestBuffer(nextUrl, nextOpts, redirectDepth + 1).then((v) => finish(null, v), (e) => finish(e));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          finish(null, {
            statusCode: status,
            headers: res.headers,
            buffer: Buffer.concat(chunks)
          });
        });
        res.on('error', (err) => finish(err));
      }
    );

    const timer = setTimeout(() => {
      try { req.destroy(new Error('Request timed out')); } catch (_) {}
      finish(new Error('Request timed out'));
    }, timeoutMs);

    req.on('error', (err) => {
      if (/aborted|timed out/i.test(String(err?.message))) {
        finish(new Error('Request timed out'));
      } else {
        finish(err);
      }
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

// ---------- VOICEVOX & Parallel Cached TTS Engine ----------
async function checkVoicevox(baseUrl) {
  if (IS_CLOUD) {
    return { available: false, url: '', speakers: [] };
  }
  const cleanUrl = sanitizeVoicevoxUrl(baseUrl);
  try {
    const resp = await requestBuffer(`${cleanUrl}/speakers`, { method: 'GET', timeout: 900 });
    if (resp.statusCode !== 200) {
      voicevoxCircuit.available = false;
      voicevoxCircuit.checkedAt = Date.now();
      return { available: false, url: cleanUrl, speakers: [] };
    }
    const raw = JSON.parse(resp.buffer.toString('utf8'));
    const speakers = [];
    for (const sp of (Array.isArray(raw) ? raw : [])) {
      for (const st of (sp.styles || [])) {
        speakers.push({ id: st.id, name: `${sp.name} (${st.name})` });
      }
    }
    voicevoxCircuit.available = true;
    voicevoxCircuit.checkedAt = Date.now();
    return { available: true, url: cleanUrl, speakers };
  } catch (_) {
    voicevoxCircuit.available = false;
    voicevoxCircuit.checkedAt = Date.now();
    return { available: false, url: cleanUrl, speakers: [] };
  }
}

async function isVoicevoxReachable(baseUrl) {
  if (IS_CLOUD) return false;
  if (
    voicevoxCircuit.available !== null &&
    Date.now() - voicevoxCircuit.checkedAt < voicevoxCircuit.ttlMs
  ) {
    return voicevoxCircuit.available;
  }
  const st = await checkVoicevox(baseUrl);
  return st.available;
}

async function synthesizeVoicevox(text, speakerId, speedScale, baseUrl) {
  const cleanUrl = sanitizeVoicevoxUrl(baseUrl);
  const sp = Number.isFinite(Number(speakerId)) ? Math.max(0, Math.min(1000, Math.trunc(Number(speakerId)))) : 2;
  const qResp = await requestBuffer(`${cleanUrl}/audio_query?text=${encodeURIComponent(text)}&speaker=${sp}`, {
    method: 'POST',
    timeout: 2500
  });
  if (qResp.statusCode !== 200) throw new Error(`VOICEVOX audio_query ${qResp.statusCode}`);

  const queryJson = JSON.parse(qResp.buffer.toString('utf8'));
  queryJson.speedScale = Math.min(1.6, Math.max(0.7, Number(speedScale) || 1.15));

  const sResp = await requestBuffer(`${cleanUrl}/synthesis?speaker=${sp}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(queryJson),
    timeout: 12000
  });
  if (sResp.statusCode !== 200 || !sResp.buffer || sResp.buffer.length < 200) {
    throw new Error(`VOICEVOX synthesis ${sResp.statusCode}`);
  }
  return sResp.buffer;
}

function splitTtsChunks(text, maxLen = 160) {
  const clean = stripControlChars(text, 600).replace(/\s+/g, ' ');
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];

  const parts = clean.split(/(?<=[。！？!?\n])|(?<=[.!?])\s+/);
  const chunks = [];
  let cur = '';
  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) continue;
    const sep = cur ? ' ' : '';
    if ((cur + sep + part).length <= maxLen) {
      cur = cur + sep + part;
    } else {
      if (cur) chunks.push(cur);
      if (part.length <= maxLen) {
        cur = part;
      } else {
        let rest = part;
        while (rest.length > maxLen) {
          let cut = rest.lastIndexOf(' ', maxLen);
          if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
          chunks.push(rest.slice(0, cut).trim());
          rest = rest.slice(cut).trim();
        }
        cur = rest;
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks.filter(Boolean);
}

function sendAudioBuffer(res, buffer, contentType, engine) {
  if (res.headersSent) return;
  res.writeHead(200, {
    ...BASE_SECURITY_HEADERS,
    'Content-Type': contentType,
    'Content-Length': buffer.length,
    'X-TTS-Engine': engine,
    'Cache-Control': 'public, max-age=86400'
  });
  res.end(buffer);
}

async function fetchOrCoalesceTts(cacheKey, producerFn) {
  const cached = ttsCache.get(cacheKey);
  if (cached) return cached;
  if (ttsInFlight.has(cacheKey)) return ttsInFlight.get(cacheKey);

  const promise = producerFn()
    .then((buf) => {
      ttsCache.set(cacheKey, buf);
      return buf;
    })
    .finally(() => {
      ttsInFlight.delete(cacheKey);
    });
  ttsInFlight.set(cacheKey, promise);
  return promise;
}

// ---------- Microsoft Edge Neural TTS (Zero-Dependency TLS WebSocket, Free, Human-Like Voices) ----------
const EDGE_TTS_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_TTS_GEC_VER = '1-143.0.3650.75';
const ALLOWED_EDGE_VOICES = new Set([
  'ja-JP-KeitaNeural',
  'ja-JP-NanamiNeural',
  'en-US-AndrewNeural',
  'en-US-AvaNeural',
  'en-US-EmmaNeural',
  'en-US-BrianNeural',
  'en-US-EricNeural',
  'en-US-GuyNeural',
  'en-US-ChristopherNeural',
  'en-GB-SoniaNeural',
  'en-GB-RyanNeural',
  'en-AU-WilliamMultilingualNeural',
  'en-AU-NatashaNeural'
]);
let edgeClockSkewSec = 0;
const edgeCircuit = { consecutiveAuthFails: 0, openUntil: 0 };
const EDGE_POOL_MAX_IDLE = 3;
const EDGE_IDLE_TTL_MS = 25000;
const edgeIdleSockets = [];

function generateEdgeSecMsGec() {
  let ticks = Math.floor(Date.now() / 1000) + edgeClockSkewSec + 11644473600;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10000000n;
  return crypto.createHash('sha256').update(`${ticks100ns}${EDGE_TTS_TOKEN}`).digest('hex').toUpperCase();
}

function writeWsFrame(sock, opcode, payloadBuf) {
  const mask = crypto.randomBytes(4);
  let header;
  if (payloadBuf.length < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | payloadBuf.length;
    mask.copy(header, 2);
  } else {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payloadBuf.length, 2);
    mask.copy(header, 4);
  }
  const masked = Buffer.alloc(payloadBuf.length);
  for (let i = 0; i < payloadBuf.length; i++) masked[i] = payloadBuf[i] ^ mask[i & 3];
  sock.write(Buffer.concat([header, masked]));
}

function writeWsTextFrame(sock, text) {
  writeWsFrame(sock, 0x01, Buffer.from(text, 'utf8'));
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Persistent Keep-Alive Edge WebSocket Connection (reuses TLS + WS upgrade across turns!)
function createEdgeWsConnection() {
  return new Promise((resolve, reject) => {
    const connId = crypto.randomBytes(16).toString('hex');
    const gec = generateEdgeSecMsGec();
    const wsPath = `/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${EDGE_TTS_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=${EDGE_TTS_GEC_VER}&ConnectionId=${connId}`;
    const wsKey = crypto.randomBytes(16).toString('base64');
    const sock = tls.connect({
      host: 'api.msedgeservices.com',
      port: 443,
      servername: 'api.msedgeservices.com'
    });
    sock.setNoDelay(true);

    const conn = {
      sock,
      buf: Buffer.alloc(0),
      alive: false,
      idleTimer: null,
      activeTurn: null,
      destroy() {
        this.alive = false;
        if (this.idleTimer) {
          clearTimeout(this.idleTimer);
          this.idleTimer = null;
        }
        try { this.sock.destroy(); } catch (_) {}
      }
    };

    let handshakeSettled = false;
    const hsTimer = setTimeout(() => {
      if (!handshakeSettled) {
        handshakeSettled = true;
        conn.destroy();
        reject(new Error('Edge WS handshake timeout'));
      }
    }, 4500);

    function drainFrames() {
      while (conn.buf.length >= 2) {
        const opcode = conn.buf[0] & 0x0f;
        let len = conn.buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (conn.buf.length < 4) break;
          len = conn.buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (conn.buf.length < 10) break;
          len = Number(conn.buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (conn.buf.length < offset + len) break;
        const payload = conn.buf.slice(offset, offset + len);
        conn.buf = conn.buf.slice(offset + len);

        if (opcode === 0x09) {
          // Respond to server Ping with masked Pong so idle socket stays healthy
          try { writeWsFrame(conn.sock, 0x0a, payload); } catch (_) {}
          continue;
        }
        if (opcode === 0x08) {
          conn.alive = false;
          const turn = conn.activeTurn;
          if (turn) {
            conn.activeTurn = null;
            const merged = Buffer.concat(turn.audioChunks);
            if (merged.length >= 200) turn.finish(null, merged, false);
            else turn.finish(new Error('Edge TTS closed early'), null, false);
          }
          conn.destroy();
          return;
        }
        const turn = conn.activeTurn;
        if (!turn) continue;

        if (opcode === 0x01) {
          const txt = payload.toString('utf8');
          if (txt.includes('Path:turn.end')) {
            conn.activeTurn = null;
            const merged = Buffer.concat(turn.audioChunks);
            if (merged.length < 200) {
              turn.finish(new Error('Edge TTS empty audio'), null, true);
            } else {
              turn.finish(null, merged, true);
            }
          }
        } else if (opcode === 0x02) {
          if (payload.length >= 2) {
            const hLen = payload.readUInt16BE(0);
            const audio = payload.slice(2 + hLen);
            if (audio.length > 0) turn.audioChunks.push(audio);
          }
        }
      }
    }

    sock.on('secureConnect', () => {
      const muid = crypto.randomBytes(16).toString('hex').toUpperCase();
      const req = [
        `GET ${wsPath} HTTP/1.1`,
        'Host: api.msedgeservices.com',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        'Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        `Cookie: muid=${muid};`,
        'User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0',
        '', ''
      ].join('\r\n');
      sock.write(req);
    });

    sock.on('data', (chunk) => {
      conn.buf = Buffer.concat([conn.buf, chunk]);
      if (!conn.alive) {
        const idx = conn.buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = conn.buf.slice(0, idx).toString('utf8');
        conn.buf = conn.buf.slice(idx + 4);
        clearTimeout(hsTimer);
        if (!head.startsWith('HTTP/1.1 101')) {
          const statusLine = head.split('\r\n')[0] || '';
          const dateMatch = head.match(/^Date:\s*(.+)$/mi);
          if (dateMatch) {
            const srvMs = Date.parse(dateMatch[1].trim());
            if (Number.isFinite(srvMs)) edgeClockSkewSec = Math.round((srvMs - Date.now()) / 1000);
          }
          handshakeSettled = true;
          conn.destroy();
          const err = new Error(`Edge handshake ${statusLine}`);
          err.is403 = statusLine.includes(' 403 ');
          err.is429 = statusLine.includes(' 429 ');
          return reject(err);
        }
        conn.alive = true;
        const ts = new Date().toString();
        writeWsTextFrame(
          sock,
          `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`
        );
        if (!handshakeSettled) {
          handshakeSettled = true;
          resolve(conn);
        }
      }
      if (conn.alive && conn.buf.length > 0) {
        drainFrames();
      }
    });

    sock.on('error', (err) => {
      clearTimeout(hsTimer);
      conn.alive = false;
      const idx = edgeIdleSockets.indexOf(conn);
      if (idx !== -1) edgeIdleSockets.splice(idx, 1);
      if (!handshakeSettled) {
        handshakeSettled = true;
        reject(err);
      } else if (conn.activeTurn) {
        const turn = conn.activeTurn;
        conn.activeTurn = null;
        turn.finish(err, null, false);
      }
    });

    sock.on('close', () => {
      clearTimeout(hsTimer);
      conn.alive = false;
      const idx = edgeIdleSockets.indexOf(conn);
      if (idx !== -1) edgeIdleSockets.splice(idx, 1);
      if (!handshakeSettled) {
        handshakeSettled = true;
        reject(new Error('Edge WS closed during handshake'));
      } else if (conn.activeTurn) {
        const turn = conn.activeTurn;
        conn.activeTurn = null;
        const merged = Buffer.concat(turn.audioChunks);
        if (merged.length >= 200) turn.finish(null, merged, false);
        else turn.finish(new Error('Edge TTS socket closed'), null, false);
      }
    });
  });
}

function acquireWarmEdgeConnection() {
  while (edgeIdleSockets.length > 0) {
    const conn = edgeIdleSockets.pop();
    if (conn.idleTimer) {
      clearTimeout(conn.idleTimer);
      conn.idleTimer = null;
    }
    if (conn.alive && !conn.sock.destroyed) {
      return conn;
    }
    conn.destroy();
  }
  return null;
}

function releaseEdgeConnection(conn) {
  if (!conn || !conn.alive || conn.sock.destroyed) return;
  if (edgeIdleSockets.length >= EDGE_POOL_MAX_IDLE) {
    conn.destroy();
    return;
  }
  conn.idleTimer = setTimeout(() => {
    const idx = edgeIdleSockets.indexOf(conn);
    if (idx !== -1) edgeIdleSockets.splice(idx, 1);
    conn.destroy();
  }, EDGE_IDLE_TTL_MS);
  if (typeof conn.idleTimer.unref === 'function') conn.idleTimer.unref();
  edgeIdleSockets.push(conn);
}

async function runEdgeTurnOnConn(conn, text, voice, rate, pitchHz) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      conn.activeTurn = null;
      conn.destroy();
      reject(new Error('Edge TTS turn timeout'));
    }, 6000);

    conn.activeTurn = {
      audioChunks: [],
      finish(err, data, reusable) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (reusable) releaseEdgeConnection(conn);
        else conn.destroy();
        if (err) reject(err);
        else resolve(data);
      }
    };

    try {
      const ts = new Date().toString();
      const reqId = crypto.randomBytes(16).toString('hex');
      const ratePct = Math.round((Math.min(1.6, Math.max(0.75, Number(rate) || 1.15)) - 1) * 100);
      const rateStr = `${ratePct >= 0 ? '+' : ''}${ratePct}%`;
      const clampedPitch = Math.max(-15, Math.min(15, Math.trunc(Number(pitchHz) || 0)));
      const pitchStr = `${clampedPitch >= 0 ? '+' : ''}${clampedPitch}Hz`;
      const xmlLang = voice.startsWith('ja-')
        ? 'ja-JP'
        : (voice.startsWith('en-GB') ? 'en-GB' : (voice.startsWith('en-AU') ? 'en-AU' : 'en-US'));
      writeWsTextFrame(
        conn.sock,
        `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${xmlLang}"><voice name="${voice}"><prosody pitch="${pitchStr}" rate="${rateStr}" volume="+0%">${escapeXml(text)}</prosody></voice></speak>`
      );
    } catch (err) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        conn.activeTurn = null;
        conn.destroy();
        reject(err);
      }
    }
  });
}

async function synthesizeEdgeNeural(text, voice, rate, pitchHz = 0) {
  if (Date.now() < edgeCircuit.openUntil) {
    throw new Error('Edge TTS circuit open');
  }

  // 1) Fast path: try an already-warm pooled WebSocket connection (0ms handshake!)
  const warm = acquireWarmEdgeConnection();
  if (warm) {
    try {
      const buf = await runEdgeTurnOnConn(warm, text, voice, rate, pitchHz);
      edgeCircuit.consecutiveAuthFails = 0;
      return buf;
    } catch (err) {
      if (err?.message === 'Edge TTS empty audio') throw err;
      // Stale idle socket dropped by server -> seamlessly fall through to fresh connection
    }
  }

  // 2) Cold path with clock-skew (403) & burst rate-limit (429) resilience
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fresh = await createEdgeWsConnection();
      const buf = await runEdgeTurnOnConn(fresh, text, voice, rate, pitchHz);
      edgeCircuit.consecutiveAuthFails = 0;
      edgeCircuit.openUntil = 0;
      return buf;
    } catch (err) {
      lastErr = err;
      if (err?.is429 && attempt < 2) {
        await sleep(200 + attempt * 180 + Math.floor(Math.random() * 90));
        continue;
      }
      if (err?.is403) {
        if (attempt === 0) continue; // Retry immediately once with Date-synced edgeClockSkewSec
        edgeCircuit.consecutiveAuthFails += 1;
        if (edgeCircuit.consecutiveAuthFails >= 3) {
          edgeCircuit.openUntil = Date.now() + 5 * 60 * 1000;
        }
      }
      break;
    }
  }
  throw lastErr || new Error('Edge TTS failed');
}

async function handleTTS(req, res, parsedUrl) {
  const text = stripControlChars(parsedUrl.searchParams.get('text'), 600);
  if (!text) return sendJson(res, 400, { error: 'text parameter is required' });

  const lang = parsedUrl.searchParams.get('lang') === 'en' ? 'en' : 'ja';
  const speaker = String(parsedUrl.searchParams.get('speaker') || '2').replace(/[^0-9]/g, '').slice(0, 4) || '2';
  const rate = Math.min(1.6, Math.max(0.75, Number(parsedUrl.searchParams.get('rate')) || 1.15));
  const rawVoice = String(parsedUrl.searchParams.get('voice') || '').trim();
  const edgeVoice = ALLOWED_EDGE_VOICES.has(rawVoice)
    ? rawVoice
    : (lang === 'en' ? 'en-US-AndrewNeural' : 'ja-JP-NanamiNeural');
  const pitchHz = Math.max(-15, Math.min(15, Math.trunc(Number(parsedUrl.searchParams.get('pitch')) || 0)));
  const { saved } = getEffectiveConfig();

  // 1) Local VOICEVOX (Japanese on desktop PC when running)
  if (lang === 'ja' && !IS_CLOUD && saved.voicevoxEnabled !== false && await isVoicevoxReachable(saved.voicevoxUrl)) {
    const vvKey = `vv:${speaker}:${rate.toFixed(2)}:${text}`;
    try {
      const wav = await fetchOrCoalesceTts(vvKey, () => synthesizeVoicevox(text, speaker, rate, saved.voicevoxUrl));
      return sendAudioBuffer(res, wav, 'audio/wav', 'voicevox');
    } catch (_) {
      voicevoxCircuit.available = false;
      voicevoxCircuit.checkedAt = Date.now();
    }
  }

  // 2) Microsoft Edge Neural TTS (Human-like per-persona Neural voices, Free, 0 Gemini quota)
  const edgeKey = `ed:${edgeVoice}:${pitchHz}:${rate.toFixed(2)}:${text}`;
  try {
    const mp3 = await fetchOrCoalesceTts(edgeKey, () => synthesizeEdgeNeural(text, edgeVoice, rate, pitchHz));
    return sendAudioBuffer(res, mp3, 'audio/mpeg', 'edge');
  } catch (_) {
    // Seamless fallback to Google Translate TTS below
  }

  // 3) Parallel Multi-Chunk Google TTS fallback
  const gKey = `gg:${lang}:${text}`;
  try {
    const mp3 = await fetchOrCoalesceTts(gKey, async () => {
      const chunks = splitTtsChunks(text, 160);
      const buffers = await Promise.all(
        chunks.map(async (chunk) => {
          const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&ttsspeed=1&q=${encodeURIComponent(chunk)}`;
          const result = await requestBuffer(ttsUrl, {
            method: 'GET',
            headers: {
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
              'Referer': 'https://translate.google.com/',
              'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
            },
            timeout: 9000
          });
          if (result.statusCode !== 200 || !result.buffer || result.buffer.length < 100) {
            throw new Error(`TTS upstream ${result.statusCode}`);
          }
          return result.buffer;
        })
      );
      return Buffer.concat(buffers);
    });
    return sendAudioBuffer(res, mp3, 'audio/mpeg', 'google');
  } catch (err) {
    return sendJson(res, 502, { error: '음성을 불러오지 못했습니다.' });
  }
}

// ---------- Unified Gemini Failover Engine ----------

function buildGeminiContents(rawHistory, userMessage, audioPart = null) {
  const turns = [];
  const items = Array.isArray(rawHistory) ? rawHistory.slice(-10) : [];

  for (const m of items) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'user' ? 'user' : (m.role === 'ai' || m.role === 'model' ? 'model' : null);
    const text = stripControlChars(role === 'user' ? m.text : (m.jp || m.text), 1000);
    if (!role || !text) continue;

    if (turns.length === 0 && role === 'model') {
      turns.push({ role: 'user', parts: [{ text: '(대화 시작)' }] });
      turns.push({ role: 'model', parts: [{ text }] });
    } else if (turns.length > 0 && turns[turns.length - 1].role === role) {
      turns[turns.length - 1] = { role, parts: [{ text }] };
    } else {
      turns.push({ role, parts: [{ text }] });
    }
  }

  if (turns.length > 0 && turns[turns.length - 1].role === 'user') {
    turns.pop();
  }

  if (audioPart) {
    const parts = [audioPart];
    if (userMessage) parts.push({ text: userMessage });
    turns.push({ role: 'user', parts });
  } else {
    turns.push({ role: 'user', parts: [{ text: userMessage }] });
  }
  return turns;
}

function validateAndCleanAudioInput(rawBase64, rawMime) {
  const audioBase64 = String(rawBase64 || '').replace(/\s+/g, '');
  if (!audioBase64) return null;
  if (audioBase64.length > 5_600_000) {
    const err = new Error('녹음 시간이 너무 깁니다. 1분 이내로 말해 주세요.');
    err.statusCode = 413;
    throw err;
  }
  if (!/^[A-Za-z0-9+/]+=*$/.test(audioBase64)) {
    const err = new Error('올바르지 않은 오디오 데이터 형식입니다.');
    err.statusCode = 400;
    throw err;
  }
  const baseMime = String(rawMime || 'audio/webm').split(';')[0].trim().toLowerCase();
  const mimeType = ALLOWED_AUDIO_MIMES.has(baseMime) ? baseMime : 'audio/webm';
  return { audioBase64, mimeType };
}

function toFriendlyKoreanError(err) {
  const status = err?.statusCode || 0;
  const msg = String(err?.message || '');
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg)) {
    return 'Gemini API 키가 올바르지 않습니다. ⚙️ 설정에서 API 키를 다시 확인해 주세요.';
  }
  if (status === 401 || status === 403 || /permission|unregistered|forbidden/i.test(msg)) {
    return 'API 키 권한이 없거나 제한되어 있습니다. ⚙️ 설정에서 키를 확인해 주세요.';
  }
  if (status === 429 || /quota|rate limit|RESOURCE_EXHAUSTED/i.test(msg)) {
    return 'API 호출 한도(쿼터)에 도달했습니다. 잠시 후 다시 시도해 주세요.';
  }
  if (status === 503 || /high demand|overloaded|unavailable/i.test(msg)) {
    return '현재 AI 서버 접속량이 많습니다. 잠시 후 다시 보내 주세요.';
  }
  if (/timed out|timeout|ETIMEDOUT|ECONNRESET|ENOTFOUND/i.test(msg)) {
    return '네트워크 응답이 지연되고 있습니다. 인터넷 연결을 확인 후 다시 보내 주세요.';
  }
  return '일시적인 AI 응답 오류가 발생했습니다. 다시 한 번 보내 주세요.';
}

function isFatalAuthError(statusCode, message) {
  return (
    statusCode === 401 ||
    statusCode === 403 ||
    (statusCode === 400 && /API key not valid|API_KEY_INVALID/i.test(String(message || '')))
  );
}

// Single unified failover engine for both chat and speech transcription
async function callGeminiJsonWithFailover({
  models,
  systemInstruction = '',
  contents,
  responseSchema,
  temperature = 0.7,
  maxOutputTokens = 840,
  timeoutMs = 9500,
  apiKey
}) {
  let lastErr = null;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      responseMimeType: 'application/json',
      responseSchema,
      temperature,
      maxOutputTokens
    };
    if (model === 'gemini-3.5-flash' || model === 'gemini-3.6-flash') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const bodyObj = { contents, generationConfig };
    if (systemInstruction) {
      bodyObj.systemInstruction = { parts: [{ text: systemInstruction }] };
    }

    try {
      const resp = await requestBuffer(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(bodyObj),
        timeout: timeoutMs
      });

      const rawText = resp.buffer.toString('utf8');
      if (resp.statusCode < 200 || resp.statusCode >= 300) {
        let message = `Gemini HTTP ${resp.statusCode}`;
        try {
          const parsedErr = JSON.parse(rawText);
          if (parsedErr?.error?.message) message = parsedErr.error.message;
        } catch (_) {}
        const err = new Error(message);
        err.statusCode = resp.statusCode;
        if (isFatalAuthError(resp.statusCode, message)) throw err;
        lastErr = err;
      } else {
        const envelope = JSON.parse(rawText);
        const candidateText = envelope?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!candidateText) throw new Error('Empty candidate from Gemini');
        const cleaned = String(candidateText)
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/\s*```$/i, '')
          .trim();
        const parsedJson = JSON.parse(cleaned);
        if (!parsedJson || typeof parsedJson !== 'object') {
          throw new Error('Malformed JSON object from model');
        }
        const um = envelope?.usageMetadata || {};
        const promptTokens = Number(um.promptTokenCount) || 0;
        const outputTokens = Number(um.candidatesTokenCount) || 0;
        const totalTokens = Number(um.totalTokenCount) || (promptTokens + outputTokens);
        return {
          parsedJson,
          modelUsed: model,
          tokenUsage: { promptTokens, outputTokens, totalTokens }
        };
      }
    } catch (err) {
      lastErr = err;
      if (isFatalAuthError(err?.statusCode, err?.message)) break;
    }

    if (i < models.length - 1) {
      await sleep(160 + i * 160 + Math.floor(Math.random() * 120));
    }
  }

  const finalErr = new Error(toFriendlyKoreanError(lastErr));
  finalErr.statusCode = lastErr?.statusCode && lastErr.statusCode >= 400 && lastErr.statusCode < 600
    ? lastErr.statusCode
    : 503;
  throw finalErr;
}

const BASE_CHECK_SCHEMA = {
  required: ['status', 'userKo', 'naturalJp', 'naturalReading', 'naturalKo', 'fixPoints', 'reasonKo'],
  properties: {
    status: { type: 'STRING', enum: ['perfect', 'natural', 'fix'] },
    userKo: { type: 'STRING' },
    naturalJp: { type: 'STRING' },
    naturalReading: { type: 'STRING' },
    naturalKo: { type: 'STRING' },
    fixPoints: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['before', 'after', 'note'],
        properties: {
          before: { type: 'STRING' },
          after: { type: 'STRING' },
          note: { type: 'STRING' }
        }
      }
    },
    reasonKo: { type: 'STRING' }
  }
};

function buildChatResponseSchema({ lang, hasAudio, includeReading, includeSuggestions }) {
  const isEn = lang === 'en';
  const checkProps = { ...BASE_CHECK_SCHEMA.properties };
  const checkReq = [...BASE_CHECK_SCHEMA.required];
  if (isEn) {
    checkProps.naturalIpa = { type: 'STRING' };
    checkReq.push('naturalIpa');
  }

  const replyProps = {
    jp: { type: 'STRING' },
    ko: { type: 'STRING' }
  };
  const replyReq = ['jp', 'ko'];
  if (includeReading) {
    replyProps.reading = { type: 'STRING' };
    replyReq.push('reading');
    if (isEn) {
      replyProps.ipa = { type: 'STRING' };
      replyReq.push('ipa');
    }
  }

  const rootProps = {
    check: {
      type: 'OBJECT',
      required: checkReq,
      properties: checkProps
    },
    reply: {
      type: 'OBJECT',
      required: replyReq,
      properties: replyProps
    }
  };
  const rootReq = ['check', 'reply'];

  if (hasAudio) {
    rootProps.userTranscript = { type: 'STRING' };
    rootReq.unshift('userTranscript');
  }
  if (includeSuggestions) {
    rootProps.suggestions = { type: 'ARRAY', items: { type: 'STRING' } };
    rootReq.push('suggestions');
  }

  return {
    type: 'OBJECT',
    required: rootReq,
    properties: rootProps
  };
}

function normalizeChatResponse(parsed, fallbackUserText, hadAudioOnly) {
  const userTranscript = String(parsed?.userTranscript || fallbackUserText || '').trim();
  if (hadAudioOnly && !userTranscript) {
    const silentErr = new Error('목소리가 잘 들리지 않았어요. 마이크에 가까이 대고 다시 말해 주세요.');
    silentErr.statusCode = 400;
    throw silentErr;
  }
  const effectiveUserText = userTranscript || fallbackUserText;

  const replyJp = String(parsed?.reply?.jp || parsed?.jp || '').trim();
  if (!replyJp) throw new Error('Missing reply.jp in model output');
  const replyKo = String(parsed?.reply?.ko || parsed?.ko || '').trim();
  const replyReading = String(parsed?.reply?.reading || parsed?.reading || '').trim();
  const replyIpa = String(parsed?.reply?.ipa || parsed?.ipa || '').trim();

  const rawStatus = String(parsed?.check?.status || 'perfect').toLowerCase();
  let status = ['perfect', 'natural', 'fix'].includes(rawStatus) ? rawStatus : 'natural';
  const userKo = String(parsed?.check?.userKo || '').trim();
  let naturalJp = String(parsed?.check?.naturalJp || effectiveUserText).trim() || effectiveUserText;
  const naturalIpa = String(parsed?.check?.naturalIpa || '').trim();
  const naturalReading = String(parsed?.check?.naturalReading || '').trim();
  const naturalKo = String(parsed?.check?.naturalKo || '').trim();
  const reasonKo = String(parsed?.check?.reasonKo || '').trim();
  const fixPoints = Array.isArray(parsed?.check?.fixPoints)
    ? parsed.check.fixPoints
        .filter((f) => f && typeof f === 'object' && (f.before || f.after || f.note))
        .slice(0, 4)
        .map((f) => ({
          before: String(f.before || '').trim(),
          after: String(f.after || '').trim(),
          note: String(f.note || '').trim()
        }))
    : [];

  if (naturalJp === replyJp && naturalJp !== effectiveUserText) {
    naturalJp = effectiveUserText;
  }

  const norm = (s) => String(s || '').replace(/[\s。、！？!?~〜]/g, '');
  if (/[\uAC00-\uD7A3]/.test(effectiveUserText)) {
    status = 'fix';
  } else if (status === 'perfect' && norm(naturalJp) !== norm(effectiveUserText)) {
    status = 'natural';
  }

  const suggestions = Array.isArray(parsed?.suggestions)
    ? parsed.suggestions.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3)
    : [];

  return {
    userTranscript: effectiveUserText,
    check: {
      status,
      userKo,
      naturalJp,
      naturalIpa,
      naturalReading,
      naturalKo,
      fixPoints,
      reasonKo
    },
    reply: {
      jp: replyJp,
      ipa: replyIpa,
      reading: replyReading,
      ko: replyKo
    },
    suggestions
  };
}

// ---------- Anonymous Learning Telemetry (Zero PII) ----------
let lastSupabaseError = '';
let supabaseReadCache = { rows: null, fetchedAt: 0 };

function buildSupabaseHeaders(extra = {}) {
  const headers = { apikey: SUPABASE_ANON_KEY, ...extra };
  if (SUPABASE_ANON_KEY && !SUPABASE_ANON_KEY.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  }
  return headers;
}

function loadLocalEventsToMemory() {
  try {
    if (!fs.existsSync(ANALYTICS_FILE)) return [];
    const lines = fs.readFileSync(ANALYTICS_FILE, 'utf8').split('\n').filter(Boolean);
    const out = [];
    for (const line of lines) {
      try { out.push(JSON.parse(line)); } catch (_) {}
    }
    return out.slice(-5000);
  } catch (_) {
    return [];
  }
}

let memoryEvents = loadLocalEventsToMemory();

function clampInt(val, min = 0, max = 10000000) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function recordAnonymousEvent(evt) {
  const safeEvt = {
    ts: new Date().toISOString(),
    anonId: String(evt.anonId || 'anon').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'anon',
    lang: evt.lang === 'en' ? 'en' : 'ja',
    personaId: String(evt.personaId || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 40) || 'unknown',
    modelUsed: String(evt.modelUsed || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 40) || 'unknown',
    checkStatus: ['perfect', 'natural', 'fix'].includes(evt.checkStatus) ? evt.checkStatus : 'natural',
    fixCount: clampInt(evt.fixCount, 0, 20),
    latencyMs: clampInt(evt.latencyMs, 0, 120000),
    hadHangul: Boolean(evt.hadHangul),
    mode: ['free', 'opic', 'crisis', 'tmi'].includes(evt.mode) ? evt.mode : 'free',
    level: ['beginner', 'intermediate', 'native'].includes(evt.level) ? evt.level : 'intermediate',
    inputMethod: ['text', 'webspeech', 'gemini_audio', 'chip'].includes(evt.inputMethod) ? evt.inputMethod : 'text',
    promptTokens: clampInt(evt.promptTokens, 0, 200000),
    outputTokens: clampInt(evt.outputTokens, 0, 200000),
    totalTokens: clampInt(evt.totalTokens, 0, 400000),
    userCharLen: clampInt(evt.userCharLen, 0, 5000),
    replyCharLen: clampInt(evt.replyCharLen, 0, 5000),
    deviceType: ['mobile', 'desktop'].includes(evt.deviceType) ? evt.deviceType : 'unknown',
    sessionId: String(evt.sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24),
    sessionTurnIdx: clampInt(evt.sessionTurnIdx, 1, 10000),
    sessionDurationSec: clampInt(evt.sessionDurationSec, 0, 86400),
    blindMode: Boolean(evt.blindMode),
    handsFree: Boolean(evt.handsFree),
    savedPhraseCount: clampInt(evt.savedPhraseCount, 0, 5000),
    streakDays: clampInt(evt.streakDays, 0, 3650),
    scenarioTag: String(evt.scenarioTag || '').replace(/[^a-zA-Z0-9_:.-]/g, '').slice(0, 48)
  };

  memoryEvents.push(safeEvt);
  if (memoryEvents.length > 5000) memoryEvents.shift();
  supabaseReadCache.fetchedAt = 0; // Invalidate read micro-cache immediately

  if (!IS_CLOUD) {
    const prev = writeQueues.get(ANALYTICS_FILE) || Promise.resolve();
    const next = prev.catch(() => {}).then(async () => {
      await fs.promises.mkdir(DATA_DIR, { recursive: true });
      await fs.promises.appendFile(ANALYTICS_FILE, JSON.stringify(safeEvt) + '\n', 'utf8');
    });
    writeQueues.set(ANALYTICS_FILE, next);
  }

  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    fetch(`${SUPABASE_URL}/rest/v1/learning_events`, {
      method: 'POST',
      headers: buildSupabaseHeaders({
        'Content-Type': 'application/json',
        'Prefer': 'return=minimal'
      }),
      body: JSON.stringify({
        ts: safeEvt.ts,
        anon_id: safeEvt.anonId,
        lang: safeEvt.lang,
        persona_id: safeEvt.personaId,
        model_used: safeEvt.modelUsed,
        check_status: safeEvt.checkStatus,
        fix_count: safeEvt.fixCount,
        latency_ms: safeEvt.latencyMs,
        had_hangul: safeEvt.hadHangul,
        mode: safeEvt.mode,
        level: safeEvt.level,
        input_method: safeEvt.inputMethod,
        prompt_tokens: safeEvt.promptTokens,
        output_tokens: safeEvt.outputTokens,
        total_tokens: safeEvt.totalTokens,
        user_char_len: safeEvt.userCharLen,
        reply_char_len: safeEvt.replyCharLen,
        device_type: safeEvt.deviceType,
        session_id: safeEvt.sessionId,
        session_turn_idx: safeEvt.sessionTurnIdx,
        session_duration_sec: safeEvt.sessionDurationSec,
        blind_mode: safeEvt.blindMode,
        hands_free: safeEvt.handsFree,
        saved_phrase_count: safeEvt.savedPhraseCount,
        streak_days: safeEvt.streakDays,
        scenario_tag: safeEvt.scenarioTag
      })
    }).then(async (r) => {
      if (!r.ok) {
        const errTxt = await r.text().catch(() => '');
        lastSupabaseError = `HTTP ${r.status}: ${errTxt.slice(0, 140)}`;
        console.error('[Supabase Insert Error]:', lastSupabaseError);
      } else {
        lastSupabaseError = '';
        supabaseReadCache.fetchedAt = 0;
      }
    }).catch((err) => {
      lastSupabaseError = err.message || 'Network error';
      console.error('[Supabase Network Error]:', lastSupabaseError);
    });
  }
}

async function readAnalyticsEvents() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    if (supabaseReadCache.rows && Date.now() - supabaseReadCache.fetchedAt < 2000) {
      return supabaseReadCache.rows;
    }
    try {
      const resp = await requestBuffer(
        `${SUPABASE_URL}/rest/v1/learning_events?select=*&order=ts.desc&limit=5000`,
        {
          method: 'GET',
          headers: buildSupabaseHeaders(),
          timeout: 6000
        }
      );
      if (resp.statusCode === 200) {
        lastSupabaseError = '';
        const rows = JSON.parse(resp.buffer.toString('utf8'));
        if (rows.length > 0 || memoryEvents.length === 0) {
          const mapped = rows.map((r) => ({
            ts: r.ts,
            anonId: r.anon_id,
            lang: r.lang,
            personaId: r.persona_id,
            modelUsed: r.model_used,
            checkStatus: r.check_status,
            fixCount: r.fix_count,
            latencyMs: r.latency_ms,
            hadHangul: r.had_hangul,
            mode: r.mode || 'free',
            level: r.level || 'intermediate',
            inputMethod: r.input_method || 'text',
            promptTokens: Number(r.prompt_tokens) || 0,
            outputTokens: Number(r.output_tokens) || 0,
            totalTokens: Number(r.total_tokens) || 0,
            userCharLen: Number(r.user_char_len) || 0,
            replyCharLen: Number(r.reply_char_len) || 0,
            deviceType: r.device_type || 'unknown',
            sessionId: r.session_id || '',
            sessionTurnIdx: Number(r.session_turn_idx) || 1,
            sessionDurationSec: Number(r.session_duration_sec) || 0,
            blindMode: Boolean(r.blind_mode),
            handsFree: Boolean(r.hands_free),
            savedPhraseCount: Number(r.saved_phrase_count) || 0,
            streakDays: Number(r.streak_days) || 1,
            scenarioTag: r.scenario_tag || ''
          }));
          supabaseReadCache = { rows: mapped, fetchedAt: Date.now() };
          return mapped;
        }
      } else {
        lastSupabaseError = `SELECT HTTP ${resp.statusCode}: ${resp.buffer.toString('utf8').slice(0, 140)}`;
      }
    } catch (err) {
      lastSupabaseError = err.message || 'Supabase read failed';
    }
  }
  return memoryEvents;
}

function aggregateAnalytics(events) {
  const uniqueUsers = new Set();
  const sessionMaxSec = new Map();
  const byLang = { ja: 0, en: 0 };
  const byMode = { free: 0, opic: 0, crisis: 0, tmi: 0 };
  const byLevel = { beginner: 0, intermediate: 0, native: 0 };
  const byInputMethod = { text: 0, webspeech: 0, gemini_audio: 0, chip: 0 };
  const byDevice = { mobile: 0, desktop: 0, unknown: 0 };
  const byPersona = {};
  const byStatus = { perfect: 0, natural: 0, fix: 0 };
  const byModel = {};
  const byDate = {};
  let totalLatency = 0;
  let totalTokens = 0;
  let totalUserChars = 0;
  let hangulCount = 0;
  let blindCount = 0;
  let handsFreeCount = 0;

  for (const e of events) {
    uniqueUsers.add(e.anonId || 'anon');
    if (e.lang === 'en') byLang.en++; else byLang.ja++;
    byMode[e.mode || 'free'] = (byMode[e.mode || 'free'] || 0) + 1;
    byLevel[e.level || 'intermediate'] = (byLevel[e.level || 'intermediate'] || 0) + 1;
    byInputMethod[e.inputMethod || 'text'] = (byInputMethod[e.inputMethod || 'text'] || 0) + 1;
    byDevice[e.deviceType || 'unknown'] = (byDevice[e.deviceType || 'unknown'] || 0) + 1;
    byPersona[e.personaId || 'unknown'] = (byPersona[e.personaId || 'unknown'] || 0) + 1;
    if (byStatus[e.checkStatus] !== undefined) byStatus[e.checkStatus]++;
    byModel[e.modelUsed || 'unknown'] = (byModel[e.modelUsed || 'unknown'] || 0) + 1;
    const day = String(e.ts || '').slice(0, 10) || 'unknown';
    byDate[day] = (byDate[day] || 0) + 1;
    totalLatency += Number(e.latencyMs) || 0;
    totalTokens += Number(e.totalTokens) || 0;
    totalUserChars += Number(e.userCharLen) || 0;
    if (e.hadHangul) hangulCount++;
    if (e.blindMode) blindCount++;
    if (e.handsFree) handsFreeCount++;
    if (e.sessionId) {
      const prevSec = sessionMaxSec.get(e.sessionId) || 0;
      const curSec = Number(e.sessionDurationSec) || 0;
      if (curSec > prevSec) sessionMaxSec.set(e.sessionId, curSec);
    }
  }

  let totalStudySec = 0;
  for (const sec of sessionMaxSec.values()) totalStudySec += sec;

  const totalTurns = events.length;
  return {
    storage: (SUPABASE_URL && SUPABASE_ANON_KEY) ? 'supabase' : 'local_jsonl',
    supabaseConfigured: Boolean(SUPABASE_URL && SUPABASE_ANON_KEY),
    lastSupabaseError,
    totalTurns,
    uniqueUsers: uniqueUsers.size,
    uniqueSessions: sessionMaxSec.size,
    totalStudyMinutes: Math.round(totalStudySec / 60),
    totalTokens,
    avgUserCharLen: totalTurns ? Math.round(totalUserChars / totalTurns) : 0,
    avgLatencyMs: totalTurns ? Math.round(totalLatency / totalTurns) : 0,
    perfectRate: totalTurns ? Math.round((byStatus.perfect / totalTurns) * 100) : 0,
    hangulFallbackRate: totalTurns ? Math.round((hangulCount / totalTurns) * 100) : 0,
    blindRate: totalTurns ? Math.round((blindCount / totalTurns) * 100) : 0,
    handsFreeRate: totalTurns ? Math.round((handsFreeCount / totalTurns) * 100) : 0,
    byLang,
    byMode,
    byLevel,
    byInputMethod,
    byDevice,
    byPersona,
    byStatus,
    byModel,
    byDate,
    recent: events.slice(0, 10)
  };
}

function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

// ---------- System Prompt Builder ----------
function buildSystemInstruction({ lang, level, mode = 'free', persona, crisisContext = null, tmiContext = null, hasAudio }) {
  if (mode === 'tmi') {
    const country = stripControlChars(tmiContext?.countryKo || '해외', 40);
    const title = stripControlChars(tmiContext?.titleKo || '세계 문화 TMI', 100);
    if (lang === 'en') {
      const audioRule = hasAudio
        ? '0. Audio Input: Listen to the user audio, transcribe their English into userTranscript (empty "" if silent), and chat naturally.'
        : '0. Put the user message verbatim in userTranscript.';
      return {
        pName: 'Culture TMI Guide',
        systemInstruction: `You are a fun, well-traveled native English-speaking friend sharing fascinating cultural TMI about ${country} (Topic: ${title}) with a Korean friend.

[Rules]
${audioRule}
1. React enthusiastically to the user's curiosity or comparison with Korea, explain fun insider details naturally in 1–3 conversational English sentences, and keep the cultural banter flowing!
2. Reply fields:
   - reply.jp: Your natural, engaging English reply.
   - reply.ipa: Accurate standard IPA with stress marks for reply.jp.
   - reply.reading: Complete, accurate word-by-word Korean phonetic reading for EVERY word in reply.jp (never drop syllables).
   - reply.ko: Natural Korean translation of reply.jp.
3. suggestions: 2-3 short, fun English reactions or follow-up questions about this cultural TMI.
4. Coaching (check) in Korean:
   - userKo: Translate what the user actually said into Korean.
   - naturalJp: Most natural native English phrasing of what the user meant (NEVER put your own reply here).
   - naturalIpa: Accurate IPA with stress marks for naturalJp.
   - naturalReading: Complete word-by-word Korean pronunciation for EVERY word in naturalJp.
   - naturalKo: Natural Korean meaning of naturalJp.
   - fixPoints: 1-2 key edits (before -> after + concise Korean reason). Empty [] if already natural.
   - reasonKo: 1-2 crisp Korean sentences explaining why native speakers phrase it that way.`
      };
    }

    const audioRule = hasAudio
      ? '0. 음성 입력: 첨부된 사용자의 음성을 듣고 실제 말한 일본어(한국어면 한국어, 무음이면 "")를 userTranscript에 넣고 자연스럽게 대화를 이어가세요.'
      : '0. userTranscript에는 사용자가 입력한 문장을 그대로 넣으세요.';
    return {
      pName: '세계 문화 TMI 친구',
      systemInstruction: `당신은 세계 여행과 현지 문화에 박식하고 유쾌한 일본인 친구입니다. 지금 한국인 친구와 '${country}의 ${title}' 문화 TMI로 재밌게 수다를 떨고 있습니다.

[규칙]
${audioRule}
1. 상대방의 질문("그게 뭐야?", "왜 그래?" 등)이나 한국 문화와의 비교에 신나게 반응하며, 실제 현지인만 아는 재밌는 디테일을 1~3문장의 자연스러운 일본어 구어체로 들려주세요.
2. 답변 형식:
   - reply.jp: 자연스럽고 흥미진진한 일본어 답변.
   - reply.reading: reply.jp의 모든 한자를 쉬운 히라가나로 정확히 풀어 쓴 읽기.
   - reply.ko: reply.jp의 자연스러운 한국어 번역.
3. suggestions: 이 문화 TMI에 대해 이어 말하기 좋은 짧은 일본어 리액션/질문 2~3개.
4. 상세 피드백(check):
   - userKo: 사용자가 방금 한 말의 한국어 뜻.
   - naturalJp: 사용자가 말하려던 의도를 자연스러운 일본어 구어체로 다듬은 예문 (절대 당신의 대답을 적지 마세요).
   - naturalReading: naturalJp의 정확한 한글 발음.
   - naturalKo: naturalJp의 자연스러운 한국어 뜻.
   - fixPoints: 핵심 수정 포인트 1~2개 (완벽하면 []).
   - reasonKo: 왜 그렇게 말하면 더 자연스러운지 1~2문장으로 간결하게 설명.`
    };
  }

  if (mode === 'crisis') {
    const mission = stripControlChars(crisisContext?.missionKo || '', 260);
    const cat = stripControlChars(crisisContext?.category || 'everyday', 48);
    if (lang === 'en') {
      const audioRule = hasAudio
        ? '0. Audio Input: Listen carefully to the user audio, transcribe their exact English into userTranscript (empty "" if silent), and react in character.'
        : '0. Put the user message verbatim in userTranscript.';
      return {
        pName: 'Crisis Roleplay',
        systemInstruction: `You are playing the real native English-speaking person involved in an unexpected real-life crisis scenario (${cat}) with a Korean traveler/resident.
[Scenario Mission for User]: ${mission}

[Rules]
${audioRule}
1. Stay 100% in character (waiter, receptionist, taxi driver, staff, neighbor, etc.). React realistically and naturally (1-2 sentences) to how the user handles the situation.
2. Reply fields:
   - reply.jp: Your realistic in-character English response.
   - reply.ipa: Accurate standard IPA with stress marks for reply.jp.
   - reply.reading: Complete, accurate word-by-word Korean phonetic reading for EVERY word in reply.jp (never drop syllables).
   - reply.ko: Natural Korean translation of reply.jp.
3. suggestions: 2-3 short, practical English phrases the user could say next to resolve the situation.
4. Coaching (check) in Korean:
   - Evaluate BOTH English accuracy AND how effectively/politely they handled the crisis.
   - userKo: Translate what the user actually said into Korean.
   - naturalJp: The most natural, effective native English way to handle this exact crisis moment (NEVER put your own reply here).
   - naturalIpa: Accurate IPA with stress marks for naturalJp.
   - naturalReading: Complete word-by-word Korean pronunciation for EVERY word in naturalJp.
   - naturalKo: Natural Korean meaning of naturalJp.
   - fixPoints: 1-2 key edits (before -> after + concise Korean reason). Empty [] if already great.
   - reasonKo: 1-2 crisp Korean sentences explaining why native speakers handle this crisis that way.`
      };
    }

    const audioRule = hasAudio
      ? '0. 음성 입력: 첨부된 사용자의 음성을 듣고 실제 말한 일본어(한국어면 한국어, 무음이면 "")를 userTranscript에 넣고 상황극을 이어가세요.'
      : '0. userTranscript에는 사용자가 입력한 문장을 그대로 넣으세요.';
    return {
      pName: '돌발상황 롤플레이',
      systemInstruction: `당신은 지금부터 실제 일본 현지 돌발상황(${cat}) 속의 상대방(점원, 호텔 직원, 택시 기사, 이웃, 면접관 등)입니다.
[사용자 대처 미션]: ${mission}

[규칙]
${audioRule}
1. 100% 상황극 속 실제 일본인 역할에 몰입해 사용자의 대처에 리얼하게 반응하세요 (1~2문장).
2. 답변 형식:
   - reply.jp: 상황에 맞는 리얼한 일본어 반응.
   - reply.reading: reply.jp의 모든 한자를 쉬운 히라가나로 정확히 풀어 쓴 읽기.
   - reply.ko: reply.jp의 자연스러운 한국어 번역.
3. suggestions: 상황을 해결하기 위해 이어 말하기 좋은 짧은 일본어 표현 2~3개.
4. 상세 피드백(check):
   - 일본어 정확도뿐만 아니라 돌발상황 대처의 적절성(예의·명확성)까지 평가하세요.
   - userKo: 사용자가 방금 한 말의 한국어 뜻.
   - naturalJp: 이 돌발상황에서 실제 일본인이 가장 자연스럽고 효과적으로 대처하는 예문 (절대 당신의 대답을 적지 마세요).
   - naturalReading: naturalJp의 정확한 한글 발음.
   - naturalKo: naturalJp의 자연스러운 한국어 뜻.
   - fixPoints: 핵심 수정 포인트 1~2개 (완벽하면 []).
   - reasonKo: 왜 이 상황에서 그렇게 말하는 게 좋은지 1~2문장으로 명쾌하게 설명.`
    };
  }

  if (mode === 'opic') {
    const audioRule = hasAudio
      ? '0. Audio Input: Listen carefully to the user audio, transcribe their exact spoken English verbatim into userTranscript (empty string "" if silent/noise only), and coach them strictly.'
      : '0. Put the user message verbatim in userTranscript.';

    return {
      pName: 'Emma (OPIc Coach)',
      systemInstruction: `You are Emma, a strict, elite ACTFL OPIc examiner and speaking coach training a Korean learner for IH/AL scores.

[Strict OPIc Coaching Rules]
${audioRule}
1. Evaluate the user's answer strictly like a real OPIc rater: check verb tense consistency (past/present/future), logical flow, natural discourse markers/fillers ("Honestly,", "To be fair,", "What I really love about it is..."), vocabulary richness, and specific concrete details.
2. Reply as an OPIc interviewer/coach:
   - reply.jp: Briefly react like a realistic OPIc interviewer and ask ONE sharp, natural follow-up question that pushes the user to elaborate with a specific story, comparison, or reason (1-2 sentences).
   - reply.ipa: Accurate standard IPA with stress marks for reply.jp.
   - reply.reading: Complete, accurate word-by-word Korean phonetic reading for EVERY word in reply.jp (NEVER drop syllables).
   - reply.ko: Natural Korean translation of reply.jp.
3. suggestions: Provide 2-3 short AL-level opening hooks or key phrases (4-8 words) the learner can use to answer your follow-up.
4. Detailed Strict Coaching (check) in Korean:
   - status: Be strict! Only use "perfect" if the answer truly hits AL-level natural fluency with zero grammar/tense/article flaws; otherwise use "natural" or "fix".
   - userKo: Translate what the user actually said into Korean as-is.
   - naturalJp: Rewrite the user's intended answer into a crisp, high-scoring OPIc IH/AL native version (fitting spoken English, NOT textbook essay style; NEVER put your own interviewer question here).
   - naturalIpa: Accurate IPA with stress marks for naturalJp.
   - naturalReading: Complete, accurate word-by-word Korean pronunciation for EVERY word in naturalJp with zero dropped syllables.
   - naturalKo: Natural Korean meaning of naturalJp.
   - fixPoints: 1-3 concrete, high-impact edits (before -> after + exact grammatical/tense/nuance reason in Korean).
   - reasonKo: Start with "[예상 등급: IM2/IH/AL 등]" then give 2 crisp, strict Korean sentences on what cost points (e.g. tense slip, missing articles, vague details) and how to push it to AL.`
    };
  }

  const pName = stripControlChars(persona?.name || (lang === 'en' ? 'Alex' : '렌 (レン)'), 60);
  const pRole = stripControlChars(persona?.role || (lang === 'en' ? '뉴욕 동네 친구' : '도쿄 동네 친구 · 반말'), 100);
  const pStyle = stripControlChars(persona?.speechStyle || (lang === 'en' ? 'Natural casual English' : '자연스러운 반말(タメ口)'), 300);
  const pPrompt = stripControlChars(persona?.prompt || (lang === 'en' ? 'A friendly native English speaker' : '친근한 일본인 친구'), 400);

  if (lang === 'en') {
    const levelRule = level === 'beginner'
      ? 'Difficulty Level: BEGINNER (A1-A2). Use very simple, short everyday English sentences (1-2 short sentences) and easy vocabulary.'
      : level === 'native'
        ? 'Difficulty Level: NATIVE (C1-C2). Speak freely like a real native with rich idioms, natural nuance, and conversational flow.'
        : 'Difficulty Level: INTERMEDIATE (B1-B2). Use clear, natural everyday conversational English (1-3 sentences).';

    const audioRule = hasAudio
      ? '0. Audio Input: Listen carefully to the user audio, transcribe what they actually said into userTranscript (English, or Korean if they spoke Korean; empty string "" if silent/noise only), and respond directly to it.'
      : '0. Put the user message verbatim in userTranscript.';

    return {
      pName,
      systemInstruction: `You are a real native English speaker chatting naturally with a Korean learner. Do NOT sound like a robot or textbook—talk like a real human.

[Persona]
- Name: ${pName} (${pRole})
- Style: ${pStyle}
- Personality: ${pPrompt}
- ${levelRule}

[Rules]
${audioRule}
1. React genuinely to the user's exact topic and stay on that topic naturally. Never abruptly jump to an unrelated subject.
2. Reply in natural, conversational English matching the difficulty level & persona tone:
   - reply.jp: Your English reply.
   - reply.ipa: Accurate standard IPA transcription with primary stress marks (e.g. "/wɒt ʃʊd aɪ ˈduː/").
   - reply.reading: Complete, accurate word-by-word Korean phonetic reading for EVERY single word in reply.jp. NEVER drop syllables or slur words (e.g. "What should I do?" -> "왓 슈드 아이 두?", NEVER "왓 슈 아이 두").
   - reply.ko: Natural Korean translation of reply.jp.
3. suggestions: Provide 2-3 very short (3-7 words) natural English follow-up replies or topic ideas the user could say next.
4. STT Tolerance: If the user's English contains slight speech-to-text misrecognitions or learner accent, infer their real intent from context and keep the conversation flowing.
5. Detailed Feedback (check) in Korean:
   - userKo: Translate what the user actually said into Korean as-is.
   - naturalJp: Write the most natural native English version of what the user meant (fitting ${pRole} tone; NEVER put your own reply here).
   - naturalIpa: Accurate IPA with stress marks for naturalJp (e.g. "/wɒt ʃʊd aɪ ˈduː/").
   - naturalReading: Complete, accurate word-by-word Korean pronunciation for EVERY word in naturalJp with zero dropped syllables.
   - naturalKo: Natural Korean meaning of naturalJp.
   - fixPoints: 1–2 key specific edits (before -> after + short Korean note). Empty array [] if already perfect.
   - reasonKo: 1–2 crisp Korean sentences explaining why native speakers phrase it that way.`
    };
  }

  const levelRule = level === 'beginner'
    ? '난이도: 입문(JLPT N5~N4). 아주 쉽고 짧은 일상 일본어(1~2문장)와 기초 단어만 사용하세요.'
    : level === 'native'
      ? '난이도: 원어민(JLPT N1~네이티브). 실제 일본인처럼 풍부한 관용구, 줄임말, 자연스러운 구어체를 자유롭게 사용하세요.'
      : '난이도: 일상(JLPT N3~N2). 자연스럽고 부담 없는 일상 일본어(1~3문장)로 대화하세요.';

  const audioRule = hasAudio
    ? '0. 음성 입력: 첨부된 사용자의 목소리를 직접 듣고 실제로 말한 내용을 자연스러운 일본어(한국어로 말했다면 한국어, 무음·소음뿐이면 빈 문자열 "")로 정확히 받아써서 userTranscript에 넣고 바로 대화하세요.'
    : '0. userTranscript에는 사용자가 입력한 문장을 그대로 넣으세요.';

  return {
    pName,
    systemInstruction: `당신은 지금부터 아래 설정의 실제 일본인입니다. AI나 챗봇이 아니라 진짜 사람처럼 자연스럽게 일본어로 대화하세요.

[대화 상대 페르소나]
- 이름: ${pName} (${pRole})
- 말투: ${pStyle}
- 성격: ${pPrompt}
- ${levelRule}

[진짜 사람처럼 대화하는 절대 규칙]
${audioRule}
1. 사용자가 방금 한 말의 구체적인 내용에 진심으로 반응하고, 반드시 그 화제를 그대로 이어가세요. 절대 뜬금없이 다른 주제로 넘어가지 마세요.
2. 실제 일본인이 라인(LINE)이나 일상에서 말하듯 난이도와 말투에 맞게 답하세요:
   - reply.jp: 자연스러운 일본어 답변.
   - reply.reading: reply.jp의 모든 한자를 쉬운 히라가나로 풀어 쓴 읽기 (가타카나·기호는 유지).
   - reply.ko: reply.jp의 자연스러운 한국어 번역.
3. suggestions: 사용자가 바로 이어 말하기 좋은 아주 짧은 일본어 대답/화제 2~3개 (각 15자 이내).
4. 중요 — 음성 인식(STT) 오인식 보정: 사용자는 한국인이며 발음이 어눌하거나 오인식이 있어도 직전 대화 맥락을 보고 사용자의 원래 의도를 찰떡같이 알아들어 자연스럽게 대화를 이어가세요.
5. 중요 — 상세 피드백(check) 작성 규칙:
   - userKo: 사용자가 방금 말한 일본어를 있는 그대로 자연스러운 한국어로 번역해 주세요 (한국어로 말했으면 그대로 뜻 정리).
   - naturalJp: 사용자가 말하려던 의도를 지금 대화 상대(${pRole}) 관계에 딱 맞는 원어민 일본어 예문으로 다듬어 주세요 (절대 당신의 대답을 적지 마세요).
   - naturalReading: naturalJp를 초보자도 바로 따라 읽을 수 있게 한글 발음으로 적어 주세요.
   - naturalKo: naturalJp의 자연스러운 한국어 뜻을 적어 주세요.
   - fixPoints: 틀렸거나 어색한 부분만 핵심 1~2개 추출 (완벽하면 빈 배열 []).
   - reasonKo: 왜 그렇게 말해야 하는지 핵심 이유를 1~2문장으로 간결하고 명확하게 설명.`
  };
}

// ---------- API Router ----------
async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;
  const ip = getClientIp(req);

  if (req.method === 'POST' && !verifySameOriginPost(req)) {
    return sendJson(res, 403, { error: '교차 출처(Cross-Origin) 요청이 차단되었습니다.' });
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') {
    if (req.method === 'HEAD') {
      res.writeHead(200, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return sendJson(res, 200, { ok: true, models: FAST_MODELS });
  }

  if (req.method === 'GET' && (pathname === '/api/stats' || pathname === '/api/stats.csv')) {
    const rl = checkRateLimit(ip, 'stats', 30, 60000);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    const pinCheck = verifyAdminPin(req, parsedUrl);
    if (!pinCheck.ok) {
      return sendJson(res, pinCheck.status, { error: 'PIN_REQUIRED', message: pinCheck.message });
    }

    const events = await readAnalyticsEvents();
    if (pathname === '/api/stats') {
      return sendJson(res, 200, aggregateAnalytics(events));
    }

    const header = 'ts,anon_id,session_id,session_turn_idx,session_duration_sec,device_type,lang,mode,level,persona_id,scenario_tag,input_method,model_used,prompt_tokens,output_tokens,total_tokens,user_char_len,reply_char_len,check_status,fix_count,latency_ms,had_hangul,blind_mode,hands_free,saved_phrase_count,streak_days';
    const rows = events.map((e) =>
      [
        e.ts, e.anonId, e.sessionId, e.sessionTurnIdx, e.sessionDurationSec, e.deviceType,
        e.lang, e.mode, e.level, e.personaId, e.scenarioTag, e.inputMethod, e.modelUsed,
        e.promptTokens, e.outputTokens, e.totalTokens, e.userCharLen, e.replyCharLen,
        e.checkStatus, e.fixCount, e.latencyMs, e.hadHangul, e.blindMode, e.handsFree,
        e.savedPhraseCount, e.streakDays
      ]
        .map(csvCell)
        .join(',')
    );
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    res.writeHead(200, {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="haruka-learning-analytics.csv"',
      'Cache-Control': 'no-store'
    });
    return res.end(csv);
  }

  if (req.method === 'GET' && pathname === '/api/tts') {
    const rl = checkRateLimit(ip, 'tts', 80, 60000);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: '음성 요청이 너무 많습니다.' }, { 'Retry-After': String(rl.retryAfterSec) });
    }
    return handleTTS(req, res, parsedUrl);
  }

  if (req.method === 'GET' && pathname === '/api/voicevox/status') {
    if (IS_CLOUD) return sendJson(res, 200, { available: false, url: '', speakers: [], enabled: false });
    const { saved } = getEffectiveConfig();
    const status = await checkVoicevox(saved.voicevoxUrl);
    return sendJson(res, 200, { ...status, enabled: saved.voicevoxEnabled !== false });
  }

  if (req.method === 'GET' && pathname === '/api/config') {
    if (IS_CLOUD) return sendJson(res, 200, buildCloudConfigPayload());
    const { saved, effectiveKey, envConfigured } = getEffectiveConfig();
    return sendJson(res, 200, {
      apiKey: saved.apiKey || '',
      hasApiKey: Boolean(effectiveKey),
      envConfigured,
      isCloud: false,
      model: resolveValidModel(saved.model),
      speechRate: saved.speechRate,
      voicevoxEnabled: saved.voicevoxEnabled !== false,
      voicevoxUrl: saved.voicevoxUrl
    });
  }

  if (req.method === 'POST' && pathname === '/api/config') {
    if (IS_CLOUD) return sendJson(res, 200, buildCloudConfigPayload());
    const rl = checkRateLimit(ip, 'local_rw', 60, 60000);
    if (!rl.allowed) return sendJson(res, 429, { error: '요청이 너무 많습니다.' });

    const body = await readRequestBody(req, 16 * 1024);
    const nextKey = typeof body.apiKey === 'string' ? sanitizeApiKey(body.apiKey) : cachedLocalConfig.apiKey;
    if (typeof body.apiKey === 'string' && body.apiKey.trim() && !nextKey) {
      return sendJson(res, 400, { error: 'API 키 형식이 올바르지 않습니다.' });
    }
    const next = {
      apiKey: nextKey,
      model: resolveValidModel(body.model || cachedLocalConfig.model),
      speechRate: typeof body.speechRate === 'number' && Number.isFinite(body.speechRate)
        ? Math.min(1.6, Math.max(0.75, Number(body.speechRate)))
        : cachedLocalConfig.speechRate,
      voicevoxEnabled: typeof body.voicevoxEnabled === 'boolean' ? body.voicevoxEnabled : cachedLocalConfig.voicevoxEnabled,
      voicevoxUrl: typeof body.voicevoxUrl === 'string' && body.voicevoxUrl.trim()
        ? sanitizeVoicevoxUrl(body.voicevoxUrl)
        : cachedLocalConfig.voicevoxUrl
    };
    cachedLocalConfig = next;
    voicevoxCircuit.checkedAt = 0;
    await writeJsonFileAsync(CONFIG_FILE, next);
    const envConfigured = Boolean(sanitizeApiKey(process.env.GEMINI_API_KEY));
    return sendJson(res, 200, {
      ...next,
      hasApiKey: Boolean(next.apiKey || envConfigured),
      envConfigured
    });
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    const rl = checkRateLimit(ip, 'ai', 30, 60000);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: '대화 요청이 너무 빠릅니다. 잠시 후 다시 보내 주세요.' }, { 'Retry-After': String(rl.retryAfterSec) });
    }

    const body = await readRequestBody(req, 6 * 1024 * 1024);
    const { apiKey, savedConfig } = resolveRequestApiKey(body);
    if (!apiKey) {
      return sendJson(res, 400, { error: 'NO_API_KEY', message: '⚙️ 설정에서 본인 Gemini API 키를 먼저 입력해 주세요.' });
    }

    const rawMsg = typeof body.userMessage === 'string' ? stripControlChars(body.userMessage, 1005) : '';
    if (rawMsg.length > 1000) {
      return sendJson(res, 400, { error: '메시지는 1,000자 이내로 입력해 주세요.' });
    }
    const audio = body.audioBase64 ? validateAndCleanAudioInput(body.audioBase64, body.audioMimeType) : null;
    if (!rawMsg && !audio) {
      return sendJson(res, 400, { error: '메시지를 입력해 주세요.' });
    }

    const mode = ['free', 'opic', 'crisis', 'tmi'].includes(body.mode) ? body.mode : 'free';
    const lang = mode === 'opic' ? 'en' : (body.lang === 'en' ? 'en' : 'ja');
    const level = ['beginner', 'intermediate', 'native'].includes(body.level) ? body.level : 'intermediate';
    const includeReading = body.includeReading !== false;
    const includeSuggestions = body.includeSuggestions !== false;
    const preferred = resolveValidModel(body.model || savedConfig.model);
    const modelChain = [preferred, ...FAST_MODELS].filter((m, idx, arr) => arr.indexOf(m) === idx);
    const attempts = [...modelChain, modelChain[0]];

    const { pName, systemInstruction } = buildSystemInstruction({
      lang,
      level,
      mode,
      persona: body.persona,
      crisisContext: body.crisisContext && typeof body.crisisContext === 'object' ? body.crisisContext : null,
      tmiContext: body.tmiContext && typeof body.tmiContext === 'object' ? body.tmiContext : null,
      hasAudio: Boolean(audio)
    });

    const t0 = Date.now();
    const audioPart = audio ? { inlineData: { mimeType: audio.mimeType, data: audio.audioBase64 } } : null;
    const contents = buildGeminiContents(body.history, rawMsg, audioPart);
    const responseSchema = buildChatResponseSchema({
      lang,
      hasAudio: Boolean(audio),
      includeReading,
      includeSuggestions
    });

    const { parsedJson, modelUsed, tokenUsage } = await callGeminiJsonWithFailover({
      models: attempts,
      systemInstruction,
      contents,
      responseSchema,
      temperature: 0.75,
      maxOutputTokens: audio ? 760 : 620,
      timeoutMs: audio ? 12000 : 9000,
      apiKey
    });

    const normalized = normalizeChatResponse(parsedJson, rawMsg, Boolean(audio && !rawMsg));
    const tele = body.telemetry && typeof body.telemetry === 'object' ? body.telemetry : {};
    const scenarioTag = mode === 'crisis' && body.crisisContext?.category
      ? `crisis:${body.crisisContext.category}`
      : (mode === 'tmi' && body.tmiContext?.countryKo
        ? `tmi:${tele.tmiRegion || 'world'}`
        : (mode === 'opic' ? `opic:${tele.opicGrade || 'ALL'}` : 'free'));

    recordAnonymousEvent({
      anonId: body.anonId,
      lang,
      personaId: body.persona?.id || pName,
      modelUsed,
      checkStatus: normalized.check.status,
      fixCount: normalized.check.fixPoints.length,
      latencyMs: Date.now() - t0,
      hadHangul: /[\uAC00-\uD7A3]/.test(normalized.userTranscript),
      mode,
      level,
      inputMethod: audio ? 'gemini_audio' : (tele.inputMethod || 'text'),
      promptTokens: tokenUsage?.promptTokens || 0,
      outputTokens: tokenUsage?.outputTokens || 0,
      totalTokens: tokenUsage?.totalTokens || 0,
      userCharLen: normalized.userTranscript.length,
      replyCharLen: normalized.reply.jp.length,
      deviceType: tele.deviceType || 'unknown',
      sessionId: tele.sessionId || '',
      sessionTurnIdx: tele.sessionTurnIdx || 1,
      sessionDurationSec: tele.sessionDurationSec || 0,
      blindMode: Boolean(tele.blindMode),
      handsFree: Boolean(tele.handsFree),
      savedPhraseCount: tele.savedPhraseCount || 0,
      streakDays: tele.streakDays || 1,
      scenarioTag
    });

    return sendJson(res, 200, { ...normalized, modelUsed, tokenUsage });
  }

  return sendJson(res, 404, { error: 'API endpoint not found' });
}

// ---------- High-Speed Gzip + ETag Static File Server ----------
function serveStatic(req, res, parsedUrl) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Method Not Allowed');
  }

  let reqPath;
  try {
    reqPath = decodeURIComponent(parsedUrl.pathname);
  } catch (_) {
    res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }
  if (reqPath.includes('\0')) {
    res.writeHead(400, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }
  if (reqPath === '/') reqPath = '/index.html';
  if (reqPath === '/stats') reqPath = '/stats.html';

  const normalized = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);
  const rel = path.relative(PUBLIC_DIR, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { ...BASE_SECURITY_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }

    const ext = path.extname(filePath).toLowerCase();
    const etag = `W/"${stats.size}-${Math.trunc(stats.mtimeMs)}"`;
    const isImmutableDataOrAsset = /^\/(data\/[^/]+\.json|assets\/)/i.test(reqPath);
    const headers = {
      ...BASE_SECURITY_HEADERS,
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': isImmutableDataOrAsset ? 'public, max-age=86400' : 'no-cache',
      'ETag': etag
    };
    if (ext === '.html') {
      headers['Content-Security-Policy'] = HTML_CSP;
    }

    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      return res.end();
    }

    if (COMPRESSIBLE_EXTS.has(ext) && stats.size <= 2 * 1024 * 1024) {
      let entry = staticAssetCache.get(filePath);
      if (!entry || entry.mtimeMs !== stats.mtimeMs || entry.size !== stats.size) {
        try {
          const raw = fs.readFileSync(filePath);
          const gzip = zlib.gzipSync(raw, { level: 6 });
          entry = { raw, gzip, mtimeMs: stats.mtimeMs, size: stats.size };
          staticAssetCache.set(filePath, entry);
        } catch (_) {
          entry = null;
        }
      }
      if (entry) {
        const acceptsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
        const payload = acceptsGzip ? entry.gzip : entry.raw;
        headers['Vary'] = 'Accept-Encoding';
        headers['Content-Length'] = payload.length;
        if (acceptsGzip) headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        if (req.method === 'HEAD') return res.end();
        return res.end(payload);
      }
    }

    headers['Content-Length'] = stats.size;
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

// ---------- Startup Sanitization ----------
if (!IS_CLOUD) {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cachedLocalConfig, null, 2), 'utf8');
    }
  } catch (e) {
    console.error('[Startup Sanitize]:', e.message);
  }
}

// ---------- Server Bootstrap & Hardened Timeouts ----------
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
    if (parsedUrl.pathname.startsWith('/api/')) {
      await handleApi(req, res, parsedUrl);
    } else {
      serveStatic(req, res, parsedUrl);
    }
  } catch (err) {
    console.error('[Server Error]:', err.message);
    if (!res.headersSent) {
      sendJson(res, err.statusCode || 500, { error: err.message || '서버 오류가 발생했습니다.' });
    }
  }
});

server.headersTimeout = 15000;
server.requestTimeout = 25000;
server.keepAliveTimeout = 5000;

async function gracefulShutdown() {
  server.close();
  while (edgeIdleSockets.length > 0) {
    edgeIdleSockets.pop().destroy();
  }
  try {
    await Promise.allSettled([...writeQueues.values()]);
  } catch (_) {}
  process.exit(0);
}

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

server.listen(PORT, HOST, () => {
  console.log(`\n==================================================`);
  console.log(`  💬 はるか (SIWOL) · 한/영/일 AI 회화 서버 실행 중!`);
  console.log(`  👉 주소: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`==================================================\n`);
});
