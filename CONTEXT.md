# Aaron's Student Portal — Project Context

## What this is
A student-facing web portal at **aaron-learning.com**, hosted on **Cloudflare Pages**. Students log in to access Spanish/music lesson resources, a personal Google Drive folder, a course player, and (for Spanish students) an AI speaking companion. Aaron logs in via admin code to manage courses, students, and resources.

## Stack
- **Frontend:** Pure static HTML/CSS/JS — `index.html`, `styles.css`, `script.js`, plus `practice.js` (Speaking Practice; loaded after `script.js` and uses its globals)
- **Backend:** Supabase (no SDK — raw `fetch` calls against the REST/Auth APIs)
- **Hosting:** Cloudflare Pages (drag-and-drop or GitHub-connected auto-deploy)
- **Rich text editor:** Quill.js (CDN) used in the admin lesson editor
- **Icons:** Font Awesome 6 (CDN)

## Supabase
- **Project URL:** `https://leqbcbtlltvinizbkiya.supabase.co`
- **Anon key:** stored in `script.js` as `SUPABASE_KEY` (public/safe to commit)
- **Tables:**
  - `profiles` — id, name, type (spanish|music), drive_folder, this_week, email, phone, created_at
  - `courses_catalog` — stores course JSON blob (id=`catalog`, column=`data`)
  - `progress` — user_id, course_id, lesson_id (lesson completion tracking)
  - `conversations` — AI chat history per student
  - `student_insights` — AI-generated insight summaries per student
  - `student_focus`, `student_practice_profile`, `practice_sessions` — Speaking Practice (see below). Created by `supabase/speaking_practice.sql`

## Auth flow
- Students sign up with email/password (Supabase Auth) → email confirmation → profile created in `profiles`
- Session stored in localStorage (remember me, **ticked by default** since 2026-10-26) or sessionStorage; `navigator.storage.persist()` is requested at login
- Token refresh: on page load via `sbRefreshSession`, then every ~40 min while open and when the tab/phone wakes (`ensureFreshSession`). `sbRefreshSession`
  returns the new session, `{rejected:true}` (server says the login is over → sign out) or `{offline:true}` (no connection → KEEP the saved session and show
  "can't reach the server"; a network failure must never log anyone out). `loadUserFromSession` likewise keeps the session on a `TypeError` (network) failure.
- The sign-in and admin-code boxes are real `<form>`s (username/current-password autocomplete, a visually hidden username on the admin one) so browsers and
  password managers can save and fill them; Enter submits the form (no extra keydown handlers).
- Admin login: the admin signs in with their own account on the normal Sign In form (see the admin-access note below); the old shared admin code no longer exists
- Admin AI preview login is remembered too: a refresh token for the admin's own student account in localStorage `adminPreviewSession` (never the password),
  restored by `practiceAdminRestore()` and renewed once automatically if the AI proxy answers 401. It is cleared by "Sign out of preview" and Logout.
- Admin "View as student" (`enterStudentView`/`exitStudentView`/`renderStudentViewBar` in script.js): header dropdown, "View as" in the Students panel, and a
  bar with ‹ › arrows, a picker, "Edit profile" (opens the Students panel on that card) and "Back to admin". It swaps `currentUser` for a `isPreview` copy
  of the student in the same tab (the admin is kept in `adminReturnUser`); the student's AI tab is hidden in this view. The Students panel lists students as
  collapsed `<details>` rows (notes link / missing-email warnings at a glance) that expand to the edit form.
- **Admin access is a real login, not a shared secret** (2026-10-26). `supabase/admin_auth.sql` (APPLIED to the live database) adds `app_admins` (Aaron's account),
  `admin_ok(secret)` (true for a signed-in admin or the automation secret kept in the database — never for null/empty) and `am_i_admin()`, and rewrote all 18
  `admin_*` functions to call `admin_ok()` (this also fixed the old bug where a null secret got through). The portal asks `am_i_admin()` after every login; an admin
  gets the admin UI, and `sbRpc` sends the admin's own token with admin RPCs (an empty `ADMIN_SECRET` is passed because the functions still declare the parameter).
  There is no admin-code login any more (`ADMIN_CODE`, the admin form and the `adminLoggedIn` flag were removed). The only remaining secret is the database-held
  automation secret used by the hourly sync script (`admin_config`; rotate with `supabase/admin_rotate_automation_secret.sql`, then update the local scheduled task —
  never put it in the repo or the website). **Status: the old, leaked automation secret is still the live one until that rotation is run.**

## Key JS architecture
- No build step, no framework — vanilla JS
- `script.js` is ~3700 lines; all logic in one file
- Supabase client is hand-rolled (`_headers`, `sbSignIn`, `sbGetProfile`, etc.)
- Courses stored in Supabase (`courses_catalog`) with localStorage as fallback, then `defaultCourses` hardcoded in JS
- Resources (links, movies/TV) stored in localStorage under `spanishResources`; defaults in `sharedResources` object in JS
- Verb Conjugator (Resources tab, Spanish only): static lookup tool, not admin-editable. Verb data lives in `verbConjugations` (~75 verbs, hand-verified present/preterite/future); UI logic in `renderVerbConjugatorTool`/`onVerbSearchInput`/`selectVerbChip` in script.js
- Admin panel is the same `mainApp` div with a floating toolbar (`adminFloatingBar`) — no separate page

## Student types
- `spanish` — sees Courses tab, Resources tab (Spotify playlist + movie recommendations), Your Space, Community
- `music` — sees Resources (Coming Soon placeholder), Your Space, Community; no Courses tab

## Admin capabilities
- **Portal switch (header, admin only):** "Editing · Spanish portal | Music portal". The admin is a normal portal user with `isAdmin = true`
  and `type` = the portal showing (`activePortal()`, remembered in localStorage `adminPortal`, restored on reload). Branding, Courses grid,
  Resources, Students list and toolbar all follow it (Speaking Practice and Lesson Prep are hidden in Music). **Course data stays ONE shared
  list** (`saveCourses` splits it by subject), so the switch only filters what is shown (`renderCourseList`) — never filter `getCourses()`
  itself or a save would drop the other subject's courses. "Edit Resources" only edits Spanish; in Music it says so (music resources are a
  hardcoded placeholder in `sharedResources.music` until an editor + persistent storage exist). `Preview: Spanish/Music` still opens the exact student view.
- Edit Mode (inline WYSIWYG lesson editing)
- Course/lesson CRUD via modal editors with Quill rich text
- Import/Export course JSON
- Edit Resources tab (sections + movie list)
- Students & Insights overlay (view all students, generate AI insights per student, preview as student)
- Settings (reset courses, save Anthropic API key)

## AI Companion + Speaking Practice (Spanish students)
- **Chat UI v3** (2026-10-28, styles.css "AI PRACTICE CHAT — v3", scoped under `#ai-companion` with CSS variables `--ai-*`; replaced the card-style v2 after Aaron called it "gimmicky"):
  the design rule is quiet/editorial: a plain white page (`body.ai-chat-live`), ONE centred reading column (`--ai-gutter` pads header, messages and footer to 720px), hairlines instead of
  boxes/shadows, one ink colour + one blue accent. `.ai-header` = title (+ "Practising today" chips) and ghost icon buttons (⚙ voice settings popover, speaker mute, End session); `#aiChatMessages` = tutor text is PLAIN TEXT (no bubble, no avatar), student = soft grey bubble, corrections = a quiet inset with a blue "Correction" label, the "listen again"
  speaker is inline at the end of the last line and only shows on hover (always faint on touch), typing dots, "Preparing your session…" while it loads, smooth scroll only when already at the bottom,
  a short fade under the header; `.ai-footer` = help words (Hint · Explain in English · Say it simpler: plain hairline pills, hidden while recording), the voice call panel / record bar and
  the composer (a floating rounded bar: ＋ activity menu, auto-growing `<textarea>` — Enter sends, Shift+Enter = new line, Send disabled until there is text — mic, send). Popovers
  (`.ai-popover`) close on outside click/Escape. Built by `ensureAiExtras()`; static markup in index.html. Don't use `<header>`/`<footer>` tags inside it (global `footer { margin-top: 48px }`
  leaked in). Phones: the portal header is hidden, the shell fills the screen (`100dvh`, or `--vvh` while the iPhone keyboard is open), "End session" shortens to "End". Respects `prefers-reduced-motion`.
  The portal's tab row (`.tab-nav`/`.tab-btn`, top of styles.css) is now a quiet underline row for EVERY tab (the old per-tab pastel tints are gone); on a phone it scrolls sideways and `showTab` scrolls
  the chosen tab into view. On phones the tabs are text-only and the practice tab reads "Practice" (`.tab-long`/`.tab-short`, set up at the top of showTab in script.js) so all four fit without scrolling; the chat messages sit against the composer (`.ai-chat-messages > :first-child { margin-top: auto }`).
