const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || '0.0.0.0';
const IS_CLOUD = Boolean(process.env.RENDER || process.env.RAILWAY_ENVIRONMENT || process.env.FLY_APP_NAME);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const DICT_CACHE_FILE = path.join(DATA_DIR, 'dict-cache.json');
const ANALYTICS_FILE = path.join(DATA_DIR, 'analytics.jsonl');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SUPABASE_ANON_KEY = (process.env.SUPABASE_ANON_KEY || '').trim();

fs.mkdirSync(DATA_DIR, { recursive: true });

// Empirically verified fast, low-latency live models on Google Gemini API
const FAST_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
  'gemini-3.6-flash'
];

const DEFAULT_STATE = {
  activePersonaId: 'friend_ren',
  autoSpeak: false,
  showMeaning: true,
  conversations: {}
};

const DEFAULT_CONFIG = {
  apiKey: '',
  model: 'gemini-3.5-flash-lite',
  speechRate: 1.15,
  voicevoxEnabled: true,
  voicevoxUrl: 'http://127.0.0.1:50021'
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

const ttsCache = new Map();

// Circuit breaker so closed VOICEVOX doesn't add 1-2s TCP timeout to every TTS request
const voicevoxCircuit = {
  available: null,
  checkedAt: 0,
  ttlMs: 30000
};

// Serialized per-file write queue to prevent concurrent JSON corruption on Windows
const writeQueues = new Map();

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(fallback, null, 2), 'utf8');
      return JSON.parse(JSON.stringify(fallback));
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return JSON.parse(JSON.stringify(fallback));
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return JSON.parse(JSON.stringify(fallback));
    }
    return { ...JSON.parse(JSON.stringify(fallback)), ...parsed };
  } catch (err) {
    console.error(`[readJsonFile] ${filePath}:`, err.message);
    return JSON.parse(JSON.stringify(fallback));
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
      // Fallback on Windows if rename collides with antivirus/indexer lock
      await fs.promises.writeFile(filePath, serialized, 'utf8');
      fs.promises.unlink(tmpPath).catch(() => {});
    }
  });
  writeQueues.set(filePath, next);
  return next;
}

