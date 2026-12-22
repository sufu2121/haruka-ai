(() => {
  const DATA_BY_LANG = window.KOTOBA_DATA;
  const VALID_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.1-flash-lite'
  ];

  const LS_STATE_KEY = 'kotoba_state_v2';
  const LS_CONFIG_KEY = 'kotoba_config_v2';
  const LS_ANON_KEY = 'haruka_anon_id';

  function getAnonId() {
    try {
      let id = localStorage.getItem(LS_ANON_KEY);
      if (!id) {
        id = (window.crypto && crypto.randomUUID)
          ? crypto.randomUUID().slice(0, 12)
          : `u_${Math.random().toString(36).slice(2, 10)}`;
        localStorage.setItem(LS_ANON_KEY, id);
      }
      return id;
    } catch (_) {
      return 'anon';
    }
  }

  const state = {
    lang: 'ja',
    activePersonaId: 'friend_ren',
    activePersonaByLang: {
      ja: 'friend_ren',
      en: 'en_friend_alex'
    },
    autoSpeak: false,
    showMeaning: true,
    conversations: {}
  };

  const config = {
    apiKey: '',
    hasApiKey: false,
    isCloud: false,
    model: 'gemini-3.5-flash-lite',
    speechRate: 1.15,
    voicevoxEnabled: true
  };

  let currentAudio = null;
  let currentAudioUrl = null;
  let ttsAbortController = null;
  let speakSeq = 0;

  let recognition = null;
  let userWantsRecording = false;
  let micRestartTimer = null;
  let micConfirmedText = '';
  let micLiveText = '';

  let sendingPersonaId = null;
  let chatAbortController = null;
  let isImeComposing = false;

  const $ = (sel) => document.querySelector(sel);

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let toastTimer = null;
  function showToast(msg, ms = 2800) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function getPersonas(lang = state.lang) {
    return DATA_BY_LANG[lang === 'en' ? 'en' : 'ja'] || DATA_BY_LANG.ja;
  }

  function getPersona(id = state.activePersonaId, lang = state.lang) {
    const list = getPersonas(lang);
    return list.find((p) => p.id === id) || list[0];
  }

  function sanitizeLocalConversations(convs) {
    if (!convs || typeof convs !== 'object' || Array.isArray(convs)) return {};
    const out = {};
    for (const [k, arr] of Object.entries(convs)) {
      if (!Array.isArray(arr)) continue;
      const clean = [];
      for (const m of arr) {
        if (!m || typeof m !== 'object') continue;
        if (m.role === 'user') {
          const text = String(m.text || '').trim();
          if (!text) continue;
          if (clean.length > 0 && clean[clean.length - 1].role === 'user') {
            clean[clean.length - 1] = { role: 'user', text, check: m.check || null };
          } else {
            clean.push({ role: 'user', text, check: m.check || null });
          }
        } else if (m.role === 'ai') {
          const jp = String(m.jp || '').trim();
          if (!jp) continue;
          clean.push({ role: 'ai', jp, ko: String(m.ko || '').trim() });
        }
      }
      while (clean.length > 0 && clean[clean.length - 1].role === 'user') {
        clean.pop();
      }
      if (clean.length > 0) out[k] = clean;
    }
    return out;
  }

  function getMessages(personaId = state.activePersonaId, lang = state.lang) {
    if (!state.conversations[personaId] || state.conversations[personaId].length === 0) {
      const p = getPersona(personaId, lang);
      state.conversations[personaId] = [
        { role: 'ai', jp: p.defaultOpening.jp, ko: p.defaultOpening.ko }
      ];
    }
    return state.conversations[personaId];
  }

  // ---------- TTS (Race-Condition Proof: VOICEVOX -> Google TTS -> Browser) ----------
  function stopAudio() {
    speakSeq += 1;
    if (ttsAbortController) {
      try { ttsAbortController.abort(); } catch (_) {}
      ttsAbortController = null;
    }
    if (currentAudio) {
      try { currentAudio.pause(); } catch (_) {}
      currentAudio = null;
    }
    if (currentAudioUrl) {
      URL.revokeObjectURL(currentAudioUrl);
      currentAudioUrl = null;
    }
    if ('speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) {}
    }
  }

  async function speak(text, personaOverride = null, langOverride = null) {
    const clean = String(text || '').trim();
    if (!clean) return;
    stopAudio();
    const mySeq = speakSeq;
    const rate = Math.min(1.6, Math.max(0.75, Number(config.speechRate) || 1.15));
    const targetLang = langOverride || state.lang || 'ja';
    const targetPersona = personaOverride || getPersona(state.activePersonaId, targetLang);
    const speaker = targetPersona.voicevoxSpeaker ?? 2;
    const controller = new AbortController();
    ttsAbortController = controller;

    try {
      const resp = await fetch(
        `/api/tts?lang=${targetLang}&text=${encodeURIComponent(clean)}&speaker=${speaker}&rate=${rate.toFixed(2)}`,
        { signal: controller.signal }
      );
      if (mySeq !== speakSeq) return;
      if (!resp.ok) throw new Error('tts');
      const engine = resp.headers.get('X-TTS-Engine') || 'google';
      const blob = await resp.blob();
      if (mySeq !== speakSeq) return;

      const url = URL.createObjectURL(blob);
      currentAudioUrl = url;
      const audio = new Audio(url);
      currentAudio = audio;
      audio.preservesPitch = true;
      audio.playbackRate = engine === 'voicevox' ? 1.0 : rate;
      const cleanup = () => {
        if (currentAudioUrl === url) {
          URL.revokeObjectURL(url);
          currentAudioUrl = null;
        }
        if (currentAudio === audio) currentAudio = null;
      };
      audio.onended = cleanup;
      audio.onerror = cleanup;
      await audio.play();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (mySeq !== speakSeq) return;
      if ('speechSynthesis' in window) {
        try {
          const u = new SpeechSynthesisUtterance(clean);
          u.lang = targetLang === 'en' ? 'en-US' : 'ja-JP';
          u.rate = rate;
          window.speechSynthesis.speak(u);
        } catch (_) {}
      }
    }
  }

  // ---------- Persistence (Per-Browser localStorage so each friend has private chats & API key) ----------
  function readLocalJson(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeLocalJson(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (_) {}
  }

  async function loadAll() {
    const localState = readLocalJson(LS_STATE_KEY);
    const localCfg = readLocalJson(LS_CONFIG_KEY);

    if (localState) {
      if (localState.lang === 'en' || localState.lang === 'ja') state.lang = localState.lang;
      if (localState.activePersonaByLang && typeof localState.activePersonaByLang === 'object') {
        state.activePersonaByLang = { ...state.activePersonaByLang, ...localState.activePersonaByLang };
      }
      const list = getPersonas(state.lang);
      const preferred = localState.activePersonaId || state.activePersonaByLang[state.lang];
      state.activePersonaId = list.some((p) => p.id === preferred) ? preferred : list[0].id;
      if (typeof localState.autoSpeak === 'boolean') state.autoSpeak = localState.autoSpeak;
      if (typeof localState.showMeaning === 'boolean') state.showMeaning = localState.showMeaning;
      if (localState.conversations && typeof localState.conversations === 'object') {
        state.conversations = sanitizeLocalConversations(localState.conversations);
      }
    }

    if (localCfg) {
      Object.assign(config, localCfg);
      if (!VALID_MODELS.includes(config.model)) config.model = VALID_MODELS[0];
      config.hasApiKey = Boolean((config.apiKey || '').trim());
    }

    // Check server environment (cloud vs local); on local PC first visit, import existing data/ files once
    try {
      const cfgRes = await fetch('/api/config');
      if (cfgRes.ok) {
        const srvCfg = await cfgRes.json();
        config.isCloud = Boolean(srvCfg.isCloud);
        if (!localCfg && !config.isCloud && srvCfg.apiKey) {
          config.apiKey = srvCfg.apiKey;
          config.model = VALID_MODELS.includes(srvCfg.model) ? srvCfg.model : VALID_MODELS[0];
          config.speechRate = Number(srvCfg.speechRate) || 1.15;
          config.voicevoxEnabled = srvCfg.voicevoxEnabled !== false;
          config.hasApiKey = true;
          writeLocalJson(LS_CONFIG_KEY, config);
        } else if (!config.apiKey && srvCfg.envConfigured) {
          config.hasApiKey = true;
        }
      }
      if (!localState && !config.isCloud) {
        const stRes = await fetch('/api/state');
        if (stRes.ok) {
          const srvSt = await stRes.json();
          if (srvSt.activePersonaId && getPersonas('ja').some((p) => p.id === srvSt.activePersonaId)) {
            state.activePersonaId = srvSt.activePersonaId;
          }
          if (typeof srvSt.autoSpeak === 'boolean') state.autoSpeak = srvSt.autoSpeak;
          if (typeof srvSt.showMeaning === 'boolean') state.showMeaning = srvSt.showMeaning;
          if (srvSt.conversations && typeof srvSt.conversations === 'object') {
            state.conversations = sanitizeLocalConversations(srvSt.conversations);
          }
          writeLocalJson(LS_STATE_KEY, state);
        }
      }
    } catch (_) {}
  }

  async function saveState() {
    writeLocalJson(LS_STATE_KEY, state);
  }

  // ---------- Render ----------
  function renderHeader() {
    const p = getPersona();
    $('#headerAvatar').textContent = p.avatar;
    $('#headerName').textContent = p.name;
    $('#headerSub').textContent = p.role;
    $('#apiDot').classList.toggle('on', Boolean(config.hasApiKey));
    document.querySelectorAll('#langSwitch .lang-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === state.lang);
    });
    const inp = $('#chatInput');
    if (inp) {
      inp.placeholder = state.lang === 'en'
        ? '영어로 편하게 말해 보세요...'
        : '일본어로 편하게 말해 보세요...';
    }
  }

  function renderPersonaBar() {
    $('#personaBar').innerHTML = getPersonas().map((p) => `
      <button class="persona-pill ${p.id === state.activePersonaId ? 'active' : ''}" data-persona="${p.id}" type="button">
        ${escapeHtml(p.shortLabel || `${p.avatar} ${p.name}`)}
      </button>
    `).join('');
  }

  function renderMessages() {
    const p = getPersona();
    const msgs = getMessages();
    const container = $('#chatMessages');

    let html = msgs.map((m) => {
      if (m.role === 'user') {
        const chk = m.check;
        const userKoHtml = chk && chk.userKo
          ? `<div class="user-ko-line">내 말 뜻 · ${escapeHtml(chk.userKo)}</div>`
          : '';

        let checkHtml = '';
        if (chk && (chk.reasonKo || chk.naturalJp)) {
          const st = chk.status || 'natural';
          const tagLabel = st === 'perfect'
            ? '✓ 자연스러워요'
            : (st === 'fix' ? '✏️ 이렇게 말해보세요' : '💡 더 자연스럽게');
          const showExample = Boolean(chk.naturalJp && (st !== 'perfect' || chk.naturalJp !== m.text || chk.naturalReading));
          const fixRows = Array.isArray(chk.fixPoints) && chk.fixPoints.length > 0
            ? `<div class="fix-points">${chk.fixPoints.map((fp) => `
                <div class="fix-row">
                  ${fp.before ? `<span class="fix-before">${escapeHtml(fp.before)}</span><span>→</span>` : ''}
                  ${fp.after ? `<span class="fix-after">${escapeHtml(fp.after)}</span>` : ''}
                  ${fp.note ? `<span class="fix-note">${escapeHtml(fp.note)}</span>` : ''}
                </div>
              `).join('')}</div>`
            : '';

          checkHtml = `
            <div class="check-card">
              <div class="check-head">
                <span class="check-tag ${st}">${tagLabel}</span>
                ${chk.naturalJp ? `<button class="quiet-btn btn-speak" data-text="${escapeHtml(chk.naturalJp)}" type="button">🔊 예문 듣기</button>` : ''}
              </div>
              ${showExample ? `
                <div class="check-example">
                  <div class="check-jp">${escapeHtml(chk.naturalJp)}</div>
                  ${chk.naturalReading ? `<div class="check-reading">${escapeHtml(chk.naturalReading)}</div>` : ''}
                  ${chk.naturalKo ? `<div class="check-ko">${escapeHtml(chk.naturalKo)}</div>` : ''}
                </div>
              ` : ''}
              ${fixRows}
              ${chk.reasonKo ? `<div class="check-reason">${escapeHtml(chk.reasonKo)}</div>` : ''}
            </div>
          `;
        }
        return `
          <div class="msg user">
            <div class="user-bubble">${escapeHtml(m.text)}</div>
            ${userKoHtml}
            ${checkHtml}
          </div>
        `;
      }

      if (m.role === 'notice') {
        const langPhrase = state.lang === 'en' ? '원어민처럼 영어로' : '실제 일본인처럼';
        return `
          <div class="msg ai">
            <div class="api-card">
              <div><strong>Gemini API 키를 연결해 주세요</strong></div>
              <div style="margin-top:4px;">지금은 AI 키가 없어서 "${escapeHtml(m.userText)}"에 대한 답변을 만들 수 없어요. ⚙️ 설정에서 Gemini API 키를 넣으면 바로 ${langPhrase} 대화가 이어집니다.</div>
              <button class="api-card-btn btn-open-settings" type="button">API 키 입력하기</button>
            </div>
          </div>
        `;
      }

      return `
        <div class="msg ai">
          <div class="ai-row">
            <div class="ai-avatar">${p.avatar}</div>
            <div class="ai-content">
              <div class="ai-jp">${escapeHtml(m.jp)}</div>
              ${state.showMeaning && m.ko ? `<div class="ai-ko">${escapeHtml(m.ko)}</div>` : ''}
              <div class="ai-tools">
                <button class="quiet-btn btn-speak" data-text="${escapeHtml(m.jp)}" type="button">🔊 듣기</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    if (sendingPersonaId === state.activePersonaId) {
      html += `
        <div class="msg ai">
          <div class="ai-row">
            <div class="ai-avatar">${p.avatar}</div>
            <div class="typing">입력 중...</div>
          </div>
        </div>
      `;
    }

    container.innerHTML = html;
    const scroller = $('#chatScroll');
    scroller.scrollTop = scroller.scrollHeight;
    $('#btnSend').disabled = Boolean(sendingPersonaId);
  }

  // ---------- Send (Atomic Rollback on Failure -> Never Leaves Orphan Duplicate Bubbles) ----------
  async function sendMessage(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed || sendingPersonaId) return;

    if (userWantsRecording) {
      stopMic();
    }

    $('#chatInput').value = '';
    const targetLang = state.lang;
    const targetPersonaId = state.activePersonaId;
    const targetPersona = getPersona(targetPersonaId, targetLang);
    const msgs = getMessages(targetPersonaId, targetLang);

    if (!config.hasApiKey) {
      const cleaned = msgs.filter((m) => m.role !== 'notice');
      cleaned.push({ role: 'notice', userText: trimmed });
      state.conversations[targetPersonaId] = cleaned;
      $('#chatInput').value = trimmed;
      renderMessages();
      return;
    }

    // Build clean history snapshot BEFORE pushing pending userMsg
    const historySnapshot = msgs.filter((m) => m.role === 'user' || m.role === 'ai');
    const userMsg = { role: 'user', text: trimmed, check: null };
    msgs.push(userMsg);

    sendingPersonaId = targetPersonaId;
    const controller = new AbortController();
    chatAbortController = controller;
    renderMessages();

    try {
      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          anonId: getAnonId(),
          lang: targetLang,
          apiKey: config.apiKey || '',
          model: config.model || VALID_MODELS[0],
          persona: targetPersona,
          history: historySnapshot,
          userMessage: trimmed
        }),
        signal: controller.signal
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || err.message || `응답 오류 (${resp.status})`);
      }
      const data = await resp.json();
      if (!data?.reply?.jp) {
        throw new Error('AI 응답이 비어 있습니다. 다시 시도해 주세요.');
      }

      userMsg.check = data.check || null;
      msgs.push({ role: 'ai', jp: data.reply.jp, ko: data.reply.ko || '' });
      await saveState();

      if (state.autoSpeak && state.activePersonaId === targetPersonaId) {
        speak(data.reply.jp, targetPersona, targetLang);
      }
    } catch (err) {
      // Roll back the failed user bubble so history never accumulates duplicate orphan user messages
      const idx = msgs.indexOf(userMsg);
      if (idx !== -1) msgs.splice(idx, 1);

      if (err && err.name === 'AbortError') {
        return;
      }
      if (!$('#chatInput').value.trim()) {
        $('#chatInput').value = trimmed;
        $('#chatInput').focus();
      }
      showToast(err.message || '일시적인 오류가 발생했어요. 다시 보내 주세요.');
    } finally {
      if (chatAbortController === controller) {
        chatAbortController = null;
        sendingPersonaId = null;
      }
      renderMessages();
    }
  }

  // ---------- Mic (Continuous Start/Stop: Never Auto-Cuts Off Until User Presses 끝) ----------
  function updateMicButtons() {
    const startBtn = $('#btnMicStart');
    const stopBtn = $('#btnMicStop');
    if (!startBtn || !stopBtn) return;
    startBtn.disabled = userWantsRecording;
    startBtn.classList.toggle('recording', userWantsRecording);
    startBtn.textContent = userWantsRecording ? '🎙️ 녹음중' : '🎙️ 시작';
    stopBtn.disabled = !userWantsRecording;
  }

  function launchRecognitionSession() {
    if (!userWantsRecording) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;

    const rec = new SR();
    recognition = rec;
    rec.lang = state.lang === 'en' ? 'en-US' : 'ja-JP';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let sessionFinal = '';

    rec.onresult = (e) => {
      let finals = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const txt = res[0] ? res[0].transcript : '';
        if (res.isFinal) finals += txt;
        else interim += txt;
      }
      sessionFinal = finals;
      micLiveText = (micConfirmedText + sessionFinal + interim).replace(/\s+/g, ' ').trimStart();
      $('#chatInput').value = micLiveText;
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        userWantsRecording = false;
        updateMicButtons();
        showToast('브라우저 주소창에서 마이크 권한을 허용해 주세요.');
        return;
      }
      if (e.error === 'audio-capture') {
        userWantsRecording = false;
        updateMicButtons();
        showToast('마이크 장치를 찾을 수 없어요.');
      }
      // For 'no-speech' or 'network' hiccups, onend will auto-restart seamlessly while userWantsRecording is true
    };

    rec.onend = () => {
      // Commit whatever finalized text this session captured before Chrome auto-stopped
      if (sessionFinal) {
        micConfirmedText = (micConfirmedText + sessionFinal + ' ').replace(/\s+/g, ' ');
        sessionFinal = '';
      }
      if (recognition === rec) recognition = null;

      if (userWantsRecording) {
        clearTimeout(micRestartTimer);
        micRestartTimer = setTimeout(() => {
          if (userWantsRecording) launchRecognitionSession();
        }, 120);
      } else {
        // Finalize any last live text cleanly into input
        const finalVal = (micLiveText || micConfirmedText).trim();
        if (finalVal) $('#chatInput').value = finalVal;
        $('#chatInput').focus();
        updateMicButtons();
      }
    };

    try {
      rec.start();
    } catch (_) {
      if (userWantsRecording) {
        clearTimeout(micRestartTimer);
        micRestartTimer = setTimeout(() => {
          if (userWantsRecording) launchRecognitionSession();
        }, 250);
      }
    }
  }

  function startMic() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showToast('Chrome 또는 Edge 브라우저에서 마이크가 지원돼요.');
      return;
    }
    if (userWantsRecording) return;

    // Stop AI TTS playback so mic only captures user's voice
    stopAudio();

    const currentVal = $('#chatInput').value.trim();
    micConfirmedText = currentVal ? `${currentVal} ` : '';
    micLiveText = micConfirmedText;
    userWantsRecording = true;
    updateMicButtons();
    launchRecognitionSession();
    showToast('🎙️ 녹음 시작! 다 말한 뒤 [⏹️ 끝]을 눌러 주세요.');
  }

  function stopMic() {
    clearTimeout(micRestartTimer);
    if (!userWantsRecording && !recognition) return;
    userWantsRecording = false;
    updateMicButtons();
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
    const finalVal = ($('#chatInput').value || micLiveText || micConfirmedText).trim();
    if (finalVal) $('#chatInput').value = finalVal;
    $('#chatInput').focus();
  }

  // ---------- Settings ----------
  async function openSettings() {
    $('#inputApiKey').value = config.apiKey || '';
    $('#selectModel').value = VALID_MODELS.includes(config.model) ? config.model : VALID_MODELS[0];
    const r = Number(config.speechRate || 1.15);
    $('#rangeSpeed').value = String(r);
    $('#speedVal').textContent = `${r.toFixed(2)}x`;
    $('#toggleAutoSpeak').checked = Boolean(state.autoSpeak);
    $('#toggleMeaning').checked = Boolean(state.showMeaning);
    $('#toggleVoicevox').checked = config.voicevoxEnabled !== false;
    const vvSec = $('#voicevoxSection');
    if (vvSec) vvSec.classList.toggle('hidden', Boolean(config.isCloud));
    $('#settingsModal').classList.remove('hidden');

    if (!config.isCloud) {
      try {
        const resp = await fetch('/api/voicevox/status');
        const d = await resp.json();
        $('#vvStatus').textContent = d.available
          ? `✅ VOICEVOX 연결됨 (${d.speakers.length}개 성우)`
          : 'VOICEVOX가 꺼져 있으면 기본 일본어 음성을 즉시 사용해요.';
      } catch (_) {}
    }
  }

  function closeSettings() {
    $('#settingsModal').classList.add('hidden');
  }

  async function saveSettings() {
    state.autoSpeak = $('#toggleAutoSpeak').checked;
    state.showMeaning = $('#toggleMeaning').checked;
    await saveState();

    config.apiKey = $('#inputApiKey').value.trim();
    config.model = VALID_MODELS.includes($('#selectModel').value) ? $('#selectModel').value : VALID_MODELS[0];
    config.speechRate = Math.min(1.6, Math.max(0.75, Number($('#rangeSpeed').value) || 1.15));
    config.voicevoxEnabled = $('#toggleVoicevox').checked;
    config.hasApiKey = Boolean(config.apiKey);
    writeLocalJson(LS_CONFIG_KEY, config);

    // Also sync to local file when running on localhost PC
    if (!config.isCloud) {
      fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: config.apiKey,
          model: config.model,
          speechRate: config.speechRate,
          voicevoxEnabled: config.voicevoxEnabled
        })
      }).catch(() => {});
    }

    if (config.hasApiKey) {
      for (const k of Object.keys(state.conversations)) {
        state.conversations[k] = (state.conversations[k] || []).filter((m) => m.role !== 'notice');
      }
      await saveState();
    }
    renderHeader();
    renderMessages();
    closeSettings();
    showToast('설정을 내 브라우저에 저장했어요');
  }

  // ---------- Events ----------
  function bind() {
    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnCloseSettings').addEventListener('click', closeSettings);
    $('#btnSaveSettings').addEventListener('click', saveSettings);
    $('#settingsModal').addEventListener('click', (e) => {
      if (e.target === $('#settingsModal')) closeSettings();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#settingsModal').classList.contains('hidden')) {
        closeSettings();
      }
    });

    $('#rangeSpeed').addEventListener('input', (e) => {
      $('#speedVal').textContent = `${Number(e.target.value).toFixed(2)}x`;
    });

    $('#btnReset').addEventListener('click', async () => {
      stopAudio();
      stopMic();
      if (sendingPersonaId === state.activePersonaId && chatAbortController) {
        try { chatAbortController.abort(); } catch (_) {}
        chatAbortController = null;
        sendingPersonaId = null;
      }
      delete state.conversations[state.activePersonaId];
      await saveState();
      renderMessages();
      showToast('새 대화를 시작했어요');
    });

    // Guard IME composition (Japanese Kanji conversion / Korean syllable composition)
    const chatInput = $('#chatInput');
    chatInput.addEventListener('compositionstart', () => { isImeComposing = true; });
    chatInput.addEventListener('compositionend', () => { isImeComposing = false; });
    chatInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.isComposing || isImeComposing || e.keyCode === 229)) {
        e.preventDefault();
      }
    });

    $('#chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      if (isImeComposing) return;
      sendMessage(chatInput.value);
    });
    $('#btnMicStart').addEventListener('click', startMic);
    $('#btnMicStop').addEventListener('click', stopMic);

    document.body.addEventListener('click', async (e) => {
      const langBtn = e.target.closest('#langSwitch .lang-btn');
      if (langBtn) {
        const nextLang = langBtn.dataset.lang === 'en' ? 'en' : 'ja';
        if (nextLang !== state.lang) {
          stopAudio();
          stopMic();
          state.activePersonaByLang[state.lang] = state.activePersonaId;
          state.lang = nextLang;
          const list = getPersonas(nextLang);
          const remembered = state.activePersonaByLang[nextLang];
          state.activePersonaId = list.some((p) => p.id === remembered) ? remembered : list[0].id;
          await saveState();
          renderHeader();
          renderPersonaBar();
          renderMessages();
        }
        return;
      }

      const pBtn = e.target.closest('.persona-pill');
      if (pBtn) {
        const nextId = pBtn.dataset.persona;
        if (nextId && nextId !== state.activePersonaId) {
          stopAudio();
          stopMic();
          state.activePersonaId = nextId;
          state.activePersonaByLang[state.lang] = nextId;
          await saveState();
          renderHeader();
          renderPersonaBar();
          renderMessages();
        }
        return;
      }
      const spk = e.target.closest('.btn-speak');
      if (spk) { speak(spk.dataset.text); return; }

      if (e.target.closest('.btn-open-settings')) { openSettings(); return; }
    });
  }

  async function init() {
    bind();
    await loadAll();
    renderHeader();
    renderPersonaBar();
    renderMessages();
  }

  init();
})();
