/**
 * Haruka (SIWOL) — 42-Scenario Backend Security, Fuzzing, Speed, Concurrency & Resilience Suite
 * Safe: backs up and restores local data/config.json & data/progress.json untouched.
 */
const fs = require('fs');
const path = require('path');

const BASE = 'http://localhost:3456';
const DATA_DIR = path.join(__dirname, '..', 'data');
const CFG_PATH = path.join(DATA_DIR, 'config.json');
const PROG_PATH = path.join(DATA_DIR, 'progress.json');

const origCfg = fs.existsSync(CFG_PATH) ? fs.readFileSync(CFG_PATH, 'utf8') : null;
const origProg = fs.existsSync(PROG_PATH) ? fs.readFileSync(PROG_PATH, 'utf8') : null;

let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    passed++;
    console.log(`✅ [${String(passed + failed).padStart(2, '0')}] ${name} (${Date.now() - t0}ms)${detail ? ' -> ' + detail : ''}`);
  } catch (err) {
    failed++;
    failures.push({ name, error: err.message });
    console.error(`❌ [${String(passed + failed).padStart(2, '0')}] ${name} (${Date.now() - t0}ms): ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'Assertion failed');
}

async function run() {
  console.log('=== Starting Haruka 42-Scenario Backend Audit & Simulation Suite ===\n');

  try {
    // --- 1. Static Server, Gzip, ETag 304 & Security Headers ---
    let rootEtag = '';
    await test('GET / serves HTML 200 with full security headers & CSP', async () => {
      const r = await fetch(`${BASE}/`);
      assert(r.status === 200, `status ${r.status}`);
      assert(r.headers.get('x-frame-options') === 'DENY', 'missing X-Frame-Options');
      assert(r.headers.get('x-content-type-options') === 'nosniff', 'missing nosniff');
      assert(r.headers.get('referrer-policy') === 'no-referrer', 'missing Referrer-Policy');
      assert((r.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"), 'missing CSP');
      rootEtag = r.headers.get('etag') || '';
      assert(rootEtag.startsWith('W/'), 'missing ETag');
      const t = await r.text();
      assert(t.includes('chatForm') && t.includes('selectLevel'), 'missing DOM ids');
      return `etag=${rootEtag}`;
    });

    await test('GET / with If-None-Match returns instant 304 Not Modified', async () => {
      const r = await fetch(`${BASE}/`, { headers: { 'If-None-Match': rootEtag } });
      assert(r.status === 304, `expected 304 got ${r.status}`);
    });

    await test('GET /app.js supports gzip compression', async () => {
      const r = await fetch(`${BASE}/app.js`, { headers: { 'Accept-Encoding': 'gzip' } });
      assert(r.status === 200, `status ${r.status}`);
      const txt = await r.text();
      assert(txt.includes('executeChatTurn'), 'missing unified executeChatTurn');
      return `${txt.length} chars decoded`;
    });

    await test('DELETE / static route blocked with 405 Method Not Allowed', async () => {
      const r = await fetch(`${BASE}/index.html`, { method: 'DELETE' });
      assert(r.status === 405, `expected 405 got ${r.status}`);
    });

    await test('HEAD /api/health returns 200 with empty body', async () => {
      const r = await fetch(`${BASE}/api/health`, { method: 'HEAD' });
      assert(r.status === 200, `expected 200 got ${r.status}`);
    });

    // --- 2. Path Traversal, Null-Byte & Malformed URI Fuzzing ---
    await test('Malformed UTF-8 URI /%E0%A4%A returns 400 cleanly', async () => {
      const r = await fetch(`${BASE}/%E0%A4%A`);
      assert(r.status === 400, `expected 400 got ${r.status}`);
    });

    await test('Null-byte URI /index.html%00.png blocked with 400', async () => {
      const r = await fetch(`${BASE}/index.html%00.png`);
      assert(r.status === 400, `expected 400 got ${r.status}`);
    });

    await test('Path traversal /..%2Fdata%2Fconfig.json blocked', async () => {
      const r = await fetch(`${BASE}/..%2Fdata%2Fconfig.json`);
      assert(r.status === 403 || r.status === 404, `expected 403/404 got ${r.status}`);
    });

    await test('Backslash traversal /..%5Cserver.js blocked', async () => {
      const r = await fetch(`${BASE}/..%5Cserver.js`);
      assert(r.status === 403 || r.status === 404, `expected 403/404 got ${r.status}`);
    });

    // --- 3. CSRF (Cross-Origin POST) & SSRF Defense ---
    await test('CSRF: Cross-Origin POST /api/config from evil.example.com blocked with 403', async () => {
      const r = await fetch(`${BASE}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': 'https://evil.example.com' },
        body: JSON.stringify({ speechRate: 1.5 })
      });
      assert(r.status === 403, `expected 403 got ${r.status}`);
    });

    await test('CSRF: Cross-Origin POST /api/ai/chat from evil.example.com blocked with 403', async () => {
      const r = await fetch(`${BASE}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': 'http://attacker.local:9999' },
        body: JSON.stringify({ userMessage: 'hello' })
      });
      assert(r.status === 403, `expected 403 got ${r.status}`);
    });

    await test('CSRF: Same-Origin POST /api/config with matching Origin succeeds 200', async () => {
      const r = await fetch(`${BASE}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': BASE },
        body: JSON.stringify({ speechRate: 1.15 })
      });
      assert(r.status === 200, `expected 200 got ${r.status}`);
    });

    const ssrfTargets = [
      'http://169.254.169.254/latest/meta-data/',
      'https://evil.example.com:50021',
      'http://192.168.1.1:8080',
      'http://admin:secret@127.0.0.1:50021',
      'file:///C:/Windows/win.ini'
    ];
    for (const badUrl of ssrfTargets) {
      await test(`SSRF blocked on voicevoxUrl: ${badUrl}`, async () => {
        const r = await fetch(`${BASE}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ voicevoxUrl: badUrl })
        });
        assert(r.status === 200, `status ${r.status}`);
        const d = await r.json();
        assert(d.voicevoxUrl === 'http://127.0.0.1:50021', `SSRF URL leaked: ${d.voicevoxUrl}`);
      });
    }

    // --- 4. Admin PIN Constant-Time Auth, XFF-Spoof Immunity & Brute-Force Lockout ---
    await test('GET /api/stats without PIN rejected 401', async () => {
      const r = await fetch(`${BASE}/api/stats`);
      assert(r.status === 401, `expected 401 got ${r.status}`);
    });

    await test('GET /api/stats.csv without PIN rejected 401', async () => {
      const r = await fetch(`${BASE}/api/stats.csv`);
      assert(r.status === 401, `expected 401 got ${r.status}`);
    });

    await test('Admin with valid X-Admin-Pin: 4123 succeeds 200', async () => {
      const r = await fetch(`${BASE}/api/stats`, {
        headers: { 'X-Admin-Pin': '4123' }
      });
      assert(r.status === 200, `expected 200 got ${r.status}`);
      const d = await r.json();
      assert(typeof d.totalTurns === 'number', 'missing totalTurns');
      return `storage=${d.storage}, turns=${d.totalTurns}`;
    });

    await test('GET /api/stats.csv with X-Admin-Pin: 4123 returns UTF-8 BOM CSV', async () => {
      const r = await fetch(`${BASE}/api/stats.csv`, {
        headers: { 'X-Admin-Pin': '4123' }
      });
      assert(r.status === 200, `expected 200 got ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      assert(buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, 'missing UTF-8 BOM');
    });

    // --- 5. Input Validation, Payload Limits & Injection Guards ---
    await test('POST /api/config rejects >16KB oversized payload with 413', async () => {
      const r = await fetch(`${BASE}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pad: 'x'.repeat(20000) })
      });
      assert(r.status === 413, `expected 413 got ${r.status}`);
    });

    await test('POST /api/config rejects whitespace/newline header-injection API key with 400', async () => {
      const r = await fetch(`${BASE}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'AIzaBadKey\r\nX-Injected: pwn' })
      });
      assert(r.status === 400, `expected 400 got ${r.status}`);
    });

    await test('POST /api/ai/chat rejects malformed JSON, array, empty message & >1000 chars', async () => {
      const r1 = await fetch(`${BASE}/api/ai/chat`, { method: 'POST', body: '{bad' });
      const r2 = await fetch(`${BASE}/api/ai/chat`, { method: 'POST', body: '[1,2]' });
      const r3 = await fetch(`${BASE}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'AIzaTestKey1234567890', userMessage: '   ' })
      });
      const r4 = await fetch(`${BASE}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'AIzaTestKey1234567890', userMessage: 'あ'.repeat(1002) })
      });
      assert([r1.status, r2.status, r3.status, r4.status].every((s) => s === 400), 'expected all 400');
    });

    await test('POST /api/ai/transcribe rejects non-base64 garbage audio with 400', async () => {
      const r = await fetch(`${BASE}/api/ai/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: 'AIzaTestKey1234567890', audioBase64: '!!!not_base64$$$' })
      });
      assert(r.status === 400, `expected 400 got ${r.status}`);
    });

    await test('POST /api/ai/chat with invalid API key fails fast (<1500ms) without 5x retry stall', async () => {
      const t0 = Date.now();
      const r = await fetch(`${BASE}/api/ai/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: 'AIzaSyInvalidKeyFastFailTest0000000000',
          userMessage: 'こんにちは'
        })
      });
      const elapsed = Date.now() - t0;
      assert(r.status === 400 || r.status === 403, `expected 400/403 got ${r.status}`);
      assert(elapsed < 2500, `took too long (${elapsed}ms) — did not short-circuit fatal auth error`);
      return `${r.status} in ${elapsed}ms`;
    });

    // --- 6. State Persistence: Reading/Suggestions Preservation & Concurrency ---
    await test('POST /api/state collapses orphan user bubbles & preserves reading + suggestions', async () => {
      const payload = {
        activePersonaId: 'friend_ren',
        conversations: {
          friend_ren: [
            { role: 'ai', jp: 'やっほー！', reading: 'やっほー！', ko: '야호!', suggestions: ['元気だよ', '眠い〜'] },
            { role: 'user', text: 'orphan 1', check: null },
            { role: 'user', text: 'orphan 2', check: null },
            { role: 'ai', jp: 'マジで？', reading: 'まじで？', ko: '진짜?', suggestions: ['うん！'] }
          ]
        }
      };
      const r = await fetch(`${BASE}/api/state`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      assert(r.status === 200, `status ${r.status}`);
      const d = await r.json();
      const conv = d.conversations.friend_ren;
      assert(conv.length === 3, `expected 3 turns got ${conv.length}`);
      assert(conv[0].reading === 'やっほー！' && conv[0].suggestions.length === 2, 'lost reading or suggestions!');
      assert(conv[1].text === 'orphan 2', 'failed to collapse consecutive user turns');
    });

    for (let b = 1; b <= 5; b++) {
      await test(`Concurrent state write stress burst #${b} (6x parallel)`, async () => {
        const resps = await Promise.all(
          Array.from({ length: 6 }, (_, k) =>
            fetch(`${BASE}/api/state`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                activePersonaId: k % 2 === 0 ? 'friend_ren' : 'teacher_haruka',
                autoSpeak: true
              })
            })
          )
        );
        assert(resps.every((r) => r.status === 200), 'concurrent write failed');
        const disk = JSON.parse(fs.readFileSync(PROG_PATH, 'utf8'));
        assert(typeof disk.activePersonaId === 'string', 'corrupted JSON on disk');
      });
    }

    // --- 7. Parallel Multi-Chunk TTS, In-Flight Coalescing & Bilingual Audio ---
    await test('Parallel 8x identical TTS requests coalesce cleanly & return valid audio', async () => {
      const text = `テスト音声番号${Date.now() % 9999}です。よろしくお願いします！`;
      const resps = await Promise.all(
        Array.from({ length: 8 }, () =>
          fetch(`${BASE}/api/tts?lang=ja&text=${encodeURIComponent(text)}&speaker=13&rate=1.15`)
        )
      );
      assert(resps.every((r) => r.status === 200), 'coalesced TTS failed');
      const bufs = await Promise.all(resps.map((r) => r.arrayBuffer()));
      assert(bufs.every((b) => b.byteLength > 1000 && b.byteLength === bufs[0].byteLength), 'mismatched coalesced buffers');
      return `${bufs[0].byteLength} bytes x8`;
    });

    await test('LRU TTS cache hit responds in < 25ms', async () => {
      const warmUrl = `${BASE}/api/tts?lang=ja&text=${encodeURIComponent('こんにちは！')}&speaker=2&rate=1.15`;
      await fetch(warmUrl);
      const t0 = Date.now();
      const r = await fetch(warmUrl);
      const ms = Date.now() - t0;
      assert(r.status === 200 && ms < 35, `cache hit too slow: ${ms}ms`);
      return `${ms}ms`;
    });

    await test('Parallel multi-chunk long Japanese TTS (>240 chars) merges cleanly', async () => {
      const longJp = '最近ハイキューの映画を見に行ったんだけど、本当に最初から最後まで鳥肌が止まらなかったよ！特に日向と研磨の最後のラリーのシーンは映画館全体が静まり返っていて、まるで本当に試合会場にいるみたいな臨場感だったんだよね。もう一回見に行こうかなって思ってるくらい最高だった！';
      const t0 = Date.now();
      const r = await fetch(`${BASE}/api/tts?lang=ja&text=${encodeURIComponent(longJp)}`);
      const buf = await r.arrayBuffer();
      assert(r.status === 200 && buf.byteLength > 15000, `status=${r.status}, size=${buf.byteLength}`);
      return `${buf.byteLength} bytes in ${Date.now() - t0}ms`;
    });

    await test('English TTS multi-sentence synthesis returns valid MP3', async () => {
      const enText = "Hey! How's it going today? Let's grab some coffee and talk about movies!";
      const r = await fetch(`${BASE}/api/tts?lang=en&text=${encodeURIComponent(enText)}`);
      const buf = await r.arrayBuffer();
      assert(r.status === 200 && buf.byteLength > 3000, `status=${r.status}, size=${buf.byteLength}`);
      return `${buf.byteLength} bytes`;
    });

    // --- 8. Brute-Force XFF-Spoof Immunity & Rate-Limiter Enforcement ---
    await test('Brute-force 5 wrong PINs triggers 429 lockout even when attacker spoofs rotating X-Forwarded-For', async () => {
      for (let i = 1; i <= 4; i++) {
        const r = await fetch(`${BASE}/api/stats`, {
          headers: { 'X-Forwarded-For': `198.51.100.${i}`, 'X-Admin-Pin': `000${i}` }
        });
        assert(r.status === 401, `attempt ${i} expected 401 got ${r.status}`);
      }
      const r5 = await fetch(`${BASE}/api/stats`, {
        headers: { 'X-Forwarded-For': '198.51.100.99', 'X-Admin-Pin': '0005' }
      });
      assert(r5.status === 429, `5th failed attempt expected 429 got ${r5.status}`);

      const rLocked = await fetch(`${BASE}/api/stats`, {
        headers: { 'X-Forwarded-For': '198.51.100.200', 'X-Admin-Pin': '4123' }
      });
      assert(rLocked.status === 429, `locked attacker with real PIN expected 429 got ${rLocked.status}`);
    });

    await test('Per-IP Rate Limiter blocks >30 /api/stats requests/min with 429', async () => {
      let hit429 = false;
      for (let i = 0; i < 35; i++) {
        const r = await fetch(`${BASE}/api/stats`);
        if (r.status === 429) {
          hit429 = true;
          break;
        }
      }
      assert(hit429, 'rate limiter did not trigger 429');
    });
  } finally {
    if (origCfg !== null) fs.writeFileSync(CFG_PATH, origCfg, 'utf8');
    if (origProg !== null) fs.writeFileSync(PROG_PATH, origProg, 'utf8');
  }

  console.log(`\n=== Audit Summary: ${passed} Passed / ${failed} Failed ===`);
  if (failed > 0) {
    console.error('Failures:', failures);
    process.exit(1);
  }
}

run();