function sendJson(res, statusCode, payload) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readRequestBody(req, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('요청 데이터가 너무 큽니다.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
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

function resolveValidModel(modelName) {
  return FAST_MODELS.includes(modelName) ? modelName : FAST_MODELS[0];
}

function getEffectiveConfig() {
  const saved = readJsonFile(CONFIG_FILE, DEFAULT_CONFIG);
  saved.model = resolveValidModel(saved.model);
  const envKey = (process.env.GEMINI_API_KEY || '').trim();
  const effectiveKey = (saved.apiKey || '').trim() || envKey;
  return { saved, effectiveKey, envConfigured: Boolean(envKey) };
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function requestBuffer(targetUrl, options = {}) {
  const timeoutMs = options.timeout || 12000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Request timed out')), timeoutMs);

  try {
    const headers = { ...(options.headers || {}) };
    // Let fetch compute Content-Length automatically
    delete headers['Content-Length'];
    delete headers['content-length'];

    const resp = await fetch(targetUrl, {
      method: options.method || 'GET',
      headers,
      body: options.body || undefined,
      redirect: 'follow',
      signal: controller.signal
    });
    const arrayBuf = await resp.arrayBuffer();
    return {
      statusCode: resp.status,
      headers: Object.fromEntries(resp.headers.entries()),
      buffer: Buffer.from(arrayBuf)
    };
  } catch (err) {
    if (err?.name === 'AbortError' || /aborted|timed out/i.test(String(err?.message))) {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- VOICEVOX Engine Helpers ----------
async function checkVoicevox(baseUrl, { force = false } = {}) {
  const cleanUrl = (baseUrl || 'http://127.0.0.1:50021').replace(/\/+$/, '');
  try {
    const resp = await requestBuffer(`${cleanUrl}/speakers`, { method: 'GET', timeout: 1000 });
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
  const cleanUrl = (baseUrl || 'http://127.0.0.1:50021').replace(/\/+$/, '');
  const sp = Number.isFinite(Number(speakerId)) ? Number(speakerId) : 2;
  const queryUrl = `${cleanUrl}/audio_query?text=${encodeURIComponent(text)}&speaker=${sp}`;
  const qResp = await requestBuffer(queryUrl, { method: 'POST', timeout: 2500 });
  if (qResp.statusCode !== 200) throw new Error(`VOICEVOX audio_query ${qResp.statusCode}`);

  const queryJson = JSON.parse(qResp.buffer.toString('utf8'));
  queryJson.speedScale = Math.min(1.6, Math.max(0.7, Number(speedScale) || 1.15));
  const synthBody = JSON.stringify(queryJson);

  const sResp = await requestBuffer(`${cleanUrl}/synthesis?speaker=${sp}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(synthBody)
    },
    body: synthBody,
    timeout: 12000
  });
  if (sResp.statusCode !== 200 || !sResp.buffer || sResp.buffer.length < 200) {
    throw new Error(`VOICEVOX synthesis ${sResp.statusCode}`);
  }
  return sResp.buffer;
}

// Split long Japanese & English text into <=160 char chunks on sentence/word boundaries
function splitTtsChunks(text, maxLen = 160) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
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

async function handleTTS(req, res, parsedUrl) {
  const rawText = (parsedUrl.searchParams.get('text') || '').trim();
  const lang = parsedUrl.searchParams.get('lang') === 'en' ? 'en' : 'ja';
  const speaker = parsedUrl.searchParams.get('speaker') || '2';
  const rate = Math.min(1.6, Math.max(0.75, Number(parsedUrl.searchParams.get('rate')) || 1.15));
  if (!rawText) return sendJson(res, 400, { error: 'text parameter is required' });
  const text = rawText.slice(0, 600);

  const { saved } = getEffectiveConfig();

  // 1st priority (Japanese local only): Local VOICEVOX engine
  if (lang === 'ja' && !IS_CLOUD && saved.voicevoxEnabled !== false && await isVoicevoxReachable(saved.voicevoxUrl)) {
    const vvKey = `vv:${speaker}:${rate.toFixed(2)}:${text}`;
    if (ttsCache.has(vvKey)) {
      const cached = ttsCache.get(vvKey);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': cached.length,
        'X-TTS-Engine': 'voicevox',
        'Cache-Control': 'public, max-age=86400'
      });
      return res.end(cached);
    }
    try {
      const wav = await synthesizeVoicevox(text, speaker, rate, saved.voicevoxUrl);
      if (ttsCache.size >= 300) ttsCache.delete(ttsCache.keys().next().value);
      ttsCache.set(vvKey, wav);
      res.writeHead(200, {
        'Content-Type': 'audio/wav',
        'Content-Length': wav.length,
        'X-TTS-Engine': 'voicevox',
        'Cache-Control': 'public, max-age=86400'
      });
      return res.end(wav);
    } catch (_) {
      voicevoxCircuit.available = false;
      voicevoxCircuit.checkedAt = Date.now();
    }
  }

  // 2nd priority: Google Translate TTS (supports both Japanese & English + multi-chunk concatenation)
  const gKey = `gg:${lang}:${text}`;
  if (ttsCache.has(gKey)) {
    const cached = ttsCache.get(gKey);
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': cached.length,
      'X-TTS-Engine': 'google',
      'Cache-Control': 'public, max-age=86400'
    });
    return res.end(cached);
  }

  try {
    const chunks = splitTtsChunks(text, 160);
    const buffers = [];
    for (const chunk of chunks) {
      const ttsUrl = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${lang}&ttsspeed=1&q=${encodeURIComponent(chunk)}`;
      const result = await requestBuffer(ttsUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Referer': 'https://translate.google.com/',
          'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
        },
        timeout: 10000
      });
      if (result.statusCode !== 200 || !result.buffer || result.buffer.length < 100) {
        throw new Error(`TTS upstream ${result.statusCode}`);
      }
      buffers.push(result.buffer);
    }
    const merged = Buffer.concat(buffers);
    if (ttsCache.size >= 300) ttsCache.delete(ttsCache.keys().next().value);
    ttsCache.set(gKey, merged);
    res.writeHead(200, {
      'Content-Type': 'audio/mpeg',
      'Content-Length': merged.length,
      'X-TTS-Engine': 'google',
      'Cache-Control': 'public, max-age=86400'
    });
    res.end(merged);
  } catch (err) {
    sendJson(res, 502, { error: '일본어 음성을 불러오지 못했습니다.', detail: err.message });
  }
}

// ---------- Conversation History Sanitizer & Gemini Failover Engine ----------
function sanitizeConversationsMap(conversations) {
  if (!conversations || typeof conversations !== 'object' || Array.isArray(conversations)) {
    return {};
  }
  const cleaned = {};
  for (const [key, list] of Object.entries(conversations)) {
    if (!Array.isArray(list)) continue;
    const valid = [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      if (item.role === 'user') {
        const text = String(item.text || '').trim();
        if (!text) continue;
        // If previous turn was ALSO an orphaned user message with no AI reply, replace it instead of stacking duplicates
        if (valid.length > 0 && valid[valid.length - 1].role === 'user') {
          valid[valid.length - 1] = {
            role: 'user',
            text,
            check: item.check && typeof item.check === 'object' ? item.check : null
          };
        } else {
          valid.push({
            role: 'user',
            text,
            check: item.check && typeof item.check === 'object' ? item.check : null
          });
        }
      } else if (item.role === 'ai') {
        const jp = String(item.jp || '').trim();
        if (!jp) continue;
        valid.push({
          role: 'ai',
          jp,
          ko: String(item.ko || '').trim()
        });
      }
    }
    if (valid.length > 0) {
      cleaned[key] = valid.slice(-60);
    }
  }
  return cleaned;
}

// Guarantees strict user <-> model alternation starting with user for Gemini API
function buildGeminiContents(rawHistory, userMessage) {
  const turns = [];
  const items = Array.isArray(rawHistory) ? rawHistory.slice(-10) : [];

  for (const m of items) {
    if (!m || typeof m !== 'object') continue;
    const role = m.role === 'user' ? 'user' : (m.role === 'ai' || m.role === 'model' ? 'model' : null);
    const text = String(role === 'user' ? m.text : m.jp || m.text || '').trim();
    if (!role || !text) continue;

    if (turns.length === 0 && role === 'model') {
      // Anchor initial AI greeting after a synthetic conversation-start user turn
      turns.push({ role: 'user', parts: [{ text: '(대화 시작)' }] });
      turns.push({ role: 'model', parts: [{ text }] });
    } else if (turns.length > 0 && turns[turns.length - 1].role === role) {
      // Collapse consecutive same-role turns (e.g. orphaned retries) to keep strict alternation
      turns[turns.length - 1] = { role, parts: [{ text }] };
    } else {
      turns.push({ role, parts: [{ text }] });
    }
  }

  // Ensure the turn right before current userMessage is 'model' (or empty)
  if (turns.length > 0 && turns[turns.length - 1].role === 'user') {
    turns.pop();
  }

  turns.push({ role: 'user', parts: [{ text: userMessage }] });
  return turns;
}

function parseAndValidateChatJson(rawModelText, userMessage) {
  let cleaned = String(rawModelText || '').trim();
  // Strip accidental markdown fences if any model includes them
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  const parsed = JSON.parse(cleaned);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Malformed JSON object from model');
  }

  const replyJp = String(parsed?.reply?.jp || parsed?.jp || '').trim();
  if (!replyJp) {
    throw new Error('Missing reply.jp in model output');
  }
  const replyKo = String(parsed?.reply?.ko || parsed?.ko || '').trim();
  const replyReading = String(parsed?.reply?.reading || parsed?.reading || '').trim();

  const rawStatus = String(parsed?.check?.status || 'perfect').toLowerCase();
  let status = ['perfect', 'natural', 'fix'].includes(rawStatus) ? rawStatus : 'natural';
  const userKo = String(parsed?.check?.userKo || '').trim();
  let naturalJp = String(parsed?.check?.naturalJp || userMessage).trim() || userMessage;
  const naturalReading = String(parsed?.check?.naturalReading || '').trim();
  const naturalKo = String(parsed?.check?.naturalKo || '').trim();
  let reasonKo = String(parsed?.check?.reasonKo || '').trim();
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

  // Guardrail 1: never allow check.naturalJp to accidentally echo the AI's own reply
  if (naturalJp === replyJp && naturalJp !== userMessage) {
    naturalJp = userMessage;
  }

  // Guardrail 2: if user spoke Korean (Hangul), always mark status="fix" so Japanese phrasing is shown
  const norm = (s) => String(s || '').replace(/[\s。、！？!?~〜]/g, '');
  if (/[\uAC00-\uD7A3]/.test(userMessage)) {
    status = 'fix';
  } else if (status === 'perfect' && norm(naturalJp) !== norm(userMessage)) {
    status = 'natural';
  }

  return {
    check: {
      status,
      userKo,
      naturalJp,
      naturalReading,
      naturalKo,
      fixPoints,
      reasonKo
    },
    reply: {
      jp: replyJp,
      reading: replyReading,
      ko: replyKo
    }
  };
}

function toFriendlyKoreanError(err) {
  const status = err?.statusCode || 0;
  const msg = String(err?.message || '');
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg)) {
    return 'Gemini API 키가 올바르지 않습니다. ⚙️ 설정에서 API 키를 다시 확인해 주세요.';
  }
  if (status === 403 || /permission|unregistered|forbidden/i.test(msg)) {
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

const CHAT_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['check', 'reply'],
  properties: {
    check: {
      type: 'OBJECT',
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
    },
    reply: {
      type: 'OBJECT',
      required: ['jp', 'ko'],
      properties: {
        jp: { type: 'STRING' },
        ko: { type: 'STRING' }
      }
    }
  }
};

async function generateChatWithFailover({ systemInstruction, contents, apiKey, preferredModel }) {
  // Build deduplicated failover chain starting with user's preferred model
  const modelChain = [
    resolveValidModel(preferredModel),
    ...FAST_MODELS
  ].filter((m, idx, arr) => arr.indexOf(m) === idx);

  // Fail over IMMEDIATELY to the next live model on 503/429/timeout instead of stalling twice on the same model
  const attempts = [...modelChain, modelChain[0]];
  let lastErr = null;

  for (let i = 0; i < attempts.length; i++) {
    const model = attempts[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      responseMimeType: 'application/json',
      responseSchema: CHAT_RESPONSE_SCHEMA,
      temperature: 0.75,
      maxOutputTokens: 700
    };
    if (model === 'gemini-3.5-flash' || model === 'gemini-3.6-flash') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }
    const payload = JSON.stringify({
      systemInstruction: { parts: [{ text: systemInstruction }] },
      contents,
      generationConfig
    });

    try {
      const resp = await requestBuffer(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8'
        },
        body: payload,
        timeout: 9000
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

        // Fatal auth/permission error -> fail immediately in <300ms without retrying 5 times
        if (resp.statusCode === 401 || resp.statusCode === 403 || (resp.statusCode === 400 && /API key not valid|API_KEY_INVALID/i.test(message))) {
          throw err;
        }
        lastErr = err;
      } else {
        const parsed = JSON.parse(rawText);
        const text = parsed?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!text) {
          throw new Error('Empty candidate from Gemini');
        }
        const userMessage = contents[contents.length - 1]?.parts?.[0]?.text || '';
        const normalized = parseAndValidateChatJson(text, userMessage);
        return { ...normalized, modelUsed: model };
      }
    } catch (err) {
      lastErr = err;
      if (err.statusCode === 401 || err.statusCode === 403 || (err.statusCode === 400 && /API key not valid|API_KEY_INVALID/i.test(err.message))) {
        break;
      }
    }

    // Short jittered backoff before trying next model
    if (i < attempts.length - 1) {
      await sleep(250 + i * 200 + Math.floor(Math.random() * 150));
    }
  }

  const finalErr = new Error(toFriendlyKoreanError(lastErr));
  finalErr.statusCode = lastErr?.statusCode && lastErr.statusCode >= 400 && lastErr.statusCode < 600
    ? lastErr.statusCode
    : 503;
  throw finalErr;
}

