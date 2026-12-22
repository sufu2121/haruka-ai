# はるか (Haruka) — Bilingual AI Speaking Partner

> **SIWOL** · Zero-dependency Native Japanese & English AI Conversation Web App with Real-Time Pinpoint Feedback & Anonymous Learning Analytics

**はるか(Haruka)**는 한국인 학습자가 실제 원어민(친구·선생님·상사·점원·토론 파트너)과 일본어 및 영어로 자연스럽게 대화하면서, 발화 직후 **직역 · 원어민 추천 예문 · 한글 발음 · 핀포인트 수정 비교(`before → after`) · 문법/뉘앙스 이유**를 실시간으로 피드백받는 경량 웹 애플리케이션입니다.

---

## 1. System Architecture

```mermaid
flowchart LR
    U["Browser Client (Apple/Gemini Minimal UI)"]
    LS[("localStorage<br/>Private Chats & BYOK API Key")]
    STT["Web Speech API<br/>Continuous Start/Stop (ja-JP / en-US)"]
    S["Node.js Zero-Dependency Server<br/>(server.js)"]
    G["Gemini API<br/>4-Model Auto-Failover Pool"]
    TTS["Hybrid TTS<br/>VOICEVOX (Local) -> Google TTS -> WebSpeech"]
    DB[("Anonymous Telemetry<br/>JSONL / Supabase Postgres")]

    U <--> LS
    STT --> U
    U <-->|"POST /api/ai/chat (BYOK)"| S
    U -->|"GET /api/tts?lang=ja|en"| S
    U -->|"GET /stats & /api/stats.csv"| S
    S <-->|"responseSchema + 9s timeout"| G
    S --> TTS
    S -.->|"Zero-PII Metadata Only"| DB
```

---

## 2. Key Engineering Highlights

1. **Zero-Dependency Standard-Library Backend (`server.js`)**
   - 외부 npm 패키지 없이 Node.js 기본 내장 모듈(`http`, `fs`, `path`, `url`, native `fetch`)만으로 정적 서빙, LLM 프록시, 하이브리드 TTS, 익명 통계 파이프라인을 구현했습니다.
2. **Empirical Latency Benchmarking & 4-Model Auto-Failover**
   - 라이브 Gemini 모델 7종의 응답 지연을 직접 계측(`0.5s` ~ `178s`)하여 2초대 이하 초고속 모델 풀(`gemini-3.5-flash-lite` → `gemini-3.1-flash-lite` → `gemini-3.5-flash` → `gemini-3.6-flash`)을 구성했습니다.
   - 무료 티어 일시적 혼잡(`HTTP 503 High Demand`) 또는 타임아웃 발생 시 사용자에게 오류를 노출하지 않고 즉시 다음 고속 모델로 우회하며, `401/403` 인증 오류는 불필요한 재시도 없이 즉시 반환합니다.
3. **Context-Aware STT Error Recovery & Structured Pinpoint Coaching**
   - 한국인 학습자의 음성 인식(STT) 발음 오인식(예: `日向(ひなた)` → `になった`)을 직전 대화 맥락으로 추론해 대화를 자연스럽게 이어가며, `responseSchema`를 통해 매 턴 `userKo`, `naturalJp`, `naturalReading`, `naturalKo`, `fixPoints(before → after)`, `reasonKo`를 구조화된 JSON으로 보장합니다.
4. **Uninterrupted Continuous Voice Capture (`🎙️ 시작` / `⏹️ 끝`)**
   - 브라우저 Web Speech API의 묵음 자동 끊김 한계를 해결하기 위해 `continuous = true` + 세션 재연결 루프 + 확정/임시 텍스트 누적을 구현했습니다.
5. **Hybrid TTS with Circuit Breaker & Long-Text Chunk Merging**
   - 로컬 PC에서 VOICEVOX 실행 시 페르소나별 성우 WAV를 우선 사용하고, 미실행 시 30초 서킷 브레이커로 `0ms` 우회해 Google TTS로 폴백합니다. 200자 초과 장문은 문장 부호 단위로 분할·병합해 끊김 없이 재생합니다.
6. **Privacy-First Multi-User Architecture (BYOK + Anonymous Telemetry)**
   - 각 사용자의 API 키와 대화 기록은 본인 브라우저 `localStorage`에만 저장되며, 서버는 대화 원문을 제외한 **익명 학습 메타데이터**(`anon_id`, `lang`, `persona_id`, `check_status`, `fix_count`, `latency_ms`)만 집계해 `/stats` 대시보드와 CSV 다운로드(`/api/stats.csv`)를 제공합니다.

---

## 3. Automated Verification (`scripts/simulate_debug.js`)

45개 자동화 시뮬레이션 스위트(보안·경로 탐색 차단, Malformed JSON 퍼징, 동시 파일 쓰기 10회 버스트, 장문 TTS 병합, 6인 페르소나 실전 회화, STT 오인식 복원, 3-way 병렬 부하 및 모델 Failover) **45 / 45 통과**.

```bash
node scripts/simulate_debug.js
```

---

## 4. Local Run & Render Free Deployment

### 로컬 실행
```bash
node server.js
# 접속: http://localhost:3456
# 통계: http://localhost:3456/stats
```

### Render 무료 배포 (친구 공유용)
1. 본 저장소를 GitHub에 푸시합니다 (`.gitignore`가 `data/`를 제외하므로 개인 키와 대화 로그는 업로드되지 않습니다).
2. [Render](https://dashboard.render.com) → **New +** → **Web Service** → 저장소 연결 (`render.yaml` 자동 인식, `Start Command: node server.js`, `Plan: Free`).
3. 발급된 URL을 공유하면 각 사용자가 `⚙️ 설정`에서 무료 Gemini API 키를 입력해 독립적으로 사용할 수 있습니다.

### (선택) Render에서 익명 학습 통계 영구 저장 — Supabase 연동
Render 환경변수에 `SUPABASE_URL`, `SUPABASE_ANON_KEY`를 추가하고, Supabase SQL Editor에서 아래 테이블을 생성하면 서버가 재시작되어도 `/stats` 및 CSV 데이터가 영구 보존됩니다.

```sql
create table if not exists learning_events (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  anon_id text not null,
  lang text not null,
  persona_id text not null,
  model_used text not null,
  check_status text not null,
  fix_count int not null default 0,
  latency_ms int not null default 0,
  had_hangul boolean not null default false
);

alter table learning_events enable row level security;
create policy "allow_anon_insert" on learning_events for insert to anon with check (true);
create policy "allow_anon_select" on learning_events for select to anon using (true);
```
