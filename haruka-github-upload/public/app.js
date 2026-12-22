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
    level: 'intermediate',
    activePersonaId: 'friend_ren',
    activePersonaByLang: {
      ja: 'friend_ren',
      en: 'en_friend_alex'
    },
    autoSpeak: true,
    voiceAutoSend: false,
    useAiVoice: false,
    autoSpeakMigratedV2: true,
    voiceDefaultMigratedV3: true,
    showReading: true,
    showTopicChips: true,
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

  // Gemini AI Audio Recorder (High-Accuracy STT for Mobile & Desktop)
  let mediaRecorder = null;
  let mediaStream = null;
  let audioChunks = [];
  let recordTimerInterval = null;
  let recordStartedAt = 0;
  let isTranscribing = false;
  let micMode = 'none'; // 'gemini' | 'webspeech' | 'none'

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
          clean.push({
            role: 'ai',
            jp,
            reading: String(m.reading || '').trim(),
            ko: String(m.ko || '').trim(),
            suggestions: Array.isArray(m.suggestions) ? m.suggestions.filter(Boolean).slice(0, 3) : []
          });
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
        {
          role: 'ai',
          jp: p.defaultOpening.jp,
          reading: p.defaultOpening.reading || '',
          ko: p.defaultOpening.ko,
          suggestions: Array.isArray(p.defaultOpening.suggestions) ? p.defaultOpening.suggestions : []
        }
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
      if (['beginner', 'intermediate', 'native'].includes(localState.level)) state.level = localState.level;
      if (localState.activePersonaByLang && typeof localState.activePersonaByLang === 'object') {
        state.activePersonaByLang = { ...state.activePersonaByLang, ...localState.activePersonaByLang };
      }
      const list = getPersonas(state.lang);
      const preferred = localState.activePersonaId || state.activePersonaByLang[state.lang];
      state.activePersonaId = list.some((p) => p.id === preferred) ? preferred : list[0].id;
      if (localState.autoSpeakMigratedV2) {
        if (typeof localState.autoSpeak === 'boolean') state.autoSpeak = localState.autoSpeak;
      } else {
        state.autoSpeak = true;
        state.autoSpeakMigratedV2 = true;
      }
      if (localState.voiceDefaultMigratedV3) {
        if (typeof localState.voiceAutoSend === 'boolean') state.voiceAutoSend = localState.voiceAutoSend;
        if (typeof localState.useAiVoice === 'boolean') state.useAiVoice = localState.useAiVoice;
      } else {
        state.voiceAutoSend = false;
        state.useAiVoice = false;
        state.voiceDefaultMigratedV3 = true;
      }
      if (typeof localState.showReading === 'boolean') state.showReading = localState.showReading;
      if (typeof localState.showTopicChips === 'boolean') state.showTopicChips = localState.showTopicChips;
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
              ${state.showReading && m.reading ? `<div class="ai-reading">${escapeHtml(m.reading)}</div>` : ''}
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
    renderTopicChips();
  }

  function renderTopicChips() {
    const el = $('#topicChips');
    if (!el) return;
    if (!state.showTopicChips || sendingPersonaId === state.activePersonaId) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    const msgs = getMessages();
    const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');
    const p = getPersona();
    const list = (lastAi && Array.isArray(lastAi.suggestions) && lastAi.suggestions.length > 0)
      ? lastAi.suggestions
      : (Array.isArray(p.defaultOpening.suggestions) ? p.defaultOpening.suggestions : []);

    if (!list.length) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    el.innerHTML = list.slice(0, 3).map((s) => `
      <button class="topic-chip" data-topic="${escapeHtml(s)}" type="button">💬 ${escapeHtml(s)}</button>
    `).join('');
    el.classList.remove('hidden');
  }

  // ---------- Unified Chat Turn Executor (Text & One-Shot Audio, Atomic Rollback on Failure) ----------
  async function executeChatTurn({ displayUserText, userMessage, audioBase64 = '', audioMimeType = '', restoreInputOnFail = false }) {
    if (sendingPersonaId) return;

    const targetLang = state.lang;
    const targetPersonaId = state.activePersonaId;
    const targetPersona = getPersona(targetPersonaId, targetLang);
    const msgs = getMessages(targetPersonaId, targetLang);

    if (!config.hasApiKey) {
      const cleaned = msgs.filter((m) => m.role !== 'notice');
      cleaned.push({ role: 'notice', userText: displayUserText });
      state.conversations[targetPersonaId] = cleaned;
      if (restoreInputOnFail) $('#chatInput').value = userMessage;
      renderMessages();
      return;
    }

    const historySnapshot = msgs.filter((m) => m.role === 'user' || m.role === 'ai');
    const userMsg = { role: 'user', text: displayUserText, check: null };
    msgs.push(userMsg);

    sendingPersonaId = targetPersonaId;
    if (audioBase64) {
      isTranscribing = true;
      updateMicButtons();
    }
    const controller = new AbortController();
    chatAbortController = controller;
    $('#chatInput').value = '';
    renderMessages();

    try {
      const payload = {
        anonId: getAnonId(),
        lang: targetLang,
        level: state.level || 'intermediate',
        includeReading: state.showReading !== false,
        includeSuggestions: state.showTopicChips !== false,
        apiKey: config.apiKey || '',
        model: config.model || VALID_MODELS[0],
        persona: targetPersona,
        history: historySnapshot,
        userMessage
      };
      if (audioBase64) {
        payload.audioBase64 = audioBase64;
        payload.audioMimeType = audioMimeType || 'audio/webm';
      }

      const resp = await fetch('/api/ai/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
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

      if (audioBase64) {
        userMsg.text = (data.userTranscript || userMessage || '(음성 메시지)').trim();
      }
      userMsg.check = data.check || null;
      msgs.push({
        role: 'ai',
        jp: data.reply.jp,
        reading: data.reply.reading || '',
        ko: data.reply.ko || '',
        suggestions: Array.isArray(data.suggestions) ? data.suggestions : []
      });
      await saveState();

      if (state.autoSpeak && state.activePersonaId === targetPersonaId) {
        speak(data.reply.jp, targetPersona, targetLang);
      }
    } catch (err) {
      const idx = msgs.indexOf(userMsg);
      if (idx !== -1) msgs.splice(idx, 1);

      if (err && err.name === 'AbortError') return;
      if (restoreInputOnFail && !$('#chatInput').value.trim()) {
        $('#chatInput').value = userMessage;
        $('#chatInput').focus();
      }
      showToast(err.message || '일시적인 오류가 발생했어요. 다시 시도해 주세요.');
    } finally {
      if (audioBase64) {
        isTranscribing = false;
        updateMicButtons();
      }
      if (chatAbortController === controller) {
        chatAbortController = null;
        sendingPersonaId = null;
      }
      renderMessages();
    }
  }

  async function sendMessage(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed || sendingPersonaId) return;
    if (userWantsRecording) stopMic();
    await executeChatTurn({
      displayUserText: trimmed,
      userMessage: trimmed,
      restoreInputOnFail: true
    });
  }

  async function sendAudioMessage(blob, mimeType, existingPrefix) {
    if (sendingPersonaId) return;
    if (!blob || blob.size < 400) {
      showToast('녹음된 소리가 너무 짧아요. 조금 더 크게 말해 주세요.');
      return;
    }
    try {
      const audioBase64 = await blobToBase64(blob);
      await executeChatTurn({
        displayUserText: '🎙️ 음성 인식 중...',
        userMessage: existingPrefix || '',
        audioBase64,
        audioMimeType: mimeType || blob.type || 'audio/webm',
        restoreInputOnFail: false
      });
    } catch (err) {
      showToast(err.message || '오디오 변환에 실패했어요.');
    }
  }

  // ---------- Mic (Primary: Gemini AI Audio STT | Fallback: Web Speech API) ----------
  function formatRecTime(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function updateMicButtons() {
    const startBtn = $('#btnMicStart');
    const stopBtn = $('#btnMicStop');
    if (!startBtn || !stopBtn) return;

    if (isTranscribing) {
      startBtn.disabled = true;
      startBtn.classList.remove('recording');
      startBtn.textContent = '✨ 인식중...';
      stopBtn.disabled = true;
      return;
    }

    startBtn.disabled = userWantsRecording;
    startBtn.classList.toggle('recording', userWantsRecording);
    if (userWantsRecording) {
      const elapsed = recordStartedAt ? Math.floor((Date.now() - recordStartedAt) / 1000) : 0;
      startBtn.textContent = micMode === 'gemini' ? `🎙️ ${formatRecTime(elapsed)}` : '🎙️ 녹음중';
    } else {
      startBtn.textContent = '🎙️ 시작';
    }
    stopBtn.disabled = !userWantsRecording;
  }

  function pickAudioMimeType() {
    if (!window.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') return '';
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus'
    ];
    return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
  }

  function cleanupMediaStream() {
    clearInterval(recordTimerInterval);
    recordTimerInterval = null;
    if (mediaStream) {
      try { mediaStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      mediaStream = null;
    }
    mediaRecorder = null;
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('오디오 변환에 실패했어요.'));
      reader.readAsDataURL(blob);
    });
  }

  async function transcribeBlobWithGemini(blob, mimeType, existingPrefix) {
    isTranscribing = true;
    updateMicButtons();

    try {
      if (!blob || blob.size < 400) {
        showToast('녹음된 소리가 너무 짧아요. 조금 더 크게 말해 주세요.');
        return;
      }
      const audioBase64 = await blobToBase64(blob);
      const msgs = getMessages();
      const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');

      const resp = await fetch('/api/ai/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiKey: config.apiKey || '',
          model: config.model || VALID_MODELS[0],
          lang: state.lang,
          mimeType: mimeType || blob.type || 'audio/webm',
          audioBase64,
          lastAiMessage: lastAi ? lastAi.jp : ''
        })
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || err.message || `음성 인식 오류 (${resp.status})`);
      }

      const data = await resp.json();
      const transcript = String(data.transcript || '').trim();
      if (!transcript) {
        showToast('목소리가 잘 들리지 않았어요. 마이크에 가까이 대고 다시 말해 주세요.');
        return;
      }

      const combined = existingPrefix ? `${existingPrefix} ${transcript}` : transcript;
      $('#chatInput').value = combined;
      $('#chatInput').focus();
    } catch (err) {
      showToast(err.message || 'AI 음성 인식에 실패했어요. 다시 시도해 주세요.');
    } finally {
      isTranscribing = false;
      updateMicButtons();
    }
  }

  async function startGeminiAudioMic() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      mediaStream = stream;
      audioChunks = [];
      const mimeType = pickAudioMimeType();
      const opts = mimeType
        ? { mimeType, audioBitsPerSecond: 16000 }
        : { audioBitsPerSecond: 16000 };

      let rec;
      try {
        rec = new MediaRecorder(stream, opts);
      } catch (_) {
        rec = new MediaRecorder(stream);
      }
      mediaRecorder = rec;
      const actualMime = rec.mimeType || mimeType || 'audio/webm';
      const prefixSnapshot = $('#chatInput').value.trim();

      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      rec.onstop = () => {
        const chunksCopy = audioChunks.slice();
        audioChunks = [];
        cleanupMediaStream();
        const blob = new Blob(chunksCopy, { type: actualMime });
        if (state.voiceAutoSend) {
          sendAudioMessage(blob, actualMime, prefixSnapshot);
        } else {
          transcribeBlobWithGemini(blob, actualMime, prefixSnapshot);
        }
      };

      micMode = 'gemini';
      userWantsRecording = true;
      recordStartedAt = Date.now();
      updateMicButtons();

      rec.start(250);
      clearInterval(recordTimerInterval);
      recordTimerInterval = setInterval(() => {
        if (!userWantsRecording) return;
        updateMicButtons();
        if (Date.now() - recordStartedAt >= 60000) {
          stopMic();
        }
      }, 500);

      showToast('🎙️ AI 고성능 녹음 시작! 다 말한 뒤 [⏹️ 끝]을 눌러 주세요.');
    } catch (err) {
      cleanupMediaStream();
      userWantsRecording = false;
      micMode = 'none';
      updateMicButtons();
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        showToast('브라우저에서 마이크 권한을 허용해 주세요.');
      } else {
        showToast('마이크를 열 수 없어요. 기기 마이크 권한을 확인해 주세요.');
      }
    }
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
        micMode = 'none';
        updateMicButtons();
        showToast('브라우저 주소창에서 마이크 권한을 허용해 주세요.');
        return;
      }
      if (e.error === 'audio-capture') {
        userWantsRecording = false;
        micMode = 'none';
        updateMicButtons();
        showToast('마이크 장치를 찾을 수 없어요.');
      }
    };

    rec.onend = () => {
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
    if (userWantsRecording || isTranscribing) return;
    stopAudio();

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const canGeminiAudio = Boolean(
      config.hasApiKey &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof window.MediaRecorder !== 'undefined'
    );

    // Default: ultra-fast live Web Speech API (streams words live into input with 0ms wait).
    // Use Gemini Audio only if user explicitly enabled it in Settings OR browser lacks SpeechRecognition (e.g. some mobile browsers).
    if ((!SR || state.useAiVoice) && canGeminiAudio) {
      startGeminiAudioMic();
      return;
    }

    if (!SR) {
      showToast('⚙️ API 키를 연결하면 모바일/PC 모두에서 음성인식을 쓸 수 있어요.');
      return;
    }

    const currentVal = $('#chatInput').value.trim();
    micConfirmedText = currentVal ? `${currentVal} ` : '';
    micLiveText = micConfirmedText;
    micMode = 'webspeech';
    userWantsRecording = true;
    recordStartedAt = Date.now();
    updateMicButtons();
    launchRecognitionSession();
    showToast('🎙️ 녹음 시작! 말하는 대로 바로 입력돼요. 끝나면 [⏹️ 끝]을 눌러 주세요.');
  }

  function stopMic() {
    clearTimeout(micRestartTimer);
    clearInterval(recordTimerInterval);
    recordTimerInterval = null;

    if (micMode === 'gemini') {
      userWantsRecording = false;
      micMode = 'none';
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch (_) { cleanupMediaStream(); }
      } else {
        cleanupMediaStream();
      }
      updateMicButtons();
      return;
    }

    if (!userWantsRecording && !recognition) return;
    userWantsRecording = false;
    micMode = 'none';
    updateMicButtons();
    if (recognition) {
      try { recognition.stop(); } catch (_) {}
    }
    const finalVal = ($('#chatInput').value || micLiveText || micConfirmedText).trim();
    if (finalVal) {
      $('#chatInput').value = finalVal;
      if (state.voiceAutoSend) {
        sendMessage(finalVal);
        return;
      }
    }
    $('#chatInput').focus();
  }

  // ---------- Settings ----------
  async function openSettings() {
    $('#inputApiKey').value = config.apiKey || '';
    $('#selectModel').value = VALID_MODELS.includes(config.model) ? config.model : VALID_MODELS[0];
    const lvlEl = $('#selectLevel');
    if (lvlEl) lvlEl.value = ['beginner', 'intermediate', 'native'].includes(state.level) ? state.level : 'intermediate';
    const r = Number(config.speechRate || 1.15);
    $('#rangeSpeed').value = String(r);
    $('#speedVal').textContent = `${r.toFixed(2)}x`;
    $('#toggleAutoSpeak').checked = Boolean(state.autoSpeak);
    const vas = $('#toggleVoiceAutoSend');
    if (vas) vas.checked = Boolean(state.voiceAutoSend);
    const aiv = $('#toggleAiVoice');
    if (aiv) aiv.checked = Boolean(state.useAiVoice);
    const rd = $('#toggleReading');
    if (rd) rd.checked = state.showReading !== false;
    const tc = $('#toggleTopicChips');
    if (tc) tc.checked = state.showTopicChips !== false;
    $('#toggleMeaning').checked = Boolean(state.showMeaning);
    const pinRow = $('#adminPinRow');
    if (pinRow) pinRow.classList.add('hidden');
    const pinInp = $('#inputAdminPin');
    if (pinInp) pinInp.value = '';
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
    const lvlEl = $('#selectLevel');
    if (lvlEl && ['beginner', 'intermediate', 'native'].includes(lvlEl.value)) {
      state.level = lvlEl.value;
    }
    state.autoSpeak = $('#toggleAutoSpeak').checked;
    const vas = $('#toggleVoiceAutoSend');
    if (vas) state.voiceAutoSend = vas.checked;
    const aiv = $('#toggleAiVoice');
    if (aiv) state.useAiVoice = aiv.checked;
    const rd = $('#toggleReading');
    if (rd) state.showReading = rd.checked;
    const tc = $('#toggleTopicChips');
    if (tc) state.showTopicChips = tc.checked;
    state.autoSpeakMigratedV2 = true;
    state.voiceDefaultMigratedV3 = true;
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

    const btnAdminStats = $('#btnAdminStats');
    const adminPinRow = $('#adminPinRow');
    const inputAdminPin = $('#inputAdminPin');
    const btnConfirmAdminPin = $('#btnConfirmAdminPin');
    if (btnAdminStats && adminPinRow && inputAdminPin && btnConfirmAdminPin) {
      btnAdminStats.addEventListener('click', () => {
        adminPinRow.classList.toggle('hidden');
        if (!adminPinRow.classList.contains('hidden')) {
          inputAdminPin.value = '';
          inputAdminPin.focus();
        }
      });
      const verifyAndOpenStats = async () => {
        const pin = inputAdminPin.value.trim();
        if (pin.length !== 4) {
          showToast('비밀번호 4자리를 입력해 주세요.');
          return;
        }
        try {
          const r = await fetch('/api/stats', { headers: { 'X-Admin-Pin': pin } });
          if (!r.ok) {
            const err = await r.json().catch(() => ({}));
            showToast(err.message || '비밀번호가 올바르지 않습니다.');
            inputAdminPin.value = '';
            inputAdminPin.focus();
            return;
          }
          try { sessionStorage.setItem('haruka_admin_pin', pin); } catch (_) {}
          window.open('/stats', '_blank', 'noopener');
          adminPinRow.classList.add('hidden');
        } catch (_) {
          showToast('통계 서버에 연결할 수 없어요.');
        }
      };
      btnConfirmAdminPin.addEventListener('click', verifyAndOpenStats);
      inputAdminPin.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          verifyAndOpenStats();
        }
      });
    }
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
      const chip = e.target.closest('.topic-chip');
      if (chip) {
        const topic = chip.dataset.topic;
        if (topic) sendMessage(topic);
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