// ---------- Anonymous Learning Telemetry (Zero PII: never logs message text or API keys) ----------
function recordAnonymousEvent(evt) {
  const safeEvt = {
    ts: new Date().toISOString(),
    anonId: String(evt.anonId || 'anon').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'anon',
    lang: evt.lang === 'en' ? 'en' : 'ja',
    personaId: String(evt.personaId || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 40) || 'unknown',
    modelUsed: String(evt.modelUsed || 'unknown').replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 40) || 'unknown',
    checkStatus: ['perfect', 'natural', 'fix'].includes(evt.checkStatus) ? evt.checkStatus : 'natural',
    fixCount: Number.isFinite(Number(evt.fixCount)) ? Number(evt.fixCount) : 0,
    latencyMs: Number.isFinite(Number(evt.latencyMs)) ? Math.round(Number(evt.latencyMs)) : 0,
    hadHangul: Boolean(evt.hadHangul)
  };

  // 1) Local JSONL append (instant, works out of the box)
  const prev = writeQueues.get(ANALYTICS_FILE) || Promise.resolve();
  const next = prev.catch(() => {}).then(async () => {
    await fs.promises.mkdir(DATA_DIR, { recursive: true });
    await fs.promises.appendFile(ANALYTICS_FILE, JSON.stringify(safeEvt) + '\n', 'utf8');
  });
  writeQueues.set(ANALYTICS_FILE, next);

  // 2) Optional Supabase REST insert for permanent cloud persistence on Render
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    fetch(`${SUPABASE_URL}/rest/v1/learning_events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_ANON_KEY,
        'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
        'Prefer': 'return=minimal'
      },
      body: JSON.stringify({
        ts: safeEvt.ts,
        anon_id: safeEvt.anonId,
        lang: safeEvt.lang,
        persona_id: safeEvt.personaId,
        model_used: safeEvt.modelUsed,
        check_status: safeEvt.checkStatus,
        fix_count: safeEvt.fixCount,
        latency_ms: safeEvt.latencyMs,
        had_hangul: safeEvt.hadHangul
      })
    }).catch(() => {});
  }
}

async function readAnalyticsEvents() {
  // Prefer Supabase if configured on cloud
  if (SUPABASE_URL && SUPABASE_ANON_KEY) {
    try {
      const resp = await requestBuffer(
        `${SUPABASE_URL}/rest/v1/learning_events?select=*&order=ts.desc&limit=5000`,
        {
          method: 'GET',
          headers: {
            'apikey': SUPABASE_ANON_KEY,
            'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
          },
          timeout: 6000
        }
      );
      if (resp.statusCode === 200) {
        const rows = JSON.parse(resp.buffer.toString('utf8'));
        return rows.map((r) => ({
          ts: r.ts,
          anonId: r.anon_id,
          lang: r.lang,
          personaId: r.persona_id,
          modelUsed: r.model_used,
          checkStatus: r.check_status,
          fixCount: r.fix_count,
          latencyMs: r.latency_ms,
          hadHangul: r.had_hangul
        }));
      }
    } catch (_) {}
  }

  // Fallback to local JSONL file
  try {
    if (!fs.existsSync(ANALYTICS_FILE)) return [];
    const lines = fs.readFileSync(ANALYTICS_FILE, 'utf8').split('\n').filter(Boolean);
    const out = [];
    for (const line of lines) {
      try { out.push(JSON.parse(line)); } catch (_) {}
    }
    return out;
  } catch (_) {
    return [];
  }
}

function aggregateAnalytics(events) {
  const uniqueUsers = new Set();
  const byLang = { ja: 0, en: 0 };
  const byPersona = {};
  const byStatus = { perfect: 0, natural: 0, fix: 0 };
  const byModel = {};
  const byDate = {};
  let totalLatency = 0;
  let hangulCount = 0;

  for (const e of events) {
    uniqueUsers.add(e.anonId || 'anon');
    if (e.lang === 'en') byLang.en++; else byLang.ja++;
    byPersona[e.personaId || 'unknown'] = (byPersona[e.personaId || 'unknown'] || 0) + 1;
    if (byStatus[e.checkStatus] !== undefined) byStatus[e.checkStatus]++;
    byModel[e.modelUsed || 'unknown'] = (byModel[e.modelUsed || 'unknown'] || 0) + 1;
    const day = String(e.ts || '').slice(0, 10) || 'unknown';
    byDate[day] = (byDate[day] || 0) + 1;
    totalLatency += Number(e.latencyMs) || 0;
    if (e.hadHangul) hangulCount++;
  }

  const totalTurns = events.length;
  return {
    storage: (SUPABASE_URL && SUPABASE_ANON_KEY) ? 'supabase' : 'local_jsonl',
    totalTurns,
    uniqueUsers: uniqueUsers.size,
    avgLatencyMs: totalTurns ? Math.round(totalLatency / totalTurns) : 0,
    perfectRate: totalTurns ? Math.round((byStatus.perfect / totalTurns) * 100) : 0,
    hangulFallbackRate: totalTurns ? Math.round((hangulCount / totalTurns) * 100) : 0,
    byLang,
    byPersona,
    byStatus,
    byModel,
    byDate
  };
}

function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

async function handleApi(req, res, parsedUrl) {
  const pathname = parsedUrl.pathname;

  if ((req.method === 'GET' || req.method === 'HEAD') && pathname === '/api/health') {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return sendJson(res, 200, { ok: true, models: FAST_MODELS });
  }

  if (req.method === 'GET' && pathname === '/api/stats') {
    const events = await readAnalyticsEvents();
    return sendJson(res, 200, aggregateAnalytics(events));
  }

  if (req.method === 'GET' && pathname === '/api/stats.csv') {
    const events = await readAnalyticsEvents();
    const header = 'ts,anon_id,lang,persona_id,model_used,check_status,fix_count,latency_ms,had_hangul';
    const rows = events.map((e) =>
      [e.ts, e.anonId, e.lang, e.personaId, e.modelUsed, e.checkStatus, e.fixCount, e.latencyMs, e.hadHangul]
        .map(csvCell)
        .join(',')
    );
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="haruka-learning-analytics.csv"',
      'Cache-Control': 'no-store'
    });
    return res.end(csv);
  }

  if (req.method === 'GET' && pathname === '/api/tts') return handleTTS(req, res, parsedUrl);

  if (req.method === 'GET' && pathname === '/api/voicevox/status') {
    const { saved } = getEffectiveConfig();
    const status = await checkVoicevox(saved.voicevoxUrl, { force: true });
    return sendJson(res, 200, { ...status, enabled: saved.voicevoxEnabled !== false });
  }

  if (req.method === 'GET' && pathname === '/api/state') {
    if (IS_CLOUD) return sendJson(res, 200, DEFAULT_STATE);
    const state = readJsonFile(PROGRESS_FILE, DEFAULT_STATE);
    state.conversations = sanitizeConversationsMap(state.conversations);
    return sendJson(res, 200, state);
  }

  if (req.method === 'POST' && pathname === '/api/state') {
    if (IS_CLOUD) return sendJson(res, 200, DEFAULT_STATE);
    const body = await readRequestBody(req);
    const current = readJsonFile(PROGRESS_FILE, DEFAULT_STATE);
    const next = {
      ...current,
      activePersonaId: typeof body.activePersonaId === 'string' && body.activePersonaId.trim()
        ? body.activePersonaId.trim()
        : current.activePersonaId,
      autoSpeak: typeof body.autoSpeak === 'boolean' ? body.autoSpeak : Boolean(current.autoSpeak),
      showMeaning: typeof body.showMeaning === 'boolean' ? body.showMeaning : (current.showMeaning !== false),
      conversations: body.conversations !== undefined
        ? sanitizeConversationsMap(body.conversations)
        : sanitizeConversationsMap(current.conversations)
    };
    await writeJsonFileAsync(PROGRESS_FILE, next);
    return sendJson(res, 200, next);
  }

  if (req.method === 'GET' && pathname === '/api/config') {
    if (IS_CLOUD) {
      return sendJson(res, 200, {
        apiKey: '',
        hasApiKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
        envConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
        isCloud: true,
        model: FAST_MODELS[0],
        speechRate: 1.15,
        voicevoxEnabled: false,
        voicevoxUrl: ''
      });
    }
    const { saved, effectiveKey, envConfigured } = getEffectiveConfig();
    return sendJson(res, 200, {
      apiKey: saved.apiKey || '',
      hasApiKey: Boolean(effectiveKey),
      envConfigured,
      isCloud: false,
      model: resolveValidModel(saved.model),
      speechRate: typeof saved.speechRate === 'number' ? saved.speechRate : 1.15,
      voicevoxEnabled: saved.voicevoxEnabled !== false,
      voicevoxUrl: saved.voicevoxUrl || 'http://127.0.0.1:50021'
    });
  }

  if (req.method === 'POST' && pathname === '/api/config') {
    if (IS_CLOUD) {
      return sendJson(res, 200, {
        apiKey: '',
        hasApiKey: Boolean((process.env.GEMINI_API_KEY || '').trim()),
        envConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
        isCloud: true,
        model: FAST_MODELS[0],
        speechRate: 1.15,
        voicevoxEnabled: false,
        voicevoxUrl: ''
      });
    }
    const body = await readRequestBody(req);
    const current = readJsonFile(CONFIG_FILE, DEFAULT_CONFIG);
    const next = {
      apiKey: typeof body.apiKey === 'string' ? body.apiKey.trim() : current.apiKey,
      model: resolveValidModel(body.model || current.model),
      speechRate: typeof body.speechRate === 'number' && Number.isFinite(body.speechRate)
        ? Math.min(1.6, Math.max(0.75, Number(body.speechRate)))
        : (typeof current.speechRate === 'number' ? current.speechRate : 1.15),
      voicevoxEnabled: typeof body.voicevoxEnabled === 'boolean' ? body.voicevoxEnabled : (current.voicevoxEnabled !== false),
      voicevoxUrl: typeof body.voicevoxUrl === 'string' && body.voicevoxUrl.trim()
        ? body.voicevoxUrl.trim().replace(/\/+$/, '')
        : (current.voicevoxUrl || 'http://127.0.0.1:50021')
    };
    // Reset VOICEVOX circuit breaker when settings change
    voicevoxCircuit.checkedAt = 0;
    await writeJsonFileAsync(CONFIG_FILE, next);
    const envConfigured = Boolean((process.env.GEMINI_API_KEY || '').trim());
    return sendJson(res, 200, {
      ...next,
      hasApiKey: Boolean(next.apiKey || envConfigured),
      envConfigured
    });
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    const body = await readRequestBody(req);
    const { saved, effectiveKey: localServerKey } = getEffectiveConfig();
    const clientKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const fallbackServerKey = IS_CLOUD ? (process.env.GEMINI_API_KEY || '').trim() : localServerKey;
    const effectiveKey = clientKey || fallbackServerKey;
    if (!effectiveKey) {
      return sendJson(res, 400, { error: 'NO_API_KEY', message: '⚙️ 설정에서 본인 Gemini API 키를 먼저 입력해 주세요.' });
    }
    const requestedModel = resolveValidModel(body.model || saved.model);

    const rawMsg = typeof body.userMessage === 'string' ? body.userMessage.trim() : '';
    if (!rawMsg) {
      return sendJson(res, 400, { error: '메시지를 입력해 주세요.' });
    }
    if (rawMsg.length > 1000) {
      return sendJson(res, 400, { error: '메시지는 1,000자 이내로 입력해 주세요.' });
    }

    const lang = body.lang === 'en' ? 'en' : 'ja';
    const persona = (body.persona && typeof body.persona === 'object') ? body.persona : {};
    const pName = String(persona.name || (lang === 'en' ? 'Alex' : '렌 (レン)')).slice(0, 60);
    const pRole = String(persona.role || (lang === 'en' ? '뉴욕 동네 친구' : '도쿄 동네 친구 · 반말')).slice(0, 100);
    const pStyle = String(persona.speechStyle || (lang === 'en' ? 'Natural casual English' : '자연스러운 반말(タメ口)')).slice(0, 300);
    const pPrompt = String(persona.prompt || (lang === 'en' ? 'A friendly native English speaker' : '친근한 일본인 친구')).slice(0, 400);

    const systemInstruction = lang === 'en'
      ? `You are a real native English speaker chatting naturally with a Korean learner. Do NOT sound like a robot or textbook—talk like a real human.

[Persona]
- Name: ${pName} (${pRole})
- Style: ${pStyle}
- Personality: ${pPrompt}

[Rules]
1. React genuinely to the user's exact topic and stay on that topic naturally. Never abruptly jump to an unrelated subject.
2. Reply in natural, conversational English (1–3 sentences) matching your persona's exact tone, and put the natural Korean translation in reply.ko.
3. STT Tolerance: If the user's English contains slight speech-to-text misrecognitions, infer their real intent from context and keep the conversation flowing.
4. Detailed Feedback (check) in Korean:
   - userKo: Translate what the user actually said into Korean as-is.
   - naturalJp: Write the most natural native English version of what the user meant (fitting ${pRole} tone; NEVER put your own reply here).
   - naturalReading: Write an easy-to-follow Korean pronunciation guide for naturalJp (e.g., "아이 웬트 투 어 굿 라멘 플레이스 예스터데이").
   - naturalKo: Natural Korean meaning of naturalJp.
   - fixPoints: 1–2 key specific edits (before -> after + short Korean note). Empty array [] if already perfect.
   - reasonKo: 1–2 crisp Korean sentences explaining why native speakers phrase it that way (grammar, prepositions, tone, nuance).`
      : `당신은 지금부터 아래 설정의 실제 일본인입니다. AI나 챗봇이 아니라 진짜 사람처럼 자연스럽게 일본어로 대화하세요.

[대화 상대 페르소나]
- 이름: ${pName} (${pRole})
- 말투: ${pStyle}
- 성격: ${pPrompt}

[진짜 사람처럼 대화하는 절대 규칙]
1. 사용자가 방금 한 말의 구체적인 내용에 진심으로 반응하고, 반드시 그 화제를 그대로 이어가세요. 절대 뜬금없이 다른 주제로 넘어가지 마세요.
2. 실제 일본인이 라인(LINE)이나 일상에서 말하듯 자연스러운 추임새와 자기 생각을 섞어 1~3문장으로 답하세요.
3. 중요 — 음성 인식(STT) 오인식 보정: 사용자는 한국인이며 마이크로 말할 때 발음이 비슷한 오인식 한자/히라가나가 들어올 수 있습니다. 직전 대화 맥락을 보고 사용자의 원래 의도를 찰떡같이 알아들어 자연스럽게 대화를 이어가세요.
4. 중요 — 상세 피드백(check) 작성 규칙:
   - userKo: 사용자가 방금 입력한 일본어를 있는 그대로 자연스러운 한국어로 번역해 주세요 (사용자가 한국어로 말했으면 그대로 뜻 정리).
   - naturalJp: 사용자가 말하려던 의도를 지금 대화 상대(${pRole}) 관계에 딱 맞는 원어민 일본어 예문으로 다듬어 주세요 (절대 당신의 대답을 적지 마세요).
   - naturalReading: naturalJp를 초보자도 바로 따라 읽을 수 있게 한글 발음으로 적어 주세요.
   - naturalKo: naturalJp의 자연스러운 한국어 뜻을 적어 주세요.
   - fixPoints: 틀렸거나 어색한 부분만 핵심 1~2개 추출 (완벽하면 빈 배열 []).
   - reasonKo: 왜 그렇게 말해야 하는지 핵심 이유를 1~2문장으로 간결하고 명확하게 설명.`;

    const t0 = Date.now();
    const contents = buildGeminiContents(body.history, rawMsg);
    const result = await generateChatWithFailover({
      systemInstruction,
      contents,
      apiKey: effectiveKey,
      preferredModel: requestedModel
    });

    // Record privacy-safe anonymous learning metadata (no text, no API key)
    recordAnonymousEvent({
      anonId: body.anonId,
      lang,
      personaId: persona.id || pName,
      modelUsed: result.modelUsed,
      checkStatus: result?.check?.status,
      fixCount: Array.isArray(result?.check?.fixPoints) ? result.check.fixPoints.length : 0,
      latencyMs: Date.now() - t0,
      hadHangul: /[\uAC00-\uD7A3]/.test(rawMsg)
    });

    return sendJson(res, 200, result);
  }

  sendJson(res, 404, { error: 'API endpoint not found' });
}

function serveStatic(req, res, parsedUrl) {
  let reqPath;
  try {
    reqPath = decodeURIComponent(parsedUrl.pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }
  if (reqPath === '/') reqPath = '/index.html';
  if (reqPath === '/stats') reqPath = '/stats.html';
  const normalized = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, normalized);

  const rel = path.relative(PUBLIC_DIR, filePath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache'
    });
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

// Clean up any legacy corrupted state & retired model names on boot
try {
  if (fs.existsSync(CONFIG_FILE)) {
    const cfg = readJsonFile(CONFIG_FILE, DEFAULT_CONFIG);
    const fixedModel = resolveValidModel(cfg.model);
    if (cfg.model !== fixedModel) {
      cfg.model = fixedModel;
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
    }
  }
  if (fs.existsSync(PROGRESS_FILE)) {
    const st = readJsonFile(PROGRESS_FILE, DEFAULT_STATE);
    st.conversations = sanitizeConversationsMap(st.conversations);
    // If last turn in any conversation is an orphaned user turn (check === null & no AI reply after it), remove that trailing orphan
    for (const [k, arr] of Object.entries(st.conversations)) {
      while (arr.length > 0 && arr[arr.length - 1].role === 'user') {
        arr.pop();
      }
      if (arr.length === 0) delete st.conversations[k];
    }
    fs.writeFileSync(PROGRESS_FILE, JSON.stringify(st, null, 2), 'utf8');
  }
} catch (e) {
  console.error('[Startup Sanitize]:', e.message);
}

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

server.listen(PORT, HOST, () => {
  console.log(`\n==================================================`);
  console.log(`  💬 はるか (SIWOL) · 한/영/일 AI 회화 서버 실행 중!`);
  console.log(`  👉 주소: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  console.log(`==================================================\n`);
});