- **One shell for every tab + the admin hub** (2026-10-28; Aaron: "the AI chat switches to a different window entirely… I need to see the UI as my students see it"):
  the practice tab is a normal tab. Same header, same tab row, same white card (on phones: no card, content sits on the white page for ALL tabs, tabs are text-only and
  the practice tab reads "Practice", header is one slim row: title + Logout). `body.on-ai-tab` (set in `syncAiChatClass`) turns `#mainApp` into a full-height flex column
  (`position: fixed; top: var(--vvtop); height: var(--vvh)`) so the app is PINNED to the visual viewport: when the iPhone keyboard opens (or iOS pans the viewport to reveal the focused field) the message box stays right above the keyboard. Nothing scrolls the page (an earlier `window.scrollTo(0,0)` fought iOS's own scrolling). The card takes whatever is left and the messages scroll inside it — no magic heights. The admin's controls are NOT in the page any more: the header gets one small gear (`#adminGearBtn`, next to Logout; amber dot while viewing as a
  student) that opens `#adminHub` (script.js "Admin hub"): View the portal (Spanish/Music switch + "View as student" select), Practise as (AI chat preview, rendered by practice.js
  `renderAiAdminBar`), Tools (the old `#adminMenuDropdown`, moved into the hub by `ensureAdminHub`), and, while viewing as a student, ‹ student › / Edit profile / Back to admin
  (`renderStudentViewBar`). The old floating tools button is hidden by CSS, the dark "viewing as" bar is gone. Closed by default; ✕ / outside tap / Escape / picking something closes it.
  Signed-out admin (no AI preview login) still gets the inline sign-in bar at the top of the practice tab (`#aiAdminBar`).
- **No activity menu** (changed 2026-10-26): opening the Speaking & Writing Practice tab goes straight into the chat (`initAiCompanion` → `startAiChat`): the
  student's personalised practice plan if they have one (mode `plan`), otherwise free conversation (mode `free`). A chat that is already open is left alone
  when the student switches tabs and comes back. Roleplay / picture description / grammar drills are no longer separate screens: the AI switches activity
  when asked (`PRACTICE_ACTIVITIES_RULE` in practice.js) and the chip row under the chat (🎯 My plan [only with a plan] · 🎭 Roleplay · 🖼️ Describe a
  picture · 📚 Grammar drill · 💬 Free chat) just sends a message (`sendAiActivity`, recorded like a help request: not graded). "End session" → recap (or a
  short "Session ended" card) → "Practice again" starts a fresh chat. Admin: the preview sign-in bar comes first; the chat starts after sign-in, and
  choosing "Practise as <student>" restarts it with that student's plan. The admin reaches everything through the header gear / admin hub (see "One shell for every tab").
- Calls Anthropic API via a Supabase Edge Function `ai-companion` (key stored server-side as the
  `ANTHROPIC_API_KEY` secret, never sent to the browser). The function verifies the caller's Supabase
  JWT via `/auth/v1/user` before proxying to Anthropic — see `supabase/functions/ai-companion/index.ts`.
  Chat turns and the end-of-session report (`task: "report"`) use `claude-sonnet-5` with reasoning switched
  off, falling back to Haiku 4.5 if it errors or returns nothing. Chat replies are capped at 300 tokens, reports
  at 3500. (A live comparison showed Haiku praising "Me gustan correr y nadar"; Sonnet corrects it.)
  Per-student rate limit (best-effort, in the function instance's memory): chat 30/min + 600/day, reports 10/hour; over the limit
  the function answers 429 with a Spanish "Vas muy rápido…" message.
- **Voice notes (the default mic, 2026-10-28)**: tap the mic → the composer is replaced by a recording bar (✕ cancel, red dot + timer + level bars, Send); tap Send (or the
  mic again) and the note is transcribed and sent automatically (`submitAiMessage(text, {voice:true})`, bubble gets a mic tag), the reply is read aloud and the mic does NOT
  start listening again. Code: `note` state object, `micPress`, `noteStart`/`noteSend`/`noteAbort`/`noteOpenMic`/`noteCloseMic` (script.js, just above the hands-free
  section). Notes under `NOTE_MIN_MS` (600 ms) are refused with a toast, notes stop at `NOTE_MAX_MS` (60 s). The mic stays open 45 s after a note so the next one starts
  instantly, then is released (also on backgrounding / leaving the chat). Same two engines as below (server `ai-transcribe` preferred, browser recognizer fallback).
  The **hands-free conversation** described next is now an opt-in beta (⚙ → "Hands-free conversation (beta)", `noteHandsFree()`): with it on, the mic button runs `convoToggle`.
- iPhone keyboard: a `visualViewport` listener sets `--vvh` and `body.kb-open`, so the chat shrinks to the visible area instead of being pushed off-screen.
- **Voice conversation** (script.js "VOICE CONVERSATION" section, hands-free beta): the student taps the mic once and just talks, like a voice call. While it is on, a **call panel**
  (orb that swells with their voice, state text, live caption, Type / End buttons) replaces the text box — nothing is typed into a box. Each finished sentence is
  sent by itself (`submitAiMessage(text, {voice:true})`), the reply is read aloud, and the mic listens again. Tap the circle while the AI talks = cut it off and
  answer; Type = stop and type; End = stop. Two engines with the same behaviour:
  * **server** (preferred, `convoServerOk()`): the microphone is opened ONCE for the whole conversation (`getUserMedia` + a ScriptProcessor), speech start/end is
    found by volume (adaptive noise floor, ~0.4 s pre-roll so the first word isn't clipped, ends after `CONVO_SILENCE_MS` of quiet), each utterance is encoded as a
    16 kHz mono WAV and POSTed to the **`ai-transcribe`** Edge Function (ElevenLabs Scribe, secret `ELEVENLABS_API_KEY` which needs **Speech to Text access**; optional
    `ELEVENLABS_STT_MODEL`, default `scribe_v2`; 30/min + 800/day per student). Works in Firefox and on iPhone (no SpeechRecognition needed) and never has to
    re-open the mic between turns (the old browser recognizer failed with "no microphone found" after the first reply).
    **Unsure words (2026-12-02):** the function also returns `uncertain` (words whose Scribe `logprob` < `STT_UNSURE_LOGPROB`, default -1). The client appends
    `[Reconocimiento de voz dudoso en: «…»]` to that turn in the model's history only (never shown/saved in the chat), stores `uncertain` on the practice transcript
    turn, and `PRACTICE_VOICE_RULE` tells the tutor not to correct those words (ask instead) and to word verb-ending corrections without accusing, because Scribe
    (forced `language_code=es`) tends to turn a beginner's preterite/English words into present-tense or other Spanish words (Amanda, "vimos"→"vemos", "hummus"→"humos").
  * **browser** (fallback): the browser's `SpeechRecognition`. Used when `ai-transcribe` fails (503 not set up / 502 no permission / network): `convoFallbackToBrowser()`
    switches over for 30 min (`sttServerUntil`). It rebuilds the sentence from all results each time (no doubled text), shows it in the panel, waits ≥0.7 s between
    recognizers and retries `audio-capture` up to 3 times before giving up.
  Hardening (2026-10-26, after "mic still very glitchy"): `convoToggle` opens the mic AND probes `ai-transcribe` with a 0.4 s silent WAV at the same time
  (`convoProbeServer`, cached 20 min): if the transcriber is unusable (e.g. the ElevenLabs key lacks Speech to Text) it starts on the browser recognizer straight away instead
  of losing the first sentence, and the panel says "Basic recognition (your browser)". Speech detection is relative to the room, not fixed volume limits: it tracks the
  quietest recent level (`floor`), starts at ~3.2x that, and ends when the level falls below max(1.9x floor, 18% of the speaker's own loudness) for `CONVO_SILENCE_MS`
  (so a quiet laptop mic and a noisy room both work). Quiet recordings are lifted up to 10x before upload. Tapping the circle while it is hearing you sends immediately.
  The panel has a live level meter and, after 7 s of silence, "I can't hear you…". ⚙ → "Copy diagnostics" copies a text report (engine, mic label, permission state,
  thresholds, last ~80 events from `convoLog`) to paste into a bug report.
  The conversation pauses itself after ~25 s of silence, on errors, when the page is hidden, on tab switch or when leaving the chat. `speakText()` returns a promise that
  resolves when playback ends (that is what reopens the mic; a length-based timeout stops a browser that never reports the end from hanging it). Voice turns get
  `PRACTICE_VOICE_RULE` (practice.js) and are flagged `voice` in the saved transcript. Mic permission refused → alert; no device → "No microphone found".
- Reading replies aloud: **natural voice** from the `ai-speak` Edge Function (ElevenLabs behind the same student-JWT check and a per-student rate
  limit; secrets `ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID` / `ELEVENLABS_MODEL`; clips are cached client-side per text+pace), with the
  browser's `speechSynthesis` as the automatic fallback whenever the function is missing/unconfigured (503/404 backs off 30 min), errors, times out
  (10 s) or autoplay is blocked. Browser-voice path: `ttsCleanText` (strips emoji/dashes/markup/[notes]), `ttsLooksEnglish` (English help is read by
  an English voice), `ttsPickVoice` ranking (skips macOS novelty voices) and a "Voice" dropdown remembered in localStorage (`aiTtsVoice`).
- Portal-wide safety/polish (2026-10-23): `driveLinkFor()` turns a bare Drive ID into a folder URL for the student "materials" button; names and
  notes are escaped before going into pages; `saveCourses` refuses to save (and says why) if a subject's course list failed to load or the server
  rejects the save, and shows a "Saved" toast on success; the floating Book button hides while the AI chat is open (`syncAiChatClass`).
- Admin-only insight generation (`generateInsightForStudent`/`generateAllInsights`, Students & Insights
  panel) still calls Anthropic directly from the browser using the key saved in Admin → Settings — that's
  fine since only Aaron ever triggers it, in his own browser

### Speaking Practice (practice.js)
Ties the companion to each student's lesson notes and reports back to Aaron.
- **Focus areas** (`student_focus`): a short list per student of what they keep getting wrong (area, detail,
  wrong→right examples, priority 1-3, status active/improving/resolved). Written by Aaron in the admin panel or
  by the lesson-notes automation (upsert by `(user_id, key)` via `admin_upsert_focus`).
- **Per student on/off** (`student_practice_profile`): `enabled`, `level`, `ai_notes` (instructions to the AI;
  the student's browser can read these). The **Speaking & Writing Practice tab only appears for Spanish students
  with `enabled = true`** (`practiceMaybeShowTab`). No row = tab hidden.
- **Each session** picks the 1-2 most overdue focus areas (`practicePickTargets`: priority + staleness) and adds a
  teacher's-plan block to the system prompt (`buildAISystemPrompt` lives in practice.js, not script.js). In other
  modes the targets are woven in lightly.
- **Sessions** (`practice_sessions`): transcript with voice/typed flags is saved each turn. On "End session" (>= 2 student
  turns) the proxy produces a JSON report (per-focus verdict, new issues, vocab gaps, next-lesson suggestions, a
  student-facing recap). Students can insert/update only their own rows and cannot set `reviewed_at`.
- **Chat features (script.js / practice.js):** corrections arrive as `[✓ full corrected sentence — reason]` and render as highlighted
  callouts (`practiceFormatReply` escapes everything, renders **bold**); a replay button on each reply and a Slow switch (TTS); the mic works by
  tap-to-start/tap-to-stop or press-and-hold (`micPress`/`micRelease`); Hint / Explain in English / Say it simpler buttons send help requests
  that are saved with `help: true` and are never graded or counted as attempts; a plan session opens by referring to the last analysed session
  (`practiceLastSessionNote`); one question at a time (`aiBusy`) with a 45 s request timeout. Prompt rules 11-15 in `PRACTICE_BASE_RULES`
  (plain text, check before praising, full corrected sentence + max two corrections, ask when ambiguous, help-message exception).
- **Admin preview of the student tool:** in the admin's Spanish portal the Speaking & Writing Practice tab is shown (hidden in the Music portal).
  The proxy only answers real signed-in users, so the admin signs in once with their own student account (`practiceAdminSignIn`, token kept in
  memory only) and picks "Practise as <student>": that student's focus areas / level / notes / last session are loaded through the admin RPCs
  (`practiceLoadAdminPreviewContext`) and drive the session. The recap and teacher report still run, but NOTHING is written to the database
  (`practiceActive()` stays false for the admin; `saveConversationTurn`/`loadStudentInsight` skip the admin).
- **Admin → Speaking Practice**: digest of unreviewed sessions per student, focus-area editor, level/instructions/on-off,
  session transcripts, "+ Add to focus" for AI-spotted issues, "Analyze now" (uses the API key in Settings) for sessions
  never analysed. Everything rendered from the database is escaped.
- Degrades to the old behaviour when the tables don't exist yet (tab stays hidden, no errors).
- Setup: run `supabase/speaking_practice.sql` once in the Supabase SQL editor, deploy the `ai-companion` function with the
  `ANTHROPIC_API_KEY` secret, then enable students in Admin → Speaking Practice.

### Skills (mastery) + daily mission (2026-11-07)
Gamification that is tied to what the student is actually learning. Logic is in `practice.js` (`practiceSkill*`, `practiceMission*`, `practiceStripHits`,
`practiceSessionPlan`), UI in `script.js` (`aiApplyHits`, `aiRefreshMission`, `aiMissionNow`, `aiSkillsHtml`) and a block at the end of `styles.css`.
- **How a clean use is detected:** the plan block gives every target/radar area a `(clave: key)`; when the student's latest message used one correctly the tutor ends
  its reply with a hidden `{{ok:key}}` (`PRACTICE_HITS_RULE`, only added when the plan has keys). The client strips it before display, voice, saved chat and
  transcript, and counts it ONLY if the key is on the student's plan, the message was not a help request, the same reply contains NO correction, and the
  area has had fewer than 5 marks this session. The marks are stored on the assistant turn (`turn.hits`) of `practice_sessions.transcript` and shown to the
  report generator.
- **Mastery:** per area, up to 2 clean uses per day count; 5 points over at least 3 different days = mastered (sticky: `m` = day it happened). Mastered areas
  stay in the rotation only as spaced review (`PRACTICE_MASTERED_PENALTY` in `practicePickTargets`). Teacher-set `student_focus.status` is NOT changed.
- **Daily mission:** one unmastered area (rotating through the top 3 by priority) to use correctly 3 times; chosen once per day and saved in
  `progress.mission`; the mission area becomes target 1 of the day's session (`practiceSessionPlan`). With no focus areas the mission is the old
  5-message goal. Shown as a strip under the lesson bar (visible on phones), in the "My progress" sheet, and as a card when completed/mastered.
- **Storage:** everything lives in the existing `student_app_state.progress` jsonb (`skills`, `mission`), merged between devices by `practiceMergeState`
  (per-day max, earliest mastered day). No new SQL. Admin preview keeps marks under `<studentUid>|<key>` locally and never syncs them.
- Not visible to the teacher yet except through the transcript marks; a mastery view in Admin → Speaking Practice would need a server-readable copy.

### Streak freeze + celebrations (2026-11-07)
- **Freeze (`practiceStreakInfo`):** one missed day is forgiven automatically when the day before it was a goal-day, and the next freeze is available 7 days later
  (`PRACTICE_FREEZE_GAP`). Two misses in a row, or a second miss within 7 days of the last freeze, end the streak. A frozen day keeps the streak alive but
  does not add to the count. It is computed by replaying the saved `progress.days` in order, so there is no stored freeze state and devices always agree.
  Old gaps in existing students' history are forgiven the same way (streaks can only go up). The week strip shows a snowflake on frozen days, "My progress"
  says when the freeze is ready/back, and `aiFreezeNotice` shows a card once per frozen day when the chat opens.
- **Celebrations:** reaching the daily goal queues `aiPending`, shown after the tutor's reply (`aiShowPending`) so it never covers a correction: a small
  "Daily goal done" card, or for streak milestones 3/7/14/30/60/100 (`PRACTICE_STREAK_MILESTONES`) a quiet overlay card with a soft burst
  (`aiCelebrate`). The highest celebrated milestone is stored as `progress.cel` (synced, merged by max), so a student with a long streak sees the largest
  uncelebrated milestone once, not all of them. Reduced-motion users get no animation. Mastery/mission cards got a one-off soft ring.

### Weekly recap (2026-11-07)
In-app only (the portal has no way to send email/WhatsApp: "Notify via Email" just opens a mailto draft). The first time the practice chat opens in a new
Monday-to-Sunday week, a "Your week" sheet shows LAST week (`aiWeekRecapMaybe` -> `aiOpenWeekRecap`), once: the Monday of the last recap shown is saved in
`progress.wk` (synced, merged by max). It can be reopened any time from "My progress" -> "Last week's recap", and a week with no practice is not shown
automatically. Numbers come from data that already exists (`practiceWeekRecap` in practice.js): days practised + week strip, messages/words
(`progress.days`), clean focus-area uses and areas mastered (`progress.skills`), saved words (`.t` timestamps), streak/freeze, minutes from
`practice_sessions` (`ended_at - started_at`, capped at 45 min per session; a session with no end time counts about a minute per message, shown as "~"), "up from N
messages" only when higher, and the encouragement line is the existing `report.student_recap.went_well` of the week's latest session (no extra AI call).
The student session load now selects `ended_at` and 40 sessions (was 15).

### Learning path / "My path" map (2026-11-07)
- **Data:** table `student_path` (user_id, position, title, detail, status `upcoming|current|done`, `focus_keys text[]`), created by `supabase/student_path.sql`
  (run once; needs admin_auth.sql + speaking_practice.sql first). **Applied to the live database 2026-11-08**; checked from outside: anon cannot read the table, `admin_list_path`/`admin_set_path` reject null and wrong secrets, and the insert logic was tested inside a self-rolling-back block. Students can read only their own rows; admin RPCs `admin_list_path` / `admin_set_path`
  (replaces a student's whole path from a JSON array) use `admin_ok()`. Before the SQL is run the portal behaves as before: no path for students, and the admin
  box shows a setup callout.
- **Teacher editor** (Admin -> Speaking Practice -> student card -> "Learning path"): plain text, one unit per line: `[x]` done, `[>]` current, no prefix upcoming,
  then `| what it covers | focus-key, focus-key`. Paste a syllabus, mark where they are, Save. "Finished this unit" marks the current unit done and starts the next
  (`practicePathParse/Format/Advance` in practice.js).
- **Student side:** "My progress" -> "Your path" card -> "See my path" map (`aiOpenPath`): done / current / upcoming units. The current unit shows its detail, the mastery bars
  of its linked focus areas (a unit's progress = their average, from the skills system above) and "Practise this unit" (sends a help-type message, never graded).
  Overall % = (done units + current unit's progress) / total. When the teacher marks a unit done a "Unit complete" card appears the next time the chat opens
  (`aiPathNotice`, last-seen list in localStorage `aiPathSeen_<uid>`; the very first look only records). The current unit is also told to the tutor in the plan block
  (`opts.unit`), so questions lean on that unit's topics.
- No paths are pre-filled: units come from the teacher (a student's school syllabus / the lesson notes), nothing is invented.

### Quiz explanations, lesson page on phones, AI tab in "View as" (2026-11-07)
- **Quiz feedback:** a quiz question may carry `explanation` (why the right answer is right) and `why` (array aligned with `options`: why each WRONG option is wrong).
  After answering, `checkAnswer` shows "Why not X?" (the chosen option) and "Why Y?" (the right one); a correct answer shows the explanation. Both are optional, so old
  quizzes behave as before. All three quiz editors (inline, visual, lesson modal) have a "why wrong" box per option and an explanation box per question; saved quiz
  objects keep any extra fields. Spanish 101's 26 questions are explained by the built-in file `quiz-explanations.json` (keyed by lesson id; each entry stores the question,
  options and correct index it was written for and is used only while those still match; anything written in the quiz editor wins). It is applied at answer time by
  `quizWithExtras`, so it needs no course-data edit; copying the text into the course through the editor/admin RPC later is optional.
- **Lesson page on phones:** the Previous / Mark as Complete / Next row is `.lesson-nav-row`; it used to be one non-wrapping line, so long module titles pushed it past the
  screen edge and the lesson panel scrolled sideways. At <=700px it wraps (Complete full width on top, Previous/Next side by side), `.course-content-area` no longer
  scrolls sideways, and the lesson's own border/padding are dropped on phones (cards inside cards used to eat a third of the width).
- **"View as" a student now shows the AI tab** (Spanish students). It runs as the admin preview for that student: the admin's own login reaches the AI, that student's
  focus/profile/sessions/path come through the admin RPCs (`practiceAdminPreview` is set in `enterStudentView`, cleared in `exitStudentView`), and NOTHING is saved
  (`practiceActive()` is false while `isPreview`; insights/conversations/state sync skip it). The tab shows even if practice is switched off for that student.

### Start-up with no connection (2026-11-09)
A student reported "Can't reach the server right now… you are still signed in" on top of the sign-in form. That message means the saved login exists but the start-up
token renewal could not reach Supabase (offline / blocked network / VPN / the 15 s timeout). Now `restoreSavedLogin()` returns `'offline'` and `startReconnect()` shows a
waiting screen instead of the sign-in form: the saved login is kept, it retries by itself (4 s, 7 s, 12 s, 20 s, then every 30 s), immediately on the browser's `online` event and
when the app returns to the foreground, has a "Try again now" button and a "Sign in with a different account" link. It first pings `/auth/v1/health` and only spends the saved
refresh token once the server answers (so a dead connection never burns it). An expired/rejected login still goes to the normal sign-in form. Other callers of
`loadUserFromSession` (sign-in, sign-up) keep the old behaviour; only start-up passes `{retryable: true}`.

### Bright gamification + XP/levels (2026-11-09)
Aaron asked for Loora/Duolingo-style brighter colours on the gamification layer ("muted ... not dopamine stimulating enough"). The rule is now: **gamification is bright, everything else stays calm.**
- **Palette** (CSS variables `--g-*` on `#ai-companion`, block at the end of styles.css): flame orange `#ff9600`, XP gold `#ffc800`, success green `#58cc02` (edge `#58a700`), blue `#1cb0f6` (missions, path "current"), purple `#ce82ff` (level cards), red only for urgency. Cards/buttons are "chunky" (2px border + 4px darker bottom edge; primary buttons press down 3px).
- **XP + levels** (`practiceXpAdd/Info/LevelInfo`, `PRACTICE_XP` in practice.js; `aiAwardXp`/`aiFlushXp` in script.js): +10 per real message (>= 3 words, help messages earn nothing), +5 "Perfect response" (no corrections; flame badge like Loora's microwin), +10 per clean focus-area use, +20 daily goal, +30 mission, +50 mastery, +25 lesson complete. Level n starts at 50*n*(n-1) XP. Stored in `progress.xp` / `progress.xpd` (per-day, last 30 days) in `student_app_state.progress`, merged by max like the rest. Shown as a gold "+N XP" pill on the student's message, a star+XP number next to the flame in the header, a Level card in "My progress", a purple "Level N!" card on level-up, XP tile in the weekly recap, a line on the end-of-lesson screen.
- The header flame turns red and shakes faster when the streak is alive but today's goal is not done and it is after 17:00 (Duolingo's "at risk" behaviour). The "Práctica de español" title is hidden on phones to make room.

### WhatsApp nudge list (admin, 2026-11-09)
Top of Admin -> Speaking Practice ("Nudge students on WhatsApp"). The portal has no way to send WhatsApp/push/email, so this lists who is worth a message today and opens a
prefilled `https://wa.me/<number>?text=...` link that Aaron sends himself. Logic: `practiceNudgeList` (practice.js), card = `practiceNudgeCardHtml`. Only students with practice
switched on. Kinds: **streak** (>= 2 consecutive days with a real session ending yesterday, none today), **inactive** (last session >= 3 days ago), **new** (switched on, never practised,
account older than a day); anyone who practised today is left out. Streaks/XP live on the student's device (RLS), so "consecutive days" is derived from `practice_sessions`
(>= 2 student turns) in the admin's time zone. Several wordings per kind (`PRACTICE_NUDGE_TEXT`; shuffle button), editable before sending; phone must have a country code
(`practiceWhatsAppNumber`: leading + or 00, 8-15 digits). "Open in WhatsApp" / "Not today" store a timestamp in the admin browser's localStorage `practiceNudged` and the student moves
to "Messaged in the last day" for 20 h. No server writes, no new SQL.

### Loora visual pass (2026-11-09, from the two Loora screen recordings: Drive `Reference_Footage/Loora/Loora_1.MP4` + `Loora_2.MP4`)
Contact-sheet recipe: a Swift AVAssetImageGenerator script tiles one frame per N seconds, 4 per JPG (see memory `project-loora-clone`); read the sheets with the image reader.
What was copied (flows and layout, not Loora's art/name/mascot): 
- **Header**: two pastel chips (peach flame + cream star/XP) instead of one pill.
- **Perfect response**: a flame sticker on the corner of the student's bubble (`.ai-sticker`) + the gold "+N XP" pill (Loora: flame sticker + star count).
- **End-of-lesson story** (`practiceStoryScreens` in practice.js): five full-bleed gradient screens, each its own colour (pale score ring with checklist + XP/streak rewards row; violet "YOU WROTE N words" with big letters; coral "PERFECT RESPONSE" sticker + the student's best perfect sentence in italics (only if there was one); teal recap; navy "until tomorrow's practice" live countdown to local midnight), a segmented progress bar, white chunky Next button. Theme is `data-theme` on `#aiRecapView`; `practiceStoryStop()` clears the countdown/class. "NEW HIGH SCORE" uses `progress.hs` (best accuracy %, merged by max, only counted with >= 3 messages).
- **My progress**: Loora-style gradient "Today" cards (violet mission card with a white "Do it now" pill that sends a practice request for the mission area; amber path card), a 4-week **Weekly XP** bar chart (this week in blue, from `progress.xpd`), and a lavender **Did you know** card built from the student's own numbers (never invented comparisons).
- Not copied: onboarding wizard (Aaron: no first-time setup), leagues, gems, estimated-vocabulary and pronunciation screens (no data / Aaron skipped pronunciation scoring), tutor bubble colour (chat stays calm).

### Sounds + vibration, and voice-first dock (2026-11-09)
- **Sound effects** are synthesised with Web Audio (no files, no cost): `aiSfx` / `AI_SFX` / `aiPlaySfx` in script.js. Quiet chimes: `send` (tiny pop), `perfect` (two-note ding, perfect response or a clean focus-area use), `soft` (one gentle low note when a message had a correction, never a buzzer),
  `goal`, `level`, `mission` (mission complete, skill mastered, unit complete, new high score), `streak` (milestone fanfare), `tick` (story Next). Hooks: `submitAiMessage`, `aiFlushXp`, `aiApplyHits`, `aiShowPending`, `aiPathNotice`, `practiceStorySound` (practice.js, once per story screen).
  Never plays while the mic is open (`convo.on`, `note.state` recording/starting) or the page is hidden; iPhone's silent switch mutes it. Switches in the voice settings (⚙): "Sound effects" (localStorage `aiSfx`) and "Vibration" (`aiHaptics`, only shown where `navigator.vibrate` exists).
- **Vibration** = `navigator.vibrate` (Android Chrome). iPhone Safari has no vibration API, so on iPhone it is sound only (the hidden-`<input switch>` haptic trick was deliberately not used: unverifiable here and it needs a user gesture).
- **Voice-first dock:** hold-to-talk is the default EVERY time the tutor opens. The keyboard choice is no longer saved on the device (`aiDockChoice`, in memory; old `aiDockMode` key is deleted); `startAiMode` resets it to voice. Browsers that cannot record still get the text box.

### Push notifications (practice reminders, 2026-11-09)
Web Push, free. Three server steps, in order (until all are done the portal shows no reminder option and nothing changes): (1) `supabase/push.sql` (tables `push_config`, `push_subscriptions`, `push_log`, RPC `admin_list_push`),
(2) deploy the Edge Function `supabase/functions/send-push/index.ts` with JWT verification ON, (3) `supabase/push_cron.sql` (pg_cron + pg_net: calls the function at :05 every hour with the public anon key as Bearer and the shared secret from `push_config` in `x-cron-secret`).
- **No secrets to handle:** the function generates the VAPID key pair on first use (`webpush.generateVAPIDKeys()`) and stores it in `push_config` (service role only); the cron secret is created by push.sql in the same table. `GET send-push?vapid=1` returns the public key; the client hides every reminder option when that is missing.
- **Client** (script.js "practice reminders" block + `sw.js`): `sw.js` is push-only (no fetch handler, caches nothing) and shows the notification; tap opens `/?open=practice` (`pushMaybeOpenPractice`). Opt-in is per device: a one-time "Want a reminder?" card after the first daily goal (`aiPushOffer`, re-asked no sooner than 14 days after "Not now"),
  and a "Practice reminders" switch + hour (6 AM-10 PM, default 6 PM) + "Send me a test" in the ⚙ settings (`pushBuildSettings`). Subscription row = endpoint/keys + time zone + hour in `push_subscriptions` (own rows only; one endpoint = one row). Android Chrome works in the browser; iPhone only from the installed Home-Screen app (iOS 16.4+), where the settings explain how to install first (`pushNeedsInstall`).
- **Rules** (`planPush`, between the RULES markers in index.ts, plain JS so they are unit-tested in Node: extract the block and run it): the student's local time zone decides everything; quiet hours 22:00-08:00; at most ONE push per local day; nothing if today's goal is done or the student never practised (the teacher nudges those on WhatsApp);
  Monday 9-13: weekly recap; at/after their reminder hour: streak >= 2 -> "streak at risk"; practised in the last 2 days -> daily reminder; 3-21 days quiet -> gentle comeback every 3 days, stopping after 3 unanswered. 3-4 wordings per kind (picked by user+date). Streaks are read from `student_app_state.progress` (the function mirrors `practiceStreakInfo`).
  Dead addresses (404/410) are deleted; every send is logged in `push_log`. `POST {dry:true, now:"<ISO>"}` with the cron secret returns the plan without sending.
- **Manual override (2026-11-13, `supabase/push_override.sql`, needs the SQL run + send-push redeployed):** when Aaron asks ("remind Alicia to practice 20 minutes a day"), Claude calls `admin_set_push_override(admin_secret, p_user_id, p_message, p_until date, p_url)` (via the same python3/anon-key route as practice-sync). While the student's LOCAL date <= `until_date`, `planPush` sends THAT message once a day at their reminder hour (quiet hours and one-per-day still apply) instead of streak/daily/quiet/recap; the day after, normal pushes resume by themselves (nothing scheduled, no cleanup). `admin_clear_push_override(admin_secret, p_user_id)` ends it early, `admin_list_push_overrides(admin_secret)` lists them. Sent even if the goal is done (the teacher chose the message). Tested in Node (rules block) only; an override on a student with no push subscription does nothing.
- **Admin:** the WhatsApp nudge list shows "🔔 push on / no push" per student (`admin_list_push`).

### Lesson-style chat (Stage 1 of the Loora-inspired rebuild, 2026-10-29)
Reference: two screen recordings of the Loora app (see Aaron's Drive "Reference_Footage/Loora"); we copy its flow and
interactions, not its branding, art or wording. Stages: 1 = lesson chat + grammar sheet + end screens (this), 2 = tap-a-word
practice, 3 = real pronunciation scoring (needs a scoring service), 4 = onboarding, daily goal, streak, profile stats.
- **Corrections live on the student's message.** `practiceSplitFixes()` (practice.js) pulls every `[✓ corrected sentence — reason]`
  out of the tutor reply; the tutor bubble shows the clean text, the student's bubble underlines the changed words
  (`practiceMarkWords` / `practiceWordDiff`, a longest-common-subsequence compare) and shows "See the fix" or "No corrections".
  A `✓` bracket whose reason is praise is dropped. A bracket that is only a fragment (`fui, not 'fue'`) is shown as a "Tip" with
  no word marking (`practiceFixIsFullSentence`). The transcript saved to the database still contains the original reply.
- Tapping a student bubble opens the feedback sheet (`aiOpenFeedback`, Grammar tab; a Pronunciation tab arrives in Stage 3).
- Tutor bubbles carry listen / slow / translate buttons (`aiAddTutorTools`); slow uses `speakText(text, {slow:true})`, a
  one-off pace that does not change the saved setting; translate asks the AI proxy for an English version and caches it.
- Progress bar: fills over `PRACTICE_LESSON_TURNS` (8) student messages (help messages do not count); at 8 it turns green and End
  becomes a filled "Finish" button (the student can keep going).
- End of lesson (`practiceStoryStart`): step-through screens — accuracy ring (share of messages with no corrections), words
  written / different words / longest message (`practiceLessonStats`), then the AI recap (went well / work on / tip) that
  loads in the background while the first two screens show. Sessions under `PRACTICE_MIN_TURNS_FOR_REPORT` keep the plain card.
- Unit-testable helpers are exported from practice.js; the lesson state is `aiLessonLog` in script.js.
- **Stage 2 — tap a word (2026-10-29):** every word in a tutor bubble is a `.ai-w` span (`aiMakeWordsTappable`, text nodes only, using
  `practiceWordSplit`); one delegated click handler on `#aiChatMessages` opens the word card (`aiOpenWord`): the word, listen / slow
  buttons (`speakText`), and an AI dictionary lookup (`PRACTICE_WORD_SYSTEM` via the normal `ai-companion` proxy, JSON parsed by
  `practiceParseWordCard`, cached per word+sentence) showing meaning in context, part of speech / base form and an example sentence
  with its English; the bookmark saves the word. **Saved words are in `localStorage` key `aiWords_<userId>` (per device, max 300) —
  there is no database table yet.** "My words" is an item in the ＋ menu (`aiOpenWords`): list, listen, remove, and "Practise these
  words", which sends a help-type message that `PRACTICE_ACTIVITIES_RULE` tells the tutor to turn into a mini-game. A one-line tip
  under the first tutor message ("Tap any word…") disappears for good (`localStorage aiWordHint`) after the first word card opens.
- **Stage 4 — daily streak + progress (2026-10-29):** NO first-run/onboarding screen (Aaron's decision); the daily goal is fixed
  (`PRACTICE_DAY_GOAL` = 5 student messages; helps/hints don't count). Every sent message calls `aiRecordProgress` →
  `localStorage aiProgress_<userId>` = `{days:{'YYYY-MM-DD':{m,w}}, m, w}` (local-time days, last 120 kept, totals kept forever; per
  device, no database table). Pure helpers in practice.js (`practiceProgressAdd`, `practiceStreakInfo`: streak = consecutive goal days
  ending today or yesterday). UI: a flame pill in the chat header (`#aiStreakBtn`, lit once today's goal is met) and "My progress" in
  the ＋ menu open a sheet (`aiOpenProgress`: streak, last-7-days dots, today's bar, best streak / practice days / messages / words /
  saved words); the end-of-lesson first screen shows the streak line (`aiStreakNow`).
- **Voice-first dock (2026-10-29):** the Practice footer now defaults to a dock (`#aiDock`, built in `ensureAiExtras`): big centred mic
  (`#aiDockMic` → `micPress`, i.e. the existing voice note: tap to start, tap again to send; the hands-free beta still applies),
  ＋ (the activity/progress/words menu) on the left, keyboard on the right. Mode is `localStorage aiDockMode` ('voice' default, 'text');
  `aiApplyDockMode` toggles `.dock-voice` / `.voice-ok` on `#aiChatView`. In keyboard mode the composer's own mic slot becomes
  `#aiToVoice` (back to the dock) and `#aiRecordBtn` is hidden; browsers that cannot record always get the text box. The dock hides
  while a note/voice call is on (`.note-on` / `.voice-on`). No hold-to-talk (Loora has it): deliberately not built, iOS press events are risky.
- **Phone shell redesign (2026-10-30):** below 640px the tab row (`#tabNav`) is hidden (it stays in the DOM: the buttons are still what `showTab` uses)
  and a ☰ opens a side drawer (`navOpen/navClose`, built by `navRender` from the visible `#tabNav .tab-btn`, so it follows the student/music/admin
  tab set automatically; items click the real tab button; Log out clicks `#logoutBtn`). The drawer is a modal dialog: `#mainApp.inert`, focus trap,
  Escape / scrim / ✕ / swipe-left close, focus returns to the ☰. Three ☰ buttons exist (`navHamburger`): page header, practice header
  (`.nav-hamburger-ai`), practice end screens. On the Practice tab the page header is hidden too, so Practice is full screen. Desktop (>640px)
  is unchanged. Everything is injected from script.js / styles.css, nothing in index.html. Research notes: hamburgers hide navigation (NN/g-type
  findings; Aaron asked for it anyway) so the drawer highlights the current section; iOS standalone viewport bugs (dvh/keyboard) are why the chat uses `--vvh`.
- **Loora-style voice dock (2026-10-30, replaces the first dock):** white bar, raised 88px white mic with a halo, left cluster = Help (hint/explain/simpler
  popover `#aiHelpMenu`), activities/progress/words, keyboard. `aiDockBind` = pointer-event state machine: press starts recording at once
  (`noteStart`), release after >=350ms sends, slide left >80px then release cancels, a quick tap leaves it recording and the next tap sends;
  `click` with detail 0 (keyboard/AT) calls `micPress`. `aiDockSync` mirrors `note.state`/`dockG` into the dock (red mic + level halo, captions,
  "Slide to cancel", Cancel button) and `aiVoicePending` shows a spinner bubble while transcribing. Text mode: composer + `#aiToVoice`.
- **Tutor voices (2026-10-30):** `TUTOR_VOICES` (Carolina Spain F, Sofía Colombia F, Diego Latin-American M, Salva Spain M) in script.js; choice in
  `localStorage aiTutorVoice`, picker = ⚙ → "Tutor voice" (`aiOpenVoices`, preview buttons); `speakViaServer` sends `voice: <key>`; the
  `ai-speak` function maps keys to ElevenLabs voice ids (allow-list `VOICES`; unknown key = the default `ELEVENLABS_VOICE_ID`). The three
  extra voices were added to Aaron's ElevenLabs "My Voices". NOTE: the function must be redeployed for the picker to change the sound.
- **Polish round (2026-10-30, later):** (a) hardware-keyboard bar: iOS floats its ^ v ✓ bar over the bottom without resizing the page; the
  visual-viewport sync sets `body.kb-bar` (box focused + no soft keyboard + coarse pointer) and styles.css lifts the footer 60px. (b) start-up splash
  (`#bootSplash`, created in script.js, removed by `bootSplashHide()` from `showMainApp`/`showLoginModal`, 9 s safety). (c) menu: opening pushes a
  history entry (`navHistory`) so the Back button/gesture closes it; edge-swipe-to-open only in the installed app (standalone), because in Safari the
  edge belongs to the browser. (d) tutor voice follows the student: saved in auth user_metadata (`sbSaveTutorVoice` PUT /auth/v1/user, read back by
  `aiApplyRemoteVoice` in `loadUserFromSession`), no table needed. (e) saved words + streak sync through table `student_app_state`
  (`supabase/student_app_state.sql`, RLS own-row, Aaron runs it once): `aiSyncPull` at sign-in (merge via `practiceMergeState`: newest word wins,
  deletions travel as tombstones `aiWordsDel_<uid>`, day counts take the max), `aiSyncSoon/Push` after each change, never pushes before the first
  successful pull; if the table is missing it switches itself off and everything stays per-device.
- **Varied, personal openings (2026-10-29):** no mode has a fixed greeting any more (free chat used to always say the same line). Every session's
  hidden first message comes from `practiceOpeningStart()` → `practiceOpeningBrief`: day + time of day, one random angle from
  `PRACTICE_OPENING_ANGLES`, and the student's last 6 openings (`localStorage aiOpenings_<userId>`, saved by `practiceOpeningsRemember`) to avoid.
  The system prompt gets a "WHAT <NAME> HAS BEEN WORKING ON LATELY" block in every mode: the teacher's this-week note (`currentUser.thisWeek`)
  plus the last 3 analysed sessions' summaries (`practiceRecentSessionsNote`); plan mode still adds the targets + last-session continuity.

### Adult mode: tutor styles and age safety (added 2026-11-09)
- `student_practice_profile.adult` (boolean, default false) is set ONLY by the teacher (Admin -> Speaking Practice -> student card checkbox "Adult (18+)", through `admin_upsert_practice_profile(..., p_adult)`). Students can read it, never write it. SQL: `supabase/adult_mode.sql` (must be run once; until then the checkbox is disabled and nobody counts as an adult).
- The browser sends the whole system prompt, so it cannot be trusted for age limits. `ai-companion` reads the caller's `adult` flag with their own token and appends a platform block AFTER the capped prompt: a clean/age-appropriate block for anyone not confirmed adult, a short fixed list of limits (no explicit sexual content; flirting and non-explicit romance are allowed, no hate slurs, no threats/harassment of real people, no self-harm encouragement, no illegal/dangerous help) for adults. Reports are not affected. Admins count as adult; an admin can send `x-test-adult: 0|1` (the client does this automatically while "View as" a student) to test either mode.
- Client: adult students (or the admin) get a "Tutor style" block in the chat's gear menu: Friendly (default) / Direct / Unfiltered plus a free-text instruction box (400 chars). Stored in the student's progress as `sty: {s, p, t}` (newest `t` wins when merging devices; a timestamped Friendly entry is a deliberate reset). `buildAISystemPrompt` appends `practiceStyleBlock(sty)` only when `practiceAdultAllowed()`.
- "No limits" is not literal: the model itself and the fixed list above still apply. Swearing, insults, rude role-play, arguing and blunt sarcasm are allowed on request for adults, without moralising.

### Spanish interface (added 2026-11-11)
- `i18n.js` (loaded before script.js) translates what the student SEES into Spanish; the app's own code stays English. It matches each piece of text against a dictionary (`ES`, exact text -> Spanish) and number patterns (`PATTERNS`, e.g. "3 lessons", "Level 4!", month/weekday names), and a MutationObserver translates anything drawn later. Switching back to English restores the original text exactly (`restore()`); unknown text is simply left in English.
- Switch: an EN | ES pill on the sign-in screen, in the desktop header, and in the phone menu drawer. The choice is saved on the device (localStorage `uiLang` + `uiLangT`, the time it was chosen) AND, for signed-in students, in their synced progress as `ui: {l, t}` (same `student_app_state` sync as streaks/words; newest choice wins in `practiceMergeState`). After sign-in `aiSyncPull` adopts a newer choice from another device (`aiUiAdopt`), and a choice made on this device after the saved one (e.g. on the sign-in screen) wins and is pushed. Admins are not synced. `window.i18n` exposes `set`, `get`, `t(text)`.
- NOT translated on purpose: the lesson text (`.lesson-text-content`, `.lesson-view-title`), the chat messages themselves, anything typed, course/section/module titles and quiz questions (Aaron's own content), the tutor's end-of-session report text, and every admin screen (`[id^="admin"]`, `[class*="admin-"]`). The quiz buttons/feedback labels around the lesson ARE translated.
- Adding a string: put the exact English text and its Spanish in `ES`; for text with numbers add a `PATTERNS` entry. Split text (`Use <b>X</b> correctly`) is translated per text node, so each fragment needs its own entry that reads well in order.
- The drawer copies its labels from the tab buttons when built, so `set()` calls `navRender()` before translating and after restoring.

### Voice budget and "credits out" handling (added 2026-12-23)
Why: in Dec 2026 the ElevenLabs Starter plan (150k Flash characters, renews on the 24th) ran out, students silently got the browser voice and complained. Measured use: about 147k tutor characters in Dec across 9 students, heaviest user (Nahla) 69k. Decision (Aaron + Claude): no paywall, no tight caps; early warning + a high safety limit instead.
- `supabase/voice_budget.sql` (run once in the SQL editor): `voice_usage` (characters per student per day), `service_settings` (`voice_plan_chars` 150000, `voice_user_limit` 120000, `voice_cycle_day` 24), `service_alerts`, `voice_take(p_chars)`, `report_service_alert(kind, detail)`, admin RPCs `admin_voice_usage`, `admin_list_service_alerts`, `admin_ack_service_alerts`, `admin_set_service_setting`. Tables are closed to everybody (no grants); only the functions touch them.
- `ai-speak` calls `voice_take` with the student's own token before each ElevenLabs call. Over the per-student limit: 429 `{error:"voice_limit"}`, and the client (`speakViaServer`) then stops asking the server for 6 hours and uses the browser voice. If `voice_take` itself fails (SQL not applied, DB hiccup) it FAILS OPEN: voice keeps working. An ElevenLabs refusal that mentions quota/credits files a `voice_quota` alert. Replayed audio comes from the browser cache and is not counted again.
- Alerts at 80 % and 95 % of the plan (`voice_plan_80`, `voice_plan_95`, once per cycle) and at a student's limit (`voice_user_limit`). Plan size and cycle day are settings: change them with `admin_set_service_setting` when the ElevenLabs plan changes (the numbers are NOT read from ElevenLabs).
- `ai-companion`: when Anthropic refuses because credits are out or a spend limit is hit (400 "credit balance is too low" / "reached your specified ... usage limits", 429 `enforced_spend_limit_reached`, 402 billing_error) it does NOT try the Haiku fallback, pauses Anthropic calls for 5 minutes (per instance), files an `ai_credits` alert, and returns `{code:"service_paused"}` 503. `callAnthropicAPI` shows a calm "your tutor is resting" message (starts with ⚠️ so the turn earns no XP and is not counted).
- Aaron is told by ONE push from the hourly `sync-student-contacts` task (Step -1d reads `admin_list_service_alerts`, then `admin_ack_service_alerts`).
- Not covered: Anthropic and ElevenLabs balances themselves (the Console / ElevenLabs Usage page are the truth; turn on Anthropic auto-reload).

### Stale facts and corrections (added 2026-12-15, Mélina "stuck on Ali and Isa")
Facts used to live forever with no date and no way to be corrected: a visit saved as "Ali and Isa are staying until Sunday" was re-read as "until tomorrow" every
time the next Sunday came round, and the tutor opened 4 sessions with it even after she corrected it (11-29) and asked it to stop (12-13). Now: (1) the prompt shows
each fact with the day it was saved plus today's date; (2) `practiceFactIsStale` hides facts that sound temporary (until/tomorrow/visiting/staying/weekday names/this week...)
after 7 days (they stay in the student's "What your tutor remembers" list); rules like "never ask about X" never expire; (3) hidden tag `{{forget: key words}}`
(`practiceStripHits().forgets` -> `aiForgetFacts` -> `practiceFactsForget`) removes live facts sharing those words when the student says one is wrong or out of date
(never removes a "never/does not want" rule); (4) rule (5)/(6) in `PRACTICE_FACTS_RULE`: never present a dated visit/plan as current or open a session with it, and
never open two sessions in a row with the same topic/person.

### Tutor memory: facts, short-term notes, "already asked" (added 2026-11-13)
Problem reported by students (Amanda): the tutor re-asks things she already told it, across days and inside long sessions. Causes: only the last 20 messages went to the model, and the only cross-session memory was a 150-char summary of each of the last 3 sessions.
- **Lasting facts:** the tutor appends a hidden `{{fact: ...}}` (English, 3rd person, <=90 chars, max 2/reply) when the student states a stable personal fact not already known (rule `PRACTICE_FACTS_RULE`). `practiceStripHits` removes it (never shown/spoken/saved in the chat) and returns `facts`; `aiRememberFacts` stores them in the student's synced progress `progress.facts: [{t, at, x?}]` (x = removed; tombstones keep a removal from coming back from another device; max 40 live; newest `at` wins in `practiceMergeFacts`). Every prompt gets `LO QUE YA SABES DE <NAME>` (budget 900 chars, newest first). The student sees and removes them in the chat gear menu -> "What your tutor remembers" (`aiOpenMemory`).
- **Short-term notes:** hidden `{{note: ...}}` for passing statements ("not thirsty", "already ate"); kept only in `practiceSession.notes` (this conversation, max 20) and written into the prompt as `LO QUE DIJO EN ESTA CONVERSACIÓN`.
- **Already asked:** `PREGUNTAS QUE YA HICISTE` = the tutor's questions (`¿...?`) from the WHOLE current session history plus the last 3 sessions' transcripts (`practiceLoadContext` loads them with `select=id,transcript&limit=3` into `practiceCtx.pastTranscripts`), deduplicated, budget 700 chars, plus a rule never to repeat or reword them.
- `callAnthropicAPI` now sends the last 30 messages (was 20). `ai-companion` chat prompt cap raised 8000 -> 12000 (needs the function redeploy; the client works without it while the prompt stays under 8000: measured ~5-6 k).
- Verified with the scripted tutor (fact learned and hidden, appears in the next prompt, new session keeps it, removal survives, 68-message session keeps the prompt ~5.9 k, short-term note works) and unit tests. NOT verified against the real model: whether it emits the tags reliably and stops repeating (needs a real session).

## Home-screen app (PWA, no App Store)
- `manifest.webmanifest` + `icons/` (192, 512, maskable 512, `apple-touch-icon` 180 — a white graduation cap on #1a1a1a; regenerate by redrawing, they are plain PNGs) and the iOS meta tags in `index.html`'s `<head>`.
  iPhone students open the site in Safari → Share → Add to Home Screen; it then opens full-screen with its own icon (name "Aaron Learning").
- `maybeShowInstallTip()` (script.js, called from `showMainApp`) shows a one-time dismissible hint to iPhone/iPad students who haven't installed it
  (never for the admin, never inside the installed app; dismissal remembered in localStorage `installTipDismissed`).
- Deliberately NO service worker: iOS doesn't need one to install, and a caching worker would risk serving stale `script.js` after deploys. So no offline mode.
- Not verified on a physical iPhone (no simulator here): check that voice input (Web Speech) works inside the installed app. The installed app has its own storage, so students sign in again there.

**Add-to-Home-Screen nudge (rewritten 2026-11-11, script.js "Add to Home Screen nudge"):** shown ONLY when the student is on iPhone/iPad/Android, is not inside the installed app, is not the admin/preview, and has not already installed: `progress.app` (time the installed app was first opened, synced through student_app_state) stops it on every device, `installNudge` in localStorage (`done`, `n` snoozes, `until`) stops it per device. Surfaces: a banner on the main page (2.5 s after sign-in, i.e. after the first sync pull) and a card in the practice chat after the daily goal (`aiInstallCard`); both open the same step-by-step guide (`installOpenGuide`: iOS Safari steps, an "open in Safari" step for in-app/other iOS browsers, Android steps plus a one-tap Install button when Chrome gave us `beforeinstallprompt`). "Not now" snoozes 3 days, stops after 3; "I added it" stops it on this device; opening the installed app records `progress.app` (`installNoteInstalled`). Guide steps are translated through `i18n.t()` with whole-`<li>` keys in i18n.js. Not shown on desktop on purpose. NOT verified on a real iPhone/Android (UA overridden in the browser pane).

## Updates reach open copies (added 2026-10-26)
- A home-screen app (iPhone) or a long-open tab keeps running the JS it loaded, sometimes for days, and a student cannot hard-refresh an installed app. So the page loads `build.js`
  (`window.APP_BUILD`) and every 15 min / on resume fetches `version.json` fresh; if they differ it shows an "A new version of the portal is ready — Update / Later" banner
  (`checkForUpdate` / `showUpdateBanner` in script.js; nothing reloads by itself, so nobody loses a half-written message or an unsaved course edit).
- **Before committing a release of site files run `scripts/stamp-build.sh`** (rewrites `build.js` and `version.json` with a new stamp) and commit those two files with the change.
  Forgetting only means open copies don't get the banner. (A git pre-commit hook for this was refused by the safety checks, so it is a manual step.)
- A copy that predates this mechanism has no banner: it must be closed completely (iPhone: swipe up, flick the app away) and reopened once.

## Deployment
- **Current:** drag-and-drop zip into Cloudflare Pages dashboard
- **Goal:** GitHub repo connected to Cloudflare Pages for auto-deploy on `git push`
- **Repo:** to be created at `github.com/aaronsiebertsio/aaron-student-portal` (or similar)

## Calendly
- Floating "Book Your Next Lesson" button links to `https://calendly.com/aaronsiebertsio/lesson`

## Important constants in script.js
| Constant | Value | Purpose |
|---|---|---|
| `ADMIN_SECRET` | `''` (empty) | Admin RPCs are authorised by the signed-in admin's token; the parameter is only kept because the SQL functions declare it |
| `SESSION_STORE` | `aaron_portal_session` | localStorage key for session |

## Working with this codebase
- All three files must be deployed together — no build step needed
- Changes to courses via admin panel are saved to Supabase automatically
- Changes to resources are saved to localStorage (per-browser) — use the Resources Editor in admin to update, then the changes need to be pushed to Supabase or baked into `sharedResources` in JS for all users to see them
- To add a new student type: add a branch in `showMainApp()`, `populateResources()`, and `sharedResources`

### Install link (2026-11-16)
`https://aaron-learning.com/?install=1` (Spanish guide: `...?install=1&lang=es`) opens the Home Screen guide straight away, before sign-in (handler just above `pushMaybeOpenPractice` in script.js; reuses `installOpenGuide`). The param is removed from the address immediately so iOS saves the plain portal address. Android Chrome: the guide's "Install now" button is a real one-tap install when Chrome has offered `beforeinstallprompt`; iPhone: Apple allows no automatic install, the student must tap Share -> Add to Home Screen (guide shows the exact steps; in-app browsers/Chrome iOS are told to use Safari); a computer shows "open this link on your phone". Standalone (already installed) does nothing. Tested only in the silent local copy (iOS-style steps, desktop message, Spanish); not on a real phone.

### Home screen (2026-11-17)
Students now land on a **Home** tab (first tab; `#home` pane in index.html, `homeRender()` in script.js, styles `.home*` at the end of styles.css) instead of the course list: a greeting, one "Next up" card (practice if today's goal isn't done, otherwise "Continue your course") and one plain tile (icon + name) per part of their space; a small dot on the notes tile means Aaron left a note this week (Aaron found the first version cluttered, so there are no tile subtitles and no separate week card). Tiles are read from the VISIBLE tab buttons (`homeTabOn`), so a student without practice / a folder / a music student simply gets fewer tiles; a MutationObserver on `#tabNav` rebuilds Home when practice is switched on after sign-in. A single-course student's tile shows the course and opens it directly. The header title returns to Home from anywhere. The admin (not View-as) still lands on Courses. "Your Space" / "Your Student Folder" is now **Class notes & homework** (tab id is still `your-space`). Community is not on Home (not live). New Spanish strings are in i18n.js (dictionary + 3 patterns). Tested in the silent local copy (375px phone and desktop, EN/ES, drawer, tiles, one-course case); not on a real phone.

Home follow-up (2026-11-17): everyone, the admin too, now lands on Home (the admin reaches the course editor through the My courses tile). On phones (<=640px, where the tab row is hidden) a "‹ Home" button (`#homeBack`, shown by `body.not-home`) sits above every screen except Home and the practice chat, which has a house icon (`.ai-home-btn`) beside its ☰; both call `homeGo('home')`. Wider screens keep the Home tab in the tab row.

Account menu (2026-11-17): on phones the ☰ is replaced by a round button with the student's initial (`navHamburger`, class still `.nav-hamburger`, repainted by `navRefreshAvatars()` after sign-in) at the RIGHT end of the header (and left in the practice header, next to the house icon). It opens a right-hand drawer (`#navDrawer`) that now holds only the student's name, the EN | ES switch, Book a lesson and Log out: navigation is the Home screen. `navRender` calls `i18n.ensureToggles()` because the drawer is rebuilt on every open (before this the switch was only inserted while the language was Spanish).
