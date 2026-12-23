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
  const LS_SEEN_TOPICS_KEY = 'haruka_seen_topics_v1';
  const LS_SEEN_OPIC_KEY = 'haruka_seen_opic_v1';
  const LS_SEEN_CRISIS_KEY = 'haruka_seen_crisis_v1';
  const LS_SEEN_TMI_KEY = 'haruka_seen_tmi_v1';
  const LS_SAVED_PHRASES_KEY = 'haruka_saved_phrases_v1';
  const LS_STREAK_KEY = 'haruka_streak_v1';
  const LS_USAGE_KEY = 'haruka_usage_v1';
  const DAILY_API_QUOTA_REQ = 1000;
  const MONTHLY_API_QUOTA_REQ = 30000;

  const TMI_FLAG = { jp: '🇯🇵', us: '🇺🇸', eu: '🇪🇺', au: '🇦🇺', cn: '🇨🇳' };

  const TMI_PERSONA = {
    id: 'tmi_guide',
    avatar: '🌍',
    avatarImg: '/assets/tmi/world.jpg',
    voicevoxSpeaker: 8,
    edgeVoice: 'ja-JP-NanamiNeural',
    edgeVoiceByLang: { ja: 'ja-JP-NanamiNeural', en: 'en-US-EmmaNeural' },
    edgePitchByLang: { ja: 4, en: 0 },
    edgePitch: 4,
    name: '세계 문화 TMI',
    role: '나라별 현지 문화 수다',
    defaultOpening: {
      jp: '日本のコンビニのコピー機って、書類印刷だけじゃなくてライブチケット発券や住民票まで取れるんだよ！すごくない？',
      ko: '일본 편의점 복사기는 인쇄뿐 아니라 콘서트 티켓 발권이나 주민등록등본 발급까지 된대! 대단하지 않아?',
      suggestions: []
    },
    defaultOpeningEn: {
      jp: 'Did you know convenience store copiers in Japan can print concert tickets and official residence certificates too? Pretty wild, right?',
      ko: '일본 편의점 복사기에서 콘서트 티켓이나 주민등록등본까지 뽑을 수 있다는 거 알고 있었어? 진짜 신기하지?',
      suggestions: []
    }
  };

  const CRISIS_META = {
    restaurant_spill: ['💧', '식당 물 쏟음'], cafe_wrong_order: ['☕', '카페 오주문'],
    hotel_booking: ['🏨', '호텔 예약 문제'], airport_delay: ['✈️', '항공편 지연'],
    subway_lost: ['🚇', '지하철 길 잃음'], taxi_fare: ['🚕', '택시 요금 문제'],
    shop_defect: ['🛍️', '불량 상품 교환'], pharmacy_sick: ['💊', '약국·증상 설명'],
    wallet_lost: ['👛', '지갑 분실'], job_interview: ['💼', '압박 면접'],
    office_crash: ['💻', '회의 직전 오류'], noisy_neighbor: ['🔊', '층간 소음'],
    delivery_wrong: ['📦', '배달 오배송'], full_restaurant: ['🍽️', '만석·예약 확인'],
    sudden_rain: ['☔', '갑작스러운 폭우'], friend_late: ['⏰', '약속 지각'],
    luggage_missing: ['🧳', '수하물 분실'], wifi_down: ['📶', '와이파이 끊김'],
    phone_dead: ['🪫', '배터리 방전'], card_declined: ['💳', '카드 결제 거절'],
    wrong_seat: ['💺', '지정석 착오'], allergy_food: ['🥜', '음식 알레르기'],
    dress_code: ['👔', '드레스코드 제한'], noise_complaint: ['🚪', '호텔 소음'],
    locked_out: ['🔑', '열쇠 잠김'], language_barrier: ['🗣️', '의사소통 오해'],
    wrong_bill: ['🧾', '계산서 오류'], pet_trouble: ['🐶', '반려동물 해프닝'],
    gym_awkward: ['🏋️', '헬스장 기구 문제'], concert_ticket: ['🎫', '티켓 확인 문제'],
    museum_rule: ['🖼️', '전시관 규정 안내'], elevator_stuck: ['🛗', '엘리베이터 정지']
  };

  const CRISIS_PERSONA = {
    id: 'crisis_roleplay',
    avatar: '⚡',
    voicevoxSpeaker: 11,
    edgeVoice: 'ja-JP-KeitaNeural',
    edgeVoiceByLang: { ja: 'ja-JP-KeitaNeural', en: 'en-US-AndrewNeural' },
    edgePitchByLang: { ja: 3, en: 0 },
    edgePitch: 3,
    name: '돌발상황 롤플레이',
    role: '실전 위기 대처 롤플레이',
    defaultOpening: {
      jp: 'あっ、すみません！水をこぼしてしまいました。',
      ko: '어머 죄송합니다! 물을 쏟아 버렸어요.',
      suggestions: []
    },
    defaultOpeningEn: {
      jp: "Oh, I'm so sorry! I accidentally spilled water on your table.",
      ko: '어머, 정말 죄송합니다! 실수로 테이블에 물을 쏟았어요.',
      suggestions: []
    }
  };

  const OPIC_PERSONA = {
    id: 'opic_coach_eva',
    avatar: '🎯',
    avatarImg: '/assets/avatars/en_teacher_emma.jpg',
    voicevoxSpeaker: 2,
    edgeVoice: 'en-US-EmmaNeural',
    edgePitch: 0,
    name: 'Emma (OPIc 코치)',
    role: 'OPIc 엄격 채점 · IM~AL 코칭',
    defaultOpening: {
      jp: "Hi! I'm Emma, your OPIc speaking coach. Tell me anything you'd like to practice, or tap [🎲 OPIc 기출 랜덤] to get a real test question!",
      ipa: '/haɪ! aɪm ˈɛmə, jʊər ˈoʊpɪk ˈspiːkɪŋ koʊtʃ/',
      reading: '하이! 아임 엠마, 유어 오픽 스피킹 코치.',
      ko: '안녕하세요! OPIc 전담 코치 Emma입니다. 연습하고 싶은 주제를 먼저 말씀하시거나 [🎲 OPIc 기출]을 눌러 실전 문제를 받아보세요!',
      suggestions: ["Let's start a practice question!", 'I want to practice my home topic', 'Ask me an unexpected roleplay']
    }
  };

  // Lazy On-Demand Unified DBs (only fetched on first use of each mode -> 23x faster initial load!)
  const dbStore = { topics: null, opic: null, crisis: null, tmi: null };
  const dbInFlight = {};
  const dbSpec = {
    topics: ['/data/topics-db.json', 'topics'],
    opic: ['/data/opic-db.json', 'items'],
    crisis: ['/data/crisis-db.json', 'items'],
    tmi: ['/data/tmi-db.json', 'items']
  };
  let seenTopicIds = new Set();
  let seenOpicIds = new Set();
  let seenCrisisIds = new Set();
  let seenTmiIds = new Set();

  function loadSeenIds(key) {
    try {
      const raw = localStorage.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? new Set(arr) : new Set();
    } catch (_) {
      return new Set();
    }
  }

  function saveSeenIds(key, setObj) {
    try {
      localStorage.setItem(key, JSON.stringify([...setObj].slice(-3000)));
    } catch (_) {}
  }

  function loadSeenTopics() {
    seenTopicIds = loadSeenIds(LS_SEEN_TOPICS_KEY);
    seenOpicIds = loadSeenIds(LS_SEEN_OPIC_KEY);
    seenCrisisIds = loadSeenIds(LS_SEEN_CRISIS_KEY);
    seenTmiIds = loadSeenIds(LS_SEEN_TMI_KEY);
  }

  async function ensureDbLoaded(kind) {
    if (Array.isArray(dbStore[kind])) return dbStore[kind];
    if (dbInFlight[kind]) return dbInFlight[kind];
    const [url, field] = dbSpec[kind];
    dbInFlight[kind] = fetch(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const arr = Array.isArray(d?.[field]) ? d[field] : [];
        dbStore[kind] = arr;
        return arr;
      })
      .catch(() => {
        dbStore[kind] = [];
        return [];
      })
      .finally(() => {
        delete dbInFlight[kind];
      });
    return dbInFlight[kind];
  }

  function pickUnseenItem(items, seenSet, storageKey, filterFns = []) {
    if (!Array.isArray(items) || !items.length) return null;
    let pool = [];
    for (const fn of filterFns) {
      pool = items.filter((item) => !seenSet.has(item[0]) && fn(item));
      if (pool.length) break;
    }
    if (!pool.length) pool = items.filter((item) => !seenSet.has(item[0]));
    if (!pool.length) {
      seenSet.clear();
      for (const fn of filterFns) {
        pool = items.filter(fn);
        if (pool.length) break;
      }
      if (!pool.length) pool = items;
    }
    const picked = pool[Math.floor(Math.random() * pool.length)];
    seenSet.add(picked[0]);
    saveSeenIds(storageKey, seenSet);
    return picked;
  }

  function getPersonaToneCode(personaId) {
    if (/friend_/.test(personaId)) return 'C';
    if (/boss_/.test(personaId)) return 'B';
    return 'P';
  }

  function getLevelCode(level = state.level) {
    if (level === 'beginner') return 'B';
    if (level === 'native') return 'N';
    return 'I';
  }

  function buildDefaultOpening(personaId = state.activePersonaId, lang = state.lang) {
    const p = state.mode === 'opic' ? OPIC_PERSONA : (state.mode === 'crisis' ? CRISIS_PERSONA : (state.mode === 'tmi' ? TMI_PERSONA : getPersona(personaId, lang)));
    const src = (lang === 'en' && p.defaultOpeningEn) ? p.defaultOpeningEn : p.defaultOpening;
    return {
      role: 'ai',
      jp: src.jp,
      ipa: src.ipa || '',
      reading: src.reading || '',
      ko: src.ko,
      suggestions: Array.isArray(src.suggestions) ? src.suggestions : []
    };
  }

  async function pickFreshOpening(personaId = state.activePersonaId, lang = state.lang) {
    const items = await ensureDbLoaded('topics');
    const wantLvl = getLevelCode();
    const wantTone = getPersonaToneCode(personaId);
    const picked = pickUnseenItem(items, seenTopicIds, LS_SEEN_TOPICS_KEY, [
      (t) => t[2] === wantLvl && t[3] === wantTone,
      (t) => t[3] === wantTone
    ]);
    if (!picked) return buildDefaultOpening(personaId, lang);
    return {
      role: 'ai',
      jp: lang === 'en' ? picked[5] : picked[4],
      ipa: '',
      reading: '',
      ko: picked[6],
      metaTag: `🎲 선질문 · ${picked[1]}`,
      suggestions: []
    };
  }

  async function pickFreshOpicQuestion(grade = state.opicGrade || 'ALL') {
    const items = await ensureDbLoaded('opic');
    const wantGrade = ['IM', 'IH', 'AL'].includes(grade) ? grade : 'ALL';
    const picked = pickUnseenItem(items, seenOpicIds, LS_SEEN_OPIC_KEY, [
      (q) => wantGrade === 'ALL' || q[2] === wantGrade
    ]);
    if (!picked) return buildDefaultOpening('opic_coach_eva', 'en');
    return {
      role: 'ai',
      jp: picked[3],
      ipa: '',
      reading: '',
      ko: picked[4],
      metaTag: `🎯 OPIc · ${picked[2]} · ${picked[1]}`,
      suggestions: []
    };
  }

  async function pickFreshCrisis(lang = state.lang) {
    const items = await ensureDbLoaded('crisis');
    const wantLvl = getLevelCode();
    const picked = pickUnseenItem(items, seenCrisisIds, LS_SEEN_CRISIS_KEY, [
      (c) => c[2] === wantLvl
    ]);
    if (!picked) return buildDefaultOpening('crisis_roleplay', lang);
    const cat = picked[1];
    const meta = CRISIS_META[cat] || ['⚡', cat];
    return {
      role: 'ai',
      jp: lang === 'en' ? picked[4] : picked[3],
      ipa: '',
      reading: '',
      ko: '',
      metaTag: `⚡ 돌발상황 · ${meta[1]}`,
      crisisCategory: cat,
      crisisMission: picked[5],
      suggestions: []
    };
  }

  async function pickFreshTmi(lang = state.lang, region = state.tmiRegion || 'ALL') {
    const items = await ensureDbLoaded('tmi');
    const wantRegion = ['jp', 'us', 'eu', 'au', 'cn'].includes(region) ? region : 'ALL';
    const picked = pickUnseenItem(items, seenTmiIds, LS_SEEN_TMI_KEY, [
      (t) => wantRegion === 'ALL' || t[1] === wantRegion
    ]);
    if (!picked) return buildDefaultOpening('tmi_guide', lang);
    const flag = TMI_FLAG[picked[1]] || '🌍';
    return {
      role: 'ai',
      jp: lang === 'en' ? picked[5] : picked[4],
      ipa: '',
      reading: '',
      ko: picked[6],
      metaTag: `${flag} ${picked[2]} TMI · ${picked[3]}`,
      tmiCode: picked[1],
      tmiCountry: picked[2],
      tmiTitle: picked[3],
      suggestions: []
    };
  }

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
    mode: 'free', // 'free' | 'opic' | 'crisis' | 'tmi'
    opicGrade: 'ALL',
    tmiRegion: 'ALL',
    lang: 'ja',
    level: 'intermediate',
    activePersonaId: 'friend_ren',
    activePersonaByLang: {
      ja: 'friend_ren',
      en: 'en_friend_alex'
    },
    autoSpeak: true,
    voiceAutoSend: true,
    useAiVoice: false,
    autoSpeakMigratedV2: true,
    voiceDefaultMigratedV3: true,
    voiceAutoSendMigratedV4: true,
    showReading: true,
    showTopicChips: true,
    showMeaning: true,
    blindListening: false,
    handsFree: false,
    handsFreeSilenceSec: 3,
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

  let savedPhrases = [];
  let phrasesFilterLang = 'ALL';
  const revealedMsgKeys = new Set();
  let handsFreeSilenceTimer = null;
  let handsFreeNextMicTimer = null;
  let pendingSilenceSec = 3;

  // Per-visit session telemetry (for research-grade analytics & weekly study time)
  const SESSION_ID = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const sessionStartedAt = Date.now();
  let sessionTurnCount = 0;

  function detectDeviceType() {
    return (window.matchMedia && window.matchMedia('(max-width: 768px)').matches) || /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '')
      ? 'mobile'
      : 'desktop';
  }

  function getLocalMonthKey() {
    return getLocalDateKey(0).slice(0, 7);
  }

  function getCurrentWeekDateKeys() {
    const now = new Date();
    const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon...
    const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const keys = new Set();
    for (let i = 0; i < 7; i++) {
      keys.add(getLocalDateKey(diffToMon + i));
    }
    return keys;
  }

  function loadUsageData() {
    const raw = readLocalJson(LS_USAGE_KEY);
    const today = getLocalDateKey(0);
    const month = getLocalMonthKey();
    const base = {
      dayKey: String(raw?.dayKey || today),
      dayCalls: Number(raw?.dayCalls) || 0,
      dayTokens: Number(raw?.dayTokens) || 0,
      monthKey: String(raw?.monthKey || month),
      monthCalls: Number(raw?.monthCalls) || 0,
      monthTokens: Number(raw?.monthTokens) || 0,
      studySecByDay: (raw?.studySecByDay && typeof raw.studySecByDay === 'object') ? { ...raw.studySecByDay } : {}
    };
    if (base.dayKey !== today) {
      base.dayKey = today;
      base.dayCalls = 0;
      base.dayTokens = 0;
    }
    if (base.monthKey !== month) {
      base.monthKey = month;
      base.monthCalls = 0;
      base.monthTokens = 0;
    }
    // Keep only last 14 days of study seconds
    const keepKeys = new Set();
    for (let i = 0; i < 14; i++) keepKeys.add(getLocalDateKey(-i));
    for (const k of Object.keys(base.studySecByDay)) {
      if (!keepKeys.has(k)) delete base.studySecByDay[k];
    }
    return base;
  }

  function recordApiUsage(tokenUsage) {
    const u = loadUsageData();
    const addTokens = Number(tokenUsage?.totalTokens) || 0;
    u.dayCalls += 1;
    u.monthCalls += 1;
    u.dayTokens += addTokens;
    u.monthTokens += addTokens;
    writeLocalJson(LS_USAGE_KEY, u);
    renderQuotaWidget();
  }

  function tickStudyTime(addSec = 10) {
    if (document.visibilityState !== 'visible') return;
    const u = loadUsageData();
    const today = getLocalDateKey(0);
    u.studySecByDay[today] = (Number(u.studySecByDay[today]) || 0) + addSec;
    writeLocalJson(LS_USAGE_KEY, u);
    if (!$('#modeDrawer').classList.contains('hidden')) {
      renderStreakWidget();
    }
  }

  function formatStudyDuration(totalSec) {
    const mins = Math.floor((Number(totalSec) || 0) / 60);
    if (mins < 1) return totalSec > 0 ? '1분 미만' : '0분';
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h}시간 ${m}분` : `${m}분`;
  }

  function getWeeklyStudySeconds() {
    const u = loadUsageData();
    const weekKeys = getCurrentWeekDateKeys();
    let total = 0;
    for (const k of weekKeys) {
      total += Number(u.studySecByDay[k]) || 0;
    }
    return total;
  }

  function renderQuotaWidget() {
    const u = loadUsageData();
    const dayPct = Math.min(100, (u.dayCalls / DAILY_API_QUOTA_REQ) * 100);
    const dayRem = Math.max(0, 100 - dayPct);
    const monthPct = Math.min(100, (u.monthCalls / MONTHLY_API_QUOTA_REQ) * 100);
    const monthRem = Math.max(0, 100 - monthPct);

    const dPctEl = $('#quotaDayPct');
    const dBarEl = $('#quotaDayBar');
    const dSubEl = $('#quotaDaySub');
    const mPctEl = $('#quotaMonthPct');
    const mBarEl = $('#quotaMonthBar');
    const mSubEl = $('#quotaMonthSub');

    if (dPctEl) dPctEl.textContent = `${dayPct.toFixed(3)}% 사용됨`;
    if (dBarEl) dBarEl.style.width = `${dayPct.toFixed(3)}%`;
    if (dSubEl) dSubEl.textContent = `${dayRem.toFixed(3)}% 남음 · 자정 초기화 (${u.dayCalls} / ${DAILY_API_QUOTA_REQ.toLocaleString()}회)`;

    if (mPctEl) mPctEl.textContent = `${monthPct.toFixed(3)}% 사용됨`;
    if (mBarEl) mBarEl.style.width = `${monthPct.toFixed(3)}%`;
    if (mSubEl) mSubEl.textContent = `${monthRem.toFixed(3)}% 남음 · 월 누적 ${u.monthCalls.toLocaleString()}회 (${u.monthTokens.toLocaleString()}토큰)`;
  }

  // ---------- Mini Streak & Saved Phrases (Local Zero-Cost Learning Tools) ----------
  function getLocalDateKey(offsetDays = 0) {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function loadStreakData() {
    const raw = readLocalJson(LS_STREAK_KEY);
    const today = getLocalDateKey(0);
    const yesterday = getLocalDateKey(-1);
    const base = {
      currentStreak: Number(raw?.currentStreak) || 0,
      bestStreak: Number(raw?.bestStreak) || 0,
      lastActiveDate: String(raw?.lastActiveDate || ''),
      todayDate: String(raw?.todayDate || ''),
      todayTurns: Number(raw?.todayTurns) || 0
    };
    if (base.todayDate !== today) {
      base.todayDate = today;
      base.todayTurns = 0;
    }
    if (base.lastActiveDate && base.lastActiveDate !== today && base.lastActiveDate !== yesterday) {
      base.currentStreak = 0;
    }
    return base;
  }

  function recordTurnForStreak() {
    const today = getLocalDateKey(0);
    const yesterday = getLocalDateKey(-1);
    const st = loadStreakData();
    if (st.lastActiveDate !== today) {
      st.currentStreak = st.lastActiveDate === yesterday ? st.currentStreak + 1 : 1;
      st.lastActiveDate = today;
    }
    st.todayDate = today;
    st.todayTurns += 1;
    st.bestStreak = Math.max(st.bestStreak, st.currentStreak);
    writeLocalJson(LS_STREAK_KEY, st);
    renderStreakWidget();
  }

  function renderStreakWidget() {
    const st = loadStreakData();
    const goal = 10;
    const pct = Math.min(1, st.todayTurns / goal);
    const mainEl = $('#streakMain');
    const subEl = $('#streakSub');
    const ringEl = $('#streakRingFill');
    const weekTimeStr = formatStudyDuration(getWeeklyStudySeconds());
    if (mainEl) mainEl.textContent = `${st.currentStreak}일 연속 · 이번 주 ${weekTimeStr}`;
    if (subEl) subEl.textContent = `오늘 ${st.todayTurns} / ${goal}턴 · 최고 ${st.bestStreak}일`;
    if (ringEl) {
      const circ = 100.53;
      ringEl.style.strokeDashoffset = String((circ * (1 - pct)).toFixed(2));
    }
  }

  function normalizePhraseKey(text) {
    return String(text || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  function loadSavedPhrases() {
    const raw = readLocalJson(LS_SAVED_PHRASES_KEY);
    savedPhrases = Array.isArray(raw) ? raw.filter((x) => x && x.text) : [];
    updatePhraseCountBadge();
  }

  function updatePhraseCountBadge() {
    const el = $('#phraseCountBadge');
    if (el) el.textContent = String(savedPhrases.length);
  }

  function isPhraseSaved(text) {
    const key = normalizePhraseKey(text);
    if (!key) return false;
    return savedPhrases.some((p) => normalizePhraseKey(p.text) === key);
  }

  function toggleSavedPhrase(item) {
    const cleanText = String(item?.text || '').trim();
    if (!cleanText) return;
    const key = normalizePhraseKey(cleanText);
    const idx = savedPhrases.findIndex((p) => normalizePhraseKey(p.text) === key);
    if (idx !== -1) {
      savedPhrases.splice(idx, 1);
      writeLocalJson(LS_SAVED_PHRASES_KEY, savedPhrases);
      updatePhraseCountBadge();
      renderMessages();
      if (!$('#phrasesModal').classList.contains('hidden')) renderPhrasesList();
      showToast('내 표현장에서 삭제했어요');
      return;
    }
    savedPhrases.unshift({
      id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text: cleanText,
      ipa: String(item.ipa || '').trim(),
      reading: String(item.reading || '').trim(),
      ko: String(item.ko || '').trim(),
      lang: item.lang === 'en' ? 'en' : 'ja',
      personaName: String(item.personaName || '').trim(),
      savedAt: getLocalDateKey(0)
    });
    if (savedPhrases.length > 500) savedPhrases = savedPhrases.slice(0, 500);
    writeLocalJson(LS_SAVED_PHRASES_KEY, savedPhrases);
    updatePhraseCountBadge();
    renderMessages();
    showToast('⭐ 내 표현장에 저장했어요');
  }

  function renderPhrasesList() {
    const listEl = $('#phrasesList');
    if (!listEl) return;
    document.querySelectorAll('#phrasesFilter .grade-chip').forEach((b) => {
      b.classList.toggle('active', b.dataset.plang === phrasesFilterLang);
    });
    const filtered = phrasesFilterLang === 'ALL'
      ? savedPhrases
      : savedPhrases.filter((p) => p.lang === phrasesFilterLang);

    const exportBtn = $('#btnExportPhrases');
    if (exportBtn) exportBtn.disabled = savedPhrases.length === 0;

    if (!filtered.length) {
      listEl.innerHTML = `<div class="phrase-empty">아직 저장된 표현이 없어요.<br/>대화 중 마음에 드는 문장이나 교정 예문 옆의 <strong>☆</strong> 버튼을 눌러 저장해 보세요!</div>`;
      return;
    }

    listEl.innerHTML = filtered.map((p) => `
      <div class="phrase-item">
        <div class="phrase-item-head">
          <span class="phrase-meta">${p.lang === 'en' ? '🇺🇸 영어' : '🇯🇵 일본어'}${p.personaName ? ` · ${escapeHtml(p.personaName)}` : ''} · ${escapeHtml(p.savedAt || '')}</span>
          <div class="phrase-actions">
            <button class="quiet-btn btn-speak-phrase" data-text="${escapeHtml(p.text)}" data-lang="${p.lang}" type="button">🔊 듣기</button>
            <button class="quiet-btn btn-del-phrase" data-id="${escapeHtml(p.id)}" type="button" title="삭제">✕</button>
          </div>
        </div>
        <div class="phrase-text">${escapeHtml(p.text)}</div>
        ${p.ipa ? `<div class="phrase-ipa">${escapeHtml(p.ipa)}</div>` : ''}
        ${p.reading ? `<div class="phrase-reading">${escapeHtml(p.reading)}</div>` : ''}
        ${p.ko ? `<div class="phrase-ko">${escapeHtml(p.ko)}</div>` : ''}
      </div>
    `).join('');
  }

  function openPhrasesModal() {
    clearHandsFreeTimers();
    closeDrawer();
    renderPhrasesList();
    $('#phrasesModal').classList.remove('hidden');
  }

  function closePhrasesModal() {
    $('#phrasesModal').classList.add('hidden');
  }

  function exportPhrasesCsv() {
    if (!savedPhrases.length) return;
    const esc = (v) => {
      let s = String(v || '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = 'Phrase,IPA,Reading,Meaning,Language,Source,SavedDate';
    const rows = savedPhrases.map((p) =>
      [p.text, p.ipa, p.reading, p.ko, p.lang, p.personaName, p.savedAt].map(esc).join(',')
    );
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'haruka-saved-phrases.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('📥 내 표현장을 CSV로 내보냈어요');
  }

  function clearHandsFreeTimers() {
    clearTimeout(handsFreeSilenceTimer);
    handsFreeSilenceTimer = null;
    clearTimeout(handsFreeNextMicTimer);
    handsFreeNextMicTimer = null;
  }

  function canHandsFreeAutoListen(expectedConvKey) {
    if (!state.handsFree) return false;
    if (expectedConvKey && getActiveConversationKey() !== expectedConvKey) return false;
    if (userWantsRecording || sendingPersonaId || isTranscribing) return false;
    const modals = ['#settingsModal', '#modeDrawer', '#profileModal', '#phrasesModal'];
    return modals.every((sel) => {
      const el = $(sel);
      return !el || el.classList.contains('hidden');
    });
  }

  function scheduleHandsFreeMic(expectedConvKey, delayMs = 380) {
    clearTimeout(handsFreeNextMicTimer);
    handsFreeNextMicTimer = setTimeout(() => {
      handsFreeNextMicTimer = null;
      if (canHandsFreeAutoListen(expectedConvKey)) {
        startMic({ fromHandsFree: true });
      }
    }, delayMs);
  }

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

  function syncActivePersonaForLang(lang = state.lang) {
    const list = getPersonas(lang);
    if (!list.some((p) => p.id === state.activePersonaId)) {
      const remembered = state.activePersonaByLang[lang];
      state.activePersonaId = list.some((p) => p.id === remembered) ? remembered : list[0].id;
    }
    state.activePersonaByLang[lang] = state.activePersonaId;
  }

  function cancelInFlightChat() {
    if (chatAbortController) {
      try { chatAbortController.abort(); } catch (_) {}
      chatAbortController = null;
    }
    sendingPersonaId = null;
    isTranscribing = false;
    updateMicButtons();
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
            ipa: String(m.ipa || '').trim(),
            reading: String(m.reading || '').trim(),
            ko: String(m.ko || '').trim(),
            metaTag: String(m.metaTag || '').trim(),
            crisisCategory: String(m.crisisCategory || '').trim(),
            crisisMission: String(m.crisisMission || '').trim(),
            tmiCode: String(m.tmiCode || '').trim(),
            tmiCountry: String(m.tmiCountry || '').trim(),
            tmiTitle: String(m.tmiTitle || '').trim(),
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

  function getActiveConversationKey() {
    if (state.mode === 'opic') return 'opic_coach_eva';
    if (state.mode === 'crisis') return `crisis_${state.lang}`;
    if (state.mode === 'tmi') return `tmi_${state.lang}`;
    syncActivePersonaForLang(state.lang);
    return state.activePersonaId;
  }

  function getActivePersonaObj() {
    if (state.mode === 'opic') return OPIC_PERSONA;
    if (state.mode === 'crisis') return CRISIS_PERSONA;
    if (state.mode === 'tmi') return TMI_PERSONA;
    return getPersona(state.activePersonaId, state.lang);
  }

  function getMessages(convKey = getActiveConversationKey(), lang = state.lang) {
    if (!state.conversations[convKey] || state.conversations[convKey].length === 0) {
      state.conversations[convKey] = [buildDefaultOpening(convKey, lang)];
    }
    return state.conversations[convKey];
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

  function resolvePersonaVoice(targetPersona, targetLang) {
    const byLangVoice = targetPersona?.edgeVoiceByLang?.[targetLang];
    const defaultEdgeVoice = targetLang === 'en' ? 'en-US-AndrewNeural' : 'ja-JP-NanamiNeural';
    const rawVoice = byLangVoice || targetPersona?.edgeVoice || '';
    const edgeVoice = (rawVoice && (
      (targetLang === 'en' && rawVoice.startsWith('en-')) ||
      (targetLang === 'ja' && rawVoice.startsWith('ja-'))
    )) ? rawVoice : defaultEdgeVoice;
    const rawPitch = targetPersona?.edgePitchByLang?.[targetLang] ?? targetPersona?.edgePitch ?? 0;
    const edgePitch = (edgeVoice === rawVoice && Number.isFinite(Number(rawPitch))) ? Number(rawPitch) : 0;
    return { edgeVoice, edgePitch };
  }

  function buildTtsUrl(cleanText, personaOverride = null, langOverride = null) {
    const rate = Math.min(1.6, Math.max(0.75, Number(config.speechRate) || 1.15));
    const targetLang = langOverride || (state.mode === 'opic' ? 'en' : state.lang) || 'ja';
    const targetPersona = personaOverride || getActivePersonaObj();
    const speaker = targetPersona.voicevoxSpeaker ?? 2;
    const { edgeVoice, edgePitch } = resolvePersonaVoice(targetPersona, targetLang);
    return {
      url: `/api/tts?lang=${targetLang}&text=${encodeURIComponent(cleanText)}&speaker=${speaker}&voice=${encodeURIComponent(edgeVoice)}&pitch=${edgePitch}&rate=${rate.toFixed(2)}`,
      rate,
      targetLang
    };
  }

  function prefetchTts(text, personaOverride = null, langOverride = null) {
    const clean = String(text || '').trim();
    if (!clean) return;
    const { url } = buildTtsUrl(clean, personaOverride, langOverride);
    fetch(url).catch(() => {});
  }

  async function speak(text, personaOverride = null, langOverride = null, onComplete = null) {
    const clean = String(text || '').trim();
    if (!clean) {
      if (typeof onComplete === 'function') onComplete();
      return;
    }
    stopAudio();
    const mySeq = speakSeq;
    const { url: ttsUrl, rate, targetLang } = buildTtsUrl(clean, personaOverride, langOverride);
    const controller = new AbortController();
    ttsAbortController = controller;
    let doneCalled = false;
    const notifyDone = () => {
      if (doneCalled || mySeq !== speakSeq) return;
      doneCalled = true;
      if (typeof onComplete === 'function') onComplete();
    };

    try {
      const resp = await fetch(ttsUrl, { signal: controller.signal });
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
      audio.playbackRate = (engine === 'voicevox' || engine === 'edge') ? 1.0 : rate;
      const cleanup = () => {
        if (currentAudioUrl === url) {
          URL.revokeObjectURL(url);
          currentAudioUrl = null;
        }
        if (currentAudio === audio) currentAudio = null;
      };
      audio.onended = () => {
        cleanup();
        notifyDone();
      };
      audio.onerror = () => {
        cleanup();
        notifyDone();
      };
      await audio.play();
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      if (mySeq !== speakSeq) return;
      if ('speechSynthesis' in window) {
        try {
          const u = new SpeechSynthesisUtterance(clean);
          u.lang = targetLang === 'en' ? 'en-US' : 'ja-JP';
          u.rate = rate;
          u.onend = notifyDone;
          u.onerror = notifyDone;
          window.speechSynthesis.speak(u);
          return;
        } catch (_) {}
      }
      notifyDone();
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
      if (['free', 'opic', 'crisis', 'tmi'].includes(localState.mode)) state.mode = localState.mode;
      if (['ALL', 'IM', 'IH', 'AL'].includes(localState.opicGrade)) state.opicGrade = localState.opicGrade;
      if (['ALL', 'jp', 'us', 'eu', 'au', 'cn'].includes(localState.tmiRegion)) state.tmiRegion = localState.tmiRegion;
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
        if (typeof localState.useAiVoice === 'boolean') state.useAiVoice = localState.useAiVoice;
      } else {
        state.useAiVoice = false;
        state.voiceDefaultMigratedV3 = true;
      }
      if (localState.voiceAutoSendMigratedV4) {
        if (typeof localState.voiceAutoSend === 'boolean') state.voiceAutoSend = localState.voiceAutoSend;
      } else {
        state.voiceAutoSend = true;
        state.voiceAutoSendMigratedV4 = true;
      }
      if (typeof localState.showReading === 'boolean') state.showReading = localState.showReading;
      if (typeof localState.showTopicChips === 'boolean') state.showTopicChips = localState.showTopicChips;
      if (typeof localState.showMeaning === 'boolean') state.showMeaning = localState.showMeaning;
      if (typeof localState.blindListening === 'boolean') state.blindListening = localState.blindListening;
      if (typeof localState.handsFree === 'boolean') state.handsFree = localState.handsFree;
      if ([2, 3, 4, 5].includes(Number(localState.handsFreeSilenceSec))) {
        state.handsFreeSilenceSec = Number(localState.handsFreeSilenceSec);
      }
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
    } catch (_) {}
  }

  async function saveState() {
    writeLocalJson(LS_STATE_KEY, state);
  }

  // ---------- Render ----------
  function getAvatarImgUrl(p) {
    if (!p) return '';
    if (p.avatarImg) return p.avatarImg;
    if (p.id && !['crisis_roleplay', 'tmi_guide', 'opic_coach_eva'].includes(p.id)) {
      return `/assets/avatars/${p.id}.jpg`;
    }
    return '';
  }

  function renderAvatarInner(p) {
    const url = getAvatarImgUrl(p);
    if (url) {
      return `<img class="avatar-img" src="${escapeHtml(url)}" alt="${escapeHtml(p.name)}" decoding="async" />`;
    }
    return escapeHtml(p.avatar || '💬');
  }

  function renderHeader() {
    const p = getActivePersonaObj();
    $('#headerAvatar').innerHTML = renderAvatarInner(p);
    $('#headerName').textContent = p.name;
    $('#headerSub').textContent = state.mode === 'opic'
      ? `OPIc 엄격 코칭 · ${state.opicGrade === 'ALL' ? 'IM~AL' : state.opicGrade}`
      : (state.mode === 'crisis'
        ? `실전 돌발상황 · ${state.lang === 'en' ? '영어' : '일본어'}`
        : (state.mode === 'tmi'
          ? `세계 문화 TMI · ${state.tmiRegion === 'ALL' ? '전 세계' : (TMI_FLAG[state.tmiRegion] || '')}`
          : p.role));
    $('#apiDot').classList.toggle('on', Boolean(config.hasApiKey));
    const effectiveLang = state.mode === 'opic' ? 'en' : state.lang;
    document.querySelectorAll('#langSwitch .lang-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.lang === effectiveLang);
    });
    const inp = $('#chatInput');
    if (inp) {
      inp.placeholder = state.handsFree
        ? `핸즈프리 ON · 말 멈추면 ${state.handsFreeSilenceSec || 3}초 뒤 자동 전송`
        : (state.mode === 'opic'
          ? '영어로 OPIc 답변을 말해 보세요...'
          : (state.mode === 'crisis'
            ? (state.lang === 'en' ? '영어로 이 돌발상황에 대처해 보세요...' : '일본어로 이 돌발상황에 대처해 보세요...')
            : (state.mode === 'tmi'
              ? (state.lang === 'en' ? '이 문화 TMI에 대해 영어로 물어보거나 반응해 보세요...' : '이 문화 TMI에 대해 일본어로 물어보거나 반응해 보세요...')
              : (state.lang === 'en' ? '영어로 편하게 말해 보세요...' : '일본어로 편하게 말해 보세요...'))));
    }
    renderDrawerState();
  }

  function renderDrawerState() {
    document.querySelectorAll('#modeDrawer .mode-item').forEach((el) => {
      const act = el.dataset.modeAction;
      const isActive =
        (state.mode === 'free' && act === 'free') ||
        (state.mode === 'opic' && act === 'opic_coach') ||
        (state.mode === 'crisis' && act === 'crisis') ||
        (state.mode === 'tmi' && act === 'tmi');
      el.classList.toggle('active', isActive);
    });
    document.querySelectorAll('#opicGradeChips .grade-chip').forEach((el) => {
      el.classList.toggle('active', el.dataset.grade === (state.opicGrade || 'ALL'));
    });
    document.querySelectorAll('#tmiRegionChips .grade-chip').forEach((el) => {
      el.classList.toggle('active', el.dataset.region === (state.tmiRegion || 'ALL'));
    });
  }

  function renderPersonaBar() {
    if (state.mode === 'opic') {
      $('#personaBar').innerHTML = `
        <button class="persona-pill active" data-mode-action="opic_random" type="button">🎲 다음 OPIc 기출 문제</button>
        <button class="persona-pill" data-mode-action="free" type="button">💬 자유 대화로 돌아가기</button>
      `;
      return;
    }
    if (state.mode === 'crisis') {
      $('#personaBar').innerHTML = `
        <button class="persona-pill active" data-mode-action="crisis" type="button">⚡ 다음 돌발상황</button>
        <button class="persona-pill" data-mode-action="free" type="button">💬 자유 대화로 돌아가기</button>
      `;
      return;
    }
    if (state.mode === 'tmi') {
      $('#personaBar').innerHTML = `
        <button class="persona-pill active" data-mode-action="tmi" type="button">🌍 다음 문화 TMI</button>
        <button class="persona-pill" data-mode-action="free" type="button">💬 자유 대화로 돌아가기</button>
      `;
      return;
    }
    const starterBtn = `<button class="persona-pill starter-pill" data-mode-action="random_topic" type="button">🎲 선질문</button>`;
    const personaBtns = getPersonas().map((p) => {
      const cleanName = (p.shortLabel || p.name).replace(/^[\p{Emoji}\uFE0F\u200D]+\s*/u, '');
      const imgUrl = getAvatarImgUrl(p);
      return `
        <button class="persona-pill ${p.id === state.activePersonaId ? 'active' : ''}" data-persona="${p.id}" type="button">
          ${imgUrl ? `<img class="pill-avatar" src="${escapeHtml(imgUrl)}" alt="" decoding="async" />` : ''}
          <span>${escapeHtml(cleanName)}</span>
        </button>
      `;
    }).join('');
    $('#personaBar').innerHTML = starterBtn + personaBtns;
  }

  function renderMessages() {
    const p = getActivePersonaObj();
    const convKey = getActiveConversationKey();
    const effectiveLang = state.mode === 'opic' ? 'en' : state.lang;
    const msgs = getMessages(convKey, effectiveLang);
    const container = $('#chatMessages');

    let html = msgs.map((m, msgIdx) => {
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
          const bmSaved = chk.naturalJp ? isPhraseSaved(chk.naturalJp) : false;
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
                ${chk.naturalJp ? `
                  <div class="check-head-actions">
                    <button class="quiet-btn btn-speak" data-text="${escapeHtml(chk.naturalJp)}" type="button">🔊 예문 듣기</button>
                    <button class="btn-bookmark ${bmSaved ? 'saved' : ''}" data-bm-text="${escapeHtml(chk.naturalJp)}" data-bm-ipa="${escapeHtml(chk.naturalIpa || '')}" data-bm-reading="${escapeHtml(chk.naturalReading || '')}" data-bm-ko="${escapeHtml(chk.naturalKo || '')}" data-bm-lang="${effectiveLang}" data-bm-persona="${escapeHtml(p.name)}" type="button" title="내 표현장에 저장">${bmSaved ? '★' : '☆'}</button>
                  </div>
                ` : ''}
              </div>
              ${showExample ? `
                <div class="check-example">
                  <div class="check-jp">${escapeHtml(chk.naturalJp)}</div>
                  ${chk.naturalIpa ? `<div class="check-ipa">${escapeHtml(chk.naturalIpa)}</div>` : ''}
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

      const crisisCardHtml = m.crisisCategory
        ? (() => {
            const cm = CRISIS_META[m.crisisCategory] || ['⚡', m.crisisCategory];
            return `
              <div class="crisis-card">
                <img class="crisis-img" src="/assets/crisis/${escapeHtml(m.crisisCategory)}.jpg" alt="${escapeHtml(cm[1])}" decoding="async" />
                <div class="crisis-fallback">
                  <span class="crisis-fallback-emoji">${cm[0]}</span>
                  <div>
                    <div class="crisis-fallback-title">⚡ ${escapeHtml(cm[1])}</div>
                    <div class="crisis-fallback-sub">실전 돌발상황 롤플레이</div>
                  </div>
                </div>
                ${m.crisisMission ? `<div class="crisis-mission"><strong>미션</strong>${escapeHtml(m.crisisMission)}</div>` : ''}
              </div>
            `;
          })()
        : '';

      const tmiCardHtml = m.tmiTitle
        ? (() => {
            const code = ['jp', 'us', 'eu', 'au', 'cn'].includes(m.tmiCode) ? m.tmiCode : 'world';
            const flag = TMI_FLAG[code] || '🌍';
            return `
              <div class="tmi-card">
                <img class="tmi-img" src="/assets/tmi/${escapeHtml(code)}.jpg" alt="${escapeHtml(m.tmiCountry || 'World')}" decoding="async" />
                <div class="tmi-caption">${flag} ${escapeHtml(m.tmiCountry || '')} · ${escapeHtml(m.tmiTitle)}</div>
              </div>
            `;
          })()
        : '';

      const revealKey = `${convKey}:${msgIdx}:${String(m.jp || '').slice(0, 24)}`;
      const isBlurred = Boolean(state.blindListening && !revealedMsgKeys.has(revealKey));
      const aiSaved = isPhraseSaved(m.jp);

      return `
        <div class="msg ai">
          <div class="ai-row">
            <div class="ai-avatar">${renderAvatarInner(p)}</div>
            <div class="ai-content">
              ${m.metaTag ? `<div class="ai-meta-tag">${escapeHtml(m.metaTag)}</div>` : ''}
              ${crisisCardHtml}
              ${tmiCardHtml}
              <div class="blind-wrap ${isBlurred ? 'blind-hidden' : ''}" data-reveal-key="${escapeHtml(revealKey)}">
                <div class="blind-text">
                  <div class="ai-jp">${escapeHtml(m.jp)}</div>
                  ${state.showReading && m.ipa ? `<div class="ai-ipa">${escapeHtml(m.ipa)}</div>` : ''}
                  ${state.showReading && m.reading ? `<div class="ai-reading">${escapeHtml(m.reading)}</div>` : ''}
                  ${state.showMeaning && m.ko ? `<div class="ai-ko">${escapeHtml(m.ko)}</div>` : ''}
                </div>
                ${isBlurred ? '<div class="blind-overlay"><span class="blind-pill">🎧 듣고 탭해서 확인</span></div>' : ''}
              </div>
              <div class="ai-tools">
                <button class="quiet-btn btn-speak" data-text="${escapeHtml(m.jp)}" type="button">🔊 듣기</button>
                <button class="btn-bookmark ${aiSaved ? 'saved' : ''}" data-bm-text="${escapeHtml(m.jp)}" data-bm-ipa="${escapeHtml(m.ipa || '')}" data-bm-reading="${escapeHtml(m.reading || '')}" data-bm-ko="${escapeHtml(m.ko || '')}" data-bm-lang="${effectiveLang}" data-bm-persona="${escapeHtml(p.name)}" type="button" title="내 표현장에 저장">${aiSaved ? '★' : '☆'}</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');

    if (sendingPersonaId === convKey) {
      html += `
        <div class="msg ai">
          <div class="ai-row">
            <div class="ai-avatar">${renderAvatarInner(p)}</div>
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
    const convKey = getActiveConversationKey();
    if (!state.showTopicChips || sendingPersonaId === convKey) {
      el.classList.add('hidden');
      el.innerHTML = '';
      return;
    }
    const msgs = getMessages(convKey, state.mode === 'opic' ? 'en' : state.lang);
    const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');
    const p = getActivePersonaObj();
    const list = (lastAi && Array.isArray(lastAi.suggestions) && lastAi.suggestions.length > 0)
      ? lastAi.suggestions
      : (msgs.length === 1 && !lastAi?.metaTag && Array.isArray(p.defaultOpening.suggestions) ? p.defaultOpening.suggestions : []);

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
  async function executeChatTurn({ displayUserText, userMessage, audioBase64 = '', audioMimeType = '', restoreInputOnFail = false, inputMethod = 'text' }) {
    if (sendingPersonaId) return;

    const targetMode = ['opic', 'crisis', 'tmi'].includes(state.mode) ? state.mode : 'free';
    const targetLang = targetMode === 'opic' ? 'en' : state.lang;
    const targetConvKey = getActiveConversationKey();
    const targetPersona = getActivePersonaObj();
    const msgs = getMessages(targetConvKey, targetLang);
    const firstCrisisMsg = targetMode === 'crisis' ? msgs.find((m) => m.crisisCategory) : null;
    const firstTmiMsg = targetMode === 'tmi' ? msgs.find((m) => m.tmiTitle) : null;

    if (!config.hasApiKey) {
      const cleaned = msgs.filter((m) => m.role !== 'notice');
      cleaned.push({ role: 'notice', userText: displayUserText });
      state.conversations[targetConvKey] = cleaned;
      if (restoreInputOnFail) $('#chatInput').value = userMessage;
      renderMessages();
      return;
    }

    const historySnapshot = msgs.filter((m) => m.role === 'user' || m.role === 'ai');
    const userMsg = { role: 'user', text: displayUserText, check: null };
    msgs.push(userMsg);

    sendingPersonaId = targetConvKey;
    if (audioBase64) {
      isTranscribing = true;
      updateMicButtons();
    }
    const controller = new AbortController();
    chatAbortController = controller;
    $('#chatInput').value = '';
    renderMessages();

    try {
      const streakNow = loadStreakData();
      const payload = {
        anonId: getAnonId(),
        mode: targetMode,
        lang: targetLang,
        level: state.level || 'intermediate',
        includeReading: state.showReading !== false,
        includeSuggestions: state.showTopicChips !== false,
        apiKey: config.apiKey || '',
        model: config.model || VALID_MODELS[0],
        persona: targetPersona,
        crisisContext: firstCrisisMsg ? { category: firstCrisisMsg.crisisCategory, missionKo: firstCrisisMsg.crisisMission } : null,
        tmiContext: firstTmiMsg ? { countryKo: firstTmiMsg.tmiCountry, titleKo: firstTmiMsg.tmiTitle } : null,
        telemetry: {
          inputMethod: audioBase64 ? 'gemini_audio' : inputMethod,
          deviceType: detectDeviceType(),
          sessionId: SESSION_ID,
          sessionTurnIdx: sessionTurnCount + 1,
          sessionDurationSec: Math.round((Date.now() - sessionStartedAt) / 1000),
          blindMode: Boolean(state.blindListening),
          handsFree: Boolean(state.handsFree),
          savedPhraseCount: savedPhrases.length,
          streakDays: streakNow.currentStreak || 1,
          opicGrade: state.opicGrade || 'ALL',
          tmiRegion: firstTmiMsg?.tmiCode || state.tmiRegion || 'ALL'
        },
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
        ipa: data.reply.ipa || '',
        reading: data.reply.reading || '',
        ko: data.reply.ko || '',
        suggestions: Array.isArray(data.suggestions) ? data.suggestions : []
      });
      await saveState();
      sessionTurnCount += 1;
      recordTurnForStreak();
      recordApiUsage(data.tokenUsage);

      if (getActiveConversationKey() === targetConvKey) {
        if (state.autoSpeak) {
          speak(data.reply.jp, targetPersona, targetLang, () => {
            if (state.handsFree) scheduleHandsFreeMic(targetConvKey, 380);
          });
        } else if (state.handsFree) {
          scheduleHandsFreeMic(targetConvKey, 450);
        }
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

  async function sendMessage(text, inputMethod = 'text') {
    const trimmed = String(text || '').trim();
    if (!trimmed || sendingPersonaId) return;
    if (userWantsRecording) stopMic({ silent: true });
    await executeChatTurn({
      displayUserText: trimmed,
      userMessage: trimmed,
      restoreInputOnFail: true,
      inputMethod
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
      startBtn.textContent = '인식중...';
      stopBtn.disabled = true;
      return;
    }

    startBtn.disabled = userWantsRecording;
    startBtn.classList.toggle('recording', userWantsRecording);
    if (userWantsRecording) {
      const elapsed = recordStartedAt ? Math.floor((Date.now() - recordStartedAt) / 1000) : 0;
      startBtn.textContent = micMode === 'gemini' ? formatRecTime(elapsed) : '녹음중';
    } else {
      startBtn.textContent = '시작';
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
        sendAudioMessage(blob, actualMime, prefixSnapshot);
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

      showToast('AI 정밀 녹음 시작! 다 말한 뒤 [끝]을 눌러 주세요.');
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
    rec.lang = (state.mode === 'opic' || state.lang === 'en') ? 'en-US' : 'ja-JP';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let sessionFinal = '';

    rec.onresult = (e) => {
      // Deduplicate Android Chrome's cumulative isFinal bug ("なんかなんかなんか 8時")
      const finalParts = [];
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const res = e.results[i];
        const txt = (res[0] ? res[0].transcript : '').trim();
        if (!txt) continue;
        if (res.isFinal) {
          const prev = finalParts.length ? finalParts[finalParts.length - 1] : '';
          if (prev && txt === prev) {
            continue;
          } else if (prev && txt.startsWith(prev)) {
            finalParts[finalParts.length - 1] = txt;
          } else if (prev && prev.endsWith(txt)) {
            continue;
          } else {
            finalParts.push(txt);
          }
        } else {
          interim = txt;
        }
      }
      sessionFinal = finalParts.join(' ').trim();
      const base = micConfirmedText.trim();
      let combined = base;
      if (sessionFinal) {
        if (!combined) combined = sessionFinal;
        else if (sessionFinal.startsWith(combined)) combined = sessionFinal;
        else if (!combined.endsWith(sessionFinal)) combined = `${combined} ${sessionFinal}`;
      }
      if (interim && !combined.endsWith(interim)) {
        combined = combined ? `${combined} ${interim}` : interim;
      }
      micLiveText = combined.replace(/\s+/g, ' ').trim();
      $('#chatInput').value = micLiveText;

      if (state.handsFree && userWantsRecording && micLiveText) {
        clearTimeout(handsFreeSilenceTimer);
        const waitMs = ([2, 3, 4, 5].includes(Number(state.handsFreeSilenceSec)) ? Number(state.handsFreeSilenceSec) : 3) * 1000;
        handsFreeSilenceTimer = setTimeout(() => {
          handsFreeSilenceTimer = null;
          if (state.handsFree && userWantsRecording && micMode === 'webspeech' && ($('#chatInput').value || micLiveText).trim()) {
            stopMic({ silent: false });
          }
        }, waitMs);
      }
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
        const base = micConfirmedText.trim();
        if (!base) micConfirmedText = `${sessionFinal} `;
        else if (sessionFinal.startsWith(base)) micConfirmedText = `${sessionFinal} `;
        else if (!base.endsWith(sessionFinal)) micConfirmedText = `${base} ${sessionFinal} `;
        sessionFinal = '';
      }
      if (recognition === rec) recognition = null;

      if (userWantsRecording) {
        clearTimeout(micRestartTimer);
        micRestartTimer = setTimeout(() => {
          if (userWantsRecording) launchRecognitionSession();
        }, 120);
      } else {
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

  function startMic(opts = {}) {
    const fromHandsFree = Boolean(opts && opts.fromHandsFree === true);
    if (userWantsRecording || isTranscribing) return;
    clearHandsFreeTimers();
    stopAudio();

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const canGeminiAudio = Boolean(
      config.hasApiKey &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof window.MediaRecorder !== 'undefined'
    );

    // Hands-free mode needs real-time Web Speech API for silence detection; otherwise respect user toggle
    if ((!SR || (state.useAiVoice && !state.handsFree)) && canGeminiAudio) {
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
    if (fromHandsFree) {
      showToast(`🎙️ 말씀해 주세요 (${state.handsFreeSilenceSec || 3}초 침묵 시 자동 전송)`, 1800);
    } else if (state.handsFree) {
      showToast(`핸즈프리 시작! 말을 멈추면 ${state.handsFreeSilenceSec || 3}초 뒤 자동 전송돼요.`);
    } else {
      showToast('녹음 시작! 말하는 대로 바로 입력돼요. 끝나면 [끝]을 눌러 주세요.');
    }
  }

  let pendingWebSpeechStopFlush = null;

  function stopMic(opts = {}) {
    const silent = Boolean(opts && opts.silent === true);
    clearHandsFreeTimers();
    clearTimeout(micRestartTimer);
    clearInterval(recordTimerInterval);
    recordTimerInterval = null;

    if (pendingWebSpeechStopFlush) {
      const fn = pendingWebSpeechStopFlush;
      pendingWebSpeechStopFlush = null;
      fn(silent);
      return;
    }

    if (micMode === 'gemini') {
      userWantsRecording = false;
      micMode = 'none';
      if (silent) {
        audioChunks = [];
        if (mediaRecorder) {
          mediaRecorder.onstop = null;
          if (mediaRecorder.state !== 'inactive') {
            try { mediaRecorder.stop(); } catch (_) {}
          }
        }
        cleanupMediaStream();
      } else if (mediaRecorder && mediaRecorder.state !== 'inactive') {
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
    $('#chatInput').blur();

    const activeRec = recognition;
    let flushed = false;
    const flushFinalTranscript = (forceSilent = silent) => {
      if (flushed) return;
      flushed = true;
      pendingWebSpeechStopFlush = null;
      const finalVal = ($('#chatInput').value || micLiveText || micConfirmedText).trim();
      micConfirmedText = '';
      micLiveText = '';
      if (!forceSilent && finalVal) {
        if (state.voiceAutoSend) {
          sendMessage(finalVal, 'webspeech');
          return;
        }
        $('#chatInput').value = finalVal;
      }
    };

    if (activeRec && !silent) {
      pendingWebSpeechStopFlush = flushFinalTranscript;
      const flushTimer = setTimeout(() => flushFinalTranscript(false), 140);
      activeRec.addEventListener('end', () => {
        clearTimeout(flushTimer);
        flushFinalTranscript(false);
      }, { once: true });
      try { activeRec.stop(); } catch (_) {
        clearTimeout(flushTimer);
        flushFinalTranscript(false);
      }
      return;
    }

    if (activeRec) {
      try { activeRec.abort(); } catch (_) {}
      if (recognition === activeRec) recognition = null;
    }
    flushFinalTranscript(true);
  }

  // ---------- LinkedIn-Style Partner Profile Modal ----------
  function openProfileModal() {
    clearHandsFreeTimers();
    const p = getActivePersonaObj();
    $('#profileAvatar').innerHTML = renderAvatarInner(p);
    $('#profileName').textContent = p.name || '';
    $('#profileRole').textContent = p.role || '';

    const effectiveLang = state.mode === 'opic' ? 'en' : state.lang;
    const langTag = effectiveLang === 'en' ? '영어 회화' : '일본어 회화';
    const { edgeVoice } = resolvePersonaVoice(p, effectiveLang);
    const voiceName = edgeVoice.replace(/^(ja-JP|en-US|en-GB|en-AU)-/, '').replace(/MultilingualNeural|Neural/, '');
    const accentTag = edgeVoice.startsWith('en-GB')
      ? '영국 런던 발음'
      : (edgeVoice.startsWith('en-AU') ? '호주 발음' : (effectiveLang === 'en' ? '미국 발음' : '네이티브 성우'));
    $('#profileBadges').innerHTML = `
      <span class="profile-badge">${escapeHtml(langTag)}</span>
      <span class="profile-badge">${escapeHtml(accentTag)}${voiceName ? ` · ${escapeHtml(voiceName)}` : ''}</span>
    `;

    $('#profilePrompt').textContent = p.prompt || (
      state.mode === 'opic'
        ? 'ACTFL OPIc 기준(시제 일관성·필러·구체성·어휘력)으로 IM~AL 등급을 엄격하게 코칭하는 전담 평가관입니다.'
        : (state.mode === 'crisis'
          ? '다양한 실제 해외 돌발상황 속 상대방 역할을 리얼하게 연기하며 실전 대처력을 훈련합니다.'
          : '일본·미국·유럽·호주·중국 현지 문화 TMI로 자연스럽게 수다를 이어가는 파트너입니다.')
    );
    $('#profileStyle').textContent = p.speechStyle || (
      state.mode === 'opic'
        ? '실제 OPIc 시험관 톤 · 답변 직후 예상 등급과 AL 업그레이드 예문 제시'
        : '상황에 맞는 자연스러운 현지 원어민 구어체'
    );
    $('#profileModal').classList.remove('hidden');
  }

  function closeProfileModal() {
    $('#profileModal').classList.add('hidden');
  }

  function renderSilenceSecChips() {
    document.querySelectorAll('#silenceSecChips .silence-chip').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.sec) === pendingSilenceSec);
    });
  }

  // ---------- Settings ----------
  async function openSettings() {
    clearHandsFreeTimers();
    $('#inputApiKey').value = config.apiKey || '';
    $('#selectModel').value = VALID_MODELS.includes(config.model) ? config.model : VALID_MODELS[0];
    const lvlEl = $('#selectLevel');
    if (lvlEl) lvlEl.value = ['beginner', 'intermediate', 'native'].includes(state.level) ? state.level : 'intermediate';
    const r = Number(config.speechRate || 1.15);
    $('#rangeSpeed').value = String(r);
    $('#speedVal').textContent = `${r.toFixed(2)}x`;
    $('#toggleAutoSpeak').checked = Boolean(state.autoSpeak);
    const bl = $('#toggleBlindListening');
    if (bl) bl.checked = Boolean(state.blindListening);
    const hf = $('#toggleHandsFree');
    if (hf) hf.checked = Boolean(state.handsFree);
    pendingSilenceSec = [2, 3, 4, 5].includes(Number(state.handsFreeSilenceSec)) ? Number(state.handsFreeSilenceSec) : 3;
    const hfRow = $('#handsFreeDelayRow');
    if (hfRow) hfRow.classList.toggle('hidden', !state.handsFree);
    renderSilenceSecChips();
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
    const bl = $('#toggleBlindListening');
    if (bl) state.blindListening = bl.checked;
    const hf = $('#toggleHandsFree');
    if (hf) state.handsFree = hf.checked;
    state.handsFreeSilenceSec = [2, 3, 4, 5].includes(pendingSilenceSec) ? pendingSilenceSec : 3;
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
    state.voiceAutoSendMigratedV4 = true;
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

  function openDrawer() {
    clearHandsFreeTimers();
    renderStreakWidget();
    renderQuotaWidget();
    updatePhraseCountBadge();
    renderDrawerState();
    $('#modeDrawer').classList.remove('hidden');
  }

  function closeDrawer() {
    $('#modeDrawer').classList.add('hidden');
  }

  function prefetchActiveOpening() {
    const effectiveLang = state.mode === 'opic' ? 'en' : state.lang;
    const p = getActivePersonaObj();
    const msgs = getMessages(getActiveConversationKey(), effectiveLang);
    const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');
    if (lastAi?.jp) prefetchTts(lastAi.jp, p, effectiveLang);
  }

  async function handleModeAction(action) {
    stopAudio();
    stopMic({ silent: true });
    cancelInFlightChat();
    closeDrawer();

    if (action === 'tmi') {
      state.mode = 'tmi';
      const convKey = `tmi_${state.lang}`;
      const t = await pickFreshTmi(state.lang, state.tmiRegion);
      state.conversations[convKey] = [t];
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      if (state.autoSpeak) speak(t.jp, TMI_PERSONA, state.lang);
      else prefetchTts(t.jp, TMI_PERSONA, state.lang);
      showToast(`🌍 ${t.tmiCountry || '세계'} 문화 TMI 대화를 시작했어요!`);
      return;
    }

    if (action === 'crisis') {
      state.mode = 'crisis';
      const convKey = `crisis_${state.lang}`;
      const c = await pickFreshCrisis(state.lang);
      state.conversations[convKey] = [c];
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      if (state.autoSpeak) speak(c.jp, CRISIS_PERSONA, state.lang);
      else prefetchTts(c.jp, CRISIS_PERSONA, state.lang);
      showToast('⚡ 돌발상황 발생! 자연스럽게 대처해 보세요!');
      return;
    }

    if (action === 'free') {
      state.mode = 'free';
      syncActivePersonaForLang(state.lang);
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      prefetchActiveOpening();
      showToast('💬 자유 대화 모드로 전환했어요');
      return;
    }

    if (action === 'random_topic') {
      state.mode = 'free';
      syncActivePersonaForLang(state.lang);
      const convKey = state.activePersonaId;
      const opening = await pickFreshOpening(convKey, state.lang);
      state.conversations[convKey] = [opening];
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      if (state.autoSpeak) speak(opening.jp, getActivePersonaObj(), state.lang);
      else prefetchTts(opening.jp, getActivePersonaObj(), state.lang);
      showToast('🎲 AI가 새로운 주제로 먼저 말을 걸었어요!');
      return;
    }

    if (action === 'opic_coach') {
      state.mode = 'opic';
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      prefetchActiveOpening();
      showToast('🎯 OPIc 엄격 코칭 모드 시작!');
      return;
    }

    if (action === 'opic_random') {
      state.mode = 'opic';
      const q = await pickFreshOpicQuestion(state.opicGrade);
      state.conversations.opic_coach_eva = [q];
      await saveState();
      renderHeader();
      renderPersonaBar();
      renderMessages();
      if (state.autoSpeak) speak(q.jp, OPIC_PERSONA, 'en');
      else prefetchTts(q.jp, OPIC_PERSONA, 'en');
      showToast(`🎲 OPIc 실전 기출 출제 (${state.opicGrade === 'ALL' ? '전체' : state.opicGrade})`);
    }
  }

  // ---------- Events ----------
  function bind() {
    $('#btnMenu').addEventListener('click', openDrawer);
    $('#btnCloseDrawer').addEventListener('click', closeDrawer);
    $('#modeDrawer').addEventListener('click', (e) => {
      if (e.target === $('#modeDrawer')) closeDrawer();
    });

    $('#btnPartnerProfile').addEventListener('click', openProfileModal);
    $('#btnCloseProfile').addEventListener('click', closeProfileModal);
    $('#profileModal').addEventListener('click', (e) => {
      if (e.target === $('#profileModal')) closeProfileModal();
    });
    $('#btnProfileVoice').addEventListener('click', () => {
      const effectiveLang = state.mode === 'opic' ? 'en' : state.lang;
      const p = getActivePersonaObj();
      const msgs = getMessages(getActiveConversationKey(), effectiveLang);
      const lastAi = [...msgs].reverse().find((m) => m.role === 'ai');
      const fallbackSrc = (effectiveLang === 'en' && p.defaultOpeningEn) ? p.defaultOpeningEn : p.defaultOpening;
      const sampleText = lastAi?.jp || fallbackSrc?.jp || '';
      if (sampleText) speak(sampleText, p, effectiveLang);
    });

    $('#btnSettings').addEventListener('click', openSettings);
    $('#btnCloseSettings').addEventListener('click', closeSettings);
    $('#btnSaveSettings').addEventListener('click', saveSettings);

    const toggleHandsFreeEl = $('#toggleHandsFree');
    if (toggleHandsFreeEl) {
      toggleHandsFreeEl.addEventListener('change', (e) => {
        const hfRow = $('#handsFreeDelayRow');
        if (hfRow) hfRow.classList.toggle('hidden', !e.target.checked);
      });
    }

    const btnOpenPhrases = $('#btnOpenPhrases');
    if (btnOpenPhrases) btnOpenPhrases.addEventListener('click', openPhrasesModal);
    const btnClosePhrases = $('#btnClosePhrases');
    if (btnClosePhrases) btnClosePhrases.addEventListener('click', closePhrasesModal);
    const btnDonePhrases = $('#btnDonePhrases');
    if (btnDonePhrases) btnDonePhrases.addEventListener('click', closePhrasesModal);
    const btnExportPhrases = $('#btnExportPhrases');
    if (btnExportPhrases) btnExportPhrases.addEventListener('click', exportPhrasesCsv);
    const phrasesModalEl = $('#phrasesModal');
    if (phrasesModalEl) {
      phrasesModalEl.addEventListener('click', (e) => {
        if (e.target === phrasesModalEl) closePhrasesModal();
      });
    }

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
      if (e.key === 'Escape') {
        if (!$('#settingsModal').classList.contains('hidden')) closeSettings();
        if (!$('#modeDrawer').classList.contains('hidden')) closeDrawer();
        if (!$('#profileModal').classList.contains('hidden')) closeProfileModal();
        if (!$('#phrasesModal').classList.contains('hidden')) closePhrasesModal();
      }
    });

    $('#rangeSpeed').addEventListener('input', (e) => {
      $('#speedVal').textContent = `${Number(e.target.value).toFixed(2)}x`;
    });

    $('#btnReset').addEventListener('click', async () => {
      stopAudio();
      stopMic({ silent: true });
      cancelInFlightChat();
      const convKey = getActiveConversationKey();
      if (state.mode === 'opic') {
        const q = await pickFreshOpicQuestion(state.opicGrade);
        state.conversations.opic_coach_eva = [q];
        await saveState();
        renderMessages();
        if (state.autoSpeak) speak(q.jp, OPIC_PERSONA, 'en');
        else prefetchTts(q.jp, OPIC_PERSONA, 'en');
        showToast('🎲 새로운 OPIc 기출 문제를 출제했어요');
      } else if (state.mode === 'crisis') {
        const c = await pickFreshCrisis(state.lang);
        state.conversations[convKey] = [c];
        await saveState();
        renderMessages();
        if (state.autoSpeak) speak(c.jp, CRISIS_PERSONA, state.lang);
        else prefetchTts(c.jp, CRISIS_PERSONA, state.lang);
        showToast('⚡ 새로운 돌발상황을 출제했어요');
      } else if (state.mode === 'tmi') {
        const t = await pickFreshTmi(state.lang, state.tmiRegion);
        state.conversations[convKey] = [t];
        await saveState();
        renderMessages();
        if (state.autoSpeak) speak(t.jp, TMI_PERSONA, state.lang);
        else prefetchTts(t.jp, TMI_PERSONA, state.lang);
        showToast('🌍 새로운 문화 TMI를 꺼냈어요');
      } else {
        const opening = buildDefaultOpening(convKey, state.lang);
        state.conversations[convKey] = [opening];
        await saveState();
        renderMessages();
        prefetchTts(opening.jp, getActivePersonaObj(), state.lang);
        showToast('새 대화를 시작했어요');
      }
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
    $('#btnMicStop').addEventListener('click', () => stopMic({ silent: false }));

    document.body.addEventListener('click', async (e) => {
      const gradeBtn = e.target.closest('#opicGradeChips .grade-chip');
      if (gradeBtn) {
        state.opicGrade = gradeBtn.dataset.grade || 'ALL';
        await saveState();
        renderHeader();
        return;
      }

      const regionBtn = e.target.closest('#tmiRegionChips .grade-chip');
      if (regionBtn) {
        state.tmiRegion = regionBtn.dataset.region || 'ALL';
        await saveState();
        renderHeader();
        return;
      }

      const modeBtn = e.target.closest('[data-mode-action]');
      if (modeBtn) {
        await handleModeAction(modeBtn.dataset.modeAction);
        return;
      }

      const langBtn = e.target.closest('#langSwitch .lang-btn');
      if (langBtn) {
        const nextLang = langBtn.dataset.lang === 'en' ? 'en' : 'ja';
        if (state.mode === 'crisis' || state.mode === 'tmi') {
          if (nextLang !== state.lang) {
            stopAudio();
            stopMic({ silent: true });
            cancelInFlightChat();
            state.lang = nextLang;
            let nextItem;
            let modePersona;
            if (state.mode === 'crisis') {
              nextItem = await pickFreshCrisis(nextLang);
              modePersona = CRISIS_PERSONA;
              state.conversations[`crisis_${nextLang}`] = [nextItem];
            } else {
              nextItem = await pickFreshTmi(nextLang, state.tmiRegion);
              modePersona = TMI_PERSONA;
              state.conversations[`tmi_${nextLang}`] = [nextItem];
            }
            await saveState();
            renderHeader();
            renderPersonaBar();
            renderMessages();
            if (state.autoSpeak) speak(nextItem.jp, modePersona, nextLang);
            else prefetchTts(nextItem.jp, modePersona, nextLang);
          }
          return;
        }
        if (state.mode === 'opic' || nextLang !== state.lang) {
          stopAudio();
          stopMic({ silent: true });
          cancelInFlightChat();
          if (state.mode === 'free') {
            state.activePersonaByLang[state.lang] = state.activePersonaId;
          }
          state.mode = 'free';
          state.lang = nextLang;
          const list = getPersonas(nextLang);
          const remembered = state.activePersonaByLang[nextLang];
          state.activePersonaId = list.some((p) => p.id === remembered) ? remembered : list[0].id;
          state.activePersonaByLang[nextLang] = state.activePersonaId;
          await saveState();
          renderHeader();
          renderPersonaBar();
          renderMessages();
          prefetchActiveOpening();
        }
        return;
      }

      const pBtn = e.target.closest('.persona-pill');
      if (pBtn) {
        const nextId = pBtn.dataset.persona;
        if (nextId && nextId !== state.activePersonaId) {
          stopAudio();
          stopMic({ silent: true });
          cancelInFlightChat();
          state.activePersonaId = nextId;
          state.activePersonaByLang[state.lang] = nextId;
          await saveState();
          renderHeader();
          renderPersonaBar();
          renderMessages();
          prefetchActiveOpening();
        }
        return;
      }
      const chip = e.target.closest('.topic-chip');
      if (chip) {
        const topic = chip.dataset.topic;
        if (topic) sendMessage(topic, 'chip');
        return;
      }

      const silenceBtn = e.target.closest('#silenceSecChips .silence-chip');
      if (silenceBtn) {
        const sec = Number(silenceBtn.dataset.sec);
        if ([2, 3, 4, 5].includes(sec)) {
          pendingSilenceSec = sec;
          renderSilenceSecChips();
        }
        return;
      }

      const plangBtn = e.target.closest('#phrasesFilter .grade-chip');
      if (plangBtn) {
        phrasesFilterLang = plangBtn.dataset.plang || 'ALL';
        renderPhrasesList();
        return;
      }

      const spkPhrase = e.target.closest('.btn-speak-phrase');
      if (spkPhrase) {
        speak(spkPhrase.dataset.text, null, spkPhrase.dataset.lang || 'ja');
        return;
      }

      const delPhrase = e.target.closest('.btn-del-phrase');
      if (delPhrase) {
        const id = delPhrase.dataset.id;
        savedPhrases = savedPhrases.filter((p) => p.id !== id);
        writeLocalJson(LS_SAVED_PHRASES_KEY, savedPhrases);
        updatePhraseCountBadge();
        renderPhrasesList();
        renderMessages();
        showToast('표현을 삭제했어요');
        return;
      }

      const bmBtn = e.target.closest('.btn-bookmark');
      if (bmBtn) {
        toggleSavedPhrase({
          text: bmBtn.dataset.bmText,
          ipa: bmBtn.dataset.bmIpa,
          reading: bmBtn.dataset.bmReading,
          ko: bmBtn.dataset.bmKo,
          lang: bmBtn.dataset.bmLang,
          personaName: bmBtn.dataset.bmPersona
        });
        return;
      }

      const blindEl = e.target.closest('.blind-wrap.blind-hidden');
      if (blindEl) {
        const key = blindEl.dataset.revealKey;
        if (key) revealedMsgKeys.add(key);
        blindEl.classList.remove('blind-hidden');
        const ov = blindEl.querySelector('.blind-overlay');
        if (ov) ov.remove();
        return;
      }

      const spk = e.target.closest('.btn-speak');
      if (spk) { speak(spk.dataset.text); return; }

      if (e.target.closest('.btn-open-settings')) { openSettings(); return; }
    });
    // Delegated image fallback (replaces inline onerror for cleaner CSP & DOM)
    document.addEventListener('error', (e) => {
      const img = e.target;
      if (img && img.tagName === 'IMG' && img.classList.contains('crisis-img')) {
        img.style.display = 'none';
        if (img.nextElementSibling && img.nextElementSibling.classList.contains('crisis-fallback')) {
          img.nextElementSibling.style.display = 'flex';
        }
      }
    }, true);
  }

  async function init() {
    loadSeenTopics();
    loadSavedPhrases();
    renderStreakWidget();
    renderQuotaWidget();
    setInterval(() => tickStudyTime(10), 10000);
    bind();
    await loadAll();
    syncActivePersonaForLang(state.lang);
    renderHeader();
    renderPersonaBar();
    renderMessages();
    prefetchActiveOpening();
  }

  init();
})();
