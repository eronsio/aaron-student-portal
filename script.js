// Global variables
let currentUser = null;
let _accessToken = null;
let _recoveryAccessToken = null;
let _recoveryRefreshToken = null;

// ============================================================
// SUPABASE CONFIG — raw fetch client, no external library
// ============================================================
const SUPABASE_URL = 'https://leqbcbtlltvinizbkiya.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxlcWJjYnRsbHR2aW5pemJraXlhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNTAzMzMsImV4cCI6MjA5NDgyNjMzM30.8YX3gte7d6voWCqkZAuV9BR-mAmat9ObvmTffFt3NOo';
const SESSION_STORE = 'aaron_portal_session';

function _headers(token) {
    return {
        'Content-Type': 'application/json',
        'apikey': SUPABASE_KEY,
        'Authorization': 'Bearer ' + (token || SUPABASE_KEY)
    };
}

// --- Auth ---
async function sbSignUp(email, password, name, type) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/signup`, {
        method: 'POST', headers: _headers(),
        body: JSON.stringify({ email, password, data: { name, type } })
    });
    return r.json();
}

async function sbSignIn(email, password) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
        method: 'POST', headers: _headers(),
        body: JSON.stringify({ email, password })
    });
    return r.json();
}

async function sbSignOut() {
    if (_accessToken) {
        await fetch(`${SUPABASE_URL}/auth/v1/logout`, {
            method: 'POST', headers: _headers(_accessToken)
        });
    }
    _accessToken = null;
    localStorage.removeItem(SESSION_STORE);
}

async function sbRecoverPassword(email) {
    // Supabase returns 200 with an empty body on success — no JSON to parse.
    const r = await fetch(`${SUPABASE_URL}/auth/v1/recover`, {
        method: 'POST', headers: _headers(),
        body: JSON.stringify({ email })
    });
    if (r.ok) return { ok: true };
    try { return { ok: false, ...(await r.json()) }; }
    catch { return { ok: false }; }
}

async function sbSetNewPassword(recoveryToken, newPassword) {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
        method: 'PUT', headers: _headers(recoveryToken),
        body: JSON.stringify({ password: newPassword })
    });
    return r.json();
}

let _lastRefreshAt = 0;   // when the stored session was last refreshed (ms)

function sbSaveSession(data, rememberMe = true) {
    _accessToken = data.access_token;
    _lastRefreshAt = Date.now();
    requestPersistentStorage();
    const sessionData = JSON.stringify({
        access_token: data.access_token,
        refresh_token: data.refresh_token || null,
        user: data.user
    });
    if (rememberMe) {
        localStorage.setItem(SESSION_STORE, sessionData);
    } else {
        sessionStorage.setItem(SESSION_STORE, sessionData);
        localStorage.removeItem(SESSION_STORE);
    }
}

function sbLoadSession() {
    try {
        const raw = localStorage.getItem(SESSION_STORE) || sessionStorage.getItem(SESSION_STORE);
        const s = JSON.parse(raw);
        if (s && s.access_token) { _accessToken = s.access_token; return s; }
    } catch(e) {}
    return null;
}

// Returns the new session, { rejected: true } when the server says this login is over, or { offline: true }
// when it could not be reached (a bad connection must never log anybody out).
async function sbRefreshSession(refreshToken) {
    try {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
            method: 'POST', headers: _headers(),
            body: JSON.stringify({ refresh_token: refreshToken }),
            signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(15000) : undefined   // a hung connection must not freeze start-up
        });
        if (r.status >= 500) return { offline: true };
        const data = await r.json();
        if (data.access_token) {
            // Preserve remember-me preference
            const inLocal = !!localStorage.getItem(SESSION_STORE);
            sbSaveSession(data, inLocal);
            return data;
        }
        return { rejected: true };
    } catch(e) {
        return { offline: true };
    }
}

// Ask the browser not to throw the saved login away when it tidies up storage.
function requestPersistentStorage() {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
}

// The login token lasts about an hour: renew it while the app stays open, and when the phone/tab wakes up.
async function ensureFreshSession() {
    if (!currentUser || currentUser.isPreview) return;   // (the admin has a real login too, renewed the same way)
    if (Date.now() - _lastRefreshAt < 40 * 60 * 1000) return;
    const s = sbLoadSession();
    if (s && s.refresh_token) await sbRefreshSession(s.refresh_token);
}
setInterval(ensureFreshSession, 10 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) ensureFreshSession(); });

// --- Database ---
async function sbGetProfile(userId) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/profiles?id=eq.${userId}&select=*`, {
        headers: _headers(_accessToken)
    });
    const data = await r.json();
    return Array.isArray(data) ? data[0] : null;
}

async function sbInsertProfile(profile) {
    await fetch(`${SUPABASE_URL}/rest/v1/profiles`, {
        method: 'POST',
        headers: { ..._headers(_accessToken), 'Prefer': 'return=minimal' },
        body: JSON.stringify(profile)
    });
}

async function sbGetProgress(userId) {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/progress?user_id=eq.${userId}&select=course_id,lesson_id`, {
        headers: _headers(_accessToken)
    });
    return r.json();
}

async function sbUpsertProgress(userId, courseId, lessonId) {
    await fetch(`${SUPABASE_URL}/rest/v1/progress`, {
        method: 'POST',
        headers: { ..._headers(_accessToken), 'Prefer': 'resolution=merge-duplicates' },
        body: JSON.stringify({ user_id: userId, course_id: courseId, lesson_id: lessonId })
    });
}

async function sbDeleteProgress(userId, courseId, lessonId) {
    await fetch(`${SUPABASE_URL}/rest/v1/progress?user_id=eq.${userId}&course_id=eq.${courseId}&lesson_id=eq.${lessonId}`, {
        method: 'DELETE', headers: _headers(_accessToken)
    });
}


// Voice input state — live speech-to-text via the Web Speech API, streamed
// straight into the chat text box (not a separate record-then-send pipeline).
const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition;
const speechSupported = !!SpeechRecognitionCtor;
let recognition = null;

// ============================================================
// ADMIN CODE — Change this to whatever you want
// Enter this code at the login screen to open the Course Manager
// ============================================================

// ============================================================
// COURSES DATABASE
// This is the default course data. After editing courses in the
// Admin Panel, click "Export JSON" and paste the result here
// to make your changes permanent across all browsers.
// ============================================================
const defaultCourses = [
    {
        id: 'spanish-101',
        subject: 'spanish',
        title: 'Spanish 101',
        description: 'Go from zero to holding real conversations in Spanish. 7 modules covering greetings, numbers, grammar, verbs, travel phrases, weather, and free speaking.',
        level: 'Beginner',
        coverImage: '',
        lessons: [
            {
                id: 'sp101-m1',
                section: 'FOUNDATIONS',
                title: 'Module 1 — Greetings & Introductions',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🕐 Greetings by time of day</h2>
<ul>
<li><strong>Buenos días</strong> — Good morning</li>
<li><strong>Buenas tardes</strong> — Good afternoon</li>
<li><strong>Buenas noches</strong> — Good evening / Good night</li>
<li><strong>Hola</strong> — Hello (any time)</li>
<li><strong>Adiós / Chao</strong> — Goodbye</li>
</ul>
<blockquote>💡 <em>Chao</em> is used a lot in Spain — borrowed from Italian "ciao."</blockquote>
<hr>
<h2>👋 Presentarse — Introducing yourself</h2>
<p><strong>To say your name:</strong></p>
<ul>
<li><strong>Hola, me llamo ___.</strong> — Hello, my name is ___.</li>
<li><strong>Hola, soy ___.</strong> — Hello, I am ___.</li>
</ul>
<p><strong>To ask someone's name:</strong></p>
<ul><li><strong>¿Cómo te llamas?</strong> — What's your name?</li></ul>
<p><strong>To say / ask your age:</strong></p>
<ul>
<li><strong>¿Cuántos años tienes?</strong> — How old are you?</li>
<li><strong>Tengo ___ años.</strong> — I am ___ years old.</li>
</ul>
<blockquote>💡 <em>Me llamo</em> literally means "I call myself" — more idiomatic than <em>soy</em> for introductions.</blockquote>
<hr>
<h2>😊 ¿Cómo estás? — How are you?</h2>
<ul>
<li><strong>¿Cómo estás?</strong> — How are you?</li>
<li><strong>¿Qué tal?</strong> — How's it going? (very common in Spain)</li>
<li><strong>Estoy bien, gracias.</strong> — I'm well, thank you.</li>
<li><strong>No muy bien.</strong> — Not very well.</li>
<li><strong>¿Y tú?</strong> — And you? (always ask back!)</li>
</ul>
<blockquote>💡 Key vocab: <strong>bien</strong> = good · <strong>estoy</strong> = I am</blockquote>
<hr>
<h2>📍 ¿De dónde eres? ¿Dónde vives?</h2>
<ul>
<li><strong>¿De dónde eres?</strong> — Where are you from? → <strong>Soy de ___.</strong> — I'm from ___.</li>
<li><strong>¿Dónde vives?</strong> — Where do you live? → <strong>Vivo en ___.</strong> — I live in ___.</li>
</ul>
<hr>
<h2>👋 Despedirse — Saying goodbye</h2>
<ul>
<li><strong>Ha sido un placer conocerte.</strong> — It's been a pleasure meeting you.</li>
<li><strong>Cuídate.</strong> — Take care.</li>
<li><strong>Hasta pronto.</strong> — See you soon.</li>
<li><strong>Hasta luego.</strong> — See you later.</li>
</ul>
<hr>
<h2>💬 Conversación de ejemplo</h2>
<blockquote>
<strong>A:</strong> ¡Hola! ¿Cómo te llamas?<br>
<strong>B:</strong> Me llamo Sara. ¿Y tú?<br>
<strong>A:</strong> Soy Aaron. ¿Cómo estás?<br>
<strong>B:</strong> Estoy bien, gracias. ¿Cuántos años tienes?<br>
<strong>A:</strong> Tengo 25 años. ¿De dónde eres?<br>
<strong>B:</strong> Soy de México. ¿Y tú?<br>
<strong>A:</strong> Vivo en Nueva York. ¡Mucho gusto, Sara!<br>
<strong>B:</strong> ¡Igualmente! Hasta pronto.
</blockquote>
<hr>
<h2>✅ Vocabulario clave</h2>
<ul>
<li><strong>Hola</strong> — Hello</li>
<li><strong>Me llamo / Soy</strong> — My name is / I am</li>
<li><strong>¿Cómo te llamas?</strong> — What's your name?</li>
<li><strong>¿Cómo estás? / ¿Qué tal?</strong> — How are you?</li>
<li><strong>Estoy bien</strong> — I'm well</li>
<li><strong>¿Y tú?</strong> — And you?</li>
<li><strong>¿Cuántos años tienes?</strong> — How old are you?</li>
<li><strong>Tengo ___ años</strong> — I am ___ years old</li>
<li><strong>¿De dónde eres?</strong> — Where are you from?</li>
<li><strong>Soy de ___</strong> — I'm from ___</li>
<li><strong>Vivo en ___</strong> — I live in ___</li>
<li><strong>Mucho gusto / Igualmente</strong> — Nice to meet you / Likewise</li>
<li><strong>Hasta luego / Hasta pronto</strong> — See you later / See you soon</li>
</ul>`,
                quiz: [
                    { question: 'How do you say "Good afternoon" in Spanish?', options: ['Buenos días', 'Buenas noches', 'Buenas tardes', 'Hasta luego'], correct: 2 },
                    { question: 'What does "¿Cómo te llamas?" mean?', options: ['How are you?', 'Where are you from?', 'What is your name?', 'How old are you?'], correct: 2 },
                    { question: 'How do you say "I am 28 years old" in Spanish?', options: ['Soy 28 años', 'Tengo 28 años', 'Estoy 28 años', 'Me llamo 28 años'], correct: 1 }
                ]
            },
            {
                id: 'sp101-m2',
                section: 'FOUNDATIONS',
                title: 'Module 2 — Numbers, Days, Seasons & Places',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🔢 Los números — Numbers</h2>
<p>Numbers are easy to learn in groups — each group follows a system.</p>
<h3>1–10 (memorise)</h3>
<p>uno · dos · tres · cuatro · cinco · seis · siete · ocho · nueve · diez</p>
<h3>11–15 (memorise — Latin roots)</h3>
<p>once · doce · trece · catorce · quince</p>
<blockquote>💡 <strong>Spain pronunciation:</strong> the <em>c</em> before e/i and <em>z</em> make a TH sound (like <em>think</em>). Latin American Spanish uses an S instead.</blockquote>
<h3>16–20 (system: diez + number, written as one word)</h3>
<ul>
<li><strong>dieciséis</strong> — 16 (diez + seis)</li>
<li><strong>diecisiete</strong> — 17 (diez + siete)</li>
<li><strong>dieciocho</strong> — 18 (diez + ocho)</li>
<li><strong>diecinueve</strong> — 19 (diez + nueve)</li>
<li><strong>veinte</strong> — 20 (memorise)</li>
</ul>
<h3>Tens (memorise the name, then add with "y")</h3>
<ul>
<li><strong>veinte</strong> — 20 → veintiuno, veintidós, veintitrés…</li>
<li><strong>treinta</strong> — 30 → treinta y uno, treinta y dos…</li>
<li><strong>cuarenta</strong> — 40</li>
<li><strong>cincuenta</strong> — 50</li>
<li><strong>sesenta</strong> — 60</li>
<li><strong>setenta</strong> — 70</li>
<li><strong>ochenta</strong> — 80</li>
<li><strong>noventa</strong> — 90</li>
</ul>
<blockquote>💡 From 21–29 veinte blends into <strong>veinti-</strong>: veintiuno, veintidós… From 31 onwards use <strong>y</strong>: treinta <strong>y</strong> uno.</blockquote>
<h3>Big numbers</h3>
<ul>
<li><strong>cien</strong> — 100</li>
<li><strong>ciento</strong> + number — 101–199 (ciento uno, ciento veinte…)</li>
<li><strong>mil</strong> — 1,000</li>
<li><strong>un millón</strong> — 1,000,000</li>
</ul>
<p>After that just combine: dos mil, tres mil, un millón doscientos… — with this system you can say any number from 1 to 1,000,000.</p>
<hr>
<h2>📅 Días de la semana — Days of the week</h2>
<p>Every day is named after a planet or celestial body:</p>
<ul>
<li><strong>lunes</strong> — Monday · 🌙 Luna (Moon) · <em>Where "lunatic" comes from — people who live on the moon!</em></li>
<li><strong>martes</strong> — Tuesday · ♂️ Marte (Mars) · <em>The day we go fight at work</em></li>
<li><strong>miércoles</strong> — Wednesday · ☿ Mercurio (Mercury) · <em>Hump day — we want to speed up</em></li>
<li><strong>jueves</strong> — Thursday · ♃ Júpiter (Jupiter)</li>
<li><strong>viernes</strong> — Friday · ♀️ Venus · <em>The most beautiful day of the week</em></li>
<li><strong>sábado</strong> — Saturday · ♄ Saturno (Saturn) · <em>Think of the Sabbath</em></li>
<li><strong>domingo</strong> — Sunday · ☀️ Domingo (Lord's Day)</li>
</ul>
<blockquote>💡 Once you learn Spanish days, they look familiar in other Romance languages too — French: lundi, mardi, mercredi… Italian: lunedì, martedì, mercoledì…</blockquote>
<hr>
<h2>🍂 Las estaciones — Seasons</h2>
<ul>
<li><strong>el verano</strong> — Summer · Made famous by Bad Bunny's <em>Un Verano Sin Ti</em></li>
<li><strong>el otoño</strong> — Autumn / Fall</li>
<li><strong>el invierno</strong> — Winter</li>
<li><strong>la primavera</strong> — Spring</li>
</ul>
<blockquote>💡 In Spanish there is no difference between <strong>b</strong> and <strong>v</strong> — verano sounds like berano. The b is sometimes slightly softer, but barely.</blockquote>
<hr>
<h2>🗓️ Los meses — Months of the year</h2>
<p>enero · febrero · marzo · abril · mayo · junio · julio · agosto · septiembre · octubre · noviembre · diciembre</p>
<blockquote>💡 Months are <strong>not capitalised</strong> in Spanish.</blockquote>
<hr>
<h2>📍 Vocabulario de lugares — Places</h2>
<ul>
<li><strong>el hotel</strong> — the hotel</li>
<li><strong>el hospital</strong> — the hospital</li>
<li><strong>el supermercado</strong> — the supermarket</li>
<li><strong>la playa</strong> — the beach</li>
<li><strong>la piscina</strong> — the swimming pool</li>
<li><strong>el centro</strong> — the city centre</li>
<li><strong>el restaurante</strong> — the restaurant</li>
<li><strong>el gimnasio</strong> — the gym</li>
<li><strong>a cenar</strong> — to have dinner out</li>
<li><strong>a comer</strong> — to eat out</li>
<li><strong>de compras</strong> — shopping</li>
</ul>
<hr>
<h2>🗣️ Estructura clave — Key sentence structures</h2>
<h3>For days of the week → use <em>el</em></h3>
<blockquote>
<strong>El + [día] + voy a + [lugar]</strong><br><br>
<em>El lunes voy al gimnasio.</em> — On Monday I'm going to the gym.<br>
<em>El viernes voy a la playa.</em> — On Friday I'm going to the beach.<br>
<em>El miércoles voy al supermercado.</em> — On Wednesday I'm going to the supermarket.
</blockquote>
<blockquote>💡 <strong>a + el = al</strong> — always combine these: <em>voy al gimnasio</em>, never <em>voy a el gimnasio</em>. With feminine places keep separate: <em>voy a la playa</em>.</blockquote>
<h3>For months of the year → use <em>en</em></h3>
<blockquote>
<strong>En + [mes] + voy a + [actividad]</strong><br><br>
<em>En enero voy a esquiar.</em> — In January I'm going skiing.<br>
<em>En agosto voy a la playa.</em> — In August I'm going to the beach.
</blockquote>`,
                quiz: [
                    { question: 'What is the Spanish word for Wednesday?', options: ['martes', 'jueves', 'miércoles', 'viernes'], correct: 2 },
                    { question: 'How do you say "On Monday I\'m going to the beach"?', options: ['El lunes voy a la playa', 'El lunes estoy la playa', 'Lunes voy playa', 'El martes voy a la playa'], correct: 0 },
                    { question: 'Which is the correct combination of "a" + "el"?', options: ['a el', 'al', 'el a', 'ale'], correct: 1 },
                    { question: 'How do you say "In August I\'m going skiing"?', options: ['El agosto voy a esquiar', 'En agosto voy a esquiar', 'Agosto voy esquiar', 'En agosto estoy esquiar'], correct: 1 }
                ]
            },
            {
                id: 'sp101-m3',
                section: 'GRAMMAR',
                title: 'Module 3 — Articles (El, La, Un, Una)',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>📖 ¿Qué son los artículos? — What are articles?</h2>
<p>Articles are the small words we put before nouns. In English: <strong>the</strong>, <strong>a</strong>, <strong>some</strong>. In Spanish they change based on gender (masculine/feminine) and number (singular/plural).</p>
<p>Two groups:</p>
<ul>
<li><strong>Definite articles</strong> — when both speakers know which specific thing is being discussed. Equivalent to <em>the</em>.</li>
<li><strong>Indefinite articles</strong> — when the object is not specifically known between speakers. Equivalent to <em>a</em> or <em>some</em>.</li>
</ul>
<blockquote>💡 Every Spanish noun is either masculine or feminine — nothing to do with real-world gender. Think of it as Type 1 and Type 2.</blockquote>
<hr>
<h2>📌 Artículos definidos — Definite articles (<em>the</em>)</h2>
<ul>
<li><strong>el</strong> — masculine singular · <em>el niño</em> (the boy)</li>
<li><strong>los</strong> — masculine plural · <em>los niños</em> (the boys)</li>
<li><strong>la</strong> — feminine singular · <em>la niña</em> (the girl)</li>
<li><strong>las</strong> — feminine plural · <em>las niñas</em> (the girls)</li>
</ul>
<hr>
<h2>📌 Artículos indefinidos — Indefinite articles (<em>a / some</em>)</h2>
<ul>
<li><strong>un</strong> — masculine singular · <em>un niño</em> (a boy)</li>
<li><strong>unos</strong> — masculine plural · <em>unos niños</em> (some boys)</li>
<li><strong>una</strong> — feminine singular · <em>una niña</em> (a girl)</li>
<li><strong>unas</strong> — feminine plural · <em>unas niñas</em> (some girls)</li>
</ul>
<hr>
<h2>✅ Patrones clave — Key patterns</h2>
<ul>
<li>Masculine singular → <strong>el / un</strong> · el libro, un coche</li>
<li>Feminine singular → <strong>la / una</strong> · la mesa, una casa</li>
<li>Masculine plural → <strong>los / unos</strong> · los libros, unos coches</li>
<li>Feminine plural → <strong>las / unas</strong> · las mesas, unas casas</li>
<li>Masculine endings → often <strong>-o</strong> · el niñ<strong>o</strong>, el libr<strong>o</strong></li>
<li>Feminine endings → often <strong>-a</strong> · la niñ<strong>a</strong>, la mes<strong>a</strong></li>
<li>Plurals → always add <strong>-s</strong> · libro → libros, mesa → mesas</li>
</ul>
<hr>
<h2>⚠️ Tres excepciones — Three exceptions</h2>
<h3>1. Negative sentences — no article in Spanish</h3>
<p>In English: <em>I don't have a computer.</em> In Spanish the un/una disappears:</p>
<blockquote><em>No tengo ordenador.</em> ✓ &nbsp;&nbsp; <em>No tengo un ordenador.</em> ✗</blockquote>
<h3>2. Feminine words starting with stressed A — use el/un for easy pronunciation</h3>
<p>Words like <strong>agua</strong> (water) and <strong>águila</strong> (eagle) are feminine, but saying <em>una agua</em> is uncomfortable. We switch to the masculine form just for pronunciation:</p>
<blockquote><em>el agua</em> ✓ · <em>un águila</em> ✓ — still feminine, just easier to say</blockquote>
<h3>3. Professions, nationalities, religions — no article after soy</h3>
<p>In English: <em>I am a doctor.</em> In Spanish the un/una disappears — using it sounds dismissive, like "just some doctor":</p>
<blockquote>
<em>Soy médico.</em> ✓ — I am a doctor.<br>
<em>Soy ingeniera.</em> ✓ — I am an engineer.<br>
<em>Soy español.</em> ✓ — I am Spanish.
</blockquote>`,
                quiz: [
                    { question: 'What is the correct definite article for "niñas" (girls)?', options: ['el', 'los', 'la', 'las'], correct: 3 },
                    { question: 'How do you say "a boy" in Spanish?', options: ['el niño', 'un niño', 'unos niños', 'la niño'], correct: 1 },
                    { question: 'Which sentence is correct in Spanish?', options: ['Soy un doctor', 'Soy doctor', 'Estoy un doctor', 'El soy doctor'], correct: 1 },
                    { question: 'How do you say "I don\'t have a car" in Spanish?', options: ['No tengo un coche', 'No tengo coche', 'No soy un coche', 'No estoy coche'], correct: 1 }
                ]
            },
            {
                id: 'sp101-m4',
                section: 'GRAMMAR',
                title: 'Module 4 — Verb Conjugation (Present Tense)',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🔤 Los tres grupos de verbos — Three verb groups</h2>
<p>Every Spanish verb ends in <strong>-AR</strong>, <strong>-ER</strong>, or <strong>-IR</strong>. Each group uses different endings when you conjugate.</p>
<ul>
<li><strong>-AR</strong> → hablar (to speak), estudiar (to study), bailar (to dance)</li>
<li><strong>-ER</strong> → beber (to drink), comer (to eat), tener (to have)</li>
<li><strong>-IR</strong> → vivir (to live), sentir (to feel)</li>
</ul>
<h3>Step 1 — Find the stem</h3>
<p>Remove the -AR / -ER / -IR ending:</p>
<ul>
<li>habl<strong>ar</strong> → <strong>habl-</strong></li>
<li>beb<strong>er</strong> → <strong>beb-</strong></li>
<li>viv<strong>ir</strong> → <strong>viv-</strong></li>
</ul>
<h3>Step 2 — Add the correct ending for each subject</h3>
<hr>
<h2>📊 Conjugación — Present tense endings</h2>
<h3>-AR verbs (hablar)</h3>
<ul>
<li><strong>yo</strong> → habl<strong>o</strong></li>
<li><strong>tú</strong> → habl<strong>as</strong></li>
<li><strong>él/ella</strong> → habl<strong>a</strong></li>
<li><strong>nosotros</strong> → habl<strong>amos</strong></li>
<li><strong>vosotros</strong> → habl<strong>áis</strong></li>
<li><strong>ellos/ellas</strong> → habl<strong>an</strong></li>
</ul>
<h3>-ER verbs (beber)</h3>
<ul>
<li><strong>yo</strong> → beb<strong>o</strong></li>
<li><strong>tú</strong> → beb<strong>es</strong></li>
<li><strong>él/ella</strong> → beb<strong>e</strong></li>
<li><strong>nosotros</strong> → beb<strong>emos</strong></li>
<li><strong>vosotros</strong> → beb<strong>éis</strong></li>
<li><strong>ellos/ellas</strong> → beb<strong>en</strong></li>
</ul>
<h3>-IR verbs (vivir)</h3>
<ul>
<li><strong>yo</strong> → viv<strong>o</strong></li>
<li><strong>tú</strong> → viv<strong>es</strong></li>
<li><strong>él/ella</strong> → viv<strong>e</strong></li>
<li><strong>nosotros</strong> → viv<strong>imos</strong></li>
<li><strong>vosotros</strong> → viv<strong>ís</strong></li>
<li><strong>ellos/ellas</strong> → viv<strong>en</strong></li>
</ul>
<hr>
<h2>🧠 Patrones fáciles de recordar</h2>
<ul>
<li><strong>yo</strong> → always ends in <strong>-o</strong> regardless of group · hablo, bebo, vivo</li>
<li><strong>tú</strong> → always ends in vowel + <strong>-s</strong> · hablas, bebes, vives</li>
<li><strong>él/ella</strong> → just the vowel · habla (A), bebe (E), vive (E)</li>
<li><strong>nosotros</strong> → -AMOS · -EMOS · -IMOS (vowel matches the verb group)</li>
<li><strong>ellos/ellas</strong> → same as él/ella but add <strong>-n</strong> · hablan, beben, viven</li>
</ul>
<blockquote>💡 With verbs we show plural by adding <strong>-n</strong> — just like we add <strong>-s</strong> to nouns to make them plural.</blockquote>
<hr>
<h2>💬 Ejemplos en contexto</h2>
<blockquote>
<em>Yo <strong>hablo</strong> español.</em> — I speak Spanish.<br>
<em>Tú <strong>estudias</strong> mucho.</em> — You study a lot.<br>
<em>Ella <strong>vive</strong> en Madrid.</em> — She lives in Madrid.<br>
<em>Nosotros <strong>bebemos</strong> agua.</em> — We drink water.<br>
<em>Ellos <strong>comen</strong> en el restaurante.</em> — They eat at the restaurant.
</blockquote>`,
                quiz: [
                    { question: 'What is the correct "yo" form of "hablar"?', options: ['hablas', 'habla', 'hablo', 'hablamos'], correct: 2 },
                    { question: 'How do you say "She lives in Barcelona"?', options: ['Ella vivo en Barcelona', 'Ella vives en Barcelona', 'Ella vive en Barcelona', 'Ella vivir en Barcelona'], correct: 2 },
                    { question: 'Which ending do -ER verbs take for "tú"?', options: ['-as', '-es', '-is', '-os'], correct: 1 },
                    { question: 'How do you say "They eat at the restaurant"?', options: ['Ellos come en el restaurante', 'Ellos comen en el restaurante', 'Ellos comer en el restaurante', 'Ellos comemos en el restaurante'], correct: 1 }
                ]
            },
            {
                id: 'sp101-m5',
                section: 'TRAVEL & CONVERSATION',
                title: 'Module 5 — Essential Travel Expressions',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🗺️ Expresiones esenciales</h2>
<p>These phrases will take you very far in any Spanish-speaking context — trips, day-to-day situations, anywhere you need to get things done.</p>
<hr>
<h2>📍 ¿Dónde está…? — Where is…?</h2>
<p>Use <strong>está</strong> for singular, <strong>están</strong> for plural:</p>
<blockquote>
<em>¿Dónde <strong>está</strong> el supermercado?</em> — Where is the supermarket?<br>
<em>¿Dónde <strong>están</strong> los taxis?</em> — Where are the taxis?<br>
<em>¿Dónde <strong>está</strong> la playa?</em> — Where is the beach?
</blockquote>
<hr>
<h2>✋ ¿Puedo…? — Can I…?</h2>
<blockquote>
<em>¿Puedo ir al museo?</em> — Can I go to the museum?<br>
<em>¿Puedo comer esto?</em> — Can I eat this?<br>
<em>¿Puedo pagar con tarjeta?</em> — Can I pay by card?
</blockquote>
<hr>
<h2>🚀 Vamos — Let's go</h2>
<blockquote>
<em>¡Vamos a la playa!</em> — Let's go to the beach!<br>
<em>¿Vamos?</em> — Shall we go?
</blockquote>
<hr>
<h2>🙏 Necesito — I need</h2>
<blockquote>
<em>Necesito un taxi.</em> — I need a taxi.<br>
<em>Necesito ayuda.</em> — I need help.
</blockquote>
<hr>
<h2>❓ ¿Tienes…? — Do you have…?</h2>
<blockquote>
<em>¿Tienes dinero?</em> — Do you have money?<br>
<em>¿Tienes tiempo?</em> — Do you have time?
</blockquote>
<hr>
<h2>🤔 ¿Debería…? — Should I…?</h2>
<blockquote>
<em>¿Debería pagar con tarjeta?</em> — Should I pay by card?<br>
<em>¿Debería tomar un taxi?</em> — Should I take a taxi?
</blockquote>
<hr>
<h2>💚 ¿Quieres…? — Do you want…?</h2>
<blockquote>
<em>¿Quieres ir a la playa?</em> — Do you want to go to the beach?<br>
<em>¿Quieres comer algo?</em> — Do you want to eat something?
</blockquote>
<hr>
<h2>🕐 ¿Qué hora es? — What time is it?</h2>
<blockquote>
<em>¿Qué hora es?</em> — What time is it?<br>
<em>¿A qué hora es?</em> — At what time is it?
</blockquote>
<hr>
<h2>✅ Resumen completo</h2>
<ul>
<li><strong>¿Dónde está…? / ¿Dónde están…?</strong> — Where is…? / Where are…?</li>
<li><strong>¿Puedo…?</strong> — Can I…?</li>
<li><strong>Vamos (a…)</strong> — Let's go (to…)</li>
<li><strong>Necesito…</strong> — I need…</li>
<li><strong>¿Tienes…?</strong> — Do you have…?</li>
<li><strong>¿Debería…?</strong> — Should I…?</li>
<li><strong>¿Quieres…?</strong> — Do you want…?</li>
<li><strong>¿Qué hora es?</strong> — What time is it?</li>
<li><strong>¿A qué hora es?</strong> — At what time is it?</li>
</ul>
<blockquote>💡 Music is one of the best ways to make these stick. Listening to Spanish music is working for free — the words in a catchy song stay in your head and your subconscious keeps working on them.</blockquote>`,
                quiz: [
                    { question: 'How do you ask "Where is the hotel?" in Spanish?', options: ['¿Dónde está el hotel?', '¿Puedo el hotel?', '¿Tienes el hotel?', '¿Dónde es el hotel?'], correct: 0 },
                    { question: 'How do you say "Can I pay by card?"', options: ['Necesito pagar con tarjeta', '¿Debería pagar con tarjeta?', '¿Puedo pagar con tarjeta?', 'Vamos pagar con tarjeta'], correct: 2 },
                    { question: 'What does "¿Tienes tiempo?" mean?', options: ['Do you have money?', 'What time is it?', 'Do you have time?', 'Should I wait?'], correct: 2 },
                    { question: 'How do you say "Where are the taxis?"', options: ['¿Dónde está los taxis?', '¿Dónde están los taxis?', '¿Dónde son los taxis?', '¿Tienes los taxis?'], correct: 1 }
                ]
            },
            {
                id: 'sp101-m6',
                section: 'TRAVEL & CONVERSATION',
                title: 'Module 6 — The Weather',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🌤️ El tiempo — The weather</h2>
<p>In English weather uses one verb: <em>it is</em>. In Spanish we use three different verbs. Think of it as: God is making it rain, God is making it sunny.</p>
<p>All weather expressions are conjugated in the <strong>third person singular</strong>.</p>
<hr>
<h2>🔨 Hace… — It makes… / It is…</h2>
<p>Use <strong>hace</strong> for most weather conditions:</p>
<ul>
<li><strong>Hace sol.</strong> — It's sunny.</li>
<li><strong>Hace viento.</strong> — It's windy.</li>
<li><strong>Hace calor.</strong> — It's hot.</li>
<li><strong>Hace frío.</strong> — It's cold.</li>
</ul>
<hr>
<h2>🌧️ Está… — It is… (ongoing conditions)</h2>
<p>Use <strong>está</strong> for weather that feels like something is actively happening — like the English <em>-ing</em> form:</p>
<ul>
<li><strong>Está lloviendo.</strong> — It's raining.</li>
<li><strong>Está nevando.</strong> — It's snowing.</li>
<li><strong>Está nublado.</strong> — It's cloudy.</li>
</ul>
<hr>
<h2>🌫️ Hay niebla — There is fog</h2>
<p>For fog, Spanish uses <strong>hay</strong> (there is):</p>
<blockquote><em>Hay niebla.</em> — It's foggy. (literally: there is fog)</blockquote>
<hr>
<h2>🔄 Alternativas para lluvia y nieve</h2>
<p>You can also conjugate the verbs directly — both are correct:</p>
<ul>
<li><strong>Llueve.</strong> — It rains / It's raining.</li>
<li><strong>Nieva.</strong> — It snows / It's snowing.</li>
</ul>
<hr>
<h2>✅ Resumen completo</h2>
<ul>
<li><strong>Hace sol</strong> — It's sunny (hacer)</li>
<li><strong>Hace viento</strong> — It's windy (hacer)</li>
<li><strong>Hace calor</strong> — It's hot (hacer)</li>
<li><strong>Hace frío</strong> — It's cold (hacer)</li>
<li><strong>Está lloviendo</strong> — It's raining (estar)</li>
<li><strong>Está nevando</strong> — It's snowing (estar)</li>
<li><strong>Está nublado</strong> — It's cloudy (estar)</li>
<li><strong>Hay niebla</strong> — It's foggy (haber)</li>
<li><strong>Llueve</strong> — It rains (llover)</li>
<li><strong>Nieva</strong> — It snows (nevar)</li>
</ul>`,
                quiz: [
                    { question: 'How do you say "It\'s sunny" in Spanish?', options: ['Hay sol', 'Está sol', 'Hace sol', 'Es sol'], correct: 2 },
                    { question: 'Which verb do you use for "It\'s raining" (ongoing)?', options: ['hacer', 'haber', 'estar', 'tener'], correct: 2 },
                    { question: 'How do you say "It\'s foggy" in Spanish?', options: ['Hace niebla', 'Está niebla', 'Hay niebla', 'Es niebla'], correct: 2 },
                    { question: 'Which of these uses the verb "hacer"?', options: ['Está nublado', 'Hay niebla', 'Hace viento', 'Está lloviendo'], correct: 2 }
                ]
            },
            {
                id: 'sp101-m7',
                section: 'FREE SPEAKING',
                title: 'Module 7 — Free Speaking Practice',
                videoUrl: '',
                audioUrl: '',
                content: `<h2>🎉 ¡Felicidades! — Congratulations!</h2>
<p>You've made it to the last module of Spanish 101. This is the exciting one — where the real learning begins.</p>
<hr>
<h2>🖼️ La práctica de la foto — Picture description</h2>
<p>Aaron will give you a picture. Your task: <strong>describe what is happening in Spanish</strong> using everything you've learned so far.</p>
<p>This practice <strong>evolves as you progress</strong>:</p>
<ul>
<li>Right now → present tense + vocabulary from Modules 1–6</li>
<li>As you advance → more tenses, more vocabulary, higher expectations</li>
<li>Always → you speak, we keep a record, we use it to improve</li>
</ul>
<blockquote>💡 This is exactly how children learn their native language, and how adults learn fastest when immersed in a country. It's the most effective, fastest, and most rewarding method.</blockquote>
<hr>
<h2>🛠️ Todo lo que tienes — Everything you have so far</h2>
<ul>
<li><strong>Module 1</strong> — Greetings, introductions, asking questions, farewells</li>
<li><strong>Module 2</strong> — Numbers, days of the week, seasons, locations, "el lunes voy a…"</li>
<li><strong>Module 3</strong> — El / la / un / una — articles before every noun</li>
<li><strong>Module 4</strong> — Conjugated verbs: habla, come, vive, estudia, tiene…</li>
<li><strong>Module 5</strong> — ¿Dónde está?, ¿Puedo?, vamos, necesito, ¿tienes?, ¿debería?, ¿quieres?</li>
<li><strong>Module 6</strong> — Weather: hace sol, está lloviendo, hay niebla…</li>
</ul>
<hr>
<h2>❓ Preguntas guía — Guide questions for the picture</h2>
<blockquote>
<em>¿Qué ves en la imagen?</em> — What do you see in the picture?<br>
<em>¿Qué está pasando?</em> — What is happening?<br>
<em>¿Quiénes son las personas?</em> — Who are the people?<br>
<em>¿Dónde están?</em> — Where are they?<br>
<em>¿Qué tiempo hace?</em> — What's the weather like?<br>
<em>¿Qué ropa llevan?</em> — What clothes are they wearing?
</blockquote>
<hr>
<h2>📤 ¿Cómo funciona? — How it works</h2>
<ol>
<li>Look at the picture Aaron sends you</li>
<li>Write or record your description in Spanish</li>
<li>Send it to Aaron</li>
<li>Aaron corrects, improves, and gives feedback</li>
</ol>
<hr>
<h2>🚀 Lo que sigue — What comes next</h2>
<p>In <strong>Spanish 102</strong>, there will be less and less English from Aaron and more and more Spanish from you. New tenses, new vocabulary, richer picture descriptions.</p>
<p><strong>¡Hasta pronto, y enhorabuena!</strong> 🎉</p>`,
                quiz: [
                    { question: 'What is the main goal of the Module 7 speaking exercise?', options: ['Memorising new vocabulary', 'Translating written sentences', 'Describing a picture using everything learned so far', 'Writing an essay about Spain'], correct: 2 },
                    { question: 'Which would you use to describe weather in a picture?', options: ['Me llamo…', 'Hace sol / Está lloviendo', 'Voy a la playa', 'Tengo 25 años'], correct: 1 },
                    { question: 'What happens to the picture practice as you advance?', options: ['It gets easier', 'It stays exactly the same', 'It gets replaced with grammar tests', 'Expectations increase as your vocabulary grows'], correct: 3 }
                ]
            }
        ]
    }
];

let _coursesCache = null;
// Which subjects' course lists actually loaded. saveCourses() rewrites BOTH rows, so if one failed to
// load (flaky network) saving would overwrite it with an empty list — it refuses instead.
let _catalogOk = { spanish: false, music: false };

// Courses are stored as SEPARATE Supabase rows per subject (id='catalog' for
// spanish, id='catalog_music' for music) so a student's browser only ever
// fetches their own subject's catalog — never the other subject's data.
function _catalogRowId(subject) {
    return subject === 'music' ? 'catalog_music' : 'catalog';
}

async function _fetchCatalogRow(subject) {
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/courses_catalog?id=eq.${_catalogRowId(subject)}&select=data`, {
            headers: _headers()
        });
        const rows = await r.json();
        if (Array.isArray(rows)) {
            // A row that doesn't exist yet is a legitimate "no courses" result, not a failure —
            // must return [] (not null) here so it's never confused with a genuine fetch failure below.
            const data = rows[0]?.data || [];
            // Force-tag with this row's subject (covers legacy rows saved before the subject field existed)
            return data.map(c => ({ ...c, subject }));
        }
    } catch(e) {}
    return null; // genuine fetch failure only (network error, CORS, etc.)
}

async function initCourses() {
    // Admin manages both subjects; students only ever fetch their own.
    if (currentUser?.isAdmin) {
        const [spanish, music] = await Promise.all([_fetchCatalogRow('spanish'), _fetchCatalogRow('music')]);
        _catalogOk = { spanish: spanish !== null, music: music !== null };
        if (spanish !== null || music !== null) {
            _coursesCache = [...(spanish || []), ...(music || [])];
            return;
        }
        // Total fetch failure — fall back to this browser's last-known admin (merged) cache
        const stored = localStorage.getItem('coursesCatalog');
        _coursesCache = stored ? JSON.parse(stored) : defaultCourses;
        return;
    }

    const subject = currentUser?.type === 'music' ? 'music' : 'spanish';
    const fetched = await _fetchCatalogRow(subject);
    _catalogOk = { spanish: subject === 'spanish' && fetched !== null, music: subject === 'music' && fetched !== null };
    if (fetched !== null) {
        _coursesCache = fetched; // correctly includes the "row not created yet" empty-array case
        return;
    }
    // Genuine fetch failure — fall back to THIS subject's own last-known-good cache only,
    // never a shared/merged key, so a stale cache can never leak the other subject's courses.
    const stored = localStorage.getItem(`coursesCatalog_${subject}`);
    _coursesCache = stored ? JSON.parse(stored) : (subject === 'spanish' ? defaultCourses : []);
}

function getCourses() {
    return _coursesCache || defaultCourses;
}

async function saveCourses(courses) {
    if (currentUser?.isAdmin && !(_catalogOk.spanish && _catalogOk.music)) {
        alert("The course lists didn't finish loading, so saving is blocked to avoid overwriting them with an empty list. Please reload the page and try again.");
        return false;
    }
    _coursesCache = courses;
    const spanishCourses = courses.filter(c => (c.subject || 'spanish') === 'spanish');
    const musicCourses = courses.filter(c => c.subject === 'music');
    localStorage.setItem('coursesCatalog', JSON.stringify(courses)); // admin's own merged-view backup
    localStorage.setItem('coursesCatalog_spanish', JSON.stringify(spanishCourses)); // per-subject backups
    localStorage.setItem('coursesCatalog_music', JSON.stringify(musicCourses));    // used only on fetch failure
    // Save to Supabase so it persists across devices and builds — split by
    // subject so each subject's data lives in its own row.
    if (currentUser?.isAdmin) {
        const results = await Promise.all([
            sbRpc('save_courses_admin', { admin_secret: ADMIN_SECRET, p_data: spanishCourses }),
            sbRpc('save_music_courses_admin', { admin_secret: ADMIN_SECRET, p_data: musicCourses })
        ]);
        // A successful save returns nothing (204); an error comes back as an object with a message.
        const failed = results.find(r => r && !Array.isArray(r) && r.message);
        if (failed) {
            alert('Saving the courses failed: ' + failed.message + '\n\nYour change is only on this screen — reload and try again.');
            return false;
        }
        showImportSuccess('Saved');
    }
    return true;
}

async function getProgress() {
    // The admin pseudo-user has id 'admin' (not a real UUID), so skip the
    // progress lookup — it would 400 against the UUID user_id column.
    if (!currentUser || currentUser.id === 'admin') return {};
    const data = await sbGetProgress(currentUser.id);
    if (!Array.isArray(data)) return {};
    const progress = {};
    data.forEach(row => { progress[row.course_id + '_' + row.lesson_id] = true; });
    return progress;
}

async function markLessonComplete(courseId, lessonId) {
    if (!currentUser) return;
    await sbUpsertProgress(currentUser.id, courseId, lessonId);
}


// ============================================================
// SHARED RESOURCES (same for all students of each type)
// Update these links when you have real shared resources.
// ============================================================
const sharedResources = {
    spanish: {
        sections: [
            {
                title: 'Music & Listening',
                icon: 'fab fa-spotify',
                links: [
                    { label: 'Spanish Spotify Playlist', icon: 'fab fa-spotify', url: 'https://open.spotify.com/playlist/4xw8p0Abgm0geBg2PXwJAP?si=a57dd3a6263e4915' },
                    { label: 'Spanish YouTube Playlist', icon: 'fab fa-youtube', url: 'https://www.youtube.com/playlist?list=PLVj57CZsVNos' }
                ]
            }
        ],
        mediaContent: {
            title: 'Movies & TV Shows',
            subtitle: 'Watch in SPANISH with SPANISH subtitles',
            icon: 'fas fa-film',
            categories: [
                {
                    name: 'Deep / Dark but Amazing',
                    items: [
                        { title: 'Biutiful', director: 'A.G. Iñárritu', year: 2010, type: 'movie',
                          poster: '', wikiTitle: 'Biutiful',
                          url: 'https://www.imdb.com/title/tt1164999/' },
                        { title: 'Amores Perros', director: 'A.G. Iñárritu', year: 2000, type: 'movie',
                          poster: '', wikiTitle: 'Amores perros',
                          url: 'https://www.imdb.com/title/tt0245712/' }
                    ]
                },
                {
                    name: 'Deep / Less Dark',
                    items: [
                        { title: 'Roma', director: 'Alfonso Cuarón', year: 2018, type: 'movie',
                          poster: '', wikiTitle: 'Roma (2018 film)',
                          url: 'https://www.imdb.com/title/tt6155172/' },
                        { title: 'Babel', director: 'A.G. Iñárritu', year: 2006, type: 'movie',
                          poster: '', wikiTitle: 'Babel (2006 film)',
                          url: 'https://www.imdb.com/title/tt0449467/' },
                        { title: "Pan's Labyrinth", director: 'G. del Toro', year: 2006, type: 'movie',
                          poster: '', wikiTitle: "Pan's Labyrinth",
                          url: 'https://www.imdb.com/title/tt0457430/' }
                    ]
                },
                {
                    name: 'TV Shows',
                    items: [
                        { title: 'La Casa de Papel', director: 'Álex Pina', year: 2017, type: 'tv',
                          poster: 'https://upload.wikimedia.org/wikipedia/commons/thumb/e/e1/Salvador_Dal%C3%AD_mask.svg/250px-Salvador_Dal%C3%AD_mask.svg.png', wikiTitle: 'Money Heist',
                          url: 'https://www.imdb.com/title/tt6468322/' }
                    ]
                }
            ]
        },
        instagramContent: {
            title: 'Instagram Profiles',
            subtitle: 'Follow for daily Spanish immersion at native speed',
            icon: 'fab fa-instagram',
            categories: [
                {
                    name: 'Street interviews',
                    items: [
                        { handle: '@soniasuamor', url: 'https://www.instagram.com/soniasuamor/' }
                    ]
                },
                {
                    name: 'Skits, young, unfiltered',
                    items: [
                        { handle: '@adriamarcor', url: 'https://www.instagram.com/adriamarcor/' },
                        { handle: '@adriianromero__', url: 'https://www.instagram.com/adriianromero__/' },
                        { handle: '@pablogshow', url: 'https://www.instagram.com/pablogshow/' }
                    ]
                },
                {
                    name: 'Aggressive, great for vocab',
                    items: [
                        { handle: '@guillefernandez', url: 'https://www.instagram.com/guillefernandez/' }
                    ]
                },
                {
                    name: 'More subtle and witty',
                    items: [
                        { handle: '@daniel__ath', url: 'https://www.instagram.com/daniel__ath/' },
                        { handle: '@pablomeixe', url: 'https://www.instagram.com/pablomeixe/' }
                    ]
                }
            ]
        }
    },
    music: {
        sections: [
            {
                title: 'Practice & Theory',
                icon: 'fas fa-music',
                links: [
                    { label: 'Practice Tracks', icon: 'fas fa-play-circle', url: 'https://youtube.com' },
                    { label: 'Music Theory', icon: 'fas fa-book', url: 'https://youtube.com' }
                ]
            }
        ]
    }
};

// ============================================================
// VERB CONJUGATOR TOOL DATA — most frequent Spanish verbs,
// hand-verified present / preterite / future paradigms
// ============================================================
const verbConjugations = [
    { inf: "ser", en: "to be", presente: ["soy", "eres", "es", "somos", "sois", "son"], preterito: ["fui", "fuiste", "fue", "fuimos", "fuisteis", "fueron"], imperfecto: ["era", "eras", "era", "éramos", "erais", "eran"], futuro: ["seré", "serás", "será", "seremos", "seréis", "serán"], condicional: ["sería", "serías", "sería", "seríamos", "seríais", "serían"], presentePerfecto: ["he sido", "has sido", "ha sido", "hemos sido", "habéis sido", "han sido"], pluscuamperfecto: ["había sido", "habías sido", "había sido", "habíamos sido", "habíais sido", "habían sido"], futuroPerfecto: ["habré sido", "habrás sido", "habrá sido", "habremos sido", "habréis sido", "habrán sido"], condicionalPerfecto: ["habría sido", "habrías sido", "habría sido", "habríamos sido", "habríais sido", "habrían sido"], presenteSubjuntivo: ["sea", "seas", "sea", "seamos", "seáis", "sean"], imperfectoSubjuntivo: ["fuera", "fueras", "fuera", "fuéramos", "fuerais", "fueran"], participle: "sido", note: null },
    { inf: "estar", en: "to be", presente: ["estoy", "estás", "está", "estamos", "estáis", "están"], preterito: ["estuve", "estuviste", "estuvo", "estuvimos", "estuvisteis", "estuvieron"], imperfecto: ["estaba", "estabas", "estaba", "estábamos", "estabais", "estaban"], futuro: ["estaré", "estarás", "estará", "estaremos", "estaréis", "estarán"], condicional: ["estaría", "estarías", "estaría", "estaríamos", "estaríais", "estarían"], presentePerfecto: ["he estado", "has estado", "ha estado", "hemos estado", "habéis estado", "han estado"], pluscuamperfecto: ["había estado", "habías estado", "había estado", "habíamos estado", "habíais estado", "habían estado"], futuroPerfecto: ["habré estado", "habrás estado", "habrá estado", "habremos estado", "habréis estado", "habrán estado"], condicionalPerfecto: ["habría estado", "habrías estado", "habría estado", "habríamos estado", "habríais estado", "habrían estado"], presenteSubjuntivo: ["esté", "estés", "esté", "estemos", "estéis", "estén"], imperfectoSubjuntivo: ["estuviera", "estuvieras", "estuviera", "estuviéramos", "estuvierais", "estuvieran"], participle: "estado", note: null },
    { inf: "ir", en: "to go", presente: ["voy", "vas", "va", "vamos", "vais", "van"], preterito: ["fui", "fuiste", "fue", "fuimos", "fuisteis", "fueron"], imperfecto: ["iba", "ibas", "iba", "íbamos", "ibais", "iban"], futuro: ["iré", "irás", "irá", "iremos", "iréis", "irán"], condicional: ["iría", "irías", "iría", "iríamos", "iríais", "irían"], presentePerfecto: ["he ido", "has ido", "ha ido", "hemos ido", "habéis ido", "han ido"], pluscuamperfecto: ["había ido", "habías ido", "había ido", "habíamos ido", "habíais ido", "habían ido"], futuroPerfecto: ["habré ido", "habrás ido", "habrá ido", "habremos ido", "habréis ido", "habrán ido"], condicionalPerfecto: ["habría ido", "habrías ido", "habría ido", "habríamos ido", "habríais ido", "habrían ido"], presenteSubjuntivo: ["vaya", "vayas", "vaya", "vayamos", "vayáis", "vayan"], imperfectoSubjuntivo: ["fuera", "fueras", "fuera", "fuéramos", "fuerais", "fueran"], participle: "ido", note: null },
    { inf: "haber", en: "to have (aux.)", presente: ["he", "has", "ha", "hemos", "habéis", "han"], preterito: ["hube", "hubiste", "hubo", "hubimos", "hubisteis", "hubieron"], imperfecto: ["había", "habías", "había", "habíamos", "habíais", "habían"], futuro: ["habré", "habrás", "habrá", "habremos", "habréis", "habrán"], condicional: ["habría", "habrías", "habría", "habríamos", "habríais", "habrían"], presentePerfecto: ["he habido", "has habido", "ha habido", "hemos habido", "habéis habido", "han habido"], pluscuamperfecto: ["había habido", "habías habido", "había habido", "habíamos habido", "habíais habido", "habían habido"], futuroPerfecto: ["habré habido", "habrás habido", "habrá habido", "habremos habido", "habréis habido", "habrán habido"], condicionalPerfecto: ["habría habido", "habrías habido", "habría habido", "habríamos habido", "habríais habido", "habrían habido"], presenteSubjuntivo: ["haya", "hayas", "haya", "hayamos", "hayáis", "hayan"], imperfectoSubjuntivo: ["hubiera", "hubieras", "hubiera", "hubiéramos", "hubierais", "hubieran"], participle: "habido", note: "Auxiliary verb — used with a past participle (he comido) or impersonally (hay)." },
    { inf: "tener", en: "to have", presente: ["tengo", "tienes", "tiene", "tenemos", "tenéis", "tienen"], preterito: ["tuve", "tuviste", "tuvo", "tuvimos", "tuvisteis", "tuvieron"], imperfecto: ["tenía", "tenías", "tenía", "teníamos", "teníais", "tenían"], futuro: ["tendré", "tendrás", "tendrá", "tendremos", "tendréis", "tendrán"], condicional: ["tendría", "tendrías", "tendría", "tendríamos", "tendríais", "tendrían"], presentePerfecto: ["he tenido", "has tenido", "ha tenido", "hemos tenido", "habéis tenido", "han tenido"], pluscuamperfecto: ["había tenido", "habías tenido", "había tenido", "habíamos tenido", "habíais tenido", "habían tenido"], futuroPerfecto: ["habré tenido", "habrás tenido", "habrá tenido", "habremos tenido", "habréis tenido", "habrán tenido"], condicionalPerfecto: ["habría tenido", "habrías tenido", "habría tenido", "habríamos tenido", "habríais tenido", "habrían tenido"], presenteSubjuntivo: ["tenga", "tengas", "tenga", "tengamos", "tengáis", "tengan"], imperfectoSubjuntivo: ["tuviera", "tuvieras", "tuviera", "tuviéramos", "tuvierais", "tuvieran"], participle: "tenido", note: null },
    { inf: "hacer", en: "to do / make", presente: ["hago", "haces", "hace", "hacemos", "hacéis", "hacen"], preterito: ["hice", "hiciste", "hizo", "hicimos", "hicisteis", "hicieron"], imperfecto: ["hacía", "hacías", "hacía", "hacíamos", "hacíais", "hacían"], futuro: ["haré", "harás", "hará", "haremos", "haréis", "harán"], condicional: ["haría", "harías", "haría", "haríamos", "haríais", "harían"], presentePerfecto: ["he hecho", "has hecho", "ha hecho", "hemos hecho", "habéis hecho", "han hecho"], pluscuamperfecto: ["había hecho", "habías hecho", "había hecho", "habíamos hecho", "habíais hecho", "habían hecho"], futuroPerfecto: ["habré hecho", "habrás hecho", "habrá hecho", "habremos hecho", "habréis hecho", "habrán hecho"], condicionalPerfecto: ["habría hecho", "habrías hecho", "habría hecho", "habríamos hecho", "habríais hecho", "habrían hecho"], presenteSubjuntivo: ["haga", "hagas", "haga", "hagamos", "hagáis", "hagan"], imperfectoSubjuntivo: ["hiciera", "hicieras", "hiciera", "hiciéramos", "hicierais", "hicieran"], participle: "hecho", note: null },
    { inf: "poder", en: "to be able to (can)", presente: ["puedo", "puedes", "puede", "podemos", "podéis", "pueden"], preterito: ["pude", "pudiste", "pudo", "pudimos", "pudisteis", "pudieron"], imperfecto: ["podía", "podías", "podía", "podíamos", "podíais", "podían"], futuro: ["podré", "podrás", "podrá", "podremos", "podréis", "podrán"], condicional: ["podría", "podrías", "podría", "podríamos", "podríais", "podrían"], presentePerfecto: ["he podido", "has podido", "ha podido", "hemos podido", "habéis podido", "han podido"], pluscuamperfecto: ["había podido", "habías podido", "había podido", "habíamos podido", "habíais podido", "habían podido"], futuroPerfecto: ["habré podido", "habrás podido", "habrá podido", "habremos podido", "habréis podido", "habrán podido"], condicionalPerfecto: ["habría podido", "habrías podido", "habría podido", "habríamos podido", "habríais podido", "habrían podido"], presenteSubjuntivo: ["pueda", "puedas", "pueda", "podamos", "podáis", "puedan"], imperfectoSubjuntivo: ["pudiera", "pudieras", "pudiera", "pudiéramos", "pudierais", "pudieran"], participle: "podido", note: null },
    { inf: "decir", en: "to say / tell", presente: ["digo", "dices", "dice", "decimos", "decís", "dicen"], preterito: ["dije", "dijiste", "dijo", "dijimos", "dijisteis", "dijeron"], imperfecto: ["decía", "decías", "decía", "decíamos", "decíais", "decían"], futuro: ["diré", "dirás", "dirá", "diremos", "diréis", "dirán"], condicional: ["diría", "dirías", "diría", "diríamos", "diríais", "dirían"], presentePerfecto: ["he dicho", "has dicho", "ha dicho", "hemos dicho", "habéis dicho", "han dicho"], pluscuamperfecto: ["había dicho", "habías dicho", "había dicho", "habíamos dicho", "habíais dicho", "habían dicho"], futuroPerfecto: ["habré dicho", "habrás dicho", "habrá dicho", "habremos dicho", "habréis dicho", "habrán dicho"], condicionalPerfecto: ["habría dicho", "habrías dicho", "habría dicho", "habríamos dicho", "habríais dicho", "habrían dicho"], presenteSubjuntivo: ["diga", "digas", "diga", "digamos", "digáis", "digan"], imperfectoSubjuntivo: ["dijera", "dijeras", "dijera", "dijéramos", "dijerais", "dijeran"], participle: "dicho", note: null },
    { inf: "ver", en: "to see", presente: ["veo", "ves", "ve", "vemos", "veis", "ven"], preterito: ["vi", "viste", "vio", "vimos", "visteis", "vieron"], imperfecto: ["veía", "veías", "veía", "veíamos", "veíais", "veían"], futuro: ["veré", "verás", "verá", "veremos", "veréis", "verán"], condicional: ["vería", "verías", "vería", "veríamos", "veríais", "verían"], presentePerfecto: ["he visto", "has visto", "ha visto", "hemos visto", "habéis visto", "han visto"], pluscuamperfecto: ["había visto", "habías visto", "había visto", "habíamos visto", "habíais visto", "habían visto"], futuroPerfecto: ["habré visto", "habrás visto", "habrá visto", "habremos visto", "habréis visto", "habrán visto"], condicionalPerfecto: ["habría visto", "habrías visto", "habría visto", "habríamos visto", "habríais visto", "habrían visto"], presenteSubjuntivo: ["vea", "veas", "vea", "veamos", "veáis", "vean"], imperfectoSubjuntivo: ["viera", "vieras", "viera", "viéramos", "vierais", "vieran"], participle: "visto", note: null },
    { inf: "dar", en: "to give", presente: ["doy", "das", "da", "damos", "dais", "dan"], preterito: ["di", "diste", "dio", "dimos", "disteis", "dieron"], imperfecto: ["daba", "dabas", "daba", "dábamos", "dabais", "daban"], futuro: ["daré", "darás", "dará", "daremos", "daréis", "darán"], condicional: ["daría", "darías", "daría", "daríamos", "daríais", "darían"], presentePerfecto: ["he dado", "has dado", "ha dado", "hemos dado", "habéis dado", "han dado"], pluscuamperfecto: ["había dado", "habías dado", "había dado", "habíamos dado", "habíais dado", "habían dado"], futuroPerfecto: ["habré dado", "habrás dado", "habrá dado", "habremos dado", "habréis dado", "habrán dado"], condicionalPerfecto: ["habría dado", "habrías dado", "habría dado", "habríamos dado", "habríais dado", "habrían dado"], presenteSubjuntivo: ["dé", "des", "dé", "demos", "deis", "den"], imperfectoSubjuntivo: ["diera", "dieras", "diera", "diéramos", "dierais", "dieran"], participle: "dado", note: null },
    { inf: "saber", en: "to know (facts)", presente: ["sé", "sabes", "sabe", "sabemos", "sabéis", "saben"], preterito: ["supe", "supiste", "supo", "supimos", "supisteis", "supieron"], imperfecto: ["sabía", "sabías", "sabía", "sabíamos", "sabíais", "sabían"], futuro: ["sabré", "sabrás", "sabrá", "sabremos", "sabréis", "sabrán"], condicional: ["sabría", "sabrías", "sabría", "sabríamos", "sabríais", "sabrían"], presentePerfecto: ["he sabido", "has sabido", "ha sabido", "hemos sabido", "habéis sabido", "han sabido"], pluscuamperfecto: ["había sabido", "habías sabido", "había sabido", "habíamos sabido", "habíais sabido", "habían sabido"], futuroPerfecto: ["habré sabido", "habrás sabido", "habrá sabido", "habremos sabido", "habréis sabido", "habrán sabido"], condicionalPerfecto: ["habría sabido", "habrías sabido", "habría sabido", "habríamos sabido", "habríais sabido", "habrían sabido"], presenteSubjuntivo: ["sepa", "sepas", "sepa", "sepamos", "sepáis", "sepan"], imperfectoSubjuntivo: ["supiera", "supieras", "supiera", "supiéramos", "supierais", "supieran"], participle: "sabido", note: null },
    { inf: "querer", en: "to want / love", presente: ["quiero", "quieres", "quiere", "queremos", "queréis", "quieren"], preterito: ["quise", "quisiste", "quiso", "quisimos", "quisisteis", "quisieron"], imperfecto: ["quería", "querías", "quería", "queríamos", "queríais", "querían"], futuro: ["querré", "querrás", "querrá", "querremos", "querréis", "querrán"], condicional: ["querría", "querrías", "querría", "querríamos", "querríais", "querrían"], presentePerfecto: ["he querido", "has querido", "ha querido", "hemos querido", "habéis querido", "han querido"], pluscuamperfecto: ["había querido", "habías querido", "había querido", "habíamos querido", "habíais querido", "habían querido"], futuroPerfecto: ["habré querido", "habrás querido", "habrá querido", "habremos querido", "habréis querido", "habrán querido"], condicionalPerfecto: ["habría querido", "habrías querido", "habría querido", "habríamos querido", "habríais querido", "habrían querido"], presenteSubjuntivo: ["quiera", "quieras", "quiera", "queramos", "queráis", "quieran"], imperfectoSubjuntivo: ["quisiera", "quisieras", "quisiera", "quisiéramos", "quisierais", "quisieran"], participle: "querido", note: null },
    { inf: "poner", en: "to put", presente: ["pongo", "pones", "pone", "ponemos", "ponéis", "ponen"], preterito: ["puse", "pusiste", "puso", "pusimos", "pusisteis", "pusieron"], imperfecto: ["ponía", "ponías", "ponía", "poníamos", "poníais", "ponían"], futuro: ["pondré", "pondrás", "pondrá", "pondremos", "pondréis", "pondrán"], condicional: ["pondría", "pondrías", "pondría", "pondríamos", "pondríais", "pondrían"], presentePerfecto: ["he puesto", "has puesto", "ha puesto", "hemos puesto", "habéis puesto", "han puesto"], pluscuamperfecto: ["había puesto", "habías puesto", "había puesto", "habíamos puesto", "habíais puesto", "habían puesto"], futuroPerfecto: ["habré puesto", "habrás puesto", "habrá puesto", "habremos puesto", "habréis puesto", "habrán puesto"], condicionalPerfecto: ["habría puesto", "habrías puesto", "habría puesto", "habríamos puesto", "habríais puesto", "habrían puesto"], presenteSubjuntivo: ["ponga", "pongas", "ponga", "pongamos", "pongáis", "pongan"], imperfectoSubjuntivo: ["pusiera", "pusieras", "pusiera", "pusiéramos", "pusierais", "pusieran"], participle: "puesto", note: null },
    { inf: "salir", en: "to leave / go out", presente: ["salgo", "sales", "sale", "salimos", "salís", "salen"], preterito: ["salí", "saliste", "salió", "salimos", "salisteis", "salieron"], imperfecto: ["salía", "salías", "salía", "salíamos", "salíais", "salían"], futuro: ["saldré", "saldrás", "saldrá", "saldremos", "saldréis", "saldrán"], condicional: ["saldría", "saldrías", "saldría", "saldríamos", "saldríais", "saldrían"], presentePerfecto: ["he salido", "has salido", "ha salido", "hemos salido", "habéis salido", "han salido"], pluscuamperfecto: ["había salido", "habías salido", "había salido", "habíamos salido", "habíais salido", "habían salido"], futuroPerfecto: ["habré salido", "habrás salido", "habrá salido", "habremos salido", "habréis salido", "habrán salido"], condicionalPerfecto: ["habría salido", "habrías salido", "habría salido", "habríamos salido", "habríais salido", "habrían salido"], presenteSubjuntivo: ["salga", "salgas", "salga", "salgamos", "salgáis", "salgan"], imperfectoSubjuntivo: ["saliera", "salieras", "saliera", "saliéramos", "salierais", "salieran"], participle: "salido", note: null },
    { inf: "venir", en: "to come", presente: ["vengo", "vienes", "viene", "venimos", "venís", "vienen"], preterito: ["vine", "viniste", "vino", "vinimos", "vinisteis", "vinieron"], imperfecto: ["venía", "venías", "venía", "veníamos", "veníais", "venían"], futuro: ["vendré", "vendrás", "vendrá", "vendremos", "vendréis", "vendrán"], condicional: ["vendría", "vendrías", "vendría", "vendríamos", "vendríais", "vendrían"], presentePerfecto: ["he venido", "has venido", "ha venido", "hemos venido", "habéis venido", "han venido"], pluscuamperfecto: ["había venido", "habías venido", "había venido", "habíamos venido", "habíais venido", "habían venido"], futuroPerfecto: ["habré venido", "habrás venido", "habrá venido", "habremos venido", "habréis venido", "habrán venido"], condicionalPerfecto: ["habría venido", "habrías venido", "habría venido", "habríamos venido", "habríais venido", "habrían venido"], presenteSubjuntivo: ["venga", "vengas", "venga", "vengamos", "vengáis", "vengan"], imperfectoSubjuntivo: ["viniera", "vinieras", "viniera", "viniéramos", "vinierais", "vinieran"], participle: "venido", note: null },
    { inf: "traer", en: "to bring", presente: ["traigo", "traes", "trae", "traemos", "traéis", "traen"], preterito: ["traje", "trajiste", "trajo", "trajimos", "trajisteis", "trajeron"], imperfecto: ["traía", "traías", "traía", "traíamos", "traíais", "traían"], futuro: ["traeré", "traerás", "traerá", "traeremos", "traeréis", "traerán"], condicional: ["traería", "traerías", "traería", "traeríamos", "traeríais", "traerían"], presentePerfecto: ["he traído", "has traído", "ha traído", "hemos traído", "habéis traído", "han traído"], pluscuamperfecto: ["había traído", "habías traído", "había traído", "habíamos traído", "habíais traído", "habían traído"], futuroPerfecto: ["habré traído", "habrás traído", "habrá traído", "habremos traído", "habréis traído", "habrán traído"], condicionalPerfecto: ["habría traído", "habrías traído", "habría traído", "habríamos traído", "habríais traído", "habrían traído"], presenteSubjuntivo: ["traiga", "traigas", "traiga", "traigamos", "traigáis", "traigan"], imperfectoSubjuntivo: ["trajera", "trajeras", "trajera", "trajéramos", "trajerais", "trajeran"], participle: "traído", note: null },
    { inf: "caer", en: "to fall", presente: ["caigo", "caes", "cae", "caemos", "caéis", "caen"], preterito: ["caí", "caíste", "cayó", "caímos", "caísteis", "cayeron"], imperfecto: ["caía", "caías", "caía", "caíamos", "caíais", "caían"], futuro: ["caeré", "caerás", "caerá", "caeremos", "caeréis", "caerán"], condicional: ["caería", "caerías", "caería", "caeríamos", "caeríais", "caerían"], presentePerfecto: ["he caído", "has caído", "ha caído", "hemos caído", "habéis caído", "han caído"], pluscuamperfecto: ["había caído", "habías caído", "había caído", "habíamos caído", "habíais caído", "habían caído"], futuroPerfecto: ["habré caído", "habrás caído", "habrá caído", "habremos caído", "habréis caído", "habrán caído"], condicionalPerfecto: ["habría caído", "habrías caído", "habría caído", "habríamos caído", "habríais caído", "habrían caído"], presenteSubjuntivo: ["caiga", "caigas", "caiga", "caigamos", "caigáis", "caigan"], imperfectoSubjuntivo: ["cayera", "cayeras", "cayera", "cayéramos", "cayerais", "cayeran"], participle: "caído", note: null },
    { inf: "conocer", en: "to know (people/places)", presente: ["conozco", "conoces", "conoce", "conocemos", "conocéis", "conocen"], preterito: ["conocí", "conociste", "conoció", "conocimos", "conocisteis", "conocieron"], imperfecto: ["conocía", "conocías", "conocía", "conocíamos", "conocíais", "conocían"], futuro: ["conoceré", "conocerás", "conocerá", "conoceremos", "conoceréis", "conocerán"], condicional: ["conocería", "conocerías", "conocería", "conoceríamos", "conoceríais", "conocerían"], presentePerfecto: ["he conocido", "has conocido", "ha conocido", "hemos conocido", "habéis conocido", "han conocido"], pluscuamperfecto: ["había conocido", "habías conocido", "había conocido", "habíamos conocido", "habíais conocido", "habían conocido"], futuroPerfecto: ["habré conocido", "habrás conocido", "habrá conocido", "habremos conocido", "habréis conocido", "habrán conocido"], condicionalPerfecto: ["habría conocido", "habrías conocido", "habría conocido", "habríamos conocido", "habríais conocido", "habrían conocido"], presenteSubjuntivo: ["conozca", "conozcas", "conozca", "conozcamos", "conozcáis", "conozcan"], imperfectoSubjuntivo: ["conociera", "conocieras", "conociera", "conociéramos", "conocierais", "conocieran"], participle: "conocido", note: null },
    { inf: "parecer", en: "to seem", presente: ["parezco", "pareces", "parece", "parecemos", "parecéis", "parecen"], preterito: ["parecí", "pareciste", "pareció", "parecimos", "parecisteis", "parecieron"], imperfecto: ["parecía", "parecías", "parecía", "parecíamos", "parecíais", "parecían"], futuro: ["pareceré", "parecerás", "parecerá", "pareceremos", "pareceréis", "parecerán"], condicional: ["parecería", "parecerías", "parecería", "pareceríamos", "pareceríais", "parecerían"], presentePerfecto: ["he parecido", "has parecido", "ha parecido", "hemos parecido", "habéis parecido", "han parecido"], pluscuamperfecto: ["había parecido", "habías parecido", "había parecido", "habíamos parecido", "habíais parecido", "habían parecido"], futuroPerfecto: ["habré parecido", "habrás parecido", "habrá parecido", "habremos parecido", "habréis parecido", "habrán parecido"], condicionalPerfecto: ["habría parecido", "habrías parecido", "habría parecido", "habríamos parecido", "habríais parecido", "habrían parecido"], presenteSubjuntivo: ["parezca", "parezcas", "parezca", "parezcamos", "parezcáis", "parezcan"], imperfectoSubjuntivo: ["pareciera", "parecieras", "pareciera", "pareciéramos", "parecierais", "parecieran"], participle: "parecido", note: null },
    { inf: "conducir", en: "to drive", presente: ["conduzco", "conduces", "conduce", "conducimos", "conducís", "conducen"], preterito: ["conduje", "condujiste", "condujo", "condujimos", "condujisteis", "condujeron"], imperfecto: ["conducía", "conducías", "conducía", "conducíamos", "conducíais", "conducían"], futuro: ["conduciré", "conducirás", "conducirá", "conduciremos", "conduciréis", "conducirán"], condicional: ["conduciría", "conducirías", "conduciría", "conduciríamos", "conduciríais", "conducirían"], presentePerfecto: ["he conducido", "has conducido", "ha conducido", "hemos conducido", "habéis conducido", "han conducido"], pluscuamperfecto: ["había conducido", "habías conducido", "había conducido", "habíamos conducido", "habíais conducido", "habían conducido"], futuroPerfecto: ["habré conducido", "habrás conducido", "habrá conducido", "habremos conducido", "habréis conducido", "habrán conducido"], condicionalPerfecto: ["habría conducido", "habrías conducido", "habría conducido", "habríamos conducido", "habríais conducido", "habrían conducido"], presenteSubjuntivo: ["conduzca", "conduzcas", "conduzca", "conduzcamos", "conduzcáis", "conduzcan"], imperfectoSubjuntivo: ["condujera", "condujeras", "condujera", "condujéramos", "condujerais", "condujeran"], participle: "conducido", note: null },
    { inf: "producir", en: "to produce", presente: ["produzco", "produces", "produce", "producimos", "producís", "producen"], preterito: ["produje", "produjiste", "produjo", "produjimos", "produjisteis", "produjeron"], imperfecto: ["producía", "producías", "producía", "producíamos", "producíais", "producían"], futuro: ["produciré", "producirás", "producirá", "produciremos", "produciréis", "producirán"], condicional: ["produciría", "producirías", "produciría", "produciríamos", "produciríais", "producirían"], presentePerfecto: ["he producido", "has producido", "ha producido", "hemos producido", "habéis producido", "han producido"], pluscuamperfecto: ["había producido", "habías producido", "había producido", "habíamos producido", "habíais producido", "habían producido"], futuroPerfecto: ["habré producido", "habrás producido", "habrá producido", "habremos producido", "habréis producido", "habrán producido"], condicionalPerfecto: ["habría producido", "habrías producido", "habría producido", "habríamos producido", "habríais producido", "habrían producido"], presenteSubjuntivo: ["produzca", "produzcas", "produzca", "produzcamos", "produzcáis", "produzcan"], imperfectoSubjuntivo: ["produjera", "produjeras", "produjera", "produjéramos", "produjerais", "produjeran"], participle: "producido", note: null },
    { inf: "traducir", en: "to translate", presente: ["traduzco", "traduces", "traduce", "traducimos", "traducís", "traducen"], preterito: ["traduje", "tradujiste", "tradujo", "tradujimos", "tradujisteis", "tradujeron"], imperfecto: ["traducía", "traducías", "traducía", "traducíamos", "traducíais", "traducían"], futuro: ["traduciré", "traducirás", "traducirá", "traduciremos", "traduciréis", "traducirán"], condicional: ["traduciría", "traducirías", "traduciría", "traduciríamos", "traduciríais", "traducirían"], presentePerfecto: ["he traducido", "has traducido", "ha traducido", "hemos traducido", "habéis traducido", "han traducido"], pluscuamperfecto: ["había traducido", "habías traducido", "había traducido", "habíamos traducido", "habíais traducido", "habían traducido"], futuroPerfecto: ["habré traducido", "habrás traducido", "habrá traducido", "habremos traducido", "habréis traducido", "habrán traducido"], condicionalPerfecto: ["habría traducido", "habrías traducido", "habría traducido", "habríamos traducido", "habríais traducido", "habrían traducido"], presenteSubjuntivo: ["traduzca", "traduzcas", "traduzca", "traduzcamos", "traduzcáis", "traduzcan"], imperfectoSubjuntivo: ["tradujera", "tradujeras", "tradujera", "tradujéramos", "tradujerais", "tradujeran"], participle: "traducido", note: null },
    { inf: "oír", en: "to hear", presente: ["oigo", "oyes", "oye", "oímos", "oís", "oyen"], preterito: ["oí", "oíste", "oyó", "oímos", "oísteis", "oyeron"], imperfecto: ["oía", "oías", "oía", "oíamos", "oíais", "oían"], futuro: ["oiré", "oirás", "oirá", "oiremos", "oiréis", "oirán"], condicional: ["oiría", "oirías", "oiría", "oiríamos", "oiríais", "oirían"], presentePerfecto: ["he oído", "has oído", "ha oído", "hemos oído", "habéis oído", "han oído"], pluscuamperfecto: ["había oído", "habías oído", "había oído", "habíamos oído", "habíais oído", "habían oído"], futuroPerfecto: ["habré oído", "habrás oído", "habrá oído", "habremos oído", "habréis oído", "habrán oído"], condicionalPerfecto: ["habría oído", "habrías oído", "habría oído", "habríamos oído", "habríais oído", "habrían oído"], presenteSubjuntivo: ["oiga", "oigas", "oiga", "oigamos", "oigáis", "oigan"], imperfectoSubjuntivo: ["oyera", "oyeras", "oyera", "oyéramos", "oyerais", "oyeran"], participle: "oído", note: null },
    { inf: "pensar", en: "to think", presente: ["pienso", "piensas", "piensa", "pensamos", "pensáis", "piensan"], preterito: ["pensé", "pensaste", "pensó", "pensamos", "pensasteis", "pensaron"], imperfecto: ["pensaba", "pensabas", "pensaba", "pensábamos", "pensabais", "pensaban"], futuro: ["pensaré", "pensarás", "pensará", "pensaremos", "pensaréis", "pensarán"], condicional: ["pensaría", "pensarías", "pensaría", "pensaríamos", "pensaríais", "pensarían"], presentePerfecto: ["he pensado", "has pensado", "ha pensado", "hemos pensado", "habéis pensado", "han pensado"], pluscuamperfecto: ["había pensado", "habías pensado", "había pensado", "habíamos pensado", "habíais pensado", "habían pensado"], futuroPerfecto: ["habré pensado", "habrás pensado", "habrá pensado", "habremos pensado", "habréis pensado", "habrán pensado"], condicionalPerfecto: ["habría pensado", "habrías pensado", "habría pensado", "habríamos pensado", "habríais pensado", "habrían pensado"], presenteSubjuntivo: ["piense", "pienses", "piense", "pensemos", "penséis", "piensen"], imperfectoSubjuntivo: ["pensara", "pensaras", "pensara", "pensáramos", "pensarais", "pensaran"], participle: "pensado", note: null },
    { inf: "cerrar", en: "to close", presente: ["cierro", "cierras", "cierra", "cerramos", "cerráis", "cierran"], preterito: ["cerré", "cerraste", "cerró", "cerramos", "cerrasteis", "cerraron"], imperfecto: ["cerraba", "cerrabas", "cerraba", "cerrábamos", "cerrabais", "cerraban"], futuro: ["cerraré", "cerrarás", "cerrará", "cerraremos", "cerraréis", "cerrarán"], condicional: ["cerraría", "cerrarías", "cerraría", "cerraríamos", "cerraríais", "cerrarían"], presentePerfecto: ["he cerrado", "has cerrado", "ha cerrado", "hemos cerrado", "habéis cerrado", "han cerrado"], pluscuamperfecto: ["había cerrado", "habías cerrado", "había cerrado", "habíamos cerrado", "habíais cerrado", "habían cerrado"], futuroPerfecto: ["habré cerrado", "habrás cerrado", "habrá cerrado", "habremos cerrado", "habréis cerrado", "habrán cerrado"], condicionalPerfecto: ["habría cerrado", "habrías cerrado", "habría cerrado", "habríamos cerrado", "habríais cerrado", "habrían cerrado"], presenteSubjuntivo: ["cierre", "cierres", "cierre", "cerremos", "cerréis", "cierren"], imperfectoSubjuntivo: ["cerrara", "cerraras", "cerrara", "cerráramos", "cerrarais", "cerraran"], participle: "cerrado", note: null },
    { inf: "empezar", en: "to start", presente: ["empiezo", "empiezas", "empieza", "empezamos", "empezáis", "empiezan"], preterito: ["empecé", "empezaste", "empezó", "empezamos", "empezasteis", "empezaron"], imperfecto: ["empezaba", "empezabas", "empezaba", "empezábamos", "empezabais", "empezaban"], futuro: ["empezaré", "empezarás", "empezará", "empezaremos", "empezaréis", "empezarán"], condicional: ["empezaría", "empezarías", "empezaría", "empezaríamos", "empezaríais", "empezarían"], presentePerfecto: ["he empezado", "has empezado", "ha empezado", "hemos empezado", "habéis empezado", "han empezado"], pluscuamperfecto: ["había empezado", "habías empezado", "había empezado", "habíamos empezado", "habíais empezado", "habían empezado"], futuroPerfecto: ["habré empezado", "habrás empezado", "habrá empezado", "habremos empezado", "habréis empezado", "habrán empezado"], condicionalPerfecto: ["habría empezado", "habrías empezado", "habría empezado", "habríamos empezado", "habríais empezado", "habrían empezado"], presenteSubjuntivo: ["empiece", "empieces", "empiece", "empecemos", "empecéis", "empiecen"], imperfectoSubjuntivo: ["empezara", "empezaras", "empezara", "empezáramos", "empezarais", "empezaran"], participle: "empezado", note: null },
    { inf: "comenzar", en: "to begin", presente: ["comienzo", "comienzas", "comienza", "comenzamos", "comenzáis", "comienzan"], preterito: ["comencé", "comenzaste", "comenzó", "comenzamos", "comenzasteis", "comenzaron"], imperfecto: ["comenzaba", "comenzabas", "comenzaba", "comenzábamos", "comenzabais", "comenzaban"], futuro: ["comenzaré", "comenzarás", "comenzará", "comenzaremos", "comenzaréis", "comenzarán"], condicional: ["comenzaría", "comenzarías", "comenzaría", "comenzaríamos", "comenzaríais", "comenzarían"], presentePerfecto: ["he comenzado", "has comenzado", "ha comenzado", "hemos comenzado", "habéis comenzado", "han comenzado"], pluscuamperfecto: ["había comenzado", "habías comenzado", "había comenzado", "habíamos comenzado", "habíais comenzado", "habían comenzado"], futuroPerfecto: ["habré comenzado", "habrás comenzado", "habrá comenzado", "habremos comenzado", "habréis comenzado", "habrán comenzado"], condicionalPerfecto: ["habría comenzado", "habrías comenzado", "habría comenzado", "habríamos comenzado", "habríais comenzado", "habrían comenzado"], presenteSubjuntivo: ["comience", "comiences", "comience", "comencemos", "comencéis", "comiencen"], imperfectoSubjuntivo: ["comenzara", "comenzaras", "comenzara", "comenzáramos", "comenzarais", "comenzaran"], participle: "comenzado", note: null },
    { inf: "entender", en: "to understand", presente: ["entiendo", "entiendes", "entiende", "entendemos", "entendéis", "entienden"], preterito: ["entendí", "entendiste", "entendió", "entendimos", "entendisteis", "entendieron"], imperfecto: ["entendía", "entendías", "entendía", "entendíamos", "entendíais", "entendían"], futuro: ["entenderé", "entenderás", "entenderá", "entenderemos", "entenderéis", "entenderán"], condicional: ["entendería", "entenderías", "entendería", "entenderíamos", "entenderíais", "entenderían"], presentePerfecto: ["he entendido", "has entendido", "ha entendido", "hemos entendido", "habéis entendido", "han entendido"], pluscuamperfecto: ["había entendido", "habías entendido", "había entendido", "habíamos entendido", "habíais entendido", "habían entendido"], futuroPerfecto: ["habré entendido", "habrás entendido", "habrá entendido", "habremos entendido", "habréis entendido", "habrán entendido"], condicionalPerfecto: ["habría entendido", "habrías entendido", "habría entendido", "habríamos entendido", "habríais entendido", "habrían entendido"], presenteSubjuntivo: ["entienda", "entiendas", "entienda", "entendamos", "entendáis", "entiendan"], imperfectoSubjuntivo: ["entendiera", "entendieras", "entendiera", "entendiéramos", "entendierais", "entendieran"], participle: "entendido", note: null },
    { inf: "perder", en: "to lose", presente: ["pierdo", "pierdes", "pierde", "perdemos", "perdéis", "pierden"], preterito: ["perdí", "perdiste", "perdió", "perdimos", "perdisteis", "perdieron"], imperfecto: ["perdía", "perdías", "perdía", "perdíamos", "perdíais", "perdían"], futuro: ["perderé", "perderás", "perderá", "perderemos", "perderéis", "perderán"], condicional: ["perdería", "perderías", "perdería", "perderíamos", "perderíais", "perderían"], presentePerfecto: ["he perdido", "has perdido", "ha perdido", "hemos perdido", "habéis perdido", "han perdido"], pluscuamperfecto: ["había perdido", "habías perdido", "había perdido", "habíamos perdido", "habíais perdido", "habían perdido"], futuroPerfecto: ["habré perdido", "habrás perdido", "habrá perdido", "habremos perdido", "habréis perdido", "habrán perdido"], condicionalPerfecto: ["habría perdido", "habrías perdido", "habría perdido", "habríamos perdido", "habríais perdido", "habrían perdido"], presenteSubjuntivo: ["pierda", "pierdas", "pierda", "perdamos", "perdáis", "pierdan"], imperfectoSubjuntivo: ["perdiera", "perdieras", "perdiera", "perdiéramos", "perdierais", "perdieran"], participle: "perdido", note: null },
    { inf: "volver", en: "to return", presente: ["vuelvo", "vuelves", "vuelve", "volvemos", "volvéis", "vuelven"], preterito: ["volví", "volviste", "volvió", "volvimos", "volvisteis", "volvieron"], imperfecto: ["volvía", "volvías", "volvía", "volvíamos", "volvíais", "volvían"], futuro: ["volveré", "volverás", "volverá", "volveremos", "volveréis", "volverán"], condicional: ["volvería", "volverías", "volvería", "volveríamos", "volveríais", "volverían"], presentePerfecto: ["he vuelto", "has vuelto", "ha vuelto", "hemos vuelto", "habéis vuelto", "han vuelto"], pluscuamperfecto: ["había vuelto", "habías vuelto", "había vuelto", "habíamos vuelto", "habíais vuelto", "habían vuelto"], futuroPerfecto: ["habré vuelto", "habrás vuelto", "habrá vuelto", "habremos vuelto", "habréis vuelto", "habrán vuelto"], condicionalPerfecto: ["habría vuelto", "habrías vuelto", "habría vuelto", "habríamos vuelto", "habríais vuelto", "habrían vuelto"], presenteSubjuntivo: ["vuelva", "vuelvas", "vuelva", "volvamos", "volváis", "vuelvan"], imperfectoSubjuntivo: ["volviera", "volvieras", "volviera", "volviéramos", "volvierais", "volvieran"], participle: "vuelto", note: null },
    { inf: "encontrar", en: "to find", presente: ["encuentro", "encuentras", "encuentra", "encontramos", "encontráis", "encuentran"], preterito: ["encontré", "encontraste", "encontró", "encontramos", "encontrasteis", "encontraron"], imperfecto: ["encontraba", "encontrabas", "encontraba", "encontrábamos", "encontrabais", "encontraban"], futuro: ["encontraré", "encontrarás", "encontrará", "encontraremos", "encontraréis", "encontrarán"], condicional: ["encontraría", "encontrarías", "encontraría", "encontraríamos", "encontraríais", "encontrarían"], presentePerfecto: ["he encontrado", "has encontrado", "ha encontrado", "hemos encontrado", "habéis encontrado", "han encontrado"], pluscuamperfecto: ["había encontrado", "habías encontrado", "había encontrado", "habíamos encontrado", "habíais encontrado", "habían encontrado"], futuroPerfecto: ["habré encontrado", "habrás encontrado", "habrá encontrado", "habremos encontrado", "habréis encontrado", "habrán encontrado"], condicionalPerfecto: ["habría encontrado", "habrías encontrado", "habría encontrado", "habríamos encontrado", "habríais encontrado", "habrían encontrado"], presenteSubjuntivo: ["encuentre", "encuentres", "encuentre", "encontremos", "encontréis", "encuentren"], imperfectoSubjuntivo: ["encontrara", "encontraras", "encontrara", "encontráramos", "encontrarais", "encontraran"], participle: "encontrado", note: null },
    { inf: "recordar", en: "to remember", presente: ["recuerdo", "recuerdas", "recuerda", "recordamos", "recordáis", "recuerdan"], preterito: ["recordé", "recordaste", "recordó", "recordamos", "recordasteis", "recordaron"], imperfecto: ["recordaba", "recordabas", "recordaba", "recordábamos", "recordabais", "recordaban"], futuro: ["recordaré", "recordarás", "recordará", "recordaremos", "recordaréis", "recordarán"], condicional: ["recordaría", "recordarías", "recordaría", "recordaríamos", "recordaríais", "recordarían"], presentePerfecto: ["he recordado", "has recordado", "ha recordado", "hemos recordado", "habéis recordado", "han recordado"], pluscuamperfecto: ["había recordado", "habías recordado", "había recordado", "habíamos recordado", "habíais recordado", "habían recordado"], futuroPerfecto: ["habré recordado", "habrás recordado", "habrá recordado", "habremos recordado", "habréis recordado", "habrán recordado"], condicionalPerfecto: ["habría recordado", "habrías recordado", "habría recordado", "habríamos recordado", "habríais recordado", "habrían recordado"], presenteSubjuntivo: ["recuerde", "recuerdes", "recuerde", "recordemos", "recordéis", "recuerden"], imperfectoSubjuntivo: ["recordara", "recordaras", "recordara", "recordáramos", "recordarais", "recordaran"], participle: "recordado", note: null },
    { inf: "contar", en: "to count / tell", presente: ["cuento", "cuentas", "cuenta", "contamos", "contáis", "cuentan"], preterito: ["conté", "contaste", "contó", "contamos", "contasteis", "contaron"], imperfecto: ["contaba", "contabas", "contaba", "contábamos", "contabais", "contaban"], futuro: ["contaré", "contarás", "contará", "contaremos", "contaréis", "contarán"], condicional: ["contaría", "contarías", "contaría", "contaríamos", "contaríais", "contarían"], presentePerfecto: ["he contado", "has contado", "ha contado", "hemos contado", "habéis contado", "han contado"], pluscuamperfecto: ["había contado", "habías contado", "había contado", "habíamos contado", "habíais contado", "habían contado"], futuroPerfecto: ["habré contado", "habrás contado", "habrá contado", "habremos contado", "habréis contado", "habrán contado"], condicionalPerfecto: ["habría contado", "habrías contado", "habría contado", "habríamos contado", "habríais contado", "habrían contado"], presenteSubjuntivo: ["cuente", "cuentes", "cuente", "contemos", "contéis", "cuenten"], imperfectoSubjuntivo: ["contara", "contaras", "contara", "contáramos", "contarais", "contaran"], participle: "contado", note: null },
    { inf: "mostrar", en: "to show", presente: ["muestro", "muestras", "muestra", "mostramos", "mostráis", "muestran"], preterito: ["mostré", "mostraste", "mostró", "mostramos", "mostrasteis", "mostraron"], imperfecto: ["mostraba", "mostrabas", "mostraba", "mostrábamos", "mostrabais", "mostraban"], futuro: ["mostraré", "mostrarás", "mostrará", "mostraremos", "mostraréis", "mostrarán"], condicional: ["mostraría", "mostrarías", "mostraría", "mostraríamos", "mostraríais", "mostrarían"], presentePerfecto: ["he mostrado", "has mostrado", "ha mostrado", "hemos mostrado", "habéis mostrado", "han mostrado"], pluscuamperfecto: ["había mostrado", "habías mostrado", "había mostrado", "habíamos mostrado", "habíais mostrado", "habían mostrado"], futuroPerfecto: ["habré mostrado", "habrás mostrado", "habrá mostrado", "habremos mostrado", "habréis mostrado", "habrán mostrado"], condicionalPerfecto: ["habría mostrado", "habrías mostrado", "habría mostrado", "habríamos mostrado", "habríais mostrado", "habrían mostrado"], presenteSubjuntivo: ["muestre", "muestres", "muestre", "mostremos", "mostréis", "muestren"], imperfectoSubjuntivo: ["mostrara", "mostraras", "mostrara", "mostráramos", "mostrarais", "mostraran"], participle: "mostrado", note: null },
    { inf: "jugar", en: "to play", presente: ["juego", "juegas", "juega", "jugamos", "jugáis", "juegan"], preterito: ["jugué", "jugaste", "jugó", "jugamos", "jugasteis", "jugaron"], imperfecto: ["jugaba", "jugabas", "jugaba", "jugábamos", "jugabais", "jugaban"], futuro: ["jugaré", "jugarás", "jugará", "jugaremos", "jugaréis", "jugarán"], condicional: ["jugaría", "jugarías", "jugaría", "jugaríamos", "jugaríais", "jugarían"], presentePerfecto: ["he jugado", "has jugado", "ha jugado", "hemos jugado", "habéis jugado", "han jugado"], pluscuamperfecto: ["había jugado", "habías jugado", "había jugado", "habíamos jugado", "habíais jugado", "habían jugado"], futuroPerfecto: ["habré jugado", "habrás jugado", "habrá jugado", "habremos jugado", "habréis jugado", "habrán jugado"], condicionalPerfecto: ["habría jugado", "habrías jugado", "habría jugado", "habríamos jugado", "habríais jugado", "habrían jugado"], presenteSubjuntivo: ["juegue", "juegues", "juegue", "juguemos", "juguéis", "jueguen"], imperfectoSubjuntivo: ["jugara", "jugaras", "jugara", "jugáramos", "jugarais", "jugaran"], participle: "jugado", note: null },
    { inf: "dormir", en: "to sleep", presente: ["duermo", "duermes", "duerme", "dormimos", "dormís", "duermen"], preterito: ["dormí", "dormiste", "durmió", "dormimos", "dormisteis", "durmieron"], imperfecto: ["dormía", "dormías", "dormía", "dormíamos", "dormíais", "dormían"], futuro: ["dormiré", "dormirás", "dormirá", "dormiremos", "dormiréis", "dormirán"], condicional: ["dormiría", "dormirías", "dormiría", "dormiríamos", "dormiríais", "dormirían"], presentePerfecto: ["he dormido", "has dormido", "ha dormido", "hemos dormido", "habéis dormido", "han dormido"], pluscuamperfecto: ["había dormido", "habías dormido", "había dormido", "habíamos dormido", "habíais dormido", "habían dormido"], futuroPerfecto: ["habré dormido", "habrás dormido", "habrá dormido", "habremos dormido", "habréis dormido", "habrán dormido"], condicionalPerfecto: ["habría dormido", "habrías dormido", "habría dormido", "habríamos dormido", "habríais dormido", "habrían dormido"], presenteSubjuntivo: ["duerma", "duermas", "duerma", "durmamos", "durmáis", "duerman"], imperfectoSubjuntivo: ["durmiera", "durmieras", "durmiera", "durmiéramos", "durmierais", "durmieran"], participle: "dormido", note: null },
    { inf: "morir", en: "to die", presente: ["muero", "mueres", "muere", "morimos", "morís", "mueren"], preterito: ["morí", "moriste", "murió", "morimos", "moristeis", "murieron"], imperfecto: ["moría", "morías", "moría", "moríamos", "moríais", "morían"], futuro: ["moriré", "morirás", "morirá", "moriremos", "moriréis", "morirán"], condicional: ["moriría", "morirías", "moriría", "moriríamos", "moriríais", "morirían"], presentePerfecto: ["he muerto", "has muerto", "ha muerto", "hemos muerto", "habéis muerto", "han muerto"], pluscuamperfecto: ["había muerto", "habías muerto", "había muerto", "habíamos muerto", "habíais muerto", "habían muerto"], futuroPerfecto: ["habré muerto", "habrás muerto", "habrá muerto", "habremos muerto", "habréis muerto", "habrán muerto"], condicionalPerfecto: ["habría muerto", "habrías muerto", "habría muerto", "habríamos muerto", "habríais muerto", "habrían muerto"], presenteSubjuntivo: ["muera", "mueras", "muera", "muramos", "muráis", "mueran"], imperfectoSubjuntivo: ["muriera", "murieras", "muriera", "muriéramos", "murierais", "murieran"], participle: "muerto", note: null },
    { inf: "sentir", en: "to feel", presente: ["siento", "sientes", "siente", "sentimos", "sentís", "sienten"], preterito: ["sentí", "sentiste", "sintió", "sentimos", "sentisteis", "sintieron"], imperfecto: ["sentía", "sentías", "sentía", "sentíamos", "sentíais", "sentían"], futuro: ["sentiré", "sentirás", "sentirá", "sentiremos", "sentiréis", "sentirán"], condicional: ["sentiría", "sentirías", "sentiría", "sentiríamos", "sentiríais", "sentirían"], presentePerfecto: ["he sentido", "has sentido", "ha sentido", "hemos sentido", "habéis sentido", "han sentido"], pluscuamperfecto: ["había sentido", "habías sentido", "había sentido", "habíamos sentido", "habíais sentido", "habían sentido"], futuroPerfecto: ["habré sentido", "habrás sentido", "habrá sentido", "habremos sentido", "habréis sentido", "habrán sentido"], condicionalPerfecto: ["habría sentido", "habrías sentido", "habría sentido", "habríamos sentido", "habríais sentido", "habrían sentido"], presenteSubjuntivo: ["sienta", "sientas", "sienta", "sintamos", "sintáis", "sientan"], imperfectoSubjuntivo: ["sintiera", "sintieras", "sintiera", "sintiéramos", "sintierais", "sintieran"], participle: "sentido", note: null },
    { inf: "preferir", en: "to prefer", presente: ["prefiero", "prefieres", "prefiere", "preferimos", "preferís", "prefieren"], preterito: ["preferí", "preferiste", "prefirió", "preferimos", "preferisteis", "prefirieron"], imperfecto: ["prefería", "preferías", "prefería", "preferíamos", "preferíais", "preferían"], futuro: ["preferiré", "preferirás", "preferirá", "preferiremos", "preferiréis", "preferirán"], condicional: ["preferiría", "preferirías", "preferiría", "preferiríamos", "preferiríais", "preferirían"], presentePerfecto: ["he preferido", "has preferido", "ha preferido", "hemos preferido", "habéis preferido", "han preferido"], pluscuamperfecto: ["había preferido", "habías preferido", "había preferido", "habíamos preferido", "habíais preferido", "habían preferido"], futuroPerfecto: ["habré preferido", "habrás preferido", "habrá preferido", "habremos preferido", "habréis preferido", "habrán preferido"], condicionalPerfecto: ["habría preferido", "habrías preferido", "habría preferido", "habríamos preferido", "habríais preferido", "habrían preferido"], presenteSubjuntivo: ["prefiera", "prefieras", "prefiera", "prefiramos", "prefiráis", "prefieran"], imperfectoSubjuntivo: ["prefiriera", "prefirieras", "prefiriera", "prefiriéramos", "prefirierais", "prefirieran"], participle: "preferido", note: null },
    { inf: "pedir", en: "to ask for", presente: ["pido", "pides", "pide", "pedimos", "pedís", "piden"], preterito: ["pedí", "pediste", "pidió", "pedimos", "pedisteis", "pidieron"], imperfecto: ["pedía", "pedías", "pedía", "pedíamos", "pedíais", "pedían"], futuro: ["pediré", "pedirás", "pedirá", "pediremos", "pediréis", "pedirán"], condicional: ["pediría", "pedirías", "pediría", "pediríamos", "pediríais", "pedirían"], presentePerfecto: ["he pedido", "has pedido", "ha pedido", "hemos pedido", "habéis pedido", "han pedido"], pluscuamperfecto: ["había pedido", "habías pedido", "había pedido", "habíamos pedido", "habíais pedido", "habían pedido"], futuroPerfecto: ["habré pedido", "habrás pedido", "habrá pedido", "habremos pedido", "habréis pedido", "habrán pedido"], condicionalPerfecto: ["habría pedido", "habrías pedido", "habría pedido", "habríamos pedido", "habríais pedido", "habrían pedido"], presenteSubjuntivo: ["pida", "pidas", "pida", "pidamos", "pidáis", "pidan"], imperfectoSubjuntivo: ["pidiera", "pidieras", "pidiera", "pidiéramos", "pidierais", "pidieran"], participle: "pedido", note: null },
    { inf: "seguir", en: "to follow / continue", presente: ["sigo", "sigues", "sigue", "seguimos", "seguís", "siguen"], preterito: ["seguí", "seguiste", "siguió", "seguimos", "seguisteis", "siguieron"], imperfecto: ["seguía", "seguías", "seguía", "seguíamos", "seguíais", "seguían"], futuro: ["seguiré", "seguirás", "seguirá", "seguiremos", "seguiréis", "seguirán"], condicional: ["seguiría", "seguirías", "seguiría", "seguiríamos", "seguiríais", "seguirían"], presentePerfecto: ["he seguido", "has seguido", "ha seguido", "hemos seguido", "habéis seguido", "han seguido"], pluscuamperfecto: ["había seguido", "habías seguido", "había seguido", "habíamos seguido", "habíais seguido", "habían seguido"], futuroPerfecto: ["habré seguido", "habrás seguido", "habrá seguido", "habremos seguido", "habréis seguido", "habrán seguido"], condicionalPerfecto: ["habría seguido", "habrías seguido", "habría seguido", "habríamos seguido", "habríais seguido", "habrían seguido"], presenteSubjuntivo: ["siga", "sigas", "siga", "sigamos", "sigáis", "sigan"], imperfectoSubjuntivo: ["siguiera", "siguieras", "siguiera", "siguiéramos", "siguierais", "siguieran"], participle: "seguido", note: null },
    { inf: "servir", en: "to serve", presente: ["sirvo", "sirves", "sirve", "servimos", "servís", "sirven"], preterito: ["serví", "serviste", "sirvió", "servimos", "servisteis", "sirvieron"], imperfecto: ["servía", "servías", "servía", "servíamos", "servíais", "servían"], futuro: ["serviré", "servirás", "servirá", "serviremos", "serviréis", "servirán"], condicional: ["serviría", "servirías", "serviría", "serviríamos", "serviríais", "servirían"], presentePerfecto: ["he servido", "has servido", "ha servido", "hemos servido", "habéis servido", "han servido"], pluscuamperfecto: ["había servido", "habías servido", "había servido", "habíamos servido", "habíais servido", "habían servido"], futuroPerfecto: ["habré servido", "habrás servido", "habrá servido", "habremos servido", "habréis servido", "habrán servido"], condicionalPerfecto: ["habría servido", "habrías servido", "habría servido", "habríamos servido", "habríais servido", "habrían servido"], presenteSubjuntivo: ["sirva", "sirvas", "sirva", "sirvamos", "sirváis", "sirvan"], imperfectoSubjuntivo: ["sirviera", "sirvieras", "sirviera", "sirviéramos", "sirvierais", "sirvieran"], participle: "servido", note: null },
    { inf: "repetir", en: "to repeat", presente: ["repito", "repites", "repite", "repetimos", "repetís", "repiten"], preterito: ["repetí", "repetiste", "repitió", "repetimos", "repetisteis", "repitieron"], imperfecto: ["repetía", "repetías", "repetía", "repetíamos", "repetíais", "repetían"], futuro: ["repetiré", "repetirás", "repetirá", "repetiremos", "repetiréis", "repetirán"], condicional: ["repetiría", "repetirías", "repetiría", "repetiríamos", "repetiríais", "repetirían"], presentePerfecto: ["he repetido", "has repetido", "ha repetido", "hemos repetido", "habéis repetido", "han repetido"], pluscuamperfecto: ["había repetido", "habías repetido", "había repetido", "habíamos repetido", "habíais repetido", "habían repetido"], futuroPerfecto: ["habré repetido", "habrás repetido", "habrá repetido", "habremos repetido", "habréis repetido", "habrán repetido"], condicionalPerfecto: ["habría repetido", "habrías repetido", "habría repetido", "habríamos repetido", "habríais repetido", "habrían repetido"], presenteSubjuntivo: ["repita", "repitas", "repita", "repitamos", "repitáis", "repitan"], imperfectoSubjuntivo: ["repitiera", "repitieras", "repitiera", "repitiéramos", "repitierais", "repitieran"], participle: "repetido", note: null },
    { inf: "vestir", en: "to dress", presente: ["visto", "vistes", "viste", "vestimos", "vestís", "visten"], preterito: ["vestí", "vestiste", "vistió", "vestimos", "vestisteis", "vistieron"], imperfecto: ["vestía", "vestías", "vestía", "vestíamos", "vestíais", "vestían"], futuro: ["vestiré", "vestirás", "vestirá", "vestiremos", "vestiréis", "vestirán"], condicional: ["vestiría", "vestirías", "vestiría", "vestiríamos", "vestiríais", "vestirían"], presentePerfecto: ["he vestido", "has vestido", "ha vestido", "hemos vestido", "habéis vestido", "han vestido"], pluscuamperfecto: ["había vestido", "habías vestido", "había vestido", "habíamos vestido", "habíais vestido", "habían vestido"], futuroPerfecto: ["habré vestido", "habrás vestido", "habrá vestido", "habremos vestido", "habréis vestido", "habrán vestido"], condicionalPerfecto: ["habría vestido", "habrías vestido", "habría vestido", "habríamos vestido", "habríais vestido", "habrían vestido"], presenteSubjuntivo: ["vista", "vistas", "vista", "vistamos", "vistáis", "vistan"], imperfectoSubjuntivo: ["vistiera", "vistieras", "vistiera", "vistiéramos", "vistierais", "vistieran"], participle: "vestido", note: null },
    { inf: "buscar", en: "to look for", presente: ["busco", "buscas", "busca", "buscamos", "buscáis", "buscan"], preterito: ["busqué", "buscaste", "buscó", "buscamos", "buscasteis", "buscaron"], imperfecto: ["buscaba", "buscabas", "buscaba", "buscábamos", "buscabais", "buscaban"], futuro: ["buscaré", "buscarás", "buscará", "buscaremos", "buscaréis", "buscarán"], condicional: ["buscaría", "buscarías", "buscaría", "buscaríamos", "buscaríais", "buscarían"], presentePerfecto: ["he buscado", "has buscado", "ha buscado", "hemos buscado", "habéis buscado", "han buscado"], pluscuamperfecto: ["había buscado", "habías buscado", "había buscado", "habíamos buscado", "habíais buscado", "habían buscado"], futuroPerfecto: ["habré buscado", "habrás buscado", "habrá buscado", "habremos buscado", "habréis buscado", "habrán buscado"], condicionalPerfecto: ["habría buscado", "habrías buscado", "habría buscado", "habríamos buscado", "habríais buscado", "habrían buscado"], presenteSubjuntivo: ["busque", "busques", "busque", "busquemos", "busquéis", "busquen"], imperfectoSubjuntivo: ["buscara", "buscaras", "buscara", "buscáramos", "buscarais", "buscaran"], participle: "buscado", note: null },
    { inf: "llegar", en: "to arrive", presente: ["llego", "llegas", "llega", "llegamos", "llegáis", "llegan"], preterito: ["llegué", "llegaste", "llegó", "llegamos", "llegasteis", "llegaron"], imperfecto: ["llegaba", "llegabas", "llegaba", "llegábamos", "llegabais", "llegaban"], futuro: ["llegaré", "llegarás", "llegará", "llegaremos", "llegaréis", "llegarán"], condicional: ["llegaría", "llegarías", "llegaría", "llegaríamos", "llegaríais", "llegarían"], presentePerfecto: ["he llegado", "has llegado", "ha llegado", "hemos llegado", "habéis llegado", "han llegado"], pluscuamperfecto: ["había llegado", "habías llegado", "había llegado", "habíamos llegado", "habíais llegado", "habían llegado"], futuroPerfecto: ["habré llegado", "habrás llegado", "habrá llegado", "habremos llegado", "habréis llegado", "habrán llegado"], condicionalPerfecto: ["habría llegado", "habrías llegado", "habría llegado", "habríamos llegado", "habríais llegado", "habrían llegado"], presenteSubjuntivo: ["llegue", "llegues", "llegue", "lleguemos", "lleguéis", "lleguen"], imperfectoSubjuntivo: ["llegara", "llegaras", "llegara", "llegáramos", "llegarais", "llegaran"], participle: "llegado", note: null },
    { inf: "pagar", en: "to pay", presente: ["pago", "pagas", "paga", "pagamos", "pagáis", "pagan"], preterito: ["pagué", "pagaste", "pagó", "pagamos", "pagasteis", "pagaron"], imperfecto: ["pagaba", "pagabas", "pagaba", "pagábamos", "pagabais", "pagaban"], futuro: ["pagaré", "pagarás", "pagará", "pagaremos", "pagaréis", "pagarán"], condicional: ["pagaría", "pagarías", "pagaría", "pagaríamos", "pagaríais", "pagarían"], presentePerfecto: ["he pagado", "has pagado", "ha pagado", "hemos pagado", "habéis pagado", "han pagado"], pluscuamperfecto: ["había pagado", "habías pagado", "había pagado", "habíamos pagado", "habíais pagado", "habían pagado"], futuroPerfecto: ["habré pagado", "habrás pagado", "habrá pagado", "habremos pagado", "habréis pagado", "habrán pagado"], condicionalPerfecto: ["habría pagado", "habrías pagado", "habría pagado", "habríamos pagado", "habríais pagado", "habrían pagado"], presenteSubjuntivo: ["pague", "pagues", "pague", "paguemos", "paguéis", "paguen"], imperfectoSubjuntivo: ["pagara", "pagaras", "pagara", "pagáramos", "pagarais", "pagaran"], participle: "pagado", note: null },
    { inf: "tocar", en: "to touch / play (an instrument)", presente: ["toco", "tocas", "toca", "tocamos", "tocáis", "tocan"], preterito: ["toqué", "tocaste", "tocó", "tocamos", "tocasteis", "tocaron"], imperfecto: ["tocaba", "tocabas", "tocaba", "tocábamos", "tocabais", "tocaban"], futuro: ["tocaré", "tocarás", "tocará", "tocaremos", "tocaréis", "tocarán"], condicional: ["tocaría", "tocarías", "tocaría", "tocaríamos", "tocaríais", "tocarían"], presentePerfecto: ["he tocado", "has tocado", "ha tocado", "hemos tocado", "habéis tocado", "han tocado"], pluscuamperfecto: ["había tocado", "habías tocado", "había tocado", "habíamos tocado", "habíais tocado", "habían tocado"], futuroPerfecto: ["habré tocado", "habrás tocado", "habrá tocado", "habremos tocado", "habréis tocado", "habrán tocado"], condicionalPerfecto: ["habría tocado", "habrías tocado", "habría tocado", "habríamos tocado", "habríais tocado", "habrían tocado"], presenteSubjuntivo: ["toque", "toques", "toque", "toquemos", "toquéis", "toquen"], imperfectoSubjuntivo: ["tocara", "tocaras", "tocara", "tocáramos", "tocarais", "tocaran"], participle: "tocado", note: null },
    { inf: "sacar", en: "to take out", presente: ["saco", "sacas", "saca", "sacamos", "sacáis", "sacan"], preterito: ["saqué", "sacaste", "sacó", "sacamos", "sacasteis", "sacaron"], imperfecto: ["sacaba", "sacabas", "sacaba", "sacábamos", "sacabais", "sacaban"], futuro: ["sacaré", "sacarás", "sacará", "sacaremos", "sacaréis", "sacarán"], condicional: ["sacaría", "sacarías", "sacaría", "sacaríamos", "sacaríais", "sacarían"], presentePerfecto: ["he sacado", "has sacado", "ha sacado", "hemos sacado", "habéis sacado", "han sacado"], pluscuamperfecto: ["había sacado", "habías sacado", "había sacado", "habíamos sacado", "habíais sacado", "habían sacado"], futuroPerfecto: ["habré sacado", "habrás sacado", "habrá sacado", "habremos sacado", "habréis sacado", "habrán sacado"], condicionalPerfecto: ["habría sacado", "habrías sacado", "habría sacado", "habríamos sacado", "habríais sacado", "habrían sacado"], presenteSubjuntivo: ["saque", "saques", "saque", "saquemos", "saquéis", "saquen"], imperfectoSubjuntivo: ["sacara", "sacaras", "sacara", "sacáramos", "sacarais", "sacaran"], participle: "sacado", note: null },
    { inf: "explicar", en: "to explain", presente: ["explico", "explicas", "explica", "explicamos", "explicáis", "explican"], preterito: ["expliqué", "explicaste", "explicó", "explicamos", "explicasteis", "explicaron"], imperfecto: ["explicaba", "explicabas", "explicaba", "explicábamos", "explicabais", "explicaban"], futuro: ["explicaré", "explicarás", "explicará", "explicaremos", "explicaréis", "explicarán"], condicional: ["explicaría", "explicarías", "explicaría", "explicaríamos", "explicaríais", "explicarían"], presentePerfecto: ["he explicado", "has explicado", "ha explicado", "hemos explicado", "habéis explicado", "han explicado"], pluscuamperfecto: ["había explicado", "habías explicado", "había explicado", "habíamos explicado", "habíais explicado", "habían explicado"], futuroPerfecto: ["habré explicado", "habrás explicado", "habrá explicado", "habremos explicado", "habréis explicado", "habrán explicado"], condicionalPerfecto: ["habría explicado", "habrías explicado", "habría explicado", "habríamos explicado", "habríais explicado", "habrían explicado"], presenteSubjuntivo: ["explique", "expliques", "explique", "expliquemos", "expliquéis", "expliquen"], imperfectoSubjuntivo: ["explicara", "explicaras", "explicara", "explicáramos", "explicarais", "explicaran"], participle: "explicado", note: null },
    { inf: "practicar", en: "to practice", presente: ["practico", "practicas", "practica", "practicamos", "practicáis", "practican"], preterito: ["practiqué", "practicaste", "practicó", "practicamos", "practicasteis", "practicaron"], imperfecto: ["practicaba", "practicabas", "practicaba", "practicábamos", "practicabais", "practicaban"], futuro: ["practicaré", "practicarás", "practicará", "practicaremos", "practicaréis", "practicarán"], condicional: ["practicaría", "practicarías", "practicaría", "practicaríamos", "practicaríais", "practicarían"], presentePerfecto: ["he practicado", "has practicado", "ha practicado", "hemos practicado", "habéis practicado", "han practicado"], pluscuamperfecto: ["había practicado", "habías practicado", "había practicado", "habíamos practicado", "habíais practicado", "habían practicado"], futuroPerfecto: ["habré practicado", "habrás practicado", "habrá practicado", "habremos practicado", "habréis practicado", "habrán practicado"], condicionalPerfecto: ["habría practicado", "habrías practicado", "habría practicado", "habríamos practicado", "habríais practicado", "habrían practicado"], presenteSubjuntivo: ["practique", "practiques", "practique", "practiquemos", "practiquéis", "practiquen"], imperfectoSubjuntivo: ["practicara", "practicaras", "practicara", "practicáramos", "practicarais", "practicaran"], participle: "practicado", note: null },
    { inf: "leer", en: "to read", presente: ["leo", "lees", "lee", "leemos", "leéis", "leen"], preterito: ["leí", "leíste", "leyó", "leímos", "leísteis", "leyeron"], imperfecto: ["leía", "leías", "leía", "leíamos", "leíais", "leían"], futuro: ["leeré", "leerás", "leerá", "leeremos", "leeréis", "leerán"], condicional: ["leería", "leerías", "leería", "leeríamos", "leeríais", "leerían"], presentePerfecto: ["he leído", "has leído", "ha leído", "hemos leído", "habéis leído", "han leído"], pluscuamperfecto: ["había leído", "habías leído", "había leído", "habíamos leído", "habíais leído", "habían leído"], futuroPerfecto: ["habré leído", "habrás leído", "habrá leído", "habremos leído", "habréis leído", "habrán leído"], condicionalPerfecto: ["habría leído", "habrías leído", "habría leído", "habríamos leído", "habríais leído", "habrían leído"], presenteSubjuntivo: ["lea", "leas", "lea", "leamos", "leáis", "lean"], imperfectoSubjuntivo: ["leyera", "leyeras", "leyera", "leyéramos", "leyerais", "leyeran"], participle: "leído", note: null },
    { inf: "creer", en: "to believe", presente: ["creo", "crees", "cree", "creemos", "creéis", "creen"], preterito: ["creí", "creíste", "creyó", "creímos", "creísteis", "creyeron"], imperfecto: ["creía", "creías", "creía", "creíamos", "creíais", "creían"], futuro: ["creeré", "creerás", "creerá", "creeremos", "creeréis", "creerán"], condicional: ["creería", "creerías", "creería", "creeríamos", "creeríais", "creerían"], presentePerfecto: ["he creído", "has creído", "ha creído", "hemos creído", "habéis creído", "han creído"], pluscuamperfecto: ["había creído", "habías creído", "había creído", "habíamos creído", "habíais creído", "habían creído"], futuroPerfecto: ["habré creído", "habrás creído", "habrá creído", "habremos creído", "habréis creído", "habrán creído"], condicionalPerfecto: ["habría creído", "habrías creído", "habría creído", "habríamos creído", "habríais creído", "habrían creído"], presenteSubjuntivo: ["crea", "creas", "crea", "creamos", "creáis", "crean"], imperfectoSubjuntivo: ["creyera", "creyeras", "creyera", "creyéramos", "creyerais", "creyeran"], participle: "creído", note: null },
    { inf: "construir", en: "to build", presente: ["construyo", "construyes", "construye", "construimos", "construís", "construyen"], preterito: ["construí", "construiste", "construyó", "construimos", "construisteis", "construyeron"], imperfecto: ["construía", "construías", "construía", "construíamos", "construíais", "construían"], futuro: ["construiré", "construirás", "construirá", "construiremos", "construiréis", "construirán"], condicional: ["construiría", "construirías", "construiría", "construiríamos", "construiríais", "construirían"], presentePerfecto: ["he construido", "has construido", "ha construido", "hemos construido", "habéis construido", "han construido"], pluscuamperfecto: ["había construido", "habías construido", "había construido", "habíamos construido", "habíais construido", "habían construido"], futuroPerfecto: ["habré construido", "habrás construido", "habrá construido", "habremos construido", "habréis construido", "habrán construido"], condicionalPerfecto: ["habría construido", "habrías construido", "habría construido", "habríamos construido", "habríais construido", "habrían construido"], presenteSubjuntivo: ["construya", "construyas", "construya", "construyamos", "construyáis", "construyan"], imperfectoSubjuntivo: ["construyera", "construyeras", "construyera", "construyéramos", "construyerais", "construyeran"], participle: "construido", note: null },
    { inf: "hablar", en: "to speak", presente: ["hablo", "hablas", "habla", "hablamos", "habláis", "hablan"], preterito: ["hablé", "hablaste", "habló", "hablamos", "hablasteis", "hablaron"], imperfecto: ["hablaba", "hablabas", "hablaba", "hablábamos", "hablabais", "hablaban"], futuro: ["hablaré", "hablarás", "hablará", "hablaremos", "hablaréis", "hablarán"], condicional: ["hablaría", "hablarías", "hablaría", "hablaríamos", "hablaríais", "hablarían"], presentePerfecto: ["he hablado", "has hablado", "ha hablado", "hemos hablado", "habéis hablado", "han hablado"], pluscuamperfecto: ["había hablado", "habías hablado", "había hablado", "habíamos hablado", "habíais hablado", "habían hablado"], futuroPerfecto: ["habré hablado", "habrás hablado", "habrá hablado", "habremos hablado", "habréis hablado", "habrán hablado"], condicionalPerfecto: ["habría hablado", "habrías hablado", "habría hablado", "habríamos hablado", "habríais hablado", "habrían hablado"], presenteSubjuntivo: ["hable", "hables", "hable", "hablemos", "habléis", "hablen"], imperfectoSubjuntivo: ["hablara", "hablaras", "hablara", "habláramos", "hablarais", "hablaran"], participle: "hablado", note: null },
    { inf: "comer", en: "to eat", presente: ["como", "comes", "come", "comemos", "coméis", "comen"], preterito: ["comí", "comiste", "comió", "comimos", "comisteis", "comieron"], imperfecto: ["comía", "comías", "comía", "comíamos", "comíais", "comían"], futuro: ["comeré", "comerás", "comerá", "comeremos", "comeréis", "comerán"], condicional: ["comería", "comerías", "comería", "comeríamos", "comeríais", "comerían"], presentePerfecto: ["he comido", "has comido", "ha comido", "hemos comido", "habéis comido", "han comido"], pluscuamperfecto: ["había comido", "habías comido", "había comido", "habíamos comido", "habíais comido", "habían comido"], futuroPerfecto: ["habré comido", "habrás comido", "habrá comido", "habremos comido", "habréis comido", "habrán comido"], condicionalPerfecto: ["habría comido", "habrías comido", "habría comido", "habríamos comido", "habríais comido", "habrían comido"], presenteSubjuntivo: ["coma", "comas", "coma", "comamos", "comáis", "coman"], imperfectoSubjuntivo: ["comiera", "comieras", "comiera", "comiéramos", "comierais", "comieran"], participle: "comido", note: null },
    { inf: "vivir", en: "to live", presente: ["vivo", "vives", "vive", "vivimos", "vivís", "viven"], preterito: ["viví", "viviste", "vivió", "vivimos", "vivisteis", "vivieron"], imperfecto: ["vivía", "vivías", "vivía", "vivíamos", "vivíais", "vivían"], futuro: ["viviré", "vivirás", "vivirá", "viviremos", "viviréis", "vivirán"], condicional: ["viviría", "vivirías", "viviría", "viviríamos", "viviríais", "vivirían"], presentePerfecto: ["he vivido", "has vivido", "ha vivido", "hemos vivido", "habéis vivido", "han vivido"], pluscuamperfecto: ["había vivido", "habías vivido", "había vivido", "habíamos vivido", "habíais vivido", "habían vivido"], futuroPerfecto: ["habré vivido", "habrás vivido", "habrá vivido", "habremos vivido", "habréis vivido", "habrán vivido"], condicionalPerfecto: ["habría vivido", "habrías vivido", "habría vivido", "habríamos vivido", "habríais vivido", "habrían vivido"], presenteSubjuntivo: ["viva", "vivas", "viva", "vivamos", "viváis", "vivan"], imperfectoSubjuntivo: ["viviera", "vivieras", "viviera", "viviéramos", "vivierais", "vivieran"], participle: "vivido", note: null },
    { inf: "trabajar", en: "to work", presente: ["trabajo", "trabajas", "trabaja", "trabajamos", "trabajáis", "trabajan"], preterito: ["trabajé", "trabajaste", "trabajó", "trabajamos", "trabajasteis", "trabajaron"], imperfecto: ["trabajaba", "trabajabas", "trabajaba", "trabajábamos", "trabajabais", "trabajaban"], futuro: ["trabajaré", "trabajarás", "trabajará", "trabajaremos", "trabajaréis", "trabajarán"], condicional: ["trabajaría", "trabajarías", "trabajaría", "trabajaríamos", "trabajaríais", "trabajarían"], presentePerfecto: ["he trabajado", "has trabajado", "ha trabajado", "hemos trabajado", "habéis trabajado", "han trabajado"], pluscuamperfecto: ["había trabajado", "habías trabajado", "había trabajado", "habíamos trabajado", "habíais trabajado", "habían trabajado"], futuroPerfecto: ["habré trabajado", "habrás trabajado", "habrá trabajado", "habremos trabajado", "habréis trabajado", "habrán trabajado"], condicionalPerfecto: ["habría trabajado", "habrías trabajado", "habría trabajado", "habríamos trabajado", "habríais trabajado", "habrían trabajado"], presenteSubjuntivo: ["trabaje", "trabajes", "trabaje", "trabajemos", "trabajéis", "trabajen"], imperfectoSubjuntivo: ["trabajara", "trabajaras", "trabajara", "trabajáramos", "trabajarais", "trabajaran"], participle: "trabajado", note: null },
    { inf: "estudiar", en: "to study", presente: ["estudio", "estudias", "estudia", "estudiamos", "estudiáis", "estudian"], preterito: ["estudié", "estudiaste", "estudió", "estudiamos", "estudiasteis", "estudiaron"], imperfecto: ["estudiaba", "estudiabas", "estudiaba", "estudiábamos", "estudiabais", "estudiaban"], futuro: ["estudiaré", "estudiarás", "estudiará", "estudiaremos", "estudiaréis", "estudiarán"], condicional: ["estudiaría", "estudiarías", "estudiaría", "estudiaríamos", "estudiaríais", "estudiarían"], presentePerfecto: ["he estudiado", "has estudiado", "ha estudiado", "hemos estudiado", "habéis estudiado", "han estudiado"], pluscuamperfecto: ["había estudiado", "habías estudiado", "había estudiado", "habíamos estudiado", "habíais estudiado", "habían estudiado"], futuroPerfecto: ["habré estudiado", "habrás estudiado", "habrá estudiado", "habremos estudiado", "habréis estudiado", "habrán estudiado"], condicionalPerfecto: ["habría estudiado", "habrías estudiado", "habría estudiado", "habríamos estudiado", "habríais estudiado", "habrían estudiado"], presenteSubjuntivo: ["estudie", "estudies", "estudie", "estudiemos", "estudiéis", "estudien"], imperfectoSubjuntivo: ["estudiara", "estudiaras", "estudiara", "estudiáramos", "estudiarais", "estudiaran"], participle: "estudiado", note: null },
    { inf: "escribir", en: "to write", presente: ["escribo", "escribes", "escribe", "escribimos", "escribís", "escriben"], preterito: ["escribí", "escribiste", "escribió", "escribimos", "escribisteis", "escribieron"], imperfecto: ["escribía", "escribías", "escribía", "escribíamos", "escribíais", "escribían"], futuro: ["escribiré", "escribirás", "escribirá", "escribiremos", "escribiréis", "escribirán"], condicional: ["escribiría", "escribirías", "escribiría", "escribiríamos", "escribiríais", "escribirían"], presentePerfecto: ["he escrito", "has escrito", "ha escrito", "hemos escrito", "habéis escrito", "han escrito"], pluscuamperfecto: ["había escrito", "habías escrito", "había escrito", "habíamos escrito", "habíais escrito", "habían escrito"], futuroPerfecto: ["habré escrito", "habrás escrito", "habrá escrito", "habremos escrito", "habréis escrito", "habrán escrito"], condicionalPerfecto: ["habría escrito", "habrías escrito", "habría escrito", "habríamos escrito", "habríais escrito", "habrían escrito"], presenteSubjuntivo: ["escriba", "escribas", "escriba", "escribamos", "escribáis", "escriban"], imperfectoSubjuntivo: ["escribiera", "escribieras", "escribiera", "escribiéramos", "escribierais", "escribieran"], participle: "escrito", note: null },
    { inf: "llevar", en: "to carry / wear", presente: ["llevo", "llevas", "lleva", "llevamos", "lleváis", "llevan"], preterito: ["llevé", "llevaste", "llevó", "llevamos", "llevasteis", "llevaron"], imperfecto: ["llevaba", "llevabas", "llevaba", "llevábamos", "llevabais", "llevaban"], futuro: ["llevaré", "llevarás", "llevará", "llevaremos", "llevaréis", "llevarán"], condicional: ["llevaría", "llevarías", "llevaría", "llevaríamos", "llevaríais", "llevarían"], presentePerfecto: ["he llevado", "has llevado", "ha llevado", "hemos llevado", "habéis llevado", "han llevado"], pluscuamperfecto: ["había llevado", "habías llevado", "había llevado", "habíamos llevado", "habíais llevado", "habían llevado"], futuroPerfecto: ["habré llevado", "habrás llevado", "habrá llevado", "habremos llevado", "habréis llevado", "habrán llevado"], condicionalPerfecto: ["habría llevado", "habrías llevado", "habría llevado", "habríamos llevado", "habríais llevado", "habrían llevado"], presenteSubjuntivo: ["lleve", "lleves", "lleve", "llevemos", "llevéis", "lleven"], imperfectoSubjuntivo: ["llevara", "llevaras", "llevara", "lleváramos", "llevarais", "llevaran"], participle: "llevado", note: null },
    { inf: "llamar", en: "to call", presente: ["llamo", "llamas", "llama", "llamamos", "llamáis", "llaman"], preterito: ["llamé", "llamaste", "llamó", "llamamos", "llamasteis", "llamaron"], imperfecto: ["llamaba", "llamabas", "llamaba", "llamábamos", "llamabais", "llamaban"], futuro: ["llamaré", "llamarás", "llamará", "llamaremos", "llamaréis", "llamarán"], condicional: ["llamaría", "llamarías", "llamaría", "llamaríamos", "llamaríais", "llamarían"], presentePerfecto: ["he llamado", "has llamado", "ha llamado", "hemos llamado", "habéis llamado", "han llamado"], pluscuamperfecto: ["había llamado", "habías llamado", "había llamado", "habíamos llamado", "habíais llamado", "habían llamado"], futuroPerfecto: ["habré llamado", "habrás llamado", "habrá llamado", "habremos llamado", "habréis llamado", "habrán llamado"], condicionalPerfecto: ["habría llamado", "habrías llamado", "habría llamado", "habríamos llamado", "habríais llamado", "habrían llamado"], presenteSubjuntivo: ["llame", "llames", "llame", "llamemos", "llaméis", "llamen"], imperfectoSubjuntivo: ["llamara", "llamaras", "llamara", "llamáramos", "llamarais", "llamaran"], participle: "llamado", note: null },
    { inf: "tomar", en: "to take / drink", presente: ["tomo", "tomas", "toma", "tomamos", "tomáis", "toman"], preterito: ["tomé", "tomaste", "tomó", "tomamos", "tomasteis", "tomaron"], imperfecto: ["tomaba", "tomabas", "tomaba", "tomábamos", "tomabais", "tomaban"], futuro: ["tomaré", "tomarás", "tomará", "tomaremos", "tomaréis", "tomarán"], condicional: ["tomaría", "tomarías", "tomaría", "tomaríamos", "tomaríais", "tomarían"], presentePerfecto: ["he tomado", "has tomado", "ha tomado", "hemos tomado", "habéis tomado", "han tomado"], pluscuamperfecto: ["había tomado", "habías tomado", "había tomado", "habíamos tomado", "habíais tomado", "habían tomado"], futuroPerfecto: ["habré tomado", "habrás tomado", "habrá tomado", "habremos tomado", "habréis tomado", "habrán tomado"], condicionalPerfecto: ["habría tomado", "habrías tomado", "habría tomado", "habríamos tomado", "habríais tomado", "habrían tomado"], presenteSubjuntivo: ["tome", "tomes", "tome", "tomemos", "toméis", "tomen"], imperfectoSubjuntivo: ["tomara", "tomaras", "tomara", "tomáramos", "tomarais", "tomaran"], participle: "tomado", note: null },
    { inf: "necesitar", en: "to need", presente: ["necesito", "necesitas", "necesita", "necesitamos", "necesitáis", "necesitan"], preterito: ["necesité", "necesitaste", "necesitó", "necesitamos", "necesitasteis", "necesitaron"], imperfecto: ["necesitaba", "necesitabas", "necesitaba", "necesitábamos", "necesitabais", "necesitaban"], futuro: ["necesitaré", "necesitarás", "necesitará", "necesitaremos", "necesitaréis", "necesitarán"], condicional: ["necesitaría", "necesitarías", "necesitaría", "necesitaríamos", "necesitaríais", "necesitarían"], presentePerfecto: ["he necesitado", "has necesitado", "ha necesitado", "hemos necesitado", "habéis necesitado", "han necesitado"], pluscuamperfecto: ["había necesitado", "habías necesitado", "había necesitado", "habíamos necesitado", "habíais necesitado", "habían necesitado"], futuroPerfecto: ["habré necesitado", "habrás necesitado", "habrá necesitado", "habremos necesitado", "habréis necesitado", "habrán necesitado"], condicionalPerfecto: ["habría necesitado", "habrías necesitado", "habría necesitado", "habríamos necesitado", "habríais necesitado", "habrían necesitado"], presenteSubjuntivo: ["necesite", "necesites", "necesite", "necesitemos", "necesitéis", "necesiten"], imperfectoSubjuntivo: ["necesitara", "necesitaras", "necesitara", "necesitáramos", "necesitarais", "necesitaran"], participle: "necesitado", note: null },
    { inf: "usar", en: "to use", presente: ["uso", "usas", "usa", "usamos", "usáis", "usan"], preterito: ["usé", "usaste", "usó", "usamos", "usasteis", "usaron"], imperfecto: ["usaba", "usabas", "usaba", "usábamos", "usabais", "usaban"], futuro: ["usaré", "usarás", "usará", "usaremos", "usaréis", "usarán"], condicional: ["usaría", "usarías", "usaría", "usaríamos", "usaríais", "usarían"], presentePerfecto: ["he usado", "has usado", "ha usado", "hemos usado", "habéis usado", "han usado"], pluscuamperfecto: ["había usado", "habías usado", "había usado", "habíamos usado", "habíais usado", "habían usado"], futuroPerfecto: ["habré usado", "habrás usado", "habrá usado", "habremos usado", "habréis usado", "habrán usado"], condicionalPerfecto: ["habría usado", "habrías usado", "habría usado", "habríamos usado", "habríais usado", "habrían usado"], presenteSubjuntivo: ["use", "uses", "use", "usemos", "uséis", "usen"], imperfectoSubjuntivo: ["usara", "usaras", "usara", "usáramos", "usarais", "usaran"], participle: "usado", note: null },
    { inf: "escuchar", en: "to listen", presente: ["escucho", "escuchas", "escucha", "escuchamos", "escucháis", "escuchan"], preterito: ["escuché", "escuchaste", "escuchó", "escuchamos", "escuchasteis", "escucharon"], imperfecto: ["escuchaba", "escuchabas", "escuchaba", "escuchábamos", "escuchabais", "escuchaban"], futuro: ["escucharé", "escucharás", "escuchará", "escucharemos", "escucharéis", "escucharán"], condicional: ["escucharía", "escucharías", "escucharía", "escucharíamos", "escucharíais", "escucharían"], presentePerfecto: ["he escuchado", "has escuchado", "ha escuchado", "hemos escuchado", "habéis escuchado", "han escuchado"], pluscuamperfecto: ["había escuchado", "habías escuchado", "había escuchado", "habíamos escuchado", "habíais escuchado", "habían escuchado"], futuroPerfecto: ["habré escuchado", "habrás escuchado", "habrá escuchado", "habremos escuchado", "habréis escuchado", "habrán escuchado"], condicionalPerfecto: ["habría escuchado", "habrías escuchado", "habría escuchado", "habríamos escuchado", "habríais escuchado", "habrían escuchado"], presenteSubjuntivo: ["escuche", "escuches", "escuche", "escuchemos", "escuchéis", "escuchen"], imperfectoSubjuntivo: ["escuchara", "escucharas", "escuchara", "escucháramos", "escucharais", "escucharan"], participle: "escuchado", note: null },
    { inf: "mirar", en: "to watch / look at", presente: ["miro", "miras", "mira", "miramos", "miráis", "miran"], preterito: ["miré", "miraste", "miró", "miramos", "mirasteis", "miraron"], imperfecto: ["miraba", "mirabas", "miraba", "mirábamos", "mirabais", "miraban"], futuro: ["miraré", "mirarás", "mirará", "miraremos", "miraréis", "mirarán"], condicional: ["miraría", "mirarías", "miraría", "miraríamos", "miraríais", "mirarían"], presentePerfecto: ["he mirado", "has mirado", "ha mirado", "hemos mirado", "habéis mirado", "han mirado"], pluscuamperfecto: ["había mirado", "habías mirado", "había mirado", "habíamos mirado", "habíais mirado", "habían mirado"], futuroPerfecto: ["habré mirado", "habrás mirado", "habrá mirado", "habremos mirado", "habréis mirado", "habrán mirado"], condicionalPerfecto: ["habría mirado", "habrías mirado", "habría mirado", "habríamos mirado", "habríais mirado", "habrían mirado"], presenteSubjuntivo: ["mire", "mires", "mire", "miremos", "miréis", "miren"], imperfectoSubjuntivo: ["mirara", "miraras", "mirara", "miráramos", "mirarais", "miraran"], participle: "mirado", note: null },
    { inf: "ayudar", en: "to help", presente: ["ayudo", "ayudas", "ayuda", "ayudamos", "ayudáis", "ayudan"], preterito: ["ayudé", "ayudaste", "ayudó", "ayudamos", "ayudasteis", "ayudaron"], imperfecto: ["ayudaba", "ayudabas", "ayudaba", "ayudábamos", "ayudabais", "ayudaban"], futuro: ["ayudaré", "ayudarás", "ayudará", "ayudaremos", "ayudaréis", "ayudarán"], condicional: ["ayudaría", "ayudarías", "ayudaría", "ayudaríamos", "ayudaríais", "ayudarían"], presentePerfecto: ["he ayudado", "has ayudado", "ha ayudado", "hemos ayudado", "habéis ayudado", "han ayudado"], pluscuamperfecto: ["había ayudado", "habías ayudado", "había ayudado", "habíamos ayudado", "habíais ayudado", "habían ayudado"], futuroPerfecto: ["habré ayudado", "habrás ayudado", "habrá ayudado", "habremos ayudado", "habréis ayudado", "habrán ayudado"], condicionalPerfecto: ["habría ayudado", "habrías ayudado", "habría ayudado", "habríamos ayudado", "habríais ayudado", "habrían ayudado"], presenteSubjuntivo: ["ayude", "ayudes", "ayude", "ayudemos", "ayudéis", "ayuden"], imperfectoSubjuntivo: ["ayudara", "ayudaras", "ayudara", "ayudáramos", "ayudarais", "ayudaran"], participle: "ayudado", note: null },
    { inf: "comprar", en: "to buy", presente: ["compro", "compras", "compra", "compramos", "compráis", "compran"], preterito: ["compré", "compraste", "compró", "compramos", "comprasteis", "compraron"], imperfecto: ["compraba", "comprabas", "compraba", "comprábamos", "comprabais", "compraban"], futuro: ["compraré", "comprarás", "comprará", "compraremos", "compraréis", "comprarán"], condicional: ["compraría", "comprarías", "compraría", "compraríamos", "compraríais", "comprarían"], presentePerfecto: ["he comprado", "has comprado", "ha comprado", "hemos comprado", "habéis comprado", "han comprado"], pluscuamperfecto: ["había comprado", "habías comprado", "había comprado", "habíamos comprado", "habíais comprado", "habían comprado"], futuroPerfecto: ["habré comprado", "habrás comprado", "habrá comprado", "habremos comprado", "habréis comprado", "habrán comprado"], condicionalPerfecto: ["habría comprado", "habrías comprado", "habría comprado", "habríamos comprado", "habríais comprado", "habrían comprado"], presenteSubjuntivo: ["compre", "compres", "compre", "compremos", "compréis", "compren"], imperfectoSubjuntivo: ["comprara", "compraras", "comprara", "compráramos", "comprarais", "compraran"], participle: "comprado", note: null },
    { inf: "caminar", en: "to walk", presente: ["camino", "caminas", "camina", "caminamos", "camináis", "caminan"], preterito: ["caminé", "caminaste", "caminó", "caminamos", "caminasteis", "caminaron"], imperfecto: ["caminaba", "caminabas", "caminaba", "caminábamos", "caminabais", "caminaban"], futuro: ["caminaré", "caminarás", "caminará", "caminaremos", "caminaréis", "caminarán"], condicional: ["caminaría", "caminarías", "caminaría", "caminaríamos", "caminaríais", "caminarían"], presentePerfecto: ["he caminado", "has caminado", "ha caminado", "hemos caminado", "habéis caminado", "han caminado"], pluscuamperfecto: ["había caminado", "habías caminado", "había caminado", "habíamos caminado", "habíais caminado", "habían caminado"], futuroPerfecto: ["habré caminado", "habrás caminado", "habrá caminado", "habremos caminado", "habréis caminado", "habrán caminado"], condicionalPerfecto: ["habría caminado", "habrías caminado", "habría caminado", "habríamos caminado", "habríais caminado", "habrían caminado"], presenteSubjuntivo: ["camine", "camines", "camine", "caminemos", "caminéis", "caminen"], imperfectoSubjuntivo: ["caminara", "caminaras", "caminara", "camináramos", "caminarais", "caminaran"], participle: "caminado", note: null },
    { inf: "abrir", en: "to open", presente: ["abro", "abres", "abre", "abrimos", "abrís", "abren"], preterito: ["abrí", "abriste", "abrió", "abrimos", "abristeis", "abrieron"], imperfecto: ["abría", "abrías", "abría", "abríamos", "abríais", "abrían"], futuro: ["abriré", "abrirás", "abrirá", "abriremos", "abriréis", "abrirán"], condicional: ["abriría", "abrirías", "abriría", "abriríamos", "abriríais", "abrirían"], presentePerfecto: ["he abierto", "has abierto", "ha abierto", "hemos abierto", "habéis abierto", "han abierto"], pluscuamperfecto: ["había abierto", "habías abierto", "había abierto", "habíamos abierto", "habíais abierto", "habían abierto"], futuroPerfecto: ["habré abierto", "habrás abierto", "habrá abierto", "habremos abierto", "habréis abierto", "habrán abierto"], condicionalPerfecto: ["habría abierto", "habrías abierto", "habría abierto", "habríamos abierto", "habríais abierto", "habrían abierto"], presenteSubjuntivo: ["abra", "abras", "abra", "abramos", "abráis", "abran"], imperfectoSubjuntivo: ["abriera", "abrieras", "abriera", "abriéramos", "abrierais", "abrieran"], participle: "abierto", note: null },
    { inf: "aprender", en: "to learn", presente: ["aprendo", "aprendes", "aprende", "aprendemos", "aprendéis", "aprenden"], preterito: ["aprendí", "aprendiste", "aprendió", "aprendimos", "aprendisteis", "aprendieron"], imperfecto: ["aprendía", "aprendías", "aprendía", "aprendíamos", "aprendíais", "aprendían"], futuro: ["aprenderé", "aprenderás", "aprenderá", "aprenderemos", "aprenderéis", "aprenderán"], condicional: ["aprendería", "aprenderías", "aprendería", "aprenderíamos", "aprenderíais", "aprenderían"], presentePerfecto: ["he aprendido", "has aprendido", "ha aprendido", "hemos aprendido", "habéis aprendido", "han aprendido"], pluscuamperfecto: ["había aprendido", "habías aprendido", "había aprendido", "habíamos aprendido", "habíais aprendido", "habían aprendido"], futuroPerfecto: ["habré aprendido", "habrás aprendido", "habrá aprendido", "habremos aprendido", "habréis aprendido", "habrán aprendido"], condicionalPerfecto: ["habría aprendido", "habrías aprendido", "habría aprendido", "habríamos aprendido", "habríais aprendido", "habrían aprendido"], presenteSubjuntivo: ["aprenda", "aprendas", "aprenda", "aprendamos", "aprendáis", "aprendan"], imperfectoSubjuntivo: ["aprendiera", "aprendieras", "aprendiera", "aprendiéramos", "aprendierais", "aprendieran"], participle: "aprendido", note: null },
    { inf: "beber", en: "to drink", presente: ["bebo", "bebes", "bebe", "bebemos", "bebéis", "beben"], preterito: ["bebí", "bebiste", "bebió", "bebimos", "bebisteis", "bebieron"], imperfecto: ["bebía", "bebías", "bebía", "bebíamos", "bebíais", "bebían"], futuro: ["beberé", "beberás", "beberá", "beberemos", "beberéis", "beberán"], condicional: ["bebería", "beberías", "bebería", "beberíamos", "beberíais", "beberían"], presentePerfecto: ["he bebido", "has bebido", "ha bebido", "hemos bebido", "habéis bebido", "han bebido"], pluscuamperfecto: ["había bebido", "habías bebido", "había bebido", "habíamos bebido", "habíais bebido", "habían bebido"], futuroPerfecto: ["habré bebido", "habrás bebido", "habrá bebido", "habremos bebido", "habréis bebido", "habrán bebido"], condicionalPerfecto: ["habría bebido", "habrías bebido", "habría bebido", "habríamos bebido", "habríais bebido", "habrían bebido"], presenteSubjuntivo: ["beba", "bebas", "beba", "bebamos", "bebáis", "beban"], imperfectoSubjuntivo: ["bebiera", "bebieras", "bebiera", "bebiéramos", "bebierais", "bebieran"], participle: "bebido", note: null },
    { inf: "deber", en: "should / must (to owe)", presente: ["debo", "debes", "debe", "debemos", "debéis", "deben"], preterito: ["debí", "debiste", "debió", "debimos", "debisteis", "debieron"], imperfecto: ["debía", "debías", "debía", "debíamos", "debíais", "debían"], futuro: ["deberé", "deberás", "deberá", "deberemos", "deberéis", "deberán"], condicional: ["debería", "deberías", "debería", "deberíamos", "deberíais", "deberían"], presentePerfecto: ["he debido", "has debido", "ha debido", "hemos debido", "habéis debido", "han debido"], pluscuamperfecto: ["había debido", "habías debido", "había debido", "habíamos debido", "habíais debido", "habían debido"], futuroPerfecto: ["habré debido", "habrás debido", "habrá debido", "habremos debido", "habréis debido", "habrán debido"], condicionalPerfecto: ["habría debido", "habrías debido", "habría debido", "habríamos debido", "habríais debido", "habrían debido"], presenteSubjuntivo: ["deba", "debas", "deba", "debamos", "debáis", "deban"], imperfectoSubjuntivo: ["debiera", "debieras", "debiera", "debiéramos", "debierais", "debieran"], participle: "debido", note: null },
    { inf: "cantar", en: "to sing", presente: ["canto", "cantas", "canta", "cantamos", "cantáis", "cantan"], preterito: ["canté", "cantaste", "cantó", "cantamos", "cantasteis", "cantaron"], imperfecto: ["cantaba", "cantabas", "cantaba", "cantábamos", "cantabais", "cantaban"], futuro: ["cantaré", "cantarás", "cantará", "cantaremos", "cantaréis", "cantarán"], condicional: ["cantaría", "cantarías", "cantaría", "cantaríamos", "cantaríais", "cantarían"], presentePerfecto: ["he cantado", "has cantado", "ha cantado", "hemos cantado", "habéis cantado", "han cantado"], pluscuamperfecto: ["había cantado", "habías cantado", "había cantado", "habíamos cantado", "habíais cantado", "habían cantado"], futuroPerfecto: ["habré cantado", "habrás cantado", "habrá cantado", "habremos cantado", "habréis cantado", "habrán cantado"], condicionalPerfecto: ["habría cantado", "habrías cantado", "habría cantado", "habríamos cantado", "habríais cantado", "habrían cantado"], presenteSubjuntivo: ["cante", "cantes", "cante", "cantemos", "cantéis", "canten"], imperfectoSubjuntivo: ["cantara", "cantaras", "cantara", "cantáramos", "cantarais", "cantaran"], participle: "cantado", note: null },
    { inf: "encantar", en: "to delight / to love (used like gustar)", presente: ["encanto", "encantas", "encanta", "encantamos", "encantáis", "encantan"], preterito: ["encanté", "encantaste", "encantó", "encantamos", "encantasteis", "encantaron"], imperfecto: ["encantaba", "encantabas", "encantaba", "encantábamos", "encantabais", "encantaban"], futuro: ["encantaré", "encantarás", "encantará", "encantaremos", "encantaréis", "encantarán"], condicional: ["encantaría", "encantarías", "encantaría", "encantaríamos", "encantaríais", "encantarían"], presentePerfecto: ["he encantado", "has encantado", "ha encantado", "hemos encantado", "habéis encantado", "han encantado"], pluscuamperfecto: ["había encantado", "habías encantado", "había encantado", "habíamos encantado", "habíais encantado", "habían encantado"], futuroPerfecto: ["habré encantado", "habrás encantado", "habrá encantado", "habremos encantado", "habréis encantado", "habrán encantado"], condicionalPerfecto: ["habría encantado", "habrías encantado", "habría encantado", "habríamos encantado", "habríais encantado", "habrían encantado"], presenteSubjuntivo: ["encante", "encantes", "encante", "encantemos", "encantéis", "encanten"], imperfectoSubjuntivo: ["encantara", "encantaras", "encantara", "encantáramos", "encantarais", "encantaran"], participle: "encantado", note: "Almost always used gustar-style: me encanta / me encantan. Full conjugation shown for reference." },
    { inf: "gustar", en: "to like / to be pleasing to", presente: ["gusto", "gustas", "gusta", "gustamos", "gustáis", "gustan"], preterito: ["gusté", "gustaste", "gustó", "gustamos", "gustasteis", "gustaron"], imperfecto: ["gustaba", "gustabas", "gustaba", "gustábamos", "gustabais", "gustaban"], futuro: ["gustaré", "gustarás", "gustará", "gustaremos", "gustaréis", "gustarán"], condicional: ["gustaría", "gustarías", "gustaría", "gustaríamos", "gustaríais", "gustarían"], presentePerfecto: ["he gustado", "has gustado", "ha gustado", "hemos gustado", "habéis gustado", "han gustado"], pluscuamperfecto: ["había gustado", "habías gustado", "había gustado", "habíamos gustado", "habíais gustado", "habían gustado"], futuroPerfecto: ["habré gustado", "habrás gustado", "habrá gustado", "habremos gustado", "habréis gustado", "habrán gustado"], condicionalPerfecto: ["habría gustado", "habrías gustado", "habría gustado", "habríamos gustado", "habríais gustado", "habrían gustado"], presenteSubjuntivo: ["guste", "gustes", "guste", "gustemos", "gustéis", "gusten"], imperfectoSubjuntivo: ["gustara", "gustaras", "gustara", "gustáramos", "gustarais", "gustaran"], participle: "gustado", note: "Almost always used in 3rd person with an indirect object pronoun: me gusta, te gustan... Full conjugation shown for reference." },
    { inf: "interesar", en: "to interest", presente: ["intereso", "interesas", "interesa", "interesamos", "interesáis", "interesan"], preterito: ["interesé", "interesaste", "interesó", "interesamos", "interesasteis", "interesaron"], imperfecto: ["interesaba", "interesabas", "interesaba", "interesábamos", "interesabais", "interesaban"], futuro: ["interesaré", "interesarás", "interesará", "interesaremos", "interesaréis", "interesarán"], condicional: ["interesaría", "interesarías", "interesaría", "interesaríamos", "interesaríais", "interesarían"], presentePerfecto: ["he interesado", "has interesado", "ha interesado", "hemos interesado", "habéis interesado", "han interesado"], pluscuamperfecto: ["había interesado", "habías interesado", "había interesado", "habíamos interesado", "habíais interesado", "habían interesado"], futuroPerfecto: ["habré interesado", "habrás interesado", "habrá interesado", "habremos interesado", "habréis interesado", "habrán interesado"], condicionalPerfecto: ["habría interesado", "habrías interesado", "habría interesado", "habríamos interesado", "habríais interesado", "habrían interesado"], presenteSubjuntivo: ["interese", "intereses", "interese", "interesemos", "intereséis", "interesen"], imperfectoSubjuntivo: ["interesara", "interesaras", "interesara", "interesáramos", "interesarais", "interesaran"], participle: "interesado", note: "Used gustar-style: me interesa / me interesan." },
    { inf: "molestar", en: "to bother / annoy", presente: ["molesto", "molestas", "molesta", "molestamos", "molestáis", "molestan"], preterito: ["molesté", "molestaste", "molestó", "molestamos", "molestasteis", "molestaron"], imperfecto: ["molestaba", "molestabas", "molestaba", "molestábamos", "molestabais", "molestaban"], futuro: ["molestaré", "molestarás", "molestará", "molestaremos", "molestaréis", "molestarán"], condicional: ["molestaría", "molestarías", "molestaría", "molestaríamos", "molestaríais", "molestarían"], presentePerfecto: ["he molestado", "has molestado", "ha molestado", "hemos molestado", "habéis molestado", "han molestado"], pluscuamperfecto: ["había molestado", "habías molestado", "había molestado", "habíamos molestado", "habíais molestado", "habían molestado"], futuroPerfecto: ["habré molestado", "habrás molestado", "habrá molestado", "habremos molestado", "habréis molestado", "habrán molestado"], condicionalPerfecto: ["habría molestado", "habrías molestado", "habría molestado", "habríamos molestado", "habríais molestado", "habrían molestado"], presenteSubjuntivo: ["moleste", "molestes", "moleste", "molestemos", "molestéis", "molesten"], imperfectoSubjuntivo: ["molestara", "molestaras", "molestara", "molestáramos", "molestarais", "molestaran"], participle: "molestado", note: "Used gustar-style: me molesta / me molestan." },
    { inf: "faltar", en: "to be missing / lacking", presente: ["falto", "faltas", "falta", "faltamos", "faltáis", "faltan"], preterito: ["falté", "faltaste", "faltó", "faltamos", "faltasteis", "faltaron"], imperfecto: ["faltaba", "faltabas", "faltaba", "faltábamos", "faltabais", "faltaban"], futuro: ["faltaré", "faltarás", "faltará", "faltaremos", "faltaréis", "faltarán"], condicional: ["faltaría", "faltarías", "faltaría", "faltaríamos", "faltaríais", "faltarían"], presentePerfecto: ["he faltado", "has faltado", "ha faltado", "hemos faltado", "habéis faltado", "han faltado"], pluscuamperfecto: ["había faltado", "habías faltado", "había faltado", "habíamos faltado", "habíais faltado", "habían faltado"], futuroPerfecto: ["habré faltado", "habrás faltado", "habrá faltado", "habremos faltado", "habréis faltado", "habrán faltado"], condicionalPerfecto: ["habría faltado", "habrías faltado", "habría faltado", "habríamos faltado", "habríais faltado", "habrían faltado"], presenteSubjuntivo: ["falte", "faltes", "falte", "faltemos", "faltéis", "falten"], imperfectoSubjuntivo: ["faltara", "faltaras", "faltara", "faltáramos", "faltarais", "faltaran"], participle: "faltado", note: "Used gustar-style: me falta / me faltan." },
    { inf: "doler", en: "to hurt / ache", presente: ["duelo", "dueles", "duele", "dolemos", "doléis", "duelen"], preterito: ["dolí", "doliste", "dolió", "dolimos", "dolisteis", "dolieron"], imperfecto: ["dolía", "dolías", "dolía", "dolíamos", "dolíais", "dolían"], futuro: ["doleré", "dolerás", "dolerá", "doleremos", "doleréis", "dolerán"], condicional: ["dolería", "dolerías", "dolería", "doleríamos", "doleríais", "dolerían"], presentePerfecto: ["he dolido", "has dolido", "ha dolido", "hemos dolido", "habéis dolido", "han dolido"], pluscuamperfecto: ["había dolido", "habías dolido", "había dolido", "habíamos dolido", "habíais dolido", "habían dolido"], futuroPerfecto: ["habré dolido", "habrás dolido", "habrá dolido", "habremos dolido", "habréis dolido", "habrán dolido"], condicionalPerfecto: ["habría dolido", "habrías dolido", "habría dolido", "habríamos dolido", "habríais dolido", "habrían dolido"], presenteSubjuntivo: ["duela", "duelas", "duela", "dolamos", "doláis", "duelan"], imperfectoSubjuntivo: ["doliera", "dolieras", "doliera", "doliéramos", "dolierais", "dolieran"], participle: "dolido", note: "Used gustar-style: me duele / me duelen." },
    { inf: "quedar", en: "to be left / remain, to arrange to meet", presente: ["quedo", "quedas", "queda", "quedamos", "quedáis", "quedan"], preterito: ["quedé", "quedaste", "quedó", "quedamos", "quedasteis", "quedaron"], imperfecto: ["quedaba", "quedabas", "quedaba", "quedábamos", "quedabais", "quedaban"], futuro: ["quedaré", "quedarás", "quedará", "quedaremos", "quedaréis", "quedarán"], condicional: ["quedaría", "quedarías", "quedaría", "quedaríamos", "quedaríais", "quedarían"], presentePerfecto: ["he quedado", "has quedado", "ha quedado", "hemos quedado", "habéis quedado", "han quedado"], pluscuamperfecto: ["había quedado", "habías quedado", "había quedado", "habíamos quedado", "habíais quedado", "habían quedado"], futuroPerfecto: ["habré quedado", "habrás quedado", "habrá quedado", "habremos quedado", "habréis quedado", "habrán quedado"], condicionalPerfecto: ["habría quedado", "habrías quedado", "habría quedado", "habríamos quedado", "habríais quedado", "habrían quedado"], presenteSubjuntivo: ["quede", "quedes", "quede", "quedemos", "quedéis", "queden"], imperfectoSubjuntivo: ["quedara", "quedaras", "quedara", "quedáramos", "quedarais", "quedaran"], participle: "quedado", note: null },
    { inf: "quedarse", en: "to stay", presente: ["me quedo", "te quedas", "se queda", "nos quedamos", "os quedáis", "se quedan"], preterito: ["me quedé", "te quedaste", "se quedó", "nos quedamos", "os quedasteis", "se quedaron"], imperfecto: ["me quedaba", "te quedabas", "se quedaba", "nos quedábamos", "os quedabais", "se quedaban"], futuro: ["me quedaré", "te quedarás", "se quedará", "nos quedaremos", "os quedaréis", "se quedarán"], condicional: ["me quedaría", "te quedarías", "se quedaría", "nos quedaríamos", "os quedaríais", "se quedarían"], presentePerfecto: ["me he quedado", "te has quedado", "se ha quedado", "nos hemos quedado", "os habéis quedado", "se han quedado"], pluscuamperfecto: ["me había quedado", "te habías quedado", "se había quedado", "nos habíamos quedado", "os habíais quedado", "se habían quedado"], futuroPerfecto: ["me habré quedado", "te habrás quedado", "se habrá quedado", "nos habremos quedado", "os habréis quedado", "se habrán quedado"], condicionalPerfecto: ["me habría quedado", "te habrías quedado", "se habría quedado", "nos habríamos quedado", "os habríais quedado", "se habrían quedado"], presenteSubjuntivo: ["me quede", "te quedes", "se quede", "nos quedemos", "os quedéis", "se queden"], imperfectoSubjuntivo: ["me quedara", "te quedaras", "se quedara", "nos quedáramos", "os quedarais", "se quedaran"], participle: "quedado", note: null },
    { inf: "llamarse", en: "to be called / named", presente: ["me llamo", "te llamas", "se llama", "nos llamamos", "os llamáis", "se llaman"], preterito: ["me llamé", "te llamaste", "se llamó", "nos llamamos", "os llamasteis", "se llamaron"], imperfecto: ["me llamaba", "te llamabas", "se llamaba", "nos llamábamos", "os llamabais", "se llamaban"], futuro: ["me llamaré", "te llamarás", "se llamará", "nos llamaremos", "os llamaréis", "se llamarán"], condicional: ["me llamaría", "te llamarías", "se llamaría", "nos llamaríamos", "os llamaríais", "se llamarían"], presentePerfecto: ["me he llamado", "te has llamado", "se ha llamado", "nos hemos llamado", "os habéis llamado", "se han llamado"], pluscuamperfecto: ["me había llamado", "te habías llamado", "se había llamado", "nos habíamos llamado", "os habíais llamado", "se habían llamado"], futuroPerfecto: ["me habré llamado", "te habrás llamado", "se habrá llamado", "nos habremos llamado", "os habréis llamado", "se habrán llamado"], condicionalPerfecto: ["me habría llamado", "te habrías llamado", "se habría llamado", "nos habríamos llamado", "os habríais llamado", "se habrían llamado"], presenteSubjuntivo: ["me llame", "te llames", "se llame", "nos llamemos", "os llaméis", "se llamen"], imperfectoSubjuntivo: ["me llamara", "te llamaras", "se llamara", "nos llamáramos", "os llamarais", "se llamaran"], participle: "llamado", note: null },
    { inf: "levantarse", en: "to get up", presente: ["me levanto", "te levantas", "se levanta", "nos levantamos", "os levantáis", "se levantan"], preterito: ["me levanté", "te levantaste", "se levantó", "nos levantamos", "os levantasteis", "se levantaron"], imperfecto: ["me levantaba", "te levantabas", "se levantaba", "nos levantábamos", "os levantabais", "se levantaban"], futuro: ["me levantaré", "te levantarás", "se levantará", "nos levantaremos", "os levantaréis", "se levantarán"], condicional: ["me levantaría", "te levantarías", "se levantaría", "nos levantaríamos", "os levantaríais", "se levantarían"], presentePerfecto: ["me he levantado", "te has levantado", "se ha levantado", "nos hemos levantado", "os habéis levantado", "se han levantado"], pluscuamperfecto: ["me había levantado", "te habías levantado", "se había levantado", "nos habíamos levantado", "os habíais levantado", "se habían levantado"], futuroPerfecto: ["me habré levantado", "te habrás levantado", "se habrá levantado", "nos habremos levantado", "os habréis levantado", "se habrán levantado"], condicionalPerfecto: ["me habría levantado", "te habrías levantado", "se habría levantado", "nos habríamos levantado", "os habríais levantado", "se habrían levantado"], presenteSubjuntivo: ["me levante", "te levantes", "se levante", "nos levantemos", "os levantéis", "se levanten"], imperfectoSubjuntivo: ["me levantara", "te levantaras", "se levantara", "nos levantáramos", "os levantarais", "se levantaran"], participle: "levantado", note: null },
    { inf: "despertarse", en: "to wake up", presente: ["me despierto", "te despiertas", "se despierta", "nos despertamos", "os despertáis", "se despiertan"], preterito: ["me desperté", "te despertaste", "se despertó", "nos despertamos", "os despertasteis", "se despertaron"], imperfecto: ["me despertaba", "te despertabas", "se despertaba", "nos despertábamos", "os despertabais", "se despertaban"], futuro: ["me despertaré", "te despertarás", "se despertará", "nos despertaremos", "os despertaréis", "se despertarán"], condicional: ["me despertaría", "te despertarías", "se despertaría", "nos despertaríamos", "os despertaríais", "se despertarían"], presentePerfecto: ["me he despertado", "te has despertado", "se ha despertado", "nos hemos despertado", "os habéis despertado", "se han despertado"], pluscuamperfecto: ["me había despertado", "te habías despertado", "se había despertado", "nos habíamos despertado", "os habíais despertado", "se habían despertado"], futuroPerfecto: ["me habré despertado", "te habrás despertado", "se habrá despertado", "nos habremos despertado", "os habréis despertado", "se habrán despertado"], condicionalPerfecto: ["me habría despertado", "te habrías despertado", "se habría despertado", "nos habríamos despertado", "os habríais despertado", "se habrían despertado"], presenteSubjuntivo: ["me despierte", "te despiertes", "se despierte", "nos despertemos", "os despertéis", "se despierten"], imperfectoSubjuntivo: ["me despertara", "te despertaras", "se despertara", "nos despertáramos", "os despertarais", "se despertaran"], participle: "despertado", note: null },
    { inf: "acostarse", en: "to go to bed", presente: ["me acuesto", "te acuestas", "se acuesta", "nos acostamos", "os acostáis", "se acuestan"], preterito: ["me acosté", "te acostaste", "se acostó", "nos acostamos", "os acostasteis", "se acostaron"], imperfecto: ["me acostaba", "te acostabas", "se acostaba", "nos acostábamos", "os acostabais", "se acostaban"], futuro: ["me acostaré", "te acostarás", "se acostará", "nos acostaremos", "os acostaréis", "se acostarán"], condicional: ["me acostaría", "te acostarías", "se acostaría", "nos acostaríamos", "os acostaríais", "se acostarían"], presentePerfecto: ["me he acostado", "te has acostado", "se ha acostado", "nos hemos acostado", "os habéis acostado", "se han acostado"], pluscuamperfecto: ["me había acostado", "te habías acostado", "se había acostado", "nos habíamos acostado", "os habíais acostado", "se habían acostado"], futuroPerfecto: ["me habré acostado", "te habrás acostado", "se habrá acostado", "nos habremos acostado", "os habréis acostado", "se habrán acostado"], condicionalPerfecto: ["me habría acostado", "te habrías acostado", "se habría acostado", "nos habríamos acostado", "os habríais acostado", "se habrían acostado"], presenteSubjuntivo: ["me acueste", "te acuestes", "se acueste", "nos acostemos", "os acostéis", "se acuesten"], imperfectoSubjuntivo: ["me acostara", "te acostaras", "se acostara", "nos acostáramos", "os acostarais", "se acostaran"], participle: "acostado", note: null },
    { inf: "vestirse", en: "to get dressed", presente: ["me visto", "te vistes", "se viste", "nos vestimos", "os vestís", "se visten"], preterito: ["me vestí", "te vestiste", "se vistió", "nos vestimos", "os vestisteis", "se vistieron"], imperfecto: ["me vestía", "te vestías", "se vestía", "nos vestíamos", "os vestíais", "se vestían"], futuro: ["me vestiré", "te vestirás", "se vestirá", "nos vestiremos", "os vestiréis", "se vestirán"], condicional: ["me vestiría", "te vestirías", "se vestiría", "nos vestiríamos", "os vestiríais", "se vestirían"], presentePerfecto: ["me he vestido", "te has vestido", "se ha vestido", "nos hemos vestido", "os habéis vestido", "se han vestido"], pluscuamperfecto: ["me había vestido", "te habías vestido", "se había vestido", "nos habíamos vestido", "os habíais vestido", "se habían vestido"], futuroPerfecto: ["me habré vestido", "te habrás vestido", "se habrá vestido", "nos habremos vestido", "os habréis vestido", "se habrán vestido"], condicionalPerfecto: ["me habría vestido", "te habrías vestido", "se habría vestido", "nos habríamos vestido", "os habríais vestido", "se habrían vestido"], presenteSubjuntivo: ["me vista", "te vistas", "se vista", "nos vistamos", "os vistáis", "se vistan"], imperfectoSubjuntivo: ["me vistiera", "te vistieras", "se vistiera", "nos vistiéramos", "os vistierais", "se vistieran"], participle: "vestido", note: null },
    { inf: "bañarse", en: "to bathe", presente: ["me baño", "te bañas", "se baña", "nos bañamos", "os bañáis", "se bañan"], preterito: ["me bañé", "te bañaste", "se bañó", "nos bañamos", "os bañasteis", "se bañaron"], imperfecto: ["me bañaba", "te bañabas", "se bañaba", "nos bañábamos", "os bañabais", "se bañaban"], futuro: ["me bañaré", "te bañarás", "se bañará", "nos bañaremos", "os bañaréis", "se bañarán"], condicional: ["me bañaría", "te bañarías", "se bañaría", "nos bañaríamos", "os bañaríais", "se bañarían"], presentePerfecto: ["me he bañado", "te has bañado", "se ha bañado", "nos hemos bañado", "os habéis bañado", "se han bañado"], pluscuamperfecto: ["me había bañado", "te habías bañado", "se había bañado", "nos habíamos bañado", "os habíais bañado", "se habían bañado"], futuroPerfecto: ["me habré bañado", "te habrás bañado", "se habrá bañado", "nos habremos bañado", "os habréis bañado", "se habrán bañado"], condicionalPerfecto: ["me habría bañado", "te habrías bañado", "se habría bañado", "nos habríamos bañado", "os habríais bañado", "se habrían bañado"], presenteSubjuntivo: ["me bañe", "te bañes", "se bañe", "nos bañemos", "os bañéis", "se bañen"], imperfectoSubjuntivo: ["me bañara", "te bañaras", "se bañara", "nos bañáramos", "os bañarais", "se bañaran"], participle: "bañado", note: null },
    { inf: "ducharse", en: "to shower", presente: ["me ducho", "te duchas", "se ducha", "nos duchamos", "os ducháis", "se duchan"], preterito: ["me duché", "te duchaste", "se duchó", "nos duchamos", "os duchasteis", "se ducharon"], imperfecto: ["me duchaba", "te duchabas", "se duchaba", "nos duchábamos", "os duchabais", "se duchaban"], futuro: ["me ducharé", "te ducharás", "se duchará", "nos ducharemos", "os ducharéis", "se ducharán"], condicional: ["me ducharía", "te ducharías", "se ducharía", "nos ducharíamos", "os ducharíais", "se ducharían"], presentePerfecto: ["me he duchado", "te has duchado", "se ha duchado", "nos hemos duchado", "os habéis duchado", "se han duchado"], pluscuamperfecto: ["me había duchado", "te habías duchado", "se había duchado", "nos habíamos duchado", "os habíais duchado", "se habían duchado"], futuroPerfecto: ["me habré duchado", "te habrás duchado", "se habrá duchado", "nos habremos duchado", "os habréis duchado", "se habrán duchado"], condicionalPerfecto: ["me habría duchado", "te habrías duchado", "se habría duchado", "nos habríamos duchado", "os habríais duchado", "se habrían duchado"], presenteSubjuntivo: ["me duche", "te duches", "se duche", "nos duchemos", "os duchéis", "se duchen"], imperfectoSubjuntivo: ["me duchara", "te ducharas", "se duchara", "nos ducháramos", "os ducharais", "se ducharan"], participle: "duchado", note: null },
    { inf: "sentarse", en: "to sit down", presente: ["me siento", "te sientas", "se sienta", "nos sentamos", "os sentáis", "se sientan"], preterito: ["me senté", "te sentaste", "se sentó", "nos sentamos", "os sentasteis", "se sentaron"], imperfecto: ["me sentaba", "te sentabas", "se sentaba", "nos sentábamos", "os sentabais", "se sentaban"], futuro: ["me sentaré", "te sentarás", "se sentará", "nos sentaremos", "os sentaréis", "se sentarán"], condicional: ["me sentaría", "te sentarías", "se sentaría", "nos sentaríamos", "os sentaríais", "se sentarían"], presentePerfecto: ["me he sentado", "te has sentado", "se ha sentado", "nos hemos sentado", "os habéis sentado", "se han sentado"], pluscuamperfecto: ["me había sentado", "te habías sentado", "se había sentado", "nos habíamos sentado", "os habíais sentado", "se habían sentado"], futuroPerfecto: ["me habré sentado", "te habrás sentado", "se habrá sentado", "nos habremos sentado", "os habréis sentado", "se habrán sentado"], condicionalPerfecto: ["me habría sentado", "te habrías sentado", "se habría sentado", "nos habríamos sentado", "os habríais sentado", "se habrían sentado"], presenteSubjuntivo: ["me siente", "te sientes", "se siente", "nos sentemos", "os sentéis", "se sienten"], imperfectoSubjuntivo: ["me sentara", "te sentaras", "se sentara", "nos sentáramos", "os sentarais", "se sentaran"], participle: "sentado", note: "Not to be confused with sentirse (to feel) - sentarse is \"to seat oneself\", from sentar." },
    { inf: "sentirse", en: "to feel (an emotion/state)", presente: ["me siento", "te sientes", "se siente", "nos sentimos", "os sentís", "se sienten"], preterito: ["me sentí", "te sentiste", "se sintió", "nos sentimos", "os sentisteis", "se sintieron"], imperfecto: ["me sentía", "te sentías", "se sentía", "nos sentíamos", "os sentíais", "se sentían"], futuro: ["me sentiré", "te sentirás", "se sentirá", "nos sentiremos", "os sentiréis", "se sentirán"], condicional: ["me sentiría", "te sentirías", "se sentiría", "nos sentiríamos", "os sentiríais", "se sentirían"], presentePerfecto: ["me he sentido", "te has sentido", "se ha sentido", "nos hemos sentido", "os habéis sentido", "se han sentido"], pluscuamperfecto: ["me había sentido", "te habías sentido", "se había sentido", "nos habíamos sentido", "os habíais sentido", "se habían sentido"], futuroPerfecto: ["me habré sentido", "te habrás sentido", "se habrá sentido", "nos habremos sentido", "os habréis sentido", "se habrán sentido"], condicionalPerfecto: ["me habría sentido", "te habrías sentido", "se habría sentido", "nos habríamos sentido", "os habríais sentido", "se habrían sentido"], presenteSubjuntivo: ["me sienta", "te sientas", "se sienta", "nos sintamos", "os sintáis", "se sientan"], imperfectoSubjuntivo: ["me sintiera", "te sintieras", "se sintiera", "nos sintiéramos", "os sintierais", "se sintieran"], participle: "sentido", note: "Not to be confused with sentarse (to sit down)." },
    { inf: "irse", en: "to leave / go away", presente: ["me voy", "te vas", "se va", "nos vamos", "os vais", "se van"], preterito: ["me fui", "te fuiste", "se fue", "nos fuimos", "os fuisteis", "se fueron"], imperfecto: ["me iba", "te ibas", "se iba", "nos íbamos", "os ibais", "se iban"], futuro: ["me iré", "te irás", "se irá", "nos iremos", "os iréis", "se irán"], condicional: ["me iría", "te irías", "se iría", "nos iríamos", "os iríais", "se irían"], presentePerfecto: ["me he ido", "te has ido", "se ha ido", "nos hemos ido", "os habéis ido", "se han ido"], pluscuamperfecto: ["me había ido", "te habías ido", "se había ido", "nos habíamos ido", "os habíais ido", "se habían ido"], futuroPerfecto: ["me habré ido", "te habrás ido", "se habrá ido", "nos habremos ido", "os habréis ido", "se habrán ido"], condicionalPerfecto: ["me habría ido", "te habrías ido", "se habría ido", "nos habríamos ido", "os habríais ido", "se habrían ido"], presenteSubjuntivo: ["me vaya", "te vayas", "se vaya", "nos vayamos", "os vayáis", "se vayan"], imperfectoSubjuntivo: ["me fuera", "te fueras", "se fuera", "nos fuéramos", "os fuerais", "se fueran"], participle: "ido", note: null },
    { inf: "divertirse", en: "to have fun", presente: ["me divierto", "te diviertes", "se divierte", "nos divertimos", "os divertís", "se divierten"], preterito: ["me divertí", "te divertiste", "se divirtió", "nos divertimos", "os divertisteis", "se divirtieron"], imperfecto: ["me divertía", "te divertías", "se divertía", "nos divertíamos", "os divertíais", "se divertían"], futuro: ["me divertiré", "te divertirás", "se divertirá", "nos divertiremos", "os divertiréis", "se divertirán"], condicional: ["me divertiría", "te divertirías", "se divertiría", "nos divertiríamos", "os divertiríais", "se divertirían"], presentePerfecto: ["me he divertido", "te has divertido", "se ha divertido", "nos hemos divertido", "os habéis divertido", "se han divertido"], pluscuamperfecto: ["me había divertido", "te habías divertido", "se había divertido", "nos habíamos divertido", "os habíais divertido", "se habían divertido"], futuroPerfecto: ["me habré divertido", "te habrás divertido", "se habrá divertido", "nos habremos divertido", "os habréis divertido", "se habrán divertido"], condicionalPerfecto: ["me habría divertido", "te habrías divertido", "se habría divertido", "nos habríamos divertido", "os habríais divertido", "se habrían divertido"], presenteSubjuntivo: ["me divierta", "te diviertas", "se divierta", "nos divirtamos", "os divirtáis", "se diviertan"], imperfectoSubjuntivo: ["me divirtiera", "te divirtieras", "se divirtiera", "nos divirtiéramos", "os divirtierais", "se divirtieran"], participle: "divertido", note: null },
    { inf: "dormirse", en: "to fall asleep", presente: ["me duermo", "te duermes", "se duerme", "nos dormimos", "os dormís", "se duermen"], preterito: ["me dormí", "te dormiste", "se durmió", "nos dormimos", "os dormisteis", "se durmieron"], imperfecto: ["me dormía", "te dormías", "se dormía", "nos dormíamos", "os dormíais", "se dormían"], futuro: ["me dormiré", "te dormirás", "se dormirá", "nos dormiremos", "os dormiréis", "se dormirán"], condicional: ["me dormiría", "te dormirías", "se dormiría", "nos dormiríamos", "os dormiríais", "se dormirían"], presentePerfecto: ["me he dormido", "te has dormido", "se ha dormido", "nos hemos dormido", "os habéis dormido", "se han dormido"], pluscuamperfecto: ["me había dormido", "te habías dormido", "se había dormido", "nos habíamos dormido", "os habíais dormido", "se habían dormido"], futuroPerfecto: ["me habré dormido", "te habrás dormido", "se habrá dormido", "nos habremos dormido", "os habréis dormido", "se habrán dormido"], condicionalPerfecto: ["me habría dormido", "te habrías dormido", "se habría dormido", "nos habríamos dormido", "os habríais dormido", "se habrían dormido"], presenteSubjuntivo: ["me duerma", "te duermas", "se duerma", "nos durmamos", "os durmáis", "se duerman"], imperfectoSubjuntivo: ["me durmiera", "te durmieras", "se durmiera", "nos durmiéramos", "os durmierais", "se durmieran"], participle: "dormido", note: null },
    { inf: "contestar", en: "to answer / respond", presente: ["contesto", "contestas", "contesta", "contestamos", "contestáis", "contestan"], preterito: ["contesté", "contestaste", "contestó", "contestamos", "contestasteis", "contestaron"], imperfecto: ["contestaba", "contestabas", "contestaba", "contestábamos", "contestabais", "contestaban"], futuro: ["contestaré", "contestarás", "contestará", "contestaremos", "contestaréis", "contestarán"], condicional: ["contestaría", "contestarías", "contestaría", "contestaríamos", "contestaríais", "contestarían"], presentePerfecto: ["he contestado", "has contestado", "ha contestado", "hemos contestado", "habéis contestado", "han contestado"], pluscuamperfecto: ["había contestado", "habías contestado", "había contestado", "habíamos contestado", "habíais contestado", "habían contestado"], futuroPerfecto: ["habré contestado", "habrás contestado", "habrá contestado", "habremos contestado", "habréis contestado", "habrán contestado"], condicionalPerfecto: ["habría contestado", "habrías contestado", "habría contestado", "habríamos contestado", "habríais contestado", "habrían contestado"], presenteSubjuntivo: ["conteste", "contestes", "conteste", "contestemos", "contestéis", "contesten"], imperfectoSubjuntivo: ["contestara", "contestaras", "contestara", "contestáramos", "contestarais", "contestaran"], participle: "contestado", note: null },
    { inf: "olvidar", en: "to forget", presente: ["olvido", "olvidas", "olvida", "olvidamos", "olvidáis", "olvidan"], preterito: ["olvidé", "olvidaste", "olvidó", "olvidamos", "olvidasteis", "olvidaron"], imperfecto: ["olvidaba", "olvidabas", "olvidaba", "olvidábamos", "olvidabais", "olvidaban"], futuro: ["olvidaré", "olvidarás", "olvidará", "olvidaremos", "olvidaréis", "olvidarán"], condicional: ["olvidaría", "olvidarías", "olvidaría", "olvidaríamos", "olvidaríais", "olvidarían"], presentePerfecto: ["he olvidado", "has olvidado", "ha olvidado", "hemos olvidado", "habéis olvidado", "han olvidado"], pluscuamperfecto: ["había olvidado", "habías olvidado", "había olvidado", "habíamos olvidado", "habíais olvidado", "habían olvidado"], futuroPerfecto: ["habré olvidado", "habrás olvidado", "habrá olvidado", "habremos olvidado", "habréis olvidado", "habrán olvidado"], condicionalPerfecto: ["habría olvidado", "habrías olvidado", "habría olvidado", "habríamos olvidado", "habríais olvidado", "habrían olvidado"], presenteSubjuntivo: ["olvide", "olvides", "olvide", "olvidemos", "olvidéis", "olviden"], imperfectoSubjuntivo: ["olvidara", "olvidaras", "olvidara", "olvidáramos", "olvidarais", "olvidaran"], participle: "olvidado", note: null },
    { inf: "desayunar", en: "to have breakfast", presente: ["desayuno", "desayunas", "desayuna", "desayunamos", "desayunáis", "desayunan"], preterito: ["desayuné", "desayunaste", "desayunó", "desayunamos", "desayunasteis", "desayunaron"], imperfecto: ["desayunaba", "desayunabas", "desayunaba", "desayunábamos", "desayunabais", "desayunaban"], futuro: ["desayunaré", "desayunarás", "desayunará", "desayunaremos", "desayunaréis", "desayunarán"], condicional: ["desayunaría", "desayunarías", "desayunaría", "desayunaríamos", "desayunaríais", "desayunarían"], presentePerfecto: ["he desayunado", "has desayunado", "ha desayunado", "hemos desayunado", "habéis desayunado", "han desayunado"], pluscuamperfecto: ["había desayunado", "habías desayunado", "había desayunado", "habíamos desayunado", "habíais desayunado", "habían desayunado"], futuroPerfecto: ["habré desayunado", "habrás desayunado", "habrá desayunado", "habremos desayunado", "habréis desayunado", "habrán desayunado"], condicionalPerfecto: ["habría desayunado", "habrías desayunado", "habría desayunado", "habríamos desayunado", "habríais desayunado", "habrían desayunado"], presenteSubjuntivo: ["desayune", "desayunes", "desayune", "desayunemos", "desayunéis", "desayunen"], imperfectoSubjuntivo: ["desayunara", "desayunaras", "desayunara", "desayunáramos", "desayunarais", "desayunaran"], participle: "desayunado", note: null },
    { inf: "llover", en: "to rain", presente: ["lluevo", "llueves", "llueve", "llovemos", "llovéis", "llueven"], preterito: ["lloví", "lloviste", "llovió", "llovimos", "llovisteis", "llovieron"], imperfecto: ["llovía", "llovías", "llovía", "llovíamos", "llovíais", "llovían"], futuro: ["lloveré", "lloverás", "lloverá", "lloveremos", "lloveréis", "lloverán"], condicional: ["llovería", "lloverías", "llovería", "lloveríamos", "lloveríais", "lloverían"], presentePerfecto: ["he llovido", "has llovido", "ha llovido", "hemos llovido", "habéis llovido", "han llovido"], pluscuamperfecto: ["había llovido", "habías llovido", "había llovido", "habíamos llovido", "habíais llovido", "habían llovido"], futuroPerfecto: ["habré llovido", "habrás llovido", "habrá llovido", "habremos llovido", "habréis llovido", "habrán llovido"], condicionalPerfecto: ["habría llovido", "habrías llovido", "habría llovido", "habríamos llovido", "habríais llovido", "habrían llovido"], presenteSubjuntivo: ["llueva", "lluevas", "llueva", "llovamos", "llováis", "lluevan"], imperfectoSubjuntivo: ["lloviera", "llovieras", "lloviera", "lloviéramos", "llovierais", "llovieran"], participle: "llovido", note: "Almost always used impersonally in the 3rd person singular: llueve (it's raining), llovió (it rained). Full conjugation shown for reference." },
    { inf: "prepararse", en: "to get ready / prepare oneself", presente: ["me preparo", "te preparas", "se prepara", "nos preparamos", "os preparáis", "se preparan"], preterito: ["me preparé", "te preparaste", "se preparó", "nos preparamos", "os preparasteis", "se prepararon"], imperfecto: ["me preparaba", "te preparabas", "se preparaba", "nos preparábamos", "os preparabais", "se preparaban"], futuro: ["me prepararé", "te prepararás", "se preparará", "nos prepararemos", "os prepararéis", "se prepararán"], condicional: ["me prepararía", "te prepararías", "se prepararía", "nos prepararíamos", "os prepararíais", "se prepararían"], presentePerfecto: ["me he preparado", "te has preparado", "se ha preparado", "nos hemos preparado", "os habéis preparado", "se han preparado"], pluscuamperfecto: ["me había preparado", "te habías preparado", "se había preparado", "nos habíamos preparado", "os habíais preparado", "se habían preparado"], futuroPerfecto: ["me habré preparado", "te habrás preparado", "se habrá preparado", "nos habremos preparado", "os habréis preparado", "se habrán preparado"], condicionalPerfecto: ["me habría preparado", "te habrías preparado", "se habría preparado", "nos habríamos preparado", "os habríais preparado", "se habrían preparado"], presenteSubjuntivo: ["me prepare", "te prepares", "se prepare", "nos preparemos", "os preparéis", "se preparen"], imperfectoSubjuntivo: ["me preparara", "te prepararas", "se preparara", "nos preparáramos", "os prepararais", "se prepararan"], participle: "preparado", note: "Also used non-reflexively as preparar (to prepare something): preparo la cena." },
];

// ============================================================
// DOM ELEMENTS — grabbed inside DOMContentLoaded to ensure they exist
// ============================================================
let loginModal, mainApp, loginForm, welcomeMessage, logoutBtn,
    portalTitle, tabBtns, tabPanes, messageInput, sendMessageBtn, chatMessages,
    aiCompanionTab, aiMessageInput, aiSendBtn, aiChatMessages, signupForm,
    toggleLoginBtn, toggleSignupBtn, aiRecordBtn, signupFields, signupSuccess, goToLoginBtn;

// ============================================================
// INITIALIZATION
// ============================================================
document.addEventListener('DOMContentLoaded', async () => {
    // Grab all DOM elements now that the page is ready
    loginModal     = document.getElementById('loginModal');
    mainApp        = document.getElementById('mainApp');
    loginForm      = document.getElementById('loginForm');
    welcomeMessage = document.getElementById('welcomeMessage');
    logoutBtn      = document.getElementById('logoutBtn');
    portalTitle    = document.getElementById('portalTitle');
    tabBtns        = document.querySelectorAll('.tab-btn');
    tabPanes       = document.querySelectorAll('.tab-pane');
    messageInput   = document.getElementById('messageInput');
    sendMessageBtn = document.getElementById('sendMessage');
    chatMessages   = document.getElementById('chatMessages');
    aiCompanionTab = document.getElementById('aiCompanionTab');
    aiMessageInput = document.getElementById('aiMessageInput');
    aiSendBtn      = document.getElementById('aiSendMessage');
    aiChatMessages = document.getElementById('aiChatMessages');
    signupForm     = document.getElementById('signupForm');
    toggleLoginBtn = document.getElementById('toggleLogin');
    toggleSignupBtn= document.getElementById('toggleSignup');
    aiRecordBtn    = document.getElementById('aiRecordBtn');
    signupFields   = document.getElementById('signupFields');
    signupSuccess  = document.getElementById('signupSuccess');
    goToLoginBtn   = document.getElementById('goToLoginBtn');

    setupEventListeners();
    initTTS();
    // Clear old cached resources so updated poster URLs load
    if (!localStorage.getItem('resourcesCacheV10')) {
        localStorage.removeItem('spanishResources');
        localStorage.setItem('resourcesCacheV10', '1');
    }
    // initCourses() now runs inside showMainApp(), once currentUser (and its subject) is known —
    // calling it here was too early: currentUser is still null for every visitor at this point.

    // Admin preview mode — opened from Students panel
    if (new URLSearchParams(window.location.search).get('preview') === '1') {
        const previewData = sessionStorage.getItem('adminPreviewStudent');
        if (previewData) {
            const s = JSON.parse(previewData);
            currentUser = s;
            history.replaceState(null, '', window.location.pathname);
            // Show a preview banner
            const banner = document.createElement('div');
            banner.style.cssText = 'position:fixed;top:0;left:0;right:0;background:#1e40af;color:#fff;padding:8px 16px;font-size:13px;font-weight:600;z-index:99999;display:flex;justify-content:space-between;align-items:center;';
            banner.innerHTML = `<span>👁 Previewing as: ${escapeHtml(String(s.name || ''))}</span><button onclick="window.close()" style="background:rgba(255,255,255,0.2);border:none;color:#fff;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px;">Close Tab</button>`;
            document.body.appendChild(banner);
            document.body.style.paddingTop = '36px';
            showMainApp();
            return;
        }
    }

    // The old shared-code admin login is gone: an admin signs in with their own account like everyone else.
    // Forget the flag it used to leave behind.
    try { localStorage.removeItem('adminLoggedIn'); } catch (e) {}

    // Handle redirect from a Supabase auth email link.
    // Supabase puts tokens in the URL hash: #access_token=...&type=signup|recovery
    const hash = window.location.hash.substring(1);
    if (hash.includes('access_token')) {
        const params = new URLSearchParams(hash);
        const accessToken = params.get('access_token');
        const refreshToken = params.get('refresh_token');
        const type = params.get('type');
        history.replaceState(null, '', window.location.pathname); // clean the URL

        if (accessToken && type === 'recovery') {
            // Password reset link — don't auto-login, make them set a new
            // password first (the old flow silently logged recovery links in
            // without ever prompting for a new password, which didn't
            // actually solve "I forgot my password").
            _recoveryAccessToken = accessToken;
            _recoveryRefreshToken = refreshToken;
            showLoginModal();
            document.getElementById('loginForm').classList.add('hidden');
            document.getElementById('mainToggle').style.display = 'none';
            document.getElementById('setNewPasswordForm').classList.remove('hidden');
            return;
        }

        if (accessToken) {
            // Get user info from the token
            try {
                const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
                    headers: _headers(accessToken)
                });
                const user = await res.json();
                if (user.id) {
                    _accessToken = accessToken;
                    localStorage.setItem(SESSION_STORE, JSON.stringify({ access_token: accessToken, user }));
                    await loadUserFromSession({ access_token: accessToken, user });
                    return;
                }
            } catch(e) { console.error('Auto-login from confirmation failed:', e); }
        }
    }

    // Restore session from localStorage / sessionStorage
    if (await restoreSavedLogin() === 'offline') startReconnect();
});

// Signs the saved login back in. Returns 'done' (the app or the login form is showing) or 'offline' (the saved login is kept but the
// server could not be reached: the caller shows the reconnect screen and tries again).
async function restoreSavedLogin() {
    const session = sbLoadSession();
    if (session) {
        // Try to refresh the token first (avoids expired token errors)
        if (session.refresh_token) {
            const refreshed = await sbRefreshSession(session.refresh_token);
            if (refreshed.access_token) return loadUserFromSession(refreshed, { retryable: true });
            // Can't reach the server right now: keep the saved login and try again later.
            if (refreshed.offline) return 'offline';
            // rejected: usually this login has really expired. But a refresh code can only be used once, so if another
            // page/tab (or an earlier load cut short by a reload) renewed it first, the saved session now holds a newer
            // code: try that before giving up, so an update-reload never signs anybody out.
            const latest = sbLoadSession();
            if (latest && latest.refresh_token && latest.refresh_token !== session.refresh_token) {
                const again = await sbRefreshSession(latest.refresh_token);
                if (again.access_token) return loadUserFromSession(again, { retryable: true });
                if (again.offline) return 'offline';
            }
            await sbSignOut();
            showLoginModal();
            return 'done';
        }
        return loadUserFromSession(session, { retryable: true });
    }
    showLoginModal();
    return 'done';
}

// ---- no connection at start-up: keep the saved login, say so plainly, and keep trying (no reload needed) ----
let _reconnect = null;
async function serverReachable() {
    try {
        const r = await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_KEY }, signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(6000) : undefined });
        return r.status < 500;
    } catch (e) { return false; }
}
function stopReconnect() {
    if (!_reconnect) return;
    clearTimeout(_reconnect.timer); clearInterval(_reconnect.tick);
    window.removeEventListener('online', _reconnect.onWake); document.removeEventListener('visibilitychange', _reconnect.onVis);
    document.getElementById('reconnectPanel')?.remove();
    ['mainToggle', 'loginForm', 'signupForm'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = ''; });   // (the class names still decide which are shown)
    _reconnect = null;
}
function startReconnect() {
    if (_reconnect) return;
    showLoginModal();   // hides the loading screen and gives us the box to put the message in
    ['mainToggle', 'loginForm', 'signupForm'].forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
    clearErrors();
    const panel = document.createElement('div');
    panel.id = 'reconnectPanel'; panel.className = 'reconnect-panel'; panel.setAttribute('role', 'status'); panel.setAttribute('aria-live', 'polite');
    panel.innerHTML = `<div class="reconnect-spin"><i class="fas fa-circle-notch fa-spin"></i></div>
        <h3>Can't reach the server</h3>
        <p>You are still signed in. We'll keep trying and open the portal as soon as your connection is back.</p>
        <p class="reconnect-status" id="reconnectStatus">Trying again…</p>
        <button type="button" class="login-btn" id="reconnectNow">Try again now</button>
        <button type="button" class="reconnect-link" id="reconnectOther">Sign in with a different account</button>
        <p class="reconnect-tip">Still stuck? Check your Wi-Fi or mobile data, turn off any VPN, or try another network.</p>`;
    document.querySelector('#loginModal .modal-content').appendChild(panel);
    const st = _reconnect = { tries: 0, busy: false, timer: null, tick: null, nextAt: 0 };
    const status = document.getElementById('reconnectStatus');
    const delay = () => Math.min(30000, 4000 * Math.pow(1.7, st.tries));   // 4s, 7s, 12s, 20s, 30s, 30s...
    const schedule = () => { clearTimeout(st.timer); const d = delay(); st.nextAt = Date.now() + d; st.timer = setTimeout(attempt, d); };
    const attempt = async () => {
        if (_reconnect !== st || st.busy) return;
        st.busy = true; clearTimeout(st.timer); status.textContent = 'Trying now…';
        let result = 'offline';
        if (await serverReachable()) result = await restoreSavedLogin();   // only spends the saved login once the server answers
        if (_reconnect !== st) return;
        st.busy = false; st.tries++;
        if (result === 'done') { stopReconnect(); return; }
        schedule();
    };
    st.onWake = () => attempt();
    st.onVis = () => { if (!document.hidden) attempt(); };
    window.addEventListener('online', st.onWake); document.addEventListener('visibilitychange', st.onVis);
    st.tick = setInterval(() => { if (!st.busy && st.nextAt) status.textContent = `Trying again in ${Math.max(1, Math.ceil((st.nextAt - Date.now()) / 1000))}s…`; }, 1000);
    document.getElementById('reconnectNow').addEventListener('click', attempt);
    document.getElementById('reconnectOther').addEventListener('click', () => {
        stopReconnect();
        showLoginModal();
    });
    attempt();
}

// `opts.retryable`: a network failure is reported back as 'offline' (the caller keeps trying) instead of showing the login box.
async function loadUserFromSession(session, opts) {
    try {
        let profile = await sbGetProfile(session.user.id);

        // Profile missing — create it from user_metadata
        if (!profile) {
            const meta = session.user.user_metadata || {};
            await sbInsertProfile({
                id: session.user.id,
                name: meta.name || session.user.email,
                type: meta.type || 'spanish',
                drive_folder: '',
                email: session.user.email || ''
            });
            profile = await sbGetProfile(session.user.id);
        }

        if (!profile) {
            throw new Error('Could not load or create profile.');
        }

        // Is this login one of the admins? (asked of the database with this very token; false for students, and
        // false until supabase/admin_auth.sql has been run, so nothing changes for anyone before then)
        let adminLogin = false;
        try { adminLogin = (await sbRpc('am_i_admin', {}, session.access_token)) === true; } catch (e) {}
        if (adminLogin) {
            currentUser = { ...newAdminUser(), email: session.user.email || '', authed: true };
            showMainApp();
            return 'done';
        }

        currentUser = {
            id: session.user.id,
            name: profile.name,
            type: profile.type,
            driveFolder: profile.drive_folder || '',
            thisWeek: profile.this_week || ''
        };
        aiApplyRemoteVoice(session.user);
        showMainApp();
        aiSyncPull();
        pushSync();
        pushMaybeOpenPractice();
        return 'done';
    } catch(err) {
        console.error('loadUserFromSession error:', err);
        if (err instanceof TypeError) {
            // A network failure, not a bad login: keep the saved session so the next reload signs straight in.
            if (opts && opts.retryable) return 'offline';
            showLoginModal();
            setTimeout(() => showError('loginError', "Can't reach the server right now. Check your connection and reload — you are still signed in."), 100);
            return 'done';
        }
        await sbSignOut();
        showLoginModal();
        setTimeout(() => showError('loginError', 'Could not load your profile. Please try again.'), 100);
        return 'done';
    }
}

function setupEventListeners() {
    loginForm.addEventListener('submit', handleLogin);
    signupForm.addEventListener('submit', handleSignup);
    logoutBtn.addEventListener('click', handleLogout);

    // Enter key triggers signup (the sign-in and admin boxes are real <form>s, so the browser submits them itself)
    ['signupName','signupEmail','signupPassword'].forEach(id => {
        document.getElementById(id).addEventListener('keydown', e => { if (e.key === 'Enter') handleSignup(e); });
    });

    // Toggle between Sign In and Create Account
    toggleLoginBtn.addEventListener('click', () => {
        showLoginFormView();
    });
    toggleSignupBtn.addEventListener('click', () => {
        loginForm.classList.add('hidden');
        signupForm.classList.remove('hidden');
        toggleSignupBtn.classList.add('active');
        toggleLoginBtn.classList.remove('active');
        signupFields.classList.remove('hidden');
        signupSuccess.classList.add('hidden');
    });

    // Tab switching
    tabBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-tab');
            if (tab === 'ai-companion') initAiCompanion();
            showTab(tab);
        });
    });

    sendMessageBtn.addEventListener('click', sendMessage);
    messageInput.addEventListener('keypress', (e) => {
        if (e.key === 'Enter') sendMessage();
    });

    aiSendBtn.addEventListener('click', sendAiMessage);
    // Enter sends, Shift+Enter makes a new line; the box grows with the text.
    aiMessageInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendAiMessage(); }
    });
    aiMessageInput.addEventListener('input', aiAutosize);

    // Voice conversation: tap the mic and talk; it sends by itself and the reply is read aloud
    if (convoSupported()) {
        aiRecordBtn.addEventListener('click', micPress);
        setConvoState('off');
        // Never keep a microphone open while the page is in the background.
        document.addEventListener('visibilitychange', () => { if (document.hidden) { if (convo.on) convoStop(); else noteAbort(); noteCloseMic(); } });
    } else {
        aiRecordBtn.disabled = true;
        aiRecordBtn.title = 'La entrada de voz no está disponible en este navegador. Prueba Chrome, Edge o Safari — o simplemente escribe.';
        aiRecordBtn.style.opacity = '0.4';
        aiRecordBtn.style.cursor = 'not-allowed';
    }

    // Go to sign in after signup success
    goToLoginBtn.addEventListener('click', () => {
        showLoginFormView();
    });
}

function showLoginFormView() {
    loginForm.classList.remove('hidden');
    signupForm.classList.add('hidden');
    toggleLoginBtn.classList.add('active');
    toggleSignupBtn.classList.remove('active');
    document.getElementById('mainToggle').style.display = '';
    clearErrors();
}

function showError(elementId, message) {
    const el = document.getElementById(elementId);
    if (el) { el.textContent = message; el.classList.remove('hidden'); }
}

function clearErrors() {
    ['loginError', 'signupError', 'forgotPasswordError', 'setNewPasswordError'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.classList.add('hidden');
    });
}

// ============================================================
// LOGIN / LOGOUT
// ============================================================
async function handleLogin(e) {
    if (e && e.preventDefault) e.preventDefault();
    clearErrors();

    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    const btn = document.querySelector('#loginForm .login-btn');

    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Signing in...';
    btn.disabled = true;

    try {
        const data = await sbSignIn(email, password);

        if (data.error || data.error_description) {
            showError('loginError', data.error_description || 'Incorrect email or password.');
            return;
        }

        sbSaveSession(data, document.getElementById('rememberMe')?.checked ?? true);
        await loadUserFromSession(data);
    } catch(err) {
        showError('loginError', 'Something went wrong. Please try again.');
        console.error('Login error:', err);
    } finally {
        btn.innerHTML = '<i class="fas fa-sign-in-alt"></i> Sign In';
        btn.disabled = false;
    }
}

function showForgotPasswordForm() {
    clearErrors();
    document.getElementById('mainToggle').style.display = 'none';
    document.getElementById('loginForm').classList.add('hidden');
    document.getElementById('signupForm').classList.add('hidden');
    document.getElementById('forgotPasswordForm').classList.remove('hidden');
    document.getElementById('forgotPasswordFields').classList.remove('hidden');
    document.getElementById('forgotPasswordSuccess').classList.add('hidden');
    document.getElementById('forgotEmail').focus();
}

function backToSignInFromForgot() {
    clearErrors();
    document.getElementById('forgotPasswordForm').classList.add('hidden');
    document.getElementById('loginForm').classList.remove('hidden');
    document.getElementById('mainToggle').style.display = '';
    document.getElementById('toggleLogin').classList.add('active');
    document.getElementById('toggleSignup').classList.remove('active');
}

async function handleForgotPassword(e) {
    if (e && e.preventDefault) e.preventDefault();
    clearErrors();

    const email = document.getElementById('forgotEmail').value.trim();
    if (!email) { showError('forgotPasswordError', 'Enter your email address.'); return; }

    const btn = document.querySelector('#forgotPasswordFields .login-btn');
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Sending...';
    btn.disabled = true;

    try {
        const result = await sbRecoverPassword(email);
        if (!result.ok) {
            showError('forgotPasswordError', result.error_description || result.msg || 'Something went wrong. Please try again.');
            return;
        }
        document.getElementById('forgotEmailDisplay').textContent = email;
        document.getElementById('forgotPasswordFields').classList.add('hidden');
        document.getElementById('forgotPasswordSuccess').classList.remove('hidden');
    } catch(err) {
        showError('forgotPasswordError', 'Something went wrong. Please try again.');
        console.error('Password recovery error:', err);
    } finally {
        btn.innerHTML = '<i class="fas fa-paper-plane"></i> Send Reset Link';
        btn.disabled = false;
    }
}

async function handleSetNewPassword(e) {
    if (e && e.preventDefault) e.preventDefault();
    clearErrors();

    const newPassword = document.getElementById('newPassword').value;
    const confirmPassword = document.getElementById('confirmNewPassword').value;

    if (!newPassword || newPassword.length < 6) {
        showError('setNewPasswordError', 'Password must be at least 6 characters.');
        return;
    }
    if (newPassword !== confirmPassword) {
        showError('setNewPasswordError', 'Passwords do not match.');
        return;
    }
    if (!_recoveryAccessToken) {
        showError('setNewPasswordError', 'This reset link has expired. Please request a new one.');
        return;
    }

    const btn = document.querySelector('#setNewPasswordForm .login-btn');
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
    btn.disabled = true;

    try {
        const result = await sbSetNewPassword(_recoveryAccessToken, newPassword);
        // Supabase Auth errors show up in different shapes depending on the
        // failure (error/error_description for some, msg/error_code for
        // others like an expired or malformed token) — a real success is
        // only ever a genuine user object with an id, so check for that
        // positively rather than just the absence of known error fields.
        if (!result || !result.id) {
            showError('setNewPasswordError', result?.error_description || result?.msg || result?.error || 'This reset link may have expired. Please request a new one.');
            return;
        }
        // Password set — the recovery token is now a valid session token, log them straight in.
        sbSaveSession({ access_token: _recoveryAccessToken, refresh_token: _recoveryRefreshToken, user: result }, true);
        _recoveryAccessToken = null;
        _recoveryRefreshToken = null;
        document.getElementById('setNewPasswordForm').classList.add('hidden');
        await loadUserFromSession({ access_token: _accessToken, user: result });
    } catch(err) {
        showError('setNewPasswordError', 'Something went wrong. Please try again.');
        console.error('Set new password error:', err);
    } finally {
        btn.innerHTML = '<i class="fas fa-key"></i> Set New Password';
        btn.disabled = false;
    }
}

// ============================================================
// ADMIN PORTAL SWITCH — Aaron edits two separate portals (Spanish / Music)
// ============================================================
// The admin is a normal portal user with isAdmin = true and a `type` that says which portal is
// showing. Branding, resources, students and the toolbar all follow that type. The COURSE DATA stays
// one shared list (saveCourses splits it by subject), so the switch only filters what is *shown* —
// never getCourses() itself, or a save would drop the other subject's courses.
const ADMIN_PORTAL_KEY = 'adminPortal';

function adminPortalChoice() {
    try { return localStorage.getItem(ADMIN_PORTAL_KEY) === 'music' ? 'music' : 'spanish'; } catch (e) { return 'spanish'; }
}

// ---- Admin: look through students' pages in place ----
// The admin picks a student (header dropdown, Students panel, or the ‹ › arrows) and sees the portal exactly as that
// student does, in this tab. "Back to admin" returns. Nothing here changes anything for the student.
let adminReturnUser = null;   // the admin, while viewing as a student

async function adminStudentOptions(type) {
    if (!Object.keys(_studentCache || {}).length) {
        const profiles = await sbRpc('admin_list_profiles', { admin_secret: ADMIN_SECRET });
        if (Array.isArray(profiles)) { _studentCache = {}; profiles.forEach(p => { _studentCache[p.id] = p; }); }
    }
    const want = type || activePortal();
    return Object.values(_studentCache || {})
        .filter(p => p.name && (p.type || 'spanish') === want)
        .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function renderAdminStudentSwitch() {
    let box = document.getElementById('adminStudentSwitch');
    if (!currentUser?.isAdmin) { if (box) box.remove(); return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'adminStudentSwitch';
        box.className = 'admin-student-switch';
        ensureAdminHub().querySelector('#adminHubView').appendChild(box);
    }
    const students = await adminStudentOptions();
    box.innerHTML = `<select id="adminStuSelect" aria-label="View the portal as a student">
        <option value="">👤 View as student…</option>
        ${students.map(s => `<option value="${escapeHtml(String(s.id))}">${escapeHtml(String(s.name))}</option>`).join('')}
    </select>`;
    box.querySelector('select').addEventListener('change', e => { if (e.target.value) { closeAdminMenu(); enterStudentView(e.target.value); } });
}

async function enterStudentView(id) {
    const s = _studentCache && _studentCache[id];
    if (!s) { alert('Student data not found. Reload the Students panel and try again.'); return; }
    if (!adminReturnUser && currentUser?.isAdmin) adminReturnUser = currentUser;
    if (!adminReturnUser) return;
    leaveAiChat();   // the admin's own AI chat must not carry over to the student's page
    // The student's tutor can be tried from their page: it runs as the admin preview with this student's plan (nothing is saved).
    practiceAdminPreview = (s.type || 'spanish') === 'spanish' ? { uid: s.id, name: s.name || 'Student' } : null;
    practiceCtx = { loadedFor: null, loadedAt: 0, focus: [], profile: null, sessions: [], path: [] };
    document.getElementById('adminStudentsOverlay')?.classList.add('hidden');
    currentUser = { id: s.id, name: s.name || 'Student', type: s.type || 'spanish', driveFolder: s.drive_folder || '', thisWeek: s.this_week || '', isPreview: true };
    await showMainApp();
    renderStudentViewBar();
}

function exitStudentView() {
    if (!adminReturnUser) return;
    currentUser = adminReturnUser;
    adminReturnUser = null;
    practiceAdminPreview = null;
    practiceCtx = { loadedFor: null, loadedAt: 0, focus: [], profile: null, sessions: [], path: [] };
    leaveAiChat();
    showMainApp();
}

async function renderStudentViewBar() {
    if (!adminReturnUser || !currentUser?.isPreview) return;
    const host = ensureAdminHub().querySelector('#adminHubStudent');
    const list = await adminStudentOptions(currentUser.type || 'spanish');
    const idx = list.findIndex(p => String(p.id) === String(currentUser.id));
    host.innerHTML = `<div class="hub-sv-label">Viewing as <b>${escapeHtml(String(currentUser.name))}</b></div>
        <div class="hub-sv-nav">
            <button type="button" id="svPrev" title="Previous student" aria-label="Previous student">‹</button>
            <select id="svSelect" aria-label="Student">${list.map(p => `<option value="${escapeHtml(String(p.id))}" ${String(p.id) === String(currentUser.id) ? 'selected' : ''}>${escapeHtml(String(p.name))}</option>`).join('')}</select>
            <button type="button" id="svNext" title="Next student" aria-label="Next student">›</button>
        </div>
        <div class="hub-sv-actions">
            <button type="button" id="svEdit" class="admin-btn small">Edit profile</button>
            <button type="button" id="svBack" class="admin-btn small primary">Back to admin</button>
        </div>`;
    const step = (d) => { if (list.length) { closeAdminMenu(); enterStudentView(list[(idx + d + list.length) % list.length].id); } };
    document.getElementById('svPrev').addEventListener('click', () => step(-1));
    document.getElementById('svNext').addEventListener('click', () => step(1));
    document.getElementById('svSelect').addEventListener('change', e => { closeAdminMenu(); enterStudentView(e.target.value); });
    document.getElementById('svEdit').addEventListener('click', () => { closeAdminMenu(); loadAdminStudentsOverlay(currentUser.id); });
    document.getElementById('svBack').addEventListener('click', () => { closeAdminMenu(); exitStudentView(); });
}

function newAdminUser() {
    return { id: 'admin', name: 'Aaron', type: adminPortalChoice(), isAdmin: true, driveFolder: '' };
}

function activePortal() {
    return currentUser?.type === 'music' ? 'music' : 'spanish';
}

async function switchAdminPortal(portal) {
    if (!currentUser?.isAdmin) return;
    const next = portal === 'music' ? 'music' : 'spanish';
    if (next === activePortal()) return;
    try { localStorage.setItem(ADMIN_PORTAL_KEY, next); } catch (e) {}
    currentUser.type = next;
    await showMainApp();
}

// The segmented control in the admin hub (admin only). Built here so it needs no markup of its own.
function renderAdminPortalSwitch() {
    let box = document.getElementById('adminPortalSwitch');
    if (!currentUser?.isAdmin) { if (box) box.remove(); return; }
    if (!box) {
        box = document.createElement('div');
        box.id = 'adminPortalSwitch';
        box.className = 'admin-portal-switch';
        box.setAttribute('role', 'tablist');
        box.setAttribute('aria-label', 'Which portal are you editing?');
        box.innerHTML = `<span class="admin-portal-label">Editing</span>
            <button type="button" role="tab" data-portal="spanish" onclick="switchAdminPortal('spanish')">🗣️ Spanish portal</button>
            <button type="button" role="tab" data-portal="music" onclick="switchAdminPortal('music')">🎵 Music portal</button>`;
        ensureAdminHub().querySelector('#adminHubView').prepend(box);
    }
    box.querySelectorAll('button[data-portal]').forEach(b => {
        const on = b.dataset.portal === activePortal();
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
}

// Toolbar items that only make sense for one portal.
function applyAdminPortalTools() {
    const musicPortal = activePortal() === 'music';
    document.querySelectorAll('#adminMenuDropdown button[onclick*="openPracticeOverlay"], #adminMenuDropdown button[onclick*="openLessonPrep"]')
        .forEach(b => { b.style.display = (currentUser?.isAdmin && musicPortal) ? 'none' : ''; });
}

async function handleSignup(e) {
    if (e && e.preventDefault) e.preventDefault();
    clearErrors();

    const name = document.getElementById('signupName').value.trim();
    const email = document.getElementById('signupEmail').value.trim();
    const password = document.getElementById('signupPassword').value;
    const type = document.getElementById('signupType').value;

    if (!name || !email || !password || !type) { showError('signupError', 'Please fill in all fields.'); return; }
    if (password.length < 6) { showError('signupError', 'Password must be at least 6 characters.'); return; }

    const btn = document.querySelector('#signupFields .login-btn');
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Creating account...';
    btn.disabled = true;

    const data = await sbSignUp(email, password, name, type);

    btn.innerHTML = '<i class="fas fa-user-plus"></i> Create Account';
    btn.disabled = false;

    if (data.error || data.msg) {
        showError('signupError', data.msg || data.error_description || 'Something went wrong. Please try again.');
        return;
    }

    // If email confirmation is off, we get an access_token right away
    if (data.access_token) {
        sbSaveSession(data);
        await loadUserFromSession(data);
        return;
    }

    // Email confirmation required
    signupFields.classList.add('hidden');
    signupSuccess.classList.remove('hidden');
    document.getElementById('successEmailDisplay').textContent = email;
}

async function handleLogout() {
    await sbSignOut();
    localStorage.removeItem('adminLoggedIn');
    try { localStorage.removeItem('adminPreviewSession'); } catch (e) {}
    adminReturnUser = null;
    closeAdminMenu();
    currentUser = null;
    isEditMode = false;
    document.body.classList.remove('admin-edit-mode');
    showLoginModal();
}

function showLoginModal() {
    bootSplashHide();
    loginModal.classList.remove('hidden');
    document.body.classList.add('on-login');   // the floating Book button is for signed-in students only
    mainApp.classList.add('hidden');
    document.getElementById('adminFloatingBar')?.classList.add('hidden');
    document.body.style.overflow = 'hidden';
    showLoginFormView();
}

// ============================================================
// MAIN APP
// ============================================================
// ---- "Add to Home Screen" nudge (rewritten 2026-11-11) ----
// Shown ONLY to a student on a phone/tablet who has not put the portal on their home screen: not inside the installed app, not on a computer,
// not to the admin, and never again once the installed app has been opened on ANY of the student's devices (progress.app is synced).
// A banner on the main page and a card at the end-of-goal moment in the chat both open the same step-by-step guide (iPhone/iPad or Android).
// "Not now" snoozes it for 3 days; after 3 snoozes it stops; "I added it" stops it for good on this device.
const INSTALL_SNOOZE_DAYS = 3, INSTALL_MAX_SNOOZES = 3;
let installPromptEvent = null;   // Android/Chrome: lets the guide offer a one-tap Install button
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPromptEvent = e; });
window.addEventListener('appinstalled', () => { installStateSave({ done: true }); document.getElementById('installTip')?.remove(); });
function installPlatform() {
    const ua = navigator.userAgent || '';
    const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/.test(ua);
    const inApp = /FBAN|FBAV|Instagram|Line\/|MicroMessenger|Snapchat|TikTok|GSA\/|WhatsApp/.test(ua);
    const otherIos = ios && /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
    return { kind: ios ? 'ios' : android ? 'android' : null, inApp, otherIos };
}
function installIsStandalone() { return navigator.standalone === true || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches); }
function installStateLoad() { try { return Object.assign({ n: 0, until: 0, done: false }, JSON.parse(localStorage.getItem('installNudge') || '{}')); } catch (e) { return { n: 0, until: 0, done: false }; } }
function installStateSave(patch) { try { localStorage.setItem('installNudge', JSON.stringify(Object.assign(installStateLoad(), patch))); } catch (e) {} }
function installEligible(ignoreSnooze) {
    if (!currentUser || currentUser.isAdmin || currentUser.isPreview) return false;
    if (!installPlatform().kind || installIsStandalone()) return false;
    let prog = null; try { prog = aiProgressLoad(); } catch (e) {}
    if (prog && prog.app) return false;   // the installed app has been opened on one of their devices
    const st = installStateLoad();
    if (st.done) return false;
    return ignoreSnooze || (st.n < INSTALL_MAX_SNOOZES && Date.now() >= st.until);
}
// Running as the installed app: remember it (synced to the student's other devices) so no browser ever nudges them again.
function installNoteInstalled() {
    if (!currentUser || currentUser.isAdmin || currentUser.isPreview || !installIsStandalone()) return;
    installStateSave({ done: true });
    try {
        if (typeof aiSyncOk === 'function' && aiSyncOk()) {
            const prog = aiProgressLoad();
            if (!prog.app) { aiProgressSave({ ...prog, app: Date.now() }); aiSyncSoon(); }
        }
    } catch (e) {}
}
function installSnooze() { const st = installStateLoad(); installStateSave({ n: st.n + 1, until: Date.now() + INSTALL_SNOOZE_DAYS * 86400000 }); }
const installT = html => (window.i18n && window.i18n.t) ? window.i18n.t(html) : html;   // whole-sentence Spanish lookup (see i18n.js)
const INSTALL_DONE_STEP = '<li><i class="fas fa-graduation-cap"></i><span>Open the new icon on your Home Screen and sign in once. From then on it opens like an app.</span></li>';
function installGuideSteps() {
    const p = installPlatform();
    let steps;
    if (!p.kind) {
        steps = ['<li><i class="fas fa-mobile-screen-button"></i><span>Open this same link on your phone: in <b>Safari</b> on an iPhone, in <b>Chrome</b> on Android. The steps to add it appear there.</span></li>'];
        return steps.map(installT).join('');
    }
    if (p.kind === 'ios') {
        steps = [];
        if (p.inApp) steps.push('<li><i class="fas fa-compass"></i><span>This page is open inside another app. Tap <b>⋯</b> or the share icon and choose <b>Open in Safari</b> first.</span></li>');
        else if (p.otherIos) steps.push('<li><i class="fas fa-compass"></i><span>This works best in <b>Safari</b>. If you do not see the option below, open this page in Safari.</span></li>');
        steps.push('<li><i class="fas fa-arrow-up-from-bracket"></i><span>Tap the <b>Share</b> button (the square with an arrow). On newer iPhones it is inside the <b>≡</b> menu at the bottom of Safari.</span></li>',
            '<li><i class="fas fa-square-plus"></i><span>Tap <b>View More</b> if you see it, then tap <b>Add to Home Screen</b>.</span></li>',
            '<li><i class="fas fa-check"></i><span>Tap <b>Add</b> in the top corner.</span></li>', INSTALL_DONE_STEP);
    } else {
        steps = ['<li><i class="fas fa-ellipsis-vertical"></i><span>Tap the <b>⋮</b> menu in the top corner of your browser.</span></li>',
            '<li><i class="fas fa-square-plus"></i><span>Tap <b>Install app</b> or <b>Add to Home screen</b>.</span></li>',
            '<li><i class="fas fa-check"></i><span>Tap <b>Install</b>.</span></li>', INSTALL_DONE_STEP];
    }
    return steps.map(installT).join('');
}
function installOpenGuide() {
    document.getElementById('installGuide')?.remove();
    const el = document.createElement('div');
    el.id = 'installGuide'; el.className = 'install-guide';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    const oneTap = installPromptEvent ? '<button type="button" class="install-primary" data-install-now><i class="fas fa-download"></i> Install now</button>' : '';
    el.innerHTML = `<div class="install-card">
        <button type="button" class="install-x" data-install-close aria-label="Close"><i class="fas fa-xmark"></i></button>
        <div class="install-icon"><i class="fas fa-mobile-screen-button"></i></div>
        <h3>Add the portal to your Home Screen</h3>
        <p>It opens in one tap like an app, and it lets you turn on practice reminders.</p>
        ${oneTap}
        <ol class="install-steps">${installGuideSteps()}</ol>
        <div class="install-actions"><button type="button" class="install-primary" data-install-done>I added it</button><button type="button" class="install-later" data-install-close>Close</button></div>
    </div>`;
    document.body.appendChild(el);
    const close = () => el.remove();
    el.addEventListener('click', e => { if (e.target === el) close(); });
    el.querySelectorAll('[data-install-close]').forEach(b => b.addEventListener('click', close));
    el.querySelector('[data-install-done]').addEventListener('click', () => { installStateSave({ done: true }); document.getElementById('installTip')?.remove(); close(); });
    const now = el.querySelector('[data-install-now]');
    if (now) now.addEventListener('click', async () => {
        try { installPromptEvent.prompt(); await installPromptEvent.userChoice; } catch (e) {}
        installPromptEvent = null; close();
    });
}
function maybeShowInstallTip() {
    if (document.getElementById('installTip') || !installEligible()) return;
    const tip = document.createElement('div');
    tip.id = 'installTip';
    tip.className = 'install-tip';
    tip.innerHTML = '<i class="fas fa-mobile-alt"></i><span>Put the portal on your Home Screen: it opens like an app and lets you turn on practice reminders.</span><div class="install-tip-btns"><button type="button" class="install-tip-yes">Show me how</button><button type="button" class="install-tip-no">Not now</button></div>';
    tip.querySelector('.install-tip-yes').addEventListener('click', () => installOpenGuide());
    tip.querySelector('.install-tip-no').addEventListener('click', () => { tip.remove(); installSnooze(); });
    const main = document.querySelector('#mainApp main');
    if (main) main.prepend(tip);
}
// In the practice chat, right after the daily goal: the same nudge as a card (after the reminders offer has had its turn).
function aiInstallCard() {
    if (!installEligible() || document.getElementById('aiInstallCard')) return;
    const box = document.getElementById('aiChatMessages');
    if (!box) return;
    const el = document.createElement('div');
    el.id = 'aiInstallCard'; el.className = 'ai-milestone ai-milestone-push'; el.setAttribute('role', 'status');
    el.innerHTML = `<i class="fas fa-mobile-screen-button"></i><div><b>Keep it on your Home Screen</b><span>It opens in one tap like an app, and you can turn on practice reminders.</span>
        <span class="ai-push-actions"><button type="button" class="ai-gbtn" data-ic-yes>Show me how</button><button type="button" class="ai-push-no" data-ic-no>Not now</button></span></div>`;
    box.appendChild(el);
    aiScrollToEnd(box);
    el.querySelector('[data-ic-yes]').addEventListener('click', () => installOpenGuide());
    el.querySelector('[data-ic-no]').addEventListener('click', () => { el.remove(); installSnooze(); });
}

// Which tabs are shown. The music portal (a music student, or the admin looking at it) has no Resources tab yet, because it was only a
// "Coming Soon" placeholder, and it has a Community tab with the posts moved over from Skool. "Class notes & homework" is there for
// everyone: Aaron's students see their folder, anyone else sees what lessons with him include and a way to book (populatePersonalFolder).
// The Spanish portal is unchanged. The phone menu and the Home tiles are built from the visible tab buttons, so they follow automatically.
function applyStudentTabs() {
    const music = activePortal() === 'music';
    const show = (tab, on) => {
        const b = document.querySelector(`#tabNav .tab-btn[data-tab="${tab}"]`);
        if (b) b.style.display = on ? '' : 'none';
    };
    show('resources', !music);
    show('your-space', true);
    show('community', music);
}

async function showMainApp() {
    bootSplashHide();
    loginModal.classList.add('hidden');
    document.body.classList.remove('on-login');
    mainApp.classList.remove('hidden');
    document.body.style.overflow = 'auto';

    // Header
    welcomeMessage.textContent = `Welcome, ${currentUser.name}!`;
    const isMusic = currentUser.type === 'music';
    portalTitle.textContent = isMusic ? 'Aaron Siebert Music' : 'Spanish with Aaron';
    document.title = portalTitle.textContent;
    document.getElementById('portalIcon').classList.toggle('hidden', isMusic);
    document.getElementById('portalLogoImg').classList.toggle('hidden', !isMusic);
    navRefreshAvatars();
    renderAdminHub();
    renderAdminPortalSwitch();
    renderAdminStudentSwitch();
    applyAdminPortalTools();

    // AI companion is hidden by default; it appears per student once Aaron enables Speaking Practice for them.
    // Courses tab is shown for both — each subject only ever renders/fetches its own courses.
    aiCompanionTab.style.display = 'none';
    // Login must never depend on practice.js loading (e.g. a stale cached index.html without its script tag).
    if (typeof practiceMaybeShowTab === 'function') practiceMaybeShowTab(); // shows the tab only for students Aaron has switched on
    // The admin gets the tool too (as a preview: sign in once, pick a student to practise as, nothing is saved).
    if (currentUser.isAdmin && activePortal() === 'spanish') aiCompanionTab.style.display = '';
    document.getElementById('coursesTab').style.display = '';
    applyStudentTabs();

    // Show admin toolbar if admin
    const adminBar = document.getElementById('adminFloatingBar');
    if (adminBar) adminBar.classList.toggle('hidden', !currentUser.isAdmin);

    // Populate all tabs
    populateResources();
    populatePersonalFolder();
    updateCommunityDescription();
    populateCommunity();
    setTimeout(() => { installNoteInstalled(); maybeShowInstallTip(); }, 2500);   // after the first sync pull, so a student who installed on another device is not nudged

    // Everyone lands on Home (tiles to every part of their space); the admin reaches the course editor from the My courses tile.
    showTab('home');
    // Don't leave the page blank while the course list loads.
    const loadingGrid = document.getElementById('courseGrid');
    if (loadingGrid && !loadingGrid.children.length) {
        document.getElementById('noCoursesMsg').classList.add('hidden');
        loadingGrid.innerHTML = '<div class="grid-loading"><i class="fas fa-circle-notch fa-spin"></i> Loading courses…</div>';
    }
    // Must run after currentUser is set (it decides which subject's catalog to fetch) —
    // NOT at DOMContentLoaded time, when currentUser is still null for every user.
    await initCourses();
    renderCourseList();
    homeRender();   // the course tile now knows how many courses there are
}

// ============================================================
// RESOURCES TAB (shared per type)
// ============================================================
function getResources() {
    const stored = localStorage.getItem('spanishResources');
    return stored ? JSON.parse(stored) : sharedResources.spanish;
}

function saveResources(data) {
    localStorage.setItem('spanishResources', JSON.stringify(data));
}

function populateResources() {
    const container = document.getElementById('resourcesContent');
    const resources = currentUser.type === 'spanish' ? getResources() : sharedResources.music;
    if (!resources) { container.innerHTML = '<p>No resources available yet.</p>'; return; }

    if (currentUser.type === 'music') {
        let html = `<div class="coming-soon-section"><div class="coming-soon-overlay"><div class="coming-soon-badge"><i class="fas fa-clock"></i> Coming Soon</div><p>Resources are being curated for you. Check back soon!</p></div><div class="coming-soon-content">`;
        (resources.sections || []).forEach(section => {
            html += `<div class="resource-section"><h3><i class="${section.icon}"></i> ${section.title}</h3><div class="link-grid">${section.links.map(link => `<div class="link-card disabled"><i class="${link.icon}"></i><span>${link.label}</span></div>`).join('')}</div></div>`;
        });
        html += `</div></div>`;
        container.innerHTML = html;
        return;
    }

    const items = [];

    items.push({
        id: 'resAccVerbs', icon: 'fas fa-table', label: 'Verb Conjugator',
        body: renderVerbConjugatorTool()
    });

    (resources.sections || []).forEach((section, i) => {
        items.push({
            id: `resAccSec${i}`, icon: section.icon, label: section.title,
            body: `
                <div class="link-grid">
                    ${section.links.map(link => `
                        <a href="${link.url}" target="_blank" class="link-card">
                            <i class="${link.icon}"></i>
                            <span>${link.label}</span>
                        </a>
                    `).join('')}
                </div>`
        });
    });

    if (resources.mediaContent) {
        const media = resources.mediaContent;
        items.push({
            id: 'resAccMedia', icon: media.icon, label: media.title,
            body: `
                <p class="media-subtitle">${media.subtitle}</p>
                ${media.categories.map(cat => `
                    <div class="media-category-group">
                        <div class="media-category-label"><i class="fas fa-circle" style="font-size:7px;margin-right:6px;opacity:0.5;"></i> ${cat.name}</div>
                        <div class="media-grid-sm">
                            ${cat.items.map(item => `
                                <a href="${item.url}" target="_blank" class="media-card-sm">
                                    <div class="media-poster-sm">
                                        ${item.poster
                                            ? `<img src="${item.poster}" alt="${item.title}" onerror="posterLoadFailed(this)">`
                                            : item.wikiTitle
                                                ? `<img data-wiki="${item.wikiTitle}" alt="${item.title}" style="display:none"><div class="poster-placeholder" style="display:flex"><i class="fas fa-film"></i></div>`
                                                : `<div class="poster-placeholder"><i class="fas fa-film"></i></div>`
                                        }
                                        <span class="media-type-badge-sm">${item.type === 'tv' ? 'TV' : 'FILM'}</span>
                                    </div>
                                    <div class="media-info-sm">
                                        <h5>${item.title}</h5>
                                        <span>${item.year}</span>
                                    </div>
                                </a>
                            `).join('')}
                        </div>
                    </div>
                `).join('')}`
        });
    }

    if (resources.instagramContent) {
        const insta = resources.instagramContent;
        items.push({
            id: 'resAccInsta', icon: insta.icon, label: insta.title,
            body: `
                <p class="media-subtitle">${insta.subtitle}</p>
                ${insta.categories.map(cat => `
                    <div class="media-category-group">
                        <div class="media-category-label"><i class="fas fa-circle" style="font-size:7px;margin-right:6px;opacity:0.5;"></i> ${cat.name}</div>
                        <div class="insta-chip-row">
                            ${cat.items.map(item => `
                                <a href="${item.url}" target="_blank" class="insta-chip">
                                    <i class="fab fa-instagram"></i>${item.handle}
                                </a>
                            `).join('')}
                        </div>
                    </div>
                `).join('')}`
        });
    }

    container.innerHTML = `
        <div class="res-accordion">
            ${items.map((it, i) => `
                <div class="res-accordion-item">
                    <button type="button" class="res-accordion-header${i === 0 ? ' active' : ''}" onclick="toggleResourceAccordion('${it.id}')" data-accitem="${it.id}">
                        <i class="${it.icon} res-acc-icon"></i>${it.label}
                        <i class="fas fa-chevron-down res-accordion-chevron"></i>
                    </button>
                    <div class="res-accordion-content" id="${it.id}">
                        <div class="res-accordion-content-inner">${it.body}</div>
                    </div>
                </div>
            `).join('')}
        </div>`;
    loadMoviePosters();
    const firstContent = container.querySelector('.res-accordion-content');
    if (firstContent) firstContent.style.maxHeight = firstContent.scrollHeight + 'px';
}

function toggleResourceAccordion(itemId) {
    const header = document.querySelector(`[data-accitem="${itemId}"]`);
    const wasActive = header.classList.contains('active');
    document.querySelectorAll('.res-accordion-header').forEach(h => h.classList.remove('active'));
    document.querySelectorAll('.res-accordion-content').forEach(c => { c.style.maxHeight = '0px'; });
    if (!wasActive) {
        header.classList.add('active');
        const content = document.getElementById(itemId);
        content.style.maxHeight = content.scrollHeight + 'px';
    }
}

// ============================================================
// VERB CONJUGATOR TOOL — type-ahead lookup over verbConjugations
// ============================================================
const VERB_PERSONS = ['yo', 'tú', 'él/ella/Ud.', 'nosotros/as', 'vosotros/as', 'ellos/ellas/Uds.'];

// Every tense/mood available per verb, in the order they're taught. "all"
// shows every one stacked; picking a specific tense shows just that one,
// larger and easier to focus on.
const VERB_TENSES = [
    { key: 'all', label: 'All tenses' },
    { key: 'presente', label: 'Presente (Present)' },
    { key: 'preterito', label: 'Pretérito (Preterite)' },
    { key: 'imperfecto', label: 'Imperfecto (Imperfect)' },
    { key: 'futuro', label: 'Futuro (Future)' },
    { key: 'condicional', label: 'Condicional (Conditional)' },
    { key: 'presentePerfecto', label: 'Pretérito Perfecto (Present Perfect)' },
    { key: 'pluscuamperfecto', label: 'Pluscuamperfecto (Past Perfect)' },
    { key: 'futuroPerfecto', label: 'Futuro Perfecto (Future Perfect)' },
    { key: 'condicionalPerfecto', label: 'Condicional Perfecto (Conditional Perfect)' },
    { key: 'presenteSubjuntivo', label: 'Presente de Subjuntivo (Present Subjunctive)' },
    { key: 'imperfectoSubjuntivo', label: 'Imperfecto de Subjuntivo (Imperfect Subjunctive)' },
];

let _verbToolCurrentInf = null;

function normalizeVerbQuery(s) {
    return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
}

function renderVerbConjugatorTool() {
    return `
        <div class="verb-tool">
            <div class="verb-search-wrap">
                <i class="fas fa-magnifying-glass verb-search-icon"></i>
                <input type="text" class="verb-search-input" id="verbSearchInput"
                    placeholder="Search a verb… (e.g. tener, or &quot;to have&quot;)"
                    oninput="onVerbSearchInput(this.value)" autocomplete="off">
            </div>
            <div id="verbResultsChips" class="verb-results-chips"></div>
            <div class="verb-tense-picker-wrap">
                <label for="verbTenseSelect">Tense</label>
                <select id="verbTenseSelect" onchange="onVerbTenseChange(this.value)">
                    ${VERB_TENSES.map(t => `<option value="${t.key}">${t.label}</option>`).join('')}
                </select>
            </div>
            <div id="verbTableContainer" class="verb-table-container">
                <p class="verb-hint">Type a verb in Spanish or English, then pick any tense to see its full conjugation.</p>
            </div>
        </div>`;
}

function verbChipHTML(inf, active) {
    return `<button type="button" class="verb-chip${active ? ' active' : ''}" onclick="selectVerbChip('${inf}')">${inf}</button>`;
}

function renderVerbTable(verb, tenseKey) {
    tenseKey = tenseKey || 'all';
    const tenseCol = (label, forms) => `
        <div class="verb-tense-col">
            <div class="verb-tense-title">${label}</div>
            ${forms.map((form, i) => `
                <div class="verb-person-row">
                    <span class="verb-person">${VERB_PERSONS[i]}</span>
                    <span class="verb-form">${form}</span>
                </div>`).join('')}
        </div>`;

    const tensesToShow = tenseKey === 'all'
        ? VERB_TENSES.filter(t => t.key !== 'all')
        : VERB_TENSES.filter(t => t.key === tenseKey);

    return `
        <div class="verb-table-card">
            <div class="verb-table-header">
                <span class="verb-inf">${verb.inf}</span>
                <span class="verb-en">${verb.en}</span>
            </div>
            ${verb.note ? `<p class="verb-note"><i class="fas fa-circle-info"></i> ${verb.note}</p>` : ''}
            <div class="verb-conj-grid">
                ${tensesToShow.map(t => tenseCol(t.label, verb[t.key])).join('')}
            </div>
        </div>`;
}

function currentVerbTense() {
    return document.getElementById('verbTenseSelect')?.value || 'all';
}

function onVerbSearchInput(rawQuery) {
    const chipsEl = document.getElementById('verbResultsChips');
    const tableEl = document.getElementById('verbTableContainer');
    const q = normalizeVerbQuery(rawQuery);

    if (!q) {
        _verbToolCurrentInf = null;
        chipsEl.innerHTML = '';
        tableEl.innerHTML = '<p class="verb-hint">Type a verb in Spanish or English, then pick any tense to see its full conjugation.</p>';
        resizeOpenResAccordion();
        return;
    }

    const matches = verbConjugations
        .filter(v => normalizeVerbQuery(v.inf).includes(q) || normalizeVerbQuery(v.en).includes(q))
        .slice(0, 8);

    if (matches.length === 0) {
        _verbToolCurrentInf = null;
        chipsEl.innerHTML = '';
        tableEl.innerHTML = '<p class="verb-hint">No matches. Try the infinitive (e.g. "volver") or an English meaning (e.g. "to return").</p>';
        resizeOpenResAccordion();
        return;
    }

    const exact = matches.find(v => normalizeVerbQuery(v.inf) === q);

    if (matches.length === 1 || exact) {
        const chosen = exact || matches[0];
        _verbToolCurrentInf = chosen.inf;
        chipsEl.innerHTML = matches.length > 1 ? matches.map(v => verbChipHTML(v.inf, v.inf === chosen.inf)).join('') : '';
        tableEl.innerHTML = renderVerbTable(chosen, currentVerbTense());
    } else {
        _verbToolCurrentInf = null;
        chipsEl.innerHTML = matches.map(v => verbChipHTML(v.inf, false)).join('');
        tableEl.innerHTML = '<p class="verb-hint">Select a verb above.</p>';
    }
    resizeOpenResAccordion();
}

function selectVerbChip(inf) {
    const verb = verbConjugations.find(v => v.inf === inf);
    if (!verb) return;
    _verbToolCurrentInf = inf;
    document.querySelectorAll('.verb-chip').forEach(c => c.classList.toggle('active', c.textContent === inf));
    document.getElementById('verbTableContainer').innerHTML = renderVerbTable(verb, currentVerbTense());
    resizeOpenResAccordion();
}

function onVerbTenseChange(tenseKey) {
    if (!_verbToolCurrentInf) return;
    const verb = verbConjugations.find(v => v.inf === _verbToolCurrentInf);
    if (!verb) return;
    document.getElementById('verbTableContainer').innerHTML = renderVerbTable(verb, tenseKey);
    resizeOpenResAccordion();
}

function resizeOpenResAccordion() {
    const activeHeader = document.querySelector('.res-accordion-header.active');
    if (!activeHeader) return;
    const content = document.getElementById(activeHeader.dataset.accitem);
    if (content) content.style.maxHeight = content.scrollHeight + 'px';
}

function posterLoadFailed(img) {
    if (img.parentElement) img.parentElement.innerHTML = '<div class="poster-placeholder"><i class="fas fa-film"></i></div>';
}

async function loadMoviePosters() {
    const imgs = document.querySelectorAll('img[data-wiki]');
    for (const img of imgs) {
        try {
            const title = encodeURIComponent(img.dataset.wiki);
            const res = await fetch(`https://en.wikipedia.org/w/api.php?action=query&titles=${title}&prop=pageimages&format=json&pithumbsize=200&pilicense=any&redirects=1&origin=*`);
            const data = await res.json();
            const page = Object.values(data.query.pages)[0];
            if (page.thumbnail?.source) {
                img.onerror = () => posterLoadFailed(img);
                img.src = page.thumbnail.source;
                img.style.display = '';
                if (img.nextElementSibling) img.nextElementSibling.style.display = 'none';
            }
        } catch(e) {}
    }
}

// YOUR SPACE TAB (personal Drive folder)
// ============================================================
// Students' materials links are saved by hand and by automation in several shapes: a full URL, or
// just the Drive folder/file ID. A bare ID used to become a broken relative link (aaron-learning.com/<id>).
function driveLinkFor(value) {
    const v = String(value == null ? '' : value).trim();
    if (!v) return '';
    if (/^https?:\/\//i.test(v)) return v;
    if (/^[A-Za-z0-9_-]{20,}$/.test(v)) return `https://drive.google.com/drive/folders/${v}`;
    if (/^(drive|docs)\.google\.com\//i.test(v)) return 'https://' + v;
    return '';
}

function openStudentFolder() {
    const url = driveLinkFor(currentUser?.driveFolder);
    if (url) window.open(url, '_blank', 'noopener');
}

function populatePersonalFolder() {
    const container = document.getElementById('personalFolder');

    // Build "This Week" card if there's a note from Aaron
    const thisWeekHtml = currentUser.thisWeek ? `
        <div style="background:linear-gradient(135deg,#eff6ff,#e0f2fe);border:1px solid #bfdbfe;border-radius:var(--radius-lg);padding:20px 24px;margin-bottom:16px;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">
                <div style="background:#2563eb;color:#fff;border-radius:50%;width:32px;height:32px;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
                    <i class="fas fa-thumbtack" style="font-size:13px;"></i>
                </div>
                <div>
                    <h4 style="font-size:14px;font-weight:700;color:#1e40af;margin:0;">This Week from Aaron</h4>
                </div>
            </div>
            <p style="font-size:14px;line-height:1.7;color:#1e3a5f;white-space:pre-wrap;">${escapeHtml(String(currentUser.thisWeek))}</p>
        </div>
    ` : '';

    if (!driveLinkFor(currentUser.driveFolder)) {
        // Music portal: someone with no folder and no weekly note is not (yet) one of Aaron's students, so show what lessons with him include and a way to book.
        if (activePortal() === 'music' && !currentUser.thisWeek) {
            container.innerHTML = `
                <div class="folder-card cta-card">
                    <i class="fas fa-clipboard-list"></i>
                    <h4>Class notes &amp; homework come with lessons</h4>
                    <p>When we work together one-to-one, this is where you'll find the notes from every class, homework built around your goals, and your own private folder with everything we cover.</p>
                    <button class="access-btn cta-btn" onclick="window.open('https://calendly.com/aaronsiebertsio/lesson', '_blank')">
                        <i class="fas fa-calendar-plus"></i> Book your first lesson to begin
                    </button>
                </div>
            `;
            return;
        }
        if (currentUser.isNewSignup) {
            container.innerHTML = thisWeekHtml + `
                <div class="folder-card cta-card">
                    <i class="fas fa-lock"></i>
                    <h4>Your Personal Learning Space</h4>
                    <p>When you start lessons with Aaron, you'll get your own private folder with personalized materials, lesson notes, and assignments — all tailored to your learning goals.</p>
                    <button class="access-btn cta-btn" onclick="window.open('https://calendly.com/aaronsiebertsio/lesson', '_blank')">
                        <i class="fas fa-calendar-plus"></i> Book Your First Lesson
                    </button>
                </div>
            `;
        } else {
            container.innerHTML = thisWeekHtml + `
                <div class="folder-card">
                    <i class="fab fa-google-drive"></i>
                    <h4>${escapeHtml(currentUser.name || '')}'s Folder</h4>
                    <p>Your personal folder is being set up. Check back soon!</p>
                </div>
            `;
        }
        return;
    }

    container.innerHTML = thisWeekHtml + `
        <div class="folder-card">
            <i class="fab fa-google-drive"></i>
            <h4>${escapeHtml(currentUser.name || '')}'s Folder</h4>
            <p>Access your personal learning materials, lesson notes, and assignments</p>
            <button class="access-btn" onclick="openStudentFolder()">
                <i class="fas fa-external-link-alt"></i> Open Your Google Drive Folder
            </button>
        </div>
    `;
}

// ============================================================
// COMMUNITY TAB
// ============================================================
function updateCommunityDescription() {
    const desc = document.getElementById('communityDescription');
    if (!desc) return;
    desc.textContent = currentUser.type === 'music'
        ? 'Connect with fellow music students'
        : 'Connect with fellow Spanish students — practice, ask questions, share tips!';
}

// The music portal's Community tab is a read-only feed of the posts moved over from the Skool group. (The old chat box here only ever showed
// what you typed on your own screen: nothing was saved or sent, so it stays hidden.) The posts are one small file in the public media bucket
// (music/community/posts.json, written by the admin), so they can be changed without a release.
const COMMUNITY_POSTS_URL = `${SUPABASE_URL}/storage/v1/object/public/course-media/music/community/posts.json`;
let _communityLoaded = false;

function communityDate(iso) {
    const d = new Date(String(iso || '') + 'T12:00:00');
    return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}
// Escape first, then turn plain web addresses into links and new lines into line breaks.
function communityBody(text) {
    return escapeHtml(String(text || ''))
        .replace(/(https?:\/\/[^\s<]+)/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`)
        .replace(/\n/g, '<br>');
}
function renderCommunityPost(p) {
    const embed = p.video ? youtubeToEmbed(p.video) : null;
    const img = p.image ? (/^https?:\/\//.test(p.image) ? p.image : `${SUPABASE_URL}/storage/v1/object/public/course-media/${p.image}`) : '';
    const author = String(p.author || 'Aaron Siebert');
    return `<article class="community-post">
        <header class="community-post-head">
            <span class="community-avatar" aria-hidden="true">${escapeHtml(author.trim().charAt(0).toUpperCase())}</span>
            <div><b>${escapeHtml(author)}</b><span class="community-date">${escapeHtml(communityDate(p.date))}</span></div>
        </header>
        ${p.title ? `<h4 class="community-post-title">${escapeHtml(p.title)}</h4>` : ''}
        <div class="community-post-body">${communityBody(p.text)}</div>
        ${embed ? `<div class="lesson-video-wrapper"><iframe src="${embed}" frameborder="0" allowfullscreen loading="lazy" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>` : ''}
        ${img ? `<img class="community-post-img" src="${escapeAttr(img)}" alt="" loading="lazy">` : ''}
    </article>`;
}
async function populateCommunity() {
    if (activePortal() !== 'music') return;
    const sec = document.querySelector('#community .community-section');
    if (!sec) return;
    const chat = sec.querySelector('.chat-container');
    if (chat) chat.style.display = 'none';
    const h = sec.querySelector('h3');
    if (h) h.innerHTML = '<i class="fas fa-comments"></i> Community';
    const desc = document.getElementById('communityDescription');
    if (desc) desc.textContent = 'News and posts from Aaron';
    let feed = document.getElementById('communityFeed');
    if (!feed) { feed = document.createElement('div'); feed.id = 'communityFeed'; feed.className = 'community-feed'; sec.appendChild(feed); }
    if (_communityLoaded) return;
    feed.innerHTML = '<div class="grid-loading"><i class="fas fa-circle-notch fa-spin"></i> Loading…</div>';
    try {
        const r = await fetch(COMMUNITY_POSTS_URL, { cache: 'no-cache' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const posts = ((await r.json()).posts || []).filter(p => p && (p.text || p.title))
            .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
        feed.innerHTML = posts.length ? posts.map(renderCommunityPost).join('') : '<p class="community-empty">No posts yet.</p>';
        _communityLoaded = true;
    } catch (e) {
        feed.innerHTML = '<p class="community-empty">The posts could not be loaded right now. Please try again in a moment.</p>';
    }
}

// ============================================================
// TAB SWITCHING
// ============================================================
// The floating "Book Your Next Lesson" button sat on top of the chat's send button, so it hides while
// the Speaking Practice chat (or its recap) is on screen.
function syncAiChatClass() {
    const tab = document.getElementById('ai-companion');
    const chatOpen = !!tab && tab.classList.contains('active') &&
        (!document.getElementById('aiChatView')?.classList.contains('hidden') || !document.getElementById('aiRecapView')?.classList.contains('hidden'));
    document.body.classList.toggle('ai-chat-open', chatOpen);
    // The live chat itself (not the recap): the admin's floating tools button moves into its header instead of covering the mic.
    const chatLive = !!tab && tab.classList.contains('active') && !document.getElementById('aiChatView')?.classList.contains('hidden');
    document.body.classList.toggle('ai-chat-live', chatLive);
    // The practice tab is a normal tab (same header, same tab row, same card) whose content fills the rest of the screen.
    document.body.classList.toggle('on-ai-tab', !!tab && tab.classList.contains('active'));
}

// The practice tab's long name does not fit a phone's tab row: keep both and let the stylesheet pick.
(function () {
    const b = document.getElementById('aiCompanionTab');
    if (b && !b.querySelector('.tab-long')) b.innerHTML = '<i class="fas fa-robot"></i><span class="tab-long">Speaking &amp; Writing Practice</span><span class="tab-short">Practice</span>';
})();

function showTab(tabName) {
    tabBtns.forEach(btn => btn.classList.remove('active'));
    tabPanes.forEach(pane => pane.classList.remove('active'));

    const activeBtn = document.querySelector(`[data-tab="${tabName}"]`);
    const activePane = document.getElementById(tabName);

    if (activeBtn) activeBtn.classList.add('active');
    if (activePane) activePane.classList.add('active');
    // On a phone the tab row scrolls sideways: bring the chosen tab into view.
    const tabRow = activeBtn && activeBtn.parentElement;
    if (tabRow && tabRow.scrollWidth > tabRow.clientWidth) {
        tabRow.scrollTo({ left: activeBtn.offsetLeft - (tabRow.clientWidth - activeBtn.offsetWidth) / 2, behavior: 'smooth' });
    }
    if (tabName !== 'ai-companion' && typeof convo !== 'undefined' && convo.on) convoStop();
    syncAiChatClass();
    if (tabName === 'home') homeRender();
    document.body.classList.toggle('not-home', tabName !== 'home');   // drives the phone "‹ Home" button

    if (tabName === 'community') {
        setTimeout(() => messageInput.focus(), 100);
    }
}

// ============================================================
// HOME — the screen a student lands on (2026-11-17)
// ============================================================
// One plain tile per part of the student's space that is actually switched on for them (the tiles are read from the visible tab buttons, so the music portal, a
// student without practice, or one without a folder simply gets fewer tiles) and one "next up" card. A dot on the notes tile says Aaron left a note this week. Everything opens the
// existing tab; nothing here stores data. The header title also brings the student back here from anywhere.
function homeTabOn(tab) {
    const b = document.querySelector(`#tabNav .tab-btn[data-tab="${tab}"]`);
    return !!b && b.style.display !== 'none';
}
function homeGo(tab, courseId) {
    const btn = document.querySelector(`#tabNav .tab-btn[data-tab="${tab}"]`);
    if (btn) btn.click(); else showTab(tab);
    if (courseId) openCourse(courseId);
    window.scrollTo(0, 0);
}
function homeRender() {
    const el = document.getElementById('homeContent');
    if (!el || !currentUser) return;
    const first = String(currentUser.name || '').trim().split(/\s+/)[0] || '';
    let courses = [];
    try { courses = (getCourses() || []).filter(c => c && c.id); } catch (e) {}
    const lastCourse = courses.find(c => { const l = getLastLesson(c.id); return l && (c.lessons || []).some(x => x.id === l); });
    const practiceOn = homeTabOn('ai-companion');
    let st = null;
    if (practiceOn) { try { st = aiStreakNow(); } catch (e) {} }
    const week = String(currentUser.thisWeek || '').trim();
    // Plain tiles: an icon and a name. The only extra is a small dot on "Class notes & homework" when Aaron has left a note for the week.
    // Inline line icons (one consistent set, no font to wait for), each in its own soft tint.
    const svg = d => `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
    const ICONS = {
        'ai-companion': svg('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8.5 11.5h7"/><path d="M8.5 15h4"/>'),
        courses: svg('<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>'),
        'your-space': svg('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>'),
        resources: svg('<circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/>'),
        community: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>')
    };
    const chevron = '<svg class="home-chev" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
    const tile = (tab, title, dot, courseId) => `<button type="button" class="home-tile home-tile-${escapeAttr(tab)}" data-home-tab="${escapeAttr(tab)}"${courseId ? ` data-home-course="${escapeAttr(courseId)}"` : ''}>
            <span class="home-tile-ico">${ICONS[tab] || ''}${dot ? '<span class="home-dot" title="New note from Aaron"></span>' : ''}</span>${chevron}<span class="home-tile-title">${escapeHtml(title)}</span></button>`;
    const tiles = [];
    if (practiceOn) tiles.push(tile('ai-companion', 'My practice'));
    if (homeTabOn('courses')) tiles.push(tile('courses', 'My courses', false, courses.length === 1 ? courses[0].id : ''));
    if (homeTabOn('community')) tiles.push(tile('community', 'Community'));
    if (homeTabOn('your-space')) tiles.push(tile('your-space', 'Class notes & homework', !!week));
    if (homeTabOn('resources')) tiles.push(tile('resources', 'Resources'));

    // The one thing to do next
    let next = '';
    if (practiceOn && st && !st.doneToday) {
        next = `<div class="home-next"><div class="home-next-txt"><b>Practice with your tutor</b><span>${st.todayM} of ${st.goal} messages today</span></div><button type="button" class="home-next-btn" data-home-tab="ai-companion">Start</button></div>`;
    } else if (lastCourse) {
        next = `<div class="home-next"><div class="home-next-txt"><b>Continue your course</b><span>${escapeHtml(lastCourse.title || '')}</span></div><button type="button" class="home-next-btn" data-home-tab="courses" data-home-course="${escapeAttr(lastCourse.id)}">Continue</button></div>`;
    }
    el.innerHTML = `<div class="home-hello"><h2><span>Hola,</span> <span class="home-name"></span></h2></div>${next}<div class="home-grid">${tiles.join('')}</div>`;
    const nm = el.querySelector('.home-name'); if (nm) nm.textContent = first || 'there';
    if (!el.dataset.bound) {
        el.dataset.bound = '1';
        el.addEventListener('click', (e) => {
            const t = e.target.closest('[data-home-tab]');
            if (t) homeGo(t.dataset.homeTab, t.dataset.homeCourse || '');
        });
    }
}
document.addEventListener('DOMContentLoaded', () => {
    // The tiles follow the tab buttons: when practice (or any tab) is switched on after sign-in, rebuild the screen.
    const nav = document.getElementById('tabNav');
    let t = null;
    if (nav) new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { if (currentUser) homeRender(); }, 150); }).observe(nav, { attributes: true, attributeFilter: ['style'], subtree: true });
    const title = document.querySelector('#mainApp .header-top h1');
    if (title) title.addEventListener('click', () => { if (currentUser) homeGo('home'); });
    const back = document.getElementById('homeBack');
    if (back) back.addEventListener('click', () => { if (currentUser) homeGo('home'); });
});

// ============================================================
// CHAT
// ============================================================
function sendMessage() {
    const message = messageInput.value.trim();
    if (message === '') return;

    const messageElement = document.createElement('div');
    messageElement.className = 'message';

    const currentTime = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit'
    });

    messageElement.innerHTML = `
        <div class="message-header">
            <strong>${currentUser.name}</strong>
            <span class="message-time">${currentTime}</span>
        </div>
        <div class="message-content">${escapeHtml(message)}</div>
    `;

    chatMessages.appendChild(messageElement);
    messageInput.value = '';
    chatMessages.scrollTop = chatMessages.scrollHeight;

    setTimeout(() => simulateResponse(), 1000 + Math.random() * 2000);
}

function escapeHtml(text) {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
    return text.replace(/[&<>"']/g, m => map[m]);
}

function simulateResponse() {
    const spanishResponses = [
        "¡Hola! ¿Cómo estás?",
        "Great question! I was wondering about that too.",
        "Thanks for sharing! That's really helpful.",
        "¿Alguien más tiene problemas con los verbos irregulares?",
        "The practice videos really helped me understand the pronunciation.",
        "Can someone explain the difference between ser and estar again?",
        "¡Buena suerte con tus estudios!",
        "I found this great resource for Spanish practice."
    ];

    const musicResponses = [
        "Has anyone tried the new practice track?",
        "I've been working on scales all week — finally getting faster!",
        "Great tip, thanks for sharing!",
        "Does anyone have recommendations for good warm-up exercises?",
        "The last lesson recording was super helpful.",
        "I'm struggling with rhythm — any advice?",
        "Just learned a new chord progression, sounds amazing!",
        "Practice makes perfect 🎵"
    ];

    const responses = currentUser.type === 'music' ? musicResponses : spanishResponses;
    const randomResponse = responses[Math.floor(Math.random() * responses.length)];

    const messageElement = document.createElement('div');
    messageElement.className = 'message';

    const currentTime = new Date().toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit'
    });

    messageElement.innerHTML = `
        <div class="message-header">
            <strong>Fellow Student</strong>
            <span class="message-time">${currentTime}</span>
        </div>
        <div class="message-content">${randomResponse}</div>
    `;

    chatMessages.appendChild(messageElement);
    chatMessages.scrollTop = chatMessages.scrollHeight;
}

// ============================================================
// AI SPEAKING/WRITING COMPANION
// ============================================================
// ============================================================
// AI COMPANION — Immersive Spanish Practice
// ============================================================

// Admin functions no longer take a shared secret: the database checks the signed-in admin's own login (supabase/admin_auth.sql).
// The parameter still exists in those functions, so an empty value is passed.
const ADMIN_SECRET = '';
let aiConversationHistory = [];
let studentInsightCache = null;
let currentAiMode = null;
let currentAiContext = null;
let isEditMode = false;

function toggleEditMode() {
    isEditMode = !isEditMode;
    document.body.classList.toggle('admin-edit-mode', isEditMode);
    const btn = document.getElementById('editModeBtn');
    if (btn) btn.innerHTML = isEditMode
        ? '<i class="fas fa-eye"></i> View as Student'
        : '<i class="fas fa-edit"></i> Edit Mode';
    closeAdminMenu();
    const activeTab = document.querySelector('.tab-btn.active')?.getAttribute('data-tab');
    if (activeTab === 'courses') {
        if (currentLessonId && currentCourseId) openLesson(currentCourseId, currentLessonId);
        else if (currentCourseId) openCourse(currentCourseId);
        else renderCourseList();
    }
}

// ---- Admin hub ----
// The admin's controls used to sit in the page itself (portal switch + "view as" box in the header, a dark "viewing as" bar,
// a floating tools button, the AI preview bar), so the admin never saw what a student sees. Now the header carries one small
// gear (next to Logout) and everything lives in the panel it opens: view as a student / switch portal, practise as (AI chat),
// and the old tools list. Closed by default; the page looks like the student's.
function ensureAdminHub() {
    let hub = document.getElementById('adminHub');
    if (hub) return hub;
    hub = document.createElement('div');
    hub.id = 'adminHub';
    hub.className = 'admin-hub hidden';
    hub.setAttribute('role', 'dialog');
    hub.setAttribute('aria-label', 'Admin');
    hub.innerHTML = `<div class="admin-hub-head"><b>Admin</b><button type="button" class="admin-hub-close" aria-label="Close">✕</button></div>
        <div class="admin-hub-sec" id="adminHubViewSec"><div class="admin-hub-label">View the portal</div><div id="adminHubView"></div></div>
        <div class="admin-hub-sec hidden" id="adminHubStudentSec"><div id="adminHubStudent"></div></div>
        <div class="admin-hub-sec hidden" id="adminHubPracticeSec"><div class="admin-hub-label">Practise as (AI chat preview)</div><div id="adminHubPractice"></div></div>
        <div class="admin-hub-sec" id="adminHubToolsSec"><div class="admin-hub-label">Tools</div><div id="adminHubTools"></div></div>`;
    document.body.appendChild(hub);
    hub.querySelector('.admin-hub-close').addEventListener('click', closeAdminMenu);
    const list = document.getElementById('adminMenuDropdown');
    if (list) { list.classList.remove('hidden'); list.classList.add('hub-tools-list'); hub.querySelector('#adminHubTools').appendChild(list); }
    return hub;
}

// Header gear + hub state. Called whenever the main app is drawn (also while an admin is looking through a student's page).
function renderAdminHub() {
    const viewing = !!(adminReturnUser && currentUser?.isPreview);
    const isAdmin = !!currentUser?.isAdmin || viewing;
    let gear = document.getElementById('adminGearBtn');
    if (!isAdmin) { gear?.remove(); document.getElementById('adminHub')?.classList.add('hidden'); return; }
    const hub = ensureAdminHub();
    if (!gear) {
        gear = document.createElement('button');
        gear.id = 'adminGearBtn'; gear.type = 'button'; gear.className = 'admin-gear';
        gear.title = 'Admin'; gear.setAttribute('aria-label', 'Admin'); gear.setAttribute('aria-haspopup', 'dialog'); gear.setAttribute('aria-expanded', 'false');
        gear.innerHTML = '<i class="fas fa-sliders"></i>';
        gear.addEventListener('click', (e) => { e.stopPropagation(); toggleAdminMenu(); });
        const userInfo = document.querySelector('#mainApp .header-top .user-info');
        userInfo.insertBefore(gear, document.getElementById('logoutBtn'));
    }
    gear.classList.toggle('is-viewing', viewing);
    gear.title = viewing ? 'Admin (you are viewing as a student)' : 'Admin';
    hub.classList.toggle('in-student-view', viewing);
    document.getElementById('adminHubViewSec').classList.toggle('hidden', viewing);
    document.getElementById('adminHubStudentSec').classList.toggle('hidden', !viewing);
    document.getElementById('adminHubToolsSec').classList.toggle('hidden', viewing);
    if (!viewing && currentUser?.isAdmin && typeof practiceAdminRestore === 'function' && typeof renderAiAdminBar === 'function') {
        practiceAdminRestore().then(() => renderAiAdminBar());
    } else {
        document.getElementById('adminHubPracticeSec').classList.add('hidden');
    }
}

function toggleAdminMenu() {
    const hub = ensureAdminHub();
    const open = hub.classList.contains('hidden');
    hub.classList.toggle('hidden', !open);
    document.getElementById('adminGearBtn')?.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function closeAdminMenu() {
    document.getElementById('adminHub')?.classList.add('hidden');
    document.getElementById('adminGearBtn')?.setAttribute('aria-expanded', 'false');
}
document.addEventListener('click', (e) => {
    const hub = document.getElementById('adminHub');
    if (hub && !hub.classList.contains('hidden') && !e.target.closest('#adminHub') && !e.target.closest('#adminGearBtn')) closeAdminMenu();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAdminMenu(); });

let ttsEnabled = true;
let ttsVoice = null;
let ttsEnVoice = null;

// Voices that are novelty/character voices in macOS and Chrome; never picked automatically.
const TTS_NOVELTY = /\b(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|albert|fred|junior|kathy|ralph)\b/i;

// Higher = nicer sounding. Neural/online/enhanced voices beat the compact built-in ones.
function ttsVoiceScore(v, lang) {
    if (!v || !v.lang) return -1;
    const l = v.lang.replace('_', '-').toLowerCase();
    const want = lang.toLowerCase();
    if (!l.startsWith(want.slice(0, 2))) return -1;
    if (TTS_NOVELTY.test(v.name)) return -1;
    let score = 0;
    if (l === want) score += 40;
    else if (want === 'es-es' && (l === 'es-mx' || l === 'es-us')) score += 25;
    else if (want === 'en-us' && l.startsWith('en-')) score += 25;
    else score += 10;
    if (/natural|neural|online|premium|enhanced|siri/i.test(v.name)) score += 30;
    if (/google/i.test(v.name)) score += 20;
    if (/m[óo]nica|paulina|jorge|diego|juan|sabina|marisol|samantha|alex|ava|allison/i.test(v.name)) score += 10;
    if (v.localService) score += 5;
    return score;
}

function ttsPickVoice(voices, lang) {
    let best = null, bestScore = 0;
    (voices || []).forEach(v => {
        const sc = ttsVoiceScore(v, lang);
        if (sc > bestScore) { best = v; bestScore = sc; }
    });
    return best;
}

function ttsSavedVoiceName() { try { return localStorage.getItem('aiTtsVoice') || ''; } catch (e) { return ''; } }

function initTTS() {
    if (!window.speechSynthesis) return;
    const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices();
        const saved = ttsSavedVoiceName();
        ttsVoice = (saved && voices.find(v => v.voiceURI === saved && /^es/i.test(v.lang))) || ttsPickVoice(voices, 'es-ES');
        ttsEnVoice = ttsPickVoice(voices, 'en-US');
        fillTtsVoiceSelect();
    };
    loadVoices();
    if (window.speechSynthesis.onvoiceschanged !== undefined) {
        window.speechSynthesis.onvoiceschanged = loadVoices;
    }
}

// The student's own voice choice (the "Voice" dropdown), remembered per browser. '' = automatic.
function fillTtsVoiceSelect() {
    const sel = document.getElementById('ttsVoiceSelect');
    if (!sel || !window.speechSynthesis) return;
    const spanish = window.speechSynthesis.getVoices()
        .filter(v => /^es/i.test(v.lang))
        .sort((a, b) => ttsVoiceScore(b, 'es-ES') - ttsVoiceScore(a, 'es-ES'));
    const saved = ttsSavedVoiceName();
    sel.innerHTML = '<option value="">Automatic</option>' + spanish
        .map(v => `<option value="${escapeHtml(v.voiceURI)}">${escapeHtml(v.name)} (${escapeHtml(v.lang)})</option>`).join('');
    sel.value = spanish.some(v => v.voiceURI === saved) ? saved : '';
}

function chooseTtsVoice(uri) {
    try { localStorage.setItem('aiTtsVoice', uri || ''); } catch (e) {}
    const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
    ttsVoice = (uri && voices.find(v => v.voiceURI === uri)) || ttsPickVoice(voices, 'es-ES');
    stopSpeaking();   // a preview of the browser voice being chosen, not the natural voice
    speakInBrowser('Hola, ¿cómo estás?', false);
}

// "Slow" is a learner aid: the AI's Spanish is read at a gentler pace. Remembered per browser.
let ttsSlow = (() => { try { return localStorage.getItem('aiTtsSlow') === '1'; } catch (e) { return false; } })();

function toggleSlowTTS() { setSlowTTS(!ttsSlow); }

// One reply can be played slowly without changing the student's saved pace (the slow button under a tutor message).
let ttsPaceOverride = null;
function ttsIsSlow() { return ttsPaceOverride === null ? ttsSlow : ttsPaceOverride; }

function setSlowTTS(slow) {
    ttsSlow = !!slow;
    try { localStorage.setItem('aiTtsSlow', ttsSlow ? '1' : '0'); } catch (e) {}
    document.querySelectorAll('#aiPaceSeg button').forEach(b => {
        const on = (b.dataset.pace === 'slow') === ttsSlow;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
}

// Turns a chat reply into what should be said aloud: no markup, no [teacher notes], no emoji or symbols
// (a speech voice reads those out literally or stumbles on them).
function ttsCleanText(text) {
    return String(text == null ? '' : text)
        .replace(/<[^>]+>/g, ' ')
        .replace(/\[[^\]]*\]/g, ' ')
        .replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}‍︎️⃣]/gu, '')
        .replace(/[*_`#~^|]+/g, '')
        .replace(/\s*[—–]\s*/g, ', ')
        .replace(/\.{3,}|…/g, '. ')
        .replace(/\s*->\s*|\s*→\s*/g, ', ')
        .replace(/\s+([,.;:!?])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

// Rough language check so English explanations (the "Explain in English" help) are not read in a Spanish accent.
function ttsLooksEnglish(text) {
    const words = String(text || '').toLowerCase().match(/[a-záéíóúñü']+/g) || [];
    if (words.length < 4) return false;
    const en = new Set(['the', 'is', 'are', 'was', 'you', 'your', 'and', 'to', 'of', 'in', 'it', 'that', 'this', 'with', 'for', 'means', 'say', 'can', 'not', 'what', 'how', 'when', 'use', 'word', 'sentence', 'here', 'try', 'would', 'have', 'has', 'be', 'a', 'an', 'we', 'i']);
    const es = new Set(['el', 'la', 'los', 'las', 'un', 'una', 'es', 'son', 'y', 'de', 'que', 'en', 'por', 'para', 'con', 'no', 'qué', 'cómo', 'cuándo', 'dónde', 'me', 'te', 'se', 'lo', 'mi', 'tu', 'su', 'muy', 'pero', 'si', 'sí', 'hola', 'estoy', 'estás', 'está', 'tengo', 'tienes', 'quiero', 'puedes', 'vamos', 'gracias']);
    let e = 0, s = 0;
    words.forEach(w => { if (en.has(w)) e++; if (es.has(w)) s++; });
    return e >= 3 && e > s * 1.5;
}

// --- Natural voice -----------------------------------------------------------------------------
// Replies are read by a neural voice from the `ai-speak` proxy when it is set up; otherwise (or on any
// failure) by the browser's own voice. Failures switch the natural voice off for a while so the chat
// never waits on a service that is down or not configured.
const AI_SPEAK_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/ai-speak`;
let ttsServerUntil = 0;     // skip the natural voice until this time (ms) after a failure
let ttsSpeakSeq = 0;        // bumps on every speak/stop so a slow, superseded request never talks over a newer one
let ttsAudio = null;
let ttsDoneResolve = null;  // resolves when the current reply has finished playing (or was cut off)
const ttsAudioCache = new Map();   // "lang|pace|text" -> blob URL, so "listen again" costs nothing

// Called when playback ends. `seq` (when given) must still be the current utterance, so the late "ended"
// event of a reply that was cut off can't signal the end of the one that replaced it.
function ttsEndDone(seq) {
    if (seq !== undefined && seq !== ttsSpeakSeq) return;
    const resolve = ttsDoneResolve;
    ttsDoneResolve = null;
    if (resolve) resolve();
}

function stopSpeaking() {
    ttsSpeakSeq++;
    if (ttsAudio) { try { ttsAudio.pause(); } catch (e) {} ttsAudio = null; }
    window.speechSynthesis?.cancel();
    ttsEndDone();
}

// ---- the tutor's voice: students pick one of a few natural voices (all Spanish-native, served by the ai-speak function) ----
const TUTOR_VOICES = [
    { key: 'carolina', name: 'Carolina', desc: 'Spain · woman · warm and clear', sample: 'Hola, soy Carolina. ¿Practicamos un poco de español juntos?' },
    { key: 'sofia', name: 'Sofía', desc: 'Colombia · woman · friendly and natural', sample: 'Hola, soy Sofía. ¿Practicamos un poco de español juntos?' },
    { key: 'diego', name: 'Diego', desc: 'Latin America · man · relaxed and neutral', sample: 'Hola, soy Diego. ¿Practicamos un poco de español juntos?' },
    { key: 'salva', name: 'Salva', desc: 'Spain · man · deep and calm', sample: 'Hola, soy Salva. ¿Practicamos un poco de español juntos?' }
];
function ttsTutorVoiceKey() {
    let k = '';
    try { k = localStorage.getItem('aiTutorVoice') || ''; } catch (e) {}
    return TUTOR_VOICES.some(v => v.key === k) ? k : TUTOR_VOICES[0].key;
}
function ttsTutorVoice() { const k = ttsTutorVoiceKey(); return TUTOR_VOICES.find(v => v.key === k); }
// The choice follows the student to other devices: it is kept in their sign-in profile's metadata (no database table needed).
async function sbSaveTutorVoice(key) {
    if (!_accessToken || !currentUser || currentUser.isAdmin || currentUser.isPreview) return;
    try {
        await fetch(`${SUPABASE_URL}/auth/v1/user`, { method: 'PUT', headers: _headers(_accessToken), body: JSON.stringify({ data: { tutor_voice: key } }) });
    } catch (e) { /* offline: the device keeps the choice */ }
}
function aiApplyRemoteVoice(user) {
    const k = user && user.user_metadata && user.user_metadata.tutor_voice;
    if (!TUTOR_VOICES.some(v => v.key === k)) return;
    try { localStorage.setItem('aiTutorVoice', k); } catch (e) {}
    aiRefreshVoiceLabel();
}
function aiRefreshVoiceLabel() {
    const b = document.getElementById('aiVoicePick');
    if (b) b.innerHTML = `${escapeHtml(ttsTutorVoice().name)} <i class="fas fa-chevron-right"></i>`;
}
function aiOpenVoices() {
    aiClosePopovers();
    const sheet = aiSheetShell('Tutor voice', false);
    if (!sheet) return;
    const body = sheet.querySelector('.ai-sheet-body');
    const draw = () => {
        const cur = ttsTutorVoiceKey();
        body.innerHTML = `<div class="ai-vo-list" role="radiogroup" aria-label="Tutor voice">${TUTOR_VOICES.map(v => `<div class="ai-vo${v.key === cur ? ' is-on' : ''}">
                <button type="button" class="ai-vo-pick" role="radio" aria-checked="${v.key === cur}" data-voice="${v.key}">
                    <span class="ai-vo-av" aria-hidden="true">${escapeHtml(v.name[0])}</span>
                    <span class="ai-vo-txt"><b>${escapeHtml(v.name)}</b><small>${escapeHtml(v.desc)}</small></span>
                    <i class="fas fa-check ai-vo-ck" aria-hidden="true"></i>
                </button>
                <button type="button" class="ai-vo-play" data-play="${v.key}" aria-label="Hear ${escapeAttr(v.name)}"><i class="fas fa-play"></i></button>
            </div>`).join('')}</div>
            <p class="ai-mw-note">${Date.now() < ttsServerUntil ? 'The natural voices are not available right now, so this device\'s own voice is being used. ' : ''}Your choice is saved on this device.</p>`;
        body.querySelectorAll('[data-voice]').forEach(b => b.addEventListener('click', () => {
            try { localStorage.setItem('aiTutorVoice', b.dataset.voice); } catch (e) {}
            sbSaveTutorVoice(b.dataset.voice);
            aiRefreshVoiceLabel(); draw();
            speakText(TUTOR_VOICES.find(v => v.key === b.dataset.voice).sample, { force: true, voice: b.dataset.voice });
        }));
        body.querySelectorAll('[data-play]').forEach(b => b.addEventListener('click', () => {
            speakText(TUTOR_VOICES.find(v => v.key === b.dataset.play).sample, { force: true, voice: b.dataset.play });
        }));
    };
    draw();
}

// Resolves true once audio is playing (or the request was superseded), false when the browser voice should take over.
async function speakViaServer(clean, english, seq, voiceKey) {
    const pace = ttsIsSlow() ? 'slow' : 'normal';
    const key = `${voiceKey}|${english ? 'en' : 'es'}|${pace}|${clean}`;
    let url = ttsAudioCache.get(key);
    if (!url) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
            const r = await fetch(AI_SPEAK_FUNCTION_URL, {
                method: 'POST',
                headers: _headers(_accessToken),
                body: JSON.stringify({ text: clean, lang: english ? 'en' : 'es', pace, voice: voiceKey }),
                signal: controller.signal
            });
            if (!r.ok || !/audio/i.test(r.headers.get('Content-Type') || '')) {
                // 503/404 = not set up, 401 = not signed in as a student: don't retry for a long while. Anything else: a short pause.
                let limitHit = false;
                if (r.status === 429) { try { limitHit = (await r.clone().json()).error === 'voice_limit'; } catch (e) { /* plain rate limit */ } }
                // limitHit = this student passed the monthly safety limit: stop asking the server for hours (the browser voice is used meanwhile).
                ttsServerUntil = Date.now() + (limitHit ? 6 * 3600000 : (r.status === 503 || r.status === 404 || r.status === 401) ? 30 * 60000 : r.status === 429 ? 30000 : 2 * 60000);
                return false;
            }
            url = URL.createObjectURL(await r.blob());
            ttsAudioCache.set(key, url);
            if (ttsAudioCache.size > 30) {
                const oldest = ttsAudioCache.keys().next().value;
                URL.revokeObjectURL(ttsAudioCache.get(oldest));
                ttsAudioCache.delete(oldest);
            }
        } catch (e) {
            ttsServerUntil = Date.now() + 2 * 60000;
            return false;
        } finally {
            clearTimeout(timer);
        }
    }
    if (seq !== ttsSpeakSeq) return true;
    return new Promise(resolve => {
        const audio = new Audio(url);
        ttsAudio = audio;
        audio.onended = () => { if (ttsAudio === audio) ttsAudio = null; ttsEndDone(seq); };
        audio.onerror = () => { if (ttsAudio === audio) ttsAudio = null; ttsEndDone(seq); };
        audio.play().then(() => resolve(true), () => resolve(false));   // autoplay blocked -> browser voice
    });
}

function speakInBrowser(clean, english, seq) {
    if (!window.speechSynthesis) { ttsEndDone(seq); return; }
    if (!ttsVoice || !ttsEnVoice) {   // voices can finish loading after init (Firefox): pick again
        const voices = window.speechSynthesis.getVoices();
        if (!ttsVoice) ttsVoice = ttsPickVoice(voices, 'es-ES');
        if (!ttsEnVoice) ttsEnVoice = ttsPickVoice(voices, 'en-US');
    }
    const utt = new SpeechSynthesisUtterance(clean);
    utt.lang = english ? 'en-US' : 'es-ES';
    utt.rate = english ? 0.95 : (ttsIsSlow() ? 0.7 : 0.88);
    utt.pitch = 1;
    const voice = english ? ttsEnVoice : ttsVoice;
    if (voice) utt.voice = voice;
    utt.onend = utt.onerror = () => ttsEndDone(seq);
    window.speechSynthesis.speak(utt);
}

// opts.force = the student pressed a replay button, so speak even if the voice is switched off.
// The returned promise resolves when the reply has finished playing (immediately if nothing is spoken).
async function speakText(text, opts) {
    if (!ttsEnabled && !(opts && opts.force)) return;
    const clean = ttsCleanText(text);
    if (!clean) return;
    stopSpeaking();
    const seq = ttsSpeakSeq;
    ttsPaceOverride = (opts && typeof opts.slow === 'boolean') ? opts.slow : null;
    const done = new Promise(resolve => { ttsDoneResolve = resolve; });
    done.then(() => { if (seq === ttsSpeakSeq) ttsPaceOverride = null; });
    const english = ttsLooksEnglish(clean);
    try {
        if (_accessToken && Date.now() >= ttsServerUntil && await speakViaServer(clean, english, seq, (opts && opts.voice) || ttsTutorVoiceKey())) return done;
    } catch (e) { /* fall through to the browser voice */ }
    if (seq !== ttsSpeakSeq) return done;
    speakInBrowser(clean, english, seq);
    return done;
}

function setTtsEnabled(on) {
    if (ttsEnabled !== on) toggleTTS();
}

function toggleTTS() {
    ttsEnabled = !ttsEnabled;
    const btn = document.getElementById('ttsToggleBtn');
    if (btn) {
        btn.innerHTML = ttsEnabled ? '<i class="fas fa-volume-up"></i>' : '<i class="fas fa-volume-xmark"></i>';
        btn.classList.toggle('is-off', !ttsEnabled);
        btn.setAttribute('aria-pressed', ttsEnabled ? 'true' : 'false');
        btn.title = btn.ariaLabel = ttsEnabled ? 'Replies are read aloud (tap to mute)' : 'Replies are muted (tap to read aloud)';
    }
    if (!ttsEnabled) stopSpeaking();
}

async function loadStudentInsight() {
    if (!currentUser || currentUser.isAdmin || currentUser.isPreview || currentUser.id === 'admin-preview') return null;
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/student_insights?user_id=eq.${currentUser.id}&select=*`, {
            headers: _headers(_accessToken)
        });
        const data = await r.json();
        return Array.isArray(data) && data.length > 0 ? data[0] : null;
    } catch(e) { return null; }
}

async function saveConversationTurn(role, content) {
    if (!currentUser || currentUser.isAdmin || currentUser.isPreview || currentUser.id === 'admin-preview' || !_accessToken) return;
    try {
        await fetch(`${SUPABASE_URL}/rest/v1/conversations`, {
            method: 'POST',
            headers: { ..._headers(_accessToken), 'Prefer': 'return=minimal' },
            body: JSON.stringify({ user_id: currentUser.id, role, content })
        });
    } catch(e) {}
}

// buildAISystemPrompt() lives in practice.js (persona + rules + the teacher's per-student plan).

// While the teacher previews a student, ask the server to apply THAT student's age mode (it ignores this header for anyone who is not an admin).
function aiTutorHeaders() {
    const h = { ..._headers(_accessToken) };
    if (currentUser && currentUser.isAdmin && typeof practiceAdminPreview !== 'undefined' && practiceAdminPreview) h['x-test-adult'] = practiceAdultAllowed() ? '1' : '0';
    return h;
}
const AI_COMPANION_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/ai-companion`;

let aiAuthRetried = false;
async function callAnthropicAPI(messages, systemPrompt) {
    if (!_accessToken) {
        return '⚠️ Necesitas iniciar sesión como estudiante para usar el compañero de práctica.';
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
        const r = await fetch(AI_COMPANION_FUNCTION_URL, {
            method: 'POST',
            headers: aiTutorHeaders(),
            body: JSON.stringify({ messages: messages.slice(-30), systemPrompt }),   // older turns are covered by the tutor's memory of facts and of what it already asked (practice.js)
            signal: controller.signal
        });
        if (r.status === 401 && currentUser?.isAdmin && !aiAuthRetried && typeof practiceAdminRestore === 'function' && await practiceAdminRestore(true)) {
            aiAuthRetried = true;   // the remembered preview login had expired: renewed it, so try this message once more
            try { return await callAnthropicAPI(messages, systemPrompt); } finally { aiAuthRetried = false; }
        }
        const data = await r.json();
        // The AI account is out of credits / at a spend limit (Aaron is told separately): a calm message instead of the provider's billing text.
        if (data && data.code === 'service_paused') return '⚠️ Tu tutor está descansando un momento. Inténtalo otra vez en unos minutos. (Your tutor is taking a short break. Please try again in a few minutes.)';
        if (!r.ok || data.error) return `⚠️ Error: ${data.error || 'No se pudo conectar con el compañero de práctica.'}`;
        return data.text || '...';
    } catch(e) {
        return e && e.name === 'AbortError'
            ? '⚠️ Tardó demasiado en responder. Inténtalo otra vez.'
            : '⚠️ No se pudo conectar. Comprueba tu conexión.';
    } finally {
        clearTimeout(timer);
    }
}

const AI_CHAT_LABEL = 'Práctica de español';

const MODE_OPENING = {
    plan: null, // AI generates this, aimed at today's first target
    free: null,   // AI generates this too (a fixed line made every free chat start the same way)
    picture: null, // AI generates this
    roleplay: null, // AI generates this
    grammar: null  // AI generates this
};

let aiStartSeq = 0;   // bumps whenever a chat starts or is left, so a start that is still loading can tell it was replaced
async function startAiMode(mode, context) {
    const startToken = ++aiStartSeq;
    currentAiMode = mode;
    currentAiContext = context || null;
    aiDockChoice = 'voice';   // hold-to-talk first, every time
    aiApplyDockMode();
    aiConversationHistory = [];
    aiLessonLog = [];
    aiXpLessonGiven = false;
    aiCloseSheet();
    aiUpdateProgress();
    aiRefreshStreak();

    // Show the chat straight away; the session itself loads behind a "starting" bubble.
    document.getElementById('aiRecapView').classList.add('hidden');
    document.getElementById('aiChatView').classList.remove('hidden');
    syncAiChatClass();
    document.getElementById('aiModeLabel').textContent = AI_CHAT_LABEL;
    document.getElementById('aiChatMessages').innerHTML = '';
    appendAiMessage('bot', '<span class="ai-starting"><span class="typing-indicator"><span></span><span></span><span></span></span><em>Preparing your session…</em></span>');
    refreshAiActivityChips();

    studentInsightCache = await loadStudentInsight();
    await practiceBeginSession(mode, context);
    refreshAiActivityChips();
    aiRefreshMission();
    if (aiStartSeq !== startToken) return;   // the student left (or restarted) while this was loading
    const messages = document.getElementById('aiChatMessages');

    // Opening message
    if (MODE_OPENING[mode]) {
        messages.innerHTML = '';
        appendAiMessage('bot', MODE_OPENING[mode], MODE_OPENING[mode]);
        speakText(MODE_OPENING[mode]);
        aiConversationHistory.push({ role: 'user', content: '[START SESSION]' }, { role: 'assistant', content: MODE_OPENING[mode] });
        practiceRecordTurn('assistant', MODE_OPENING[mode]);
    } else {
        // Let the AI write the opening
        const systemPrompt = buildAISystemPrompt(mode, context, studentInsightCache);
        const startMsg = practiceOpeningStart();
        const opening = practiceStripHits(await callAnthropicAPI([{ role: 'user', content: startMsg }], systemPrompt)).text;
        if (aiStartSeq !== startToken) return;
        messages.innerHTML = '';
        appendAiMessage('bot', practiceFormatReply(opening), opening.startsWith('⚠️') ? '' : opening);
        speakText(opening);
        // Keep the hidden start prompt in the history so the model still sees its own opening line.
        aiConversationHistory.push({ role: 'user', content: startMsg }, { role: 'assistant', content: opening });
        practiceOpeningsRemember(opening);
        saveConversationTurn('assistant', opening);
        if (!opening.startsWith('⚠️')) practiceRecordTurn('assistant', opening);
    }
    aiFreezeNotice();
    aiPathNotice();
    aiWeekRecapMaybe();
}

// There is no menu of activities any more: opening the tab goes straight into the chat (the student's practice
// plan if they have one, otherwise free conversation) and the AI switches activity when the student asks.
let aiStarting = false;
async function startAiChat() {
    if (aiStarting || currentAiMode) return;
    if ((currentUser?.isAdmin || currentUser?.isPreview) && !_accessToken) return;   // the admin bar asks for the preview sign-in first
    aiStarting = true;
    try {
        await practiceLoadContext(true);
        const hasPlan = practicePickTargets(practiceCtx.focus, practiceCtx.sessions).length > 0;
        await startAiMode(hasPlan ? 'plan' : 'free');
    } finally {
        aiStarting = false;
    }
}

async function endAiSession() {
    convoStop();
    const tookOverScreen = await practiceFinishSession();
    if (!tookOverScreen) {
        leaveAiChat();
        practiceShowRecapShell(`<p class="ai-recap-plain">Session ended. Come back any time to practise again.</p>
            <button class="back-btn ai-again-btn" onclick="practiceStartAnother()"><i class="fas fa-rotate-right"></i> Practice again</button>`);
    }
}

// Closes the current chat/recap and forgets it; the caller decides what comes next (usually startAiChat()).
function leaveAiChat() {
    aiStartSeq++;
    convoStop();
    document.getElementById('aiChatView').classList.add('hidden');
    document.getElementById('aiRecapView').classList.add('hidden');
    aiConversationHistory = [];
    aiLessonLog = [];
    aiPending = null;
    aiXpLessonGiven = false;
    if (typeof practiceStoryStop === 'function') practiceStoryStop();
    document.getElementById('aiCelebrate')?.remove();
    aiCloseSheet();
    aiUpdateProgress();
    currentAiMode = null;
    currentAiContext = null;
    syncAiChatClass();
    practiceResetSession();
}

// `raw` (optional, bot messages only) is the plain reply text; when given the bubble gets listen / slow / translate buttons.
function appendAiMessage(type, html, raw) {
    const el = document.createElement('div');
    el.className = `ai-message ai-${type}`;
    el.innerHTML = `<div class="ai-bubble"><p>${html}</p></div>`;
    if (type === 'bot' && typeof raw === 'string' && raw) { aiMakeWordsTappable(el.querySelector('.ai-bubble p')); aiAddTutorTools(el, raw); }
    const box = document.getElementById('aiChatMessages');
    // Stay glued to the bottom only if the student was already reading the latest message.
    const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    box.appendChild(el);
    if (type === 'bot' && typeof raw === 'string' && raw) aiMaybeWordHint(box, el);
    if (nearEnd || type === 'user') aiScrollToEnd(box);
    return el;
}

// The small buttons under a tutor message: hear it again, hear it slowly, see it in English.
function aiAddTutorTools(el, raw) {
    const bar = document.createElement('div');
    bar.className = 'ai-tools';
    const mk = (icon, label, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-tool'; b.title = label; b.setAttribute('aria-label', label);
        b.innerHTML = `<i class="fas fa-${icon}"></i>`;
        b.addEventListener('click', () => fn(b));
        return b;
    };
    if (window.speechSynthesis || window.Audio) {
        bar.appendChild(mk('volume-high', 'Listen again', () => speakText(raw, { force: true, slow: false })));
        bar.appendChild(mk('hourglass-half', 'Listen slowly', () => speakText(raw, { force: true, slow: true })));
    }
    bar.appendChild(mk('language', 'Show in English', (b) => aiToggleTranslation(el, raw, b)));
    el.querySelector('.ai-bubble').appendChild(bar);
}

async function aiToggleTranslation(el, raw, btn) {
    let box = el.querySelector('.ai-translation');
    if (box) { box.classList.toggle('hidden'); btn.classList.toggle('is-on', !box.classList.contains('hidden')); return; }
    if (btn.classList.contains('is-busy')) return;
    btn.classList.add('is-busy');
    const text = await callAnthropicAPI([{ role: 'user', content: raw }],
        "Translate the user's message from Spanish into natural English. Reply with the translation only: no quotes, no notes, no Markdown.");
    btn.classList.remove('is-busy');
    box = document.createElement('div');
    box.className = 'ai-translation';
    box.textContent = text.startsWith('⚠️') ? "Couldn't translate that just now." : text.replace(/\*+/g, '');
    el.querySelector('.ai-bubble').insertBefore(box, el.querySelector('.ai-tools'));
    btn.classList.add('is-on');
}

// ---- the student's own messages carry the tutor's feedback (underlined words + a feedback sheet) ----
let aiLessonLog = [];   // one entry per message the student sent: { el, text, voice, help, fixes, graded }

function aiRenderFeedback(entry) {
    const bubble = entry.el.querySelector('.ai-bubble');
    const words = practiceMarkWords(entry.text, entry.fixes);
    const body = words.map(w => w.bad ? `<span class="ai-bad">${escapeHtml(w.t)}</span>` : escapeHtml(w.t)).join(' ');
    const tag = entry.voice ? '<i class="fas fa-microphone ai-voice-tag" title="Voice note"></i>' : '';
    const ok = !entry.fixes.length;
    const hit = ok && entry.hits && entry.hits.length;
    const okLabel = hit ? `<i class="fas fa-bullseye"></i> ${escapeHtml(practiceClip(entry.hits.map(h => h.area).join(' · '), 70))} &mdash; used correctly`
        : entry.perfect ? '<i class="fas fa-fire"></i> Perfect response' : '<i class="fas fa-check"></i> No corrections';
    bubble.innerHTML = `<p>${tag}${body}</p><div class="ai-fb ${ok ? 'is-ok' : 'has-fix'}${hit ? ' is-hit' : ''}${entry.perfect && !hit ? ' is-perfect' : ''}">${ok ? okLabel : '<i class="fas fa-pen"></i> See the fix'}</div>`;
    bubble.classList.toggle('has-sticker', !!(ok && (entry.perfect || hit)));
    if (ok && (entry.perfect || hit)) bubble.insertAdjacentHTML('afterbegin', '<span class="ai-sticker" aria-hidden="true"><i class="fas fa-fire"></i></span>');
    bubble.setAttribute('role', 'button');
    bubble.tabIndex = 0;
    bubble.onclick = () => aiOpenFeedback(entry);
    bubble.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); aiOpenFeedback(entry); } };
    entry.el.classList.add('is-graded');
}

function aiOpenFeedback(entry) {
    const shell = document.querySelector('#aiChatView .ai-shell');
    if (!shell) return;
    aiCloseSheet();
    const marked = practiceMarkWords(entry.text, entry.fixes).map(w => w.bad ? `<span class="ai-bad">${escapeHtml(w.t)}</span>` : escapeHtml(w.t)).join(' ');
    const rows = entry.fixes.length
        ? entry.fixes.map((f, i) => {
            const full = practiceFixIsFullSentence(entry.text, f.sentence);
            return `<div class="ai-sheet-fix">
                <div class="ai-sheet-label">${full ? 'Better' : 'Tip'}</div>
                <div class="ai-sheet-sentence">${escapeHtml(f.sentence)}${full ? `<button type="button" class="ai-sheet-say" data-fix="${i}" aria-label="Listen"><i class="fas fa-volume-high"></i></button>` : ''}</div>
                ${f.reason ? `<p class="ai-sheet-reason">${escapeHtml(f.reason)}</p>` : ''}
            </div>`;
        }).join('')
        : `<div class="ai-sheet-ok"><i class="fas fa-check"></i><div><strong>Nothing to fix</strong><p>Your tutor found no mistakes in this message.</p></div></div>`;
    const el = document.createElement('div');
    el.id = 'aiSheet';
    el.className = 'ai-sheet-backdrop';
    el.innerHTML = `<div class="ai-sheet" role="dialog" aria-label="Feedback on your message">
        <div class="ai-sheet-head">
            <div class="ai-sheet-tabs" role="tablist"><button type="button" role="tab" class="is-active" aria-selected="true">Grammar</button></div>
            <button type="button" class="ai-sheet-close" aria-label="Close"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="ai-sheet-you"><div class="ai-sheet-label">You wrote</div><div class="ai-sheet-sentence">${marked}</div></div>
        ${rows}
    </div>`;
    shell.appendChild(el);
    el.addEventListener('click', (e) => { if (e.target === el) aiCloseSheet(); });
    el.querySelector('.ai-sheet-close').addEventListener('click', aiCloseSheet);
    el.querySelectorAll('.ai-sheet-say').forEach(b => b.addEventListener('click', () => speakText(entry.fixes[+b.dataset.fix].sentence, { force: true })));
    requestAnimationFrame(() => el.classList.add('is-open'));
    el.querySelector('.ai-sheet-close').focus();
}

function aiCloseSheet() {
    document.getElementById('aiSheet')?.remove();
    document.querySelectorAll('.ai-w.is-active').forEach(x => x.classList.remove('is-active'));
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') aiCloseSheet(); });

// ---- tap a word in a tutor message: its meaning, listen, save ----
// Saved words live in this browser (per student) for now; syncing them to the database would need a new table.
const aiWordCache = new Map();   // "word|sentence" -> card, so tapping the same word again is instant

function aiWordsKey() { return 'aiWords_' + ((currentUser && currentUser.id) || 'guest'); }
function aiWordsLoad() {
    try { const a = JSON.parse(localStorage.getItem(aiWordsKey()) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
}
function aiWordsDelKey() { return 'aiWordsDel_' + ((currentUser && currentUser.id) || 'guest'); }
function aiWordsDelLoad() {
    try { const o = JSON.parse(localStorage.getItem(aiWordsDelKey()) || '{}'); return o && typeof o === 'object' ? o : {}; } catch (e) { return {}; }
}
function aiWordsStore(list) {
    // words that disappeared are remembered (with the time) so another device does not bring them back
    const before = aiWordsLoad(), now = Date.now(), del = aiWordsDelLoad();
    const keep = new Set(list.map(aiWordId));
    before.forEach(e => { const k = aiWordId(e); if (!keep.has(k)) del[k] = now; });
    keep.forEach(k => { if (del[k] && !before.some(e => aiWordId(e) === k)) delete del[k]; });
    try { localStorage.setItem(aiWordsKey(), JSON.stringify(list.slice(0, 300))); localStorage.setItem(aiWordsDelKey(), JSON.stringify(del)); } catch (e) {}
    aiRefreshWordsCount();
    aiSyncSoon();
}
function aiWordId(e) { return practiceWordKey(e.w || e.lemma || ''); }
function aiWordIsSaved(id) { return aiWordsLoad().some(e => aiWordId(e) === id); }
function aiRefreshWordsCount() {
    const el = document.getElementById('aiWordsCount');
    if (!el) return;
    const n = aiWordsLoad().length;
    el.textContent = n ? `${n} saved` : 'Words you save from the chat';
}

function aiMakeWordsTappable(root) {
    if (!root) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(n => {
        if (n.parentElement && n.parentElement.closest('.ai-w')) return;
        const parts = practiceWordSplit(n.nodeValue);
        if (!parts.some(x => x.word)) return;
        const frag = document.createDocumentFragment();
        parts.forEach(x => {
            if (!x.word) { frag.appendChild(document.createTextNode(x.text)); return; }
            const sp = document.createElement('span');
            sp.className = 'ai-w'; sp.textContent = x.text;
            frag.appendChild(sp);
        });
        n.parentNode.replaceChild(frag, n);
    });
}

// A one-line tip under the first tutor message, until the student has opened a word card once.
function aiWordsLearned() { try { return localStorage.getItem('aiWordHint') === '1'; } catch (e) { return false; } }
function aiMaybeWordHint(box, el) {
    if (aiWordsLearned() || box.querySelector('.ai-hint')) return;
    const hint = document.createElement('div');
    hint.className = 'ai-hint';
    hint.innerHTML = '<i class="fas fa-hand-pointer"></i> Tap any word to see what it means';
    el.after(hint);
}

// Builds the bottom sheet frame used by the word card and "My words". Returns the backdrop element.
function aiSheetShell(title, withSave) {
    const shell = document.querySelector('#aiChatView .ai-shell');
    if (!shell) return null;
    aiCloseSheet();
    const el = document.createElement('div');
    el.id = 'aiSheet';
    el.className = 'ai-sheet-backdrop';
    el.innerHTML = `<div class="ai-sheet" role="dialog" aria-label="${escapeAttr(title)}">
        <div class="ai-sheet-head">
            <div class="ai-sheet-tabs" role="tablist"><button type="button" role="tab" class="is-active" aria-selected="true">${escapeHtml(title)}</button></div>
            <div class="ai-sheet-head-r">
                ${withSave ? '<button type="button" class="ai-sheet-save" aria-label="Save this word" aria-pressed="false"><i class="far fa-bookmark"></i></button>' : ''}
                <button type="button" class="ai-sheet-close" aria-label="Close"><i class="fas fa-xmark"></i></button>
            </div>
        </div>
        <div class="ai-sheet-body"></div>
    </div>`;
    shell.appendChild(el);
    el.addEventListener('click', (e) => { if (e.target === el) aiCloseSheet(); });
    el.querySelector('.ai-sheet-close').addEventListener('click', aiCloseSheet);
    requestAnimationFrame(() => el.classList.add('is-open'));
    return el;
}

async function aiOpenWord(span) {
    const word = span.textContent.trim();
    const sentence = ((span.closest('p') || span).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    const sheet = aiSheetShell('Word', true);
    if (!sheet) return;
    span.classList.add('is-active');
    try { localStorage.setItem('aiWordHint', '1'); } catch (e) {}
    document.querySelectorAll('#aiChatMessages .ai-hint').forEach(h => h.remove());
    const body = sheet.querySelector('.ai-sheet-body');
    const saveBtn = sheet.querySelector('.ai-sheet-save');
    body.innerHTML = `<div class="ai-wc-word">${escapeHtml(word)}</div>
        <div class="ai-wc-btns">
            <button type="button" class="ai-wc-say" data-slow="0" aria-label="Listen"><i class="fas fa-volume-high"></i></button>
            <button type="button" class="ai-wc-say" data-slow="1" aria-label="Listen slowly"><i class="fas fa-hourglass-half"></i></button>
        </div>
        <div class="ai-wc-detail"><span class="typing-indicator ai-wc-typing"><span></span><span></span><span></span></span></div>`;
    body.querySelectorAll('.ai-wc-say').forEach(b => b.addEventListener('click', () => speakText(word, { force: true, slow: b.dataset.slow === '1' })));
    saveBtn.disabled = true;

    const key = practiceWordKey(word) + '|' + sentence;
    let card = aiWordCache.get(key);
    if (!card) {
        const raw = await callAnthropicAPI([{ role: 'user', content: `WORD: "${word}"\nSENTENCE: "${sentence}"` }], PRACTICE_WORD_SYSTEM);
        card = practiceParseWordCard(raw);
        if (card) aiWordCache.set(key, card);
    }
    if (!document.body.contains(sheet)) return;   // the student closed it while it loaded
    const detail = body.querySelector('.ai-wc-detail');
    if (!card) {
        detail.innerHTML = `<p class="ai-wc-err">Couldn't look that up just now.</p><button type="button" class="ai-wc-retry">Try again</button>`;
        detail.querySelector('.ai-wc-retry').addEventListener('click', () => aiOpenWord(span));
        return;
    }
    const id = practiceWordKey(word);
    detail.innerHTML = `<div class="ai-wc-tr">${escapeHtml(card.translation)}</div>
        <div class="ai-wc-meta">${escapeHtml(card.pos)}${card.lemma && practiceWordKey(card.lemma) !== practiceWordKey(word) ? ` · from <b>${escapeHtml(card.lemma)}</b>` : ''}</div>
        ${card.example ? `<div class="ai-wc-ex"><div class="ai-sheet-label">Example</div>
            <div class="ai-wc-ex-es"><span>${escapeHtml(card.example)}</span><button type="button" class="ai-sheet-say" aria-label="Listen to the example"><i class="fas fa-volume-high"></i></button></div>
            ${card.example_en ? `<div class="ai-wc-ex-en">${escapeHtml(card.example_en)}</div>` : ''}</div>` : ''}`;
    detail.querySelector('.ai-sheet-say')?.addEventListener('click', () => speakText(card.example, { force: true }));

    const paint = () => {
        const saved = aiWordIsSaved(id);
        saveBtn.setAttribute('aria-pressed', saved ? 'true' : 'false');
        saveBtn.setAttribute('aria-label', saved ? 'Remove from my words' : 'Save this word');
        saveBtn.classList.toggle('is-saved', saved);
        saveBtn.innerHTML = `<i class="${saved ? 'fas' : 'far'} fa-bookmark"></i>`;
    };
    saveBtn.disabled = false;
    saveBtn.onclick = () => {
        const list = aiWordsLoad();
        const at = list.findIndex(e => aiWordId(e) === id);
        if (at >= 0) list.splice(at, 1);
        else list.unshift({ w: word, lemma: card.lemma || '', tr: card.translation, pos: card.pos, ex: card.example, exEn: card.example_en, t: Date.now() });
        aiWordsStore(list);
        paint();
    };
    paint();
}

// ---- daily streak + progress: stored on this device per student, no setup (the daily goal is fixed in practice.js) ----
function aiProgressKey() { return 'aiProgress_' + ((currentUser && currentUser.id) || 'guest'); }
function aiProgressLoad() {
    try { return practiceProgressNormalize(JSON.parse(localStorage.getItem(aiProgressKey()) || 'null')); } catch (e) { return practiceProgressNormalize(null); }
}
function aiProgressSave(prog) { try { localStorage.setItem(aiProgressKey(), JSON.stringify(prog)); } catch (e) {} }
function aiStreakNow() { return practiceStreakInfo(aiProgressLoad(), practiceDayKey()); }

// ---- skills + daily mission (rules and maths in practice.js) ----
// Today's mission, the same all day: the first look saves the choice into the progress object (so it cannot change after a mastery,
// and a second device agrees).
function aiMissionNow() {
    const day = practiceDayKey();
    const prog = aiProgressLoad();
    const m = practiceMissionInfo(prog, practiceCtx.focus, day);
    if (m.fresh) { aiProgressSave({ ...prog, mission: { day, key: m.key } }); aiSyncSoon(); m.fresh = false; }
    return m;
}
// The tutor's marks that count: a focus area on this student's plan, and not more than a few per area in one session.
function aiValidHits(keys) {
    const out = [];
    const turns = practiceSession ? practiceSession.turns : [];
    (keys || []).forEach(k => {
        const f = (practiceCtx.focus || []).find(x => x.key === k);
        if (!f || out.some(h => h.key === k)) return;
        const used = turns.reduce((n, t) => n + (Array.isArray(t.hits) && t.hits.includes(k) ? 1 : 0), 0);
        if (used < PRACTICE_HITS_PER_SESSION) out.push({ key: k, area: f.area });
    });
    return out;
}
// Adds the clean uses to the student's skills and shows what changed (mastered an area, finished the mission).
function aiApplyHits(hits) {
    if (!hits.length) return;
    const day = practiceDayKey();
    const before = aiMissionNow();
    let prog = aiProgressLoad();
    const mastered = [];
    hits.forEach(h => { const r = practiceSkillsAdd(prog, h.key, day); prog = r.progress; aiAwardXp(PRACTICE_XP.clean); if (r.mastered) { mastered.push(h); aiAwardXp(PRACTICE_XP.mastery); } });
    aiProgressSave(practiceProgressNormalize({ ...aiProgressLoad(), skills: prog.skills }));   // (aiAwardXp already saved the XP: keep it)
    aiSyncSoon();
    practiceRenderChips();
    aiRefreshMission();
    const after = aiMissionNow();
    const missionDone = before.kind === 'skill' && !before.complete && after.complete;
    if (mastered.length || missionDone) aiFx('mission', 'big');
    mastered.forEach(h => aiNote('mastered', `<i class="fas fa-graduation-cap"></i><div><b>Skill mastered</b><span>${escapeHtml(h.area)}</span></div>`));
    if (before.kind === 'skill' && !before.complete && after.complete) aiAwardXp(PRACTICE_XP.mission);
    if (before.kind === 'skill' && !before.complete && after.complete) aiNote('mission', `<i class="fas fa-flag-checkered"></i><div><b>Mission complete</b><span>${escapeHtml(after.area)} &mdash; ${after.goal} out of ${after.goal}</span></div>`);
}
// A small card in the conversation (not a message from anyone).
function aiNote(kind, html) {
    const box = document.getElementById('aiChatMessages');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'ai-milestone ai-milestone-' + kind;
    el.setAttribute('role', 'status');
    el.innerHTML = html;
    box.appendChild(el);
    aiScrollToEnd(box);
}
// The strip under the lesson bar: today's mission and how far along it is.
function aiRefreshMission() {
    const el = document.getElementById('aiMission');
    if (!el) return;
    const m = aiMissionNow();
    const dots = Array.from({ length: m.goal }, (_, i) => `<i class="${i < m.done ? 'is-on' : ''}"></i>`).join('');
    el.classList.toggle('is-complete', m.complete);
    el.setAttribute('aria-label', `Today's mission: ${m.complete ? 'complete' : m.done + ' of ' + m.goal}`);
    el.innerHTML = `<i class="fas fa-${m.complete ? 'circle-check' : 'bullseye'} ai-mission-icon"></i>
        <span class="ai-mission-text"><small>Today's mission</small>${m.kind === 'skill'
            ? (m.complete ? 'Done: ' : 'Use ') + '<b>' + escapeHtml(practiceClip(m.area, 48)) + '</b>' + (m.complete ? '' : ' correctly')
            : (m.complete ? 'Done: <b>chatted in Spanish</b>' : 'Send <b>' + m.goal + ' messages</b> in Spanish')}</span>
        <span class="ai-mission-dots" title="${m.done} of ${m.goal}">${dots}</span>`;
}
function aiRecordProgress(text) {
    const words = String(text || '').split(/\s+/).filter(Boolean).length;
    const was = aiStreakNow().doneToday;
    aiProgressSave(practiceProgressAdd(aiProgressLoad(), practiceDayKey(), words));
    const reached = !was && aiStreakNow().doneToday;
    aiRefreshStreak(reached);
    aiSyncSoon();
    // Shown after the tutor's reply (see aiShowPending), so it never covers a correction.
    if (reached) { const cur = aiStreakNow().current; aiPending = { current: cur, milestone: practiceMilestoneFor(cur, aiProgressLoad().cel) }; }
}

// ---- celebrations: today's goal reached, streak milestones, streak freeze (calm: a card in the chat, a quiet overlay for milestones) ----
let aiPending = null;   // { current, milestone } waiting for the tutor's reply to be on screen
const AI_MILESTONE_TEXT = {
    3: ['Three days in a row', 'The hardest part of any habit is the first few days. You are through them.'],
    7: ['A full week', 'Seven days of Spanish. This is starting to stick.'],
    14: ['Two weeks strong', 'Two weeks of showing up. Your Spanish is better for every one of them.'],
    30: ['One month', 'Thirty days. This is not a streak any more, it is a habit.'],
    60: ['Sixty days', 'Two months of steady practice. Few people get this far.'],
    100: ['One hundred days', 'A hundred days of Spanish. Remarkable.']
};
function aiDayName(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long' });
}
// ---- sound effects + vibration (synthesised in the browser with Web Audio: no audio files, no cost, nothing to download) ----
// Short, quiet chimes for the moments that matter (a message sent, a perfect response, XP, level up, mission, mastery, streak) and a gentle
// low note when a message had a correction (never a harsh buzzer). Off switches live in the voice settings (⚙). Never plays while the
// microphone is open (it would be recorded) or while the app is in the background. Vibration uses navigator.vibrate (Android Chrome);
// iPhone Safari has no vibration API, so there it is sound only. Phones on silent stay silent (iOS mutes Web Audio on the ringer switch).
const aiSfx = { ctx: null, on: true, haptics: true };
try { aiSfx.on = localStorage.getItem('aiSfx') !== '0'; aiSfx.haptics = localStorage.getItem('aiHaptics') !== '0'; } catch (e) {}
function aiSfxBlocked() {
    return document.hidden || (typeof convo !== 'undefined' && convo.on) || (typeof note !== 'undefined' && (note.state === 'recording' || note.state === 'starting'));
}
function aiSfxContext() {
    if (!aiSfx.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; try { aiSfx.ctx = new AC(); } catch (e) { return null; } }
    if (aiSfx.ctx.state === 'suspended') aiSfx.ctx.resume().catch(() => {});
    return aiSfx.ctx;
}
// One soft note: a sine with a quiet octave on top for a bell-like sparkle, with a quick attack and an exponential fade.
function aiTone(ctx, t, freq, dur, gain, bell) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    g.connect(ctx.destination);
    [[1, 'sine', 1], ...(bell ? [[2, 'sine', 0.32], [3, 'triangle', 0.1]] : [])].forEach(([mult, type, amt]) => {
        const o = ctx.createOscillator(), og = ctx.createGain();
        o.type = type; o.frequency.setValueAtTime(freq * mult, t); og.gain.value = amt;
        o.connect(og); og.connect(g); o.start(t); o.stop(t + dur + 0.05);
    });
}
const AI_SFX = {   // [seconds after start, Hz, length, loudness, bell?]
    send:    [[0, 520, 0.07, 0.05, false], [0.035, 390, 0.08, 0.04, false]],
    tick:    [[0, 1250, 0.035, 0.045, false]],
    perfect: [[0, 1046.5, 0.32, 0.12, true], [0.1, 1568, 0.42, 0.12, true]],
    soft:    [[0, 392, 0.14, 0.07, false], [0.12, 330, 0.2, 0.065, false]],
    goal:    [[0, 1046.5, 0.25, 0.12, true], [0.1, 1318.5, 0.25, 0.12, true], [0.2, 1568, 0.45, 0.13, true]],
    level:   [[0, 523.3, 0.22, 0.12, true], [0.09, 659.3, 0.22, 0.12, true], [0.18, 784, 0.22, 0.12, true], [0.27, 1046.5, 0.7, 0.14, true]],
    mission: [[0, 784, 0.2, 0.12, true], [0.08, 987.8, 0.2, 0.12, true], [0.16, 1174.7, 0.2, 0.12, true], [0.24, 1568, 0.7, 0.14, true], [0.34, 2093, 0.5, 0.06, true]],
    streak:  [[0, 523.3, 0.2, 0.12, true], [0.09, 784, 0.2, 0.12, true], [0.18, 1046.5, 0.2, 0.12, true], [0.27, 1318.5, 0.25, 0.13, true], [0.36, 1568, 0.3, 0.13, true], [0.46, 2093, 0.9, 0.14, true]]
};
function aiPlaySfx(name) {
    if (!aiSfx.on || aiSfxBlocked()) return;
    const seq = AI_SFX[name];
    const ctx = seq && aiSfxContext();
    if (!ctx) return;
    try { const t0 = ctx.currentTime + 0.02; seq.forEach(([dt, f, d, g, b]) => aiTone(ctx, t0 + dt, f, d, g, b)); } catch (e) {}
}
const AI_HAPTIC = { tap: [8], soft: [12], success: [14, 50, 24], big: [20, 60, 20, 60, 45] };
function aiHaptic(kind) {
    if (!aiSfx.haptics || aiSfxBlocked() || !navigator.vibrate) return;
    try { navigator.vibrate(AI_HAPTIC[kind] || AI_HAPTIC.tap); } catch (e) {}
}
// Sound + buzz together for a moment of the lesson.
function aiFx(sound, haptic) { aiPlaySfx(sound); if (haptic) aiHaptic(haptic); }

// ---- XP + levels (rules in practice.js: PRACTICE_XP) ----
let aiXpTurn = 0;            // XP earned during the turn in progress; shown once, as a gold pill on the student's message
let aiXpLessonGiven = false; // the "lesson complete" bonus is paid once per chat
function aiXpNow() { return practiceXpInfo(aiProgressLoad(), practiceDayKey()); }
function aiAwardXp(amount) {
    const n = Math.round(amount || 0);
    if (n <= 0) return;
    aiProgressSave(practiceXpAdd(aiProgressLoad(), practiceDayKey(), n));
    aiXpTurn += n;
}
// Ends a turn: one "+N XP" pill on the message, a level-up card if a level was crossed, header/progress refreshed, synced.
function aiFlushXp(entry, levelBefore) {
    const n = aiXpTurn;
    aiXpTurn = 0;
    if (!n) return;
    aiSyncSoon();
    aiRefreshStreak();
    const fb = entry && entry.el && entry.el.querySelector('.ai-fb');
    if (fb) { fb.querySelector('.ai-xp')?.remove(); fb.insertAdjacentHTML('beforeend', `<span class="ai-xp"><i class="fas fa-star"></i> +${n} XP</span>`); }
    const now = aiXpNow();
    if (now.level > levelBefore) aiFx('level', 'big');
    if (now.level > levelBefore) aiNote('level', `<i class="fas fa-bolt"></i><div><b>Level ${now.level}!</b><span>${now.total} XP so far. ${now.toNext} to level ${now.level + 1}.</span></div>`);
}
function aiLevelCardHtml() {
    const x = aiXpNow();
    return `<div class="ai-pr-level">
        <div class="ai-pr-level-badge"><i class="fas fa-star"></i><b>${x.level}</b></div>
        <div class="ai-pr-level-main">
            <div class="ai-pr-level-top"><span>Level ${x.level}</span><b>${x.total} XP</b></div>
            <div class="ai-pr-xpbar"><div style="width:${Math.max(3, x.pct)}%"></div></div>
            <p>${x.today ? `+${x.today} XP today · ` : ''}${x.toNext} XP to level ${x.level + 1}</p>
        </div>
    </div>`;
}

// ---- practice reminders (Web Push): opt-in, per device ----
// Needs the server side (supabase/push.sql, the send-push function, supabase/push_cron.sql). Until that exists pushGetKey() finds no public key and
// every reminder option stays hidden. Android Chrome works in the browser; iPhone only from the installed home-screen app (iOS 16.4+), and only
// after a tap. The service worker (sw.js) does nothing but show notifications.
const PUSH_URL = SUPABASE_URL + '/functions/v1/send-push';
const aiPush = { key: undefined, busy: false };
function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
function pushIsIos() { return /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function pushStandalone() { return !!(navigator.standalone || (window.matchMedia && matchMedia('(display-mode: standalone)').matches)); }
function pushNeedsInstall() { return pushIsIos() && !pushStandalone(); }
function pushB64ToBytes(b64) {
    const pad = '='.repeat((4 - b64.length % 4) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, ch => ch.charCodeAt(0));
}
function pushBytesToB64(buf) { return btoa(String.fromCharCode(...new Uint8Array(buf))); }
// The server's public key; null when reminders are not set up on the server (then no reminder UI is shown at all).
async function pushGetKey() {
    if (aiPush.key !== undefined) return aiPush.key;
    aiPush.key = null;
    try {
        const r = await fetch(PUSH_URL + '?vapid=1', { headers: { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY }, signal: (AbortSignal.timeout ? AbortSignal.timeout(8000) : undefined) });
        if (r.ok) { const d = await r.json(); if (d && d.key) aiPush.key = d.key; }
    } catch (e) {}
    return aiPush.key;
}
async function pushRegistration() {
    await navigator.serviceWorker.register('/sw.js');
    return navigator.serviceWorker.ready;
}
async function pushCurrent() {
    if (!pushSupported() || !navigator.serviceWorker) return null;
    try { const reg = await navigator.serviceWorker.getRegistration('/'); return reg ? await reg.pushManager.getSubscription() : null; } catch (e) { return null; }
}
function pushHour() { try { const h = parseInt(localStorage.getItem('aiPushHour'), 10); return h >= 6 && h <= 22 ? h : 18; } catch (e) { return 18; } }
async function pushSaveRow(sub, hour, enabled) {
    if (!sub || !_accessToken || !currentUser || !currentUser.id || currentUser.isAdmin || currentUser.isPreview) return false;
    const json = sub.toJSON();
    const row = { user_id: currentUser.id, endpoint: sub.endpoint, p256dh: json.keys.p256dh, auth: json.keys.auth, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        remind_hour: hour, enabled: enabled !== false, ua: (navigator.userAgent || '').slice(0, 160), updated_at: new Date().toISOString() };
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?on_conflict=endpoint`, { method: 'POST', headers: { ..._headers(_accessToken), Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify(row) });
        return r.ok;
    } catch (e) { return false; }
}
// Turn reminders on (must be called from a tap). Returns 'on' | 'denied' | 'unsupported' | 'install' | 'error'.
async function pushEnable() {
    if (!pushSupported()) return pushNeedsInstall() ? 'install' : 'unsupported';
    if (pushNeedsInstall()) return 'install';
    const key = await pushGetKey();
    if (!key) return 'unsupported';
    try {
        const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        if (perm !== 'granted') return 'denied';
        const reg = await pushRegistration();
        let sub = await reg.pushManager.getSubscription();
        if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: pushB64ToBytes(key) });
        const ok = await pushSaveRow(sub, pushHour(), true);
        try { localStorage.setItem('aiPushOn', ok ? '1' : '0'); } catch (e) {}
        return ok ? 'on' : 'error';
    } catch (e) { console.warn('push enable failed', e); return 'error'; }
}
async function pushDisable() {
    try {
        const sub = await pushCurrent();
        if (sub) {
            if (_accessToken) await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(sub.endpoint)}`, { method: 'DELETE', headers: { ..._headers(_accessToken), Prefer: 'return=minimal' } }).catch(() => {});
            await sub.unsubscribe();
        }
    } catch (e) {}
    try { localStorage.setItem('aiPushOn', '0'); } catch (e) {}
}
async function pushSendTest() {
    try {
        const r = await fetch(PUSH_URL, { method: 'POST', headers: _headers(_accessToken), body: JSON.stringify({ action: 'test' }) });
        return r.ok;
    } catch (e) { return false; }
}
// On start-up for a student who already allowed reminders: keep the saved address, time zone and hour current (they change when the
// browser renews its push address or the student travels).
async function pushSync() {
    if (!pushSupported() || Notification.permission !== 'granted' || !currentUser || currentUser.isAdmin || currentUser.isPreview) return;
    if (!(await pushGetKey())) return;
    const sub = await pushCurrent();
    if (sub) pushSaveRow(sub, pushHour(), true);
}
// One-time "want a reminder?" card in the chat, shown after a good moment (today's goal reached), never to someone who said no recently.
async function aiPushOffer() {
    if (!pushSupported() || pushNeedsInstall() || Notification.permission !== 'default' || !practiceActive()) return;
    try { const t = parseInt(localStorage.getItem('aiPushAsked') || '0', 10); if (t && Date.now() - t < 14 * 86400000) return; } catch (e) { return; }
    if (!(await pushGetKey()) || await pushCurrent()) return;
    try { localStorage.setItem('aiPushAsked', String(Date.now())); } catch (e) {}
    const box = document.getElementById('aiChatMessages');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'ai-milestone ai-milestone-push';
    el.setAttribute('role', 'status');
    el.innerHTML = `<i class="fas fa-bell"></i><div><b>Want a reminder?</b><span>We'll nudge you once a day, only when it helps your streak.</span>
        <span class="ai-push-actions"><button type="button" class="ai-gbtn" data-push-yes>Turn on reminders</button><button type="button" class="ai-push-no" data-push-no>Not now</button></span></div>`;
    box.appendChild(el);
    aiScrollToEnd(box);
    el.querySelector('[data-push-no]').addEventListener('click', () => el.remove());
    el.querySelector('[data-push-yes]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        const res = await pushEnable();
        el.querySelector('div').innerHTML = res === 'on' ? '<b>Reminders are on 🎉</b><span>You can change the time or turn them off in the ⚙ settings.</span>'
            : res === 'denied' ? "<b>Reminders are blocked</b><span>Your browser blocked notifications. You can allow them in the site settings.</span>"
            : '<b>Could not turn on reminders</b><span>Try again from the ⚙ settings.</span>';
        if (res === 'on') { aiFx('goal', 'success'); pushRefreshSettings(); }
    });
}
// ---- what the tutor remembers about the student (personal facts it was told; see practice.js practiceFactsAdd) ----
function aiRememberFacts(texts) {
    if (!practiceActive()) return;   // nothing is saved while the teacher previews a student
    const prog = aiProgressLoad();
    const r = practiceFactsAdd(prog.facts, texts, Date.now());
    if (!r.added.length) return;
    aiProgressSave({ ...prog, facts: r.list });
    aiSyncSoon();
}
function aiForgetFacts(words) {
    if (!practiceActive()) return;
    let prog = aiProgressLoad(), changed = false;
    words.forEach(w => { const r = practiceFactsForget(prog.facts, w, Date.now()); if (r.removed.length) { prog = { ...prog, facts: r.list }; changed = true; } });
    if (changed) { aiProgressSave(prog); aiSyncSoon(); }
}
function aiOpenMemory() {
    aiClosePopovers();
    const sheet = aiSheetShell('What your tutor remembers', false);
    if (!sheet) return;
    const body = sheet.querySelector('.ai-sheet-body');
    const draw = () => {
        const facts = practiceFactsLive(aiProgressLoad().facts).reverse();
        body.innerHTML = `<p class="ai-mem-note">Things you told your tutor about yourself, so it does not ask again. Remove anything that is wrong.</p>`
            + (facts.length ? `<ul class="ai-mem-list">${facts.map((f, i) => `<li><span>${escapeHtml(f.t)}</span><button type="button" class="ai-mem-x" data-i="${i}" aria-label="Remove"><i class="fas fa-xmark"></i></button></li>`).join('')}</ul>`
                : `<p class="ai-wk-empty">Nothing yet. When you tell your tutor about yourself, it will remember.</p>`);
        body.querySelectorAll('.ai-mem-x').forEach(b => b.addEventListener('click', () => {
            const f = facts[+b.dataset.i];
            if (!f) return;
            const prog = aiProgressLoad();
            aiProgressSave({ ...prog, facts: practiceFactsRemove(prog.facts, f.t, Date.now()) });
            aiSyncSoon(); draw();
        }));
    };
    draw();
}
// ---- tutor style (adults only): the "Tutor style" block in the ⚙ settings menu ----
// Shown only when the teacher marked the student as an adult (practiceAdultAllowed). The choice is saved in the student's progress and sent
// to the tutor by buildAISystemPrompt; the ai-companion function enforces the same adult flag on the server.
function aiStyleBuild(menu) {
    if (menu.querySelector('#aiStyleRow')) return;
    const row = document.createElement('div');
    row.id = 'aiStyleRow'; row.className = 'ai-pop-section hidden';
    row.innerHTML = `<div class="ai-pop-row"><span>Tutor style</span></div>
        <div class="ai-seg" id="aiStyleSeg" role="group" aria-label="Tutor style">
            <button type="button" data-style="friendly">Friendly</button><button type="button" data-style="direct">Direct</button><button type="button" data-style="unfiltered">Unfiltered</button></div>
        <textarea id="aiStylePersona" class="ai-style-persona" rows="3" maxlength="${PRACTICE_PERSONA_MAX}" placeholder="Anything else? e.g. Be a rude taxi driver in Madrid and insult me when I get it wrong."></textarea>
        <p class="ai-push-note">Unfiltered means swearing, insults, flirting and rude role-play when you ask for it. Nothing explicit, hateful or threatening.</p>`;
    const anchor = menu.querySelector('#aiPushRow');
    (anchor || menu.lastElementChild).before(row);
    const save = (patch) => {
        const prog = aiProgressLoad();
        const cur = prog.sty || { s: 'friendly', p: '' };
        const next = practiceStyleNormalize({ s: cur.s, p: cur.p, ...patch, t: Date.now() });
        const out = { ...prog };
        if (next) out.sty = next; else out.sty = { s: 'friendly', p: '', t: Date.now() };   // keep a timestamped "reset" so it wins over older copies on other devices
        aiProgressSave(out); aiSyncSoon(); aiStyleRefresh();
    };
    row.querySelectorAll('#aiStyleSeg button').forEach(b => b.addEventListener('click', () => save({ s: b.dataset.style })));
    row.querySelector('#aiStylePersona').addEventListener('change', (e) => save({ p: e.target.value }));
}
function aiStyleRefresh() {
    const row = document.getElementById('aiStyleRow');
    if (!row) return;
    const ok = practiceAdultAllowed();
    row.classList.toggle('hidden', !ok);
    if (!ok) return;
    const sty = aiProgressLoad().sty || { s: 'friendly', p: '' };
    row.querySelectorAll('#aiStyleSeg button').forEach(b => b.classList.toggle('active', b.dataset.style === sty.s));
    const ta = row.querySelector('#aiStylePersona');
    if (document.activeElement !== ta) ta.value = sty.p || '';
}
// The "Practice reminders" block inside the ⚙ settings menu (built hidden; shown only when reminders exist on the server).
async function pushRefreshSettings() {
    const box = document.getElementById('aiPushRow');
    if (!box) return;
    if (!pushSupported() && !pushNeedsInstall()) { box.classList.add('hidden'); return; }
    if (!(await pushGetKey())) { box.classList.add('hidden'); return; }
    box.classList.remove('hidden');
    const sw = box.querySelector('#aiPushOn'), sel = box.querySelector('#aiPushHour'), note = box.querySelector('#aiPushNote'), test = box.querySelector('#aiPushTest');
    if (pushNeedsInstall()) {
        sw.disabled = true; sw.checked = false; sel.classList.add('hidden'); test.classList.add('hidden');
        note.textContent = 'On iPhone, add the portal to your Home Screen first (Share → Add to Home Screen), then open it from there to turn on reminders.';
        return;
    }
    const sub = await pushCurrent();
    const on = !!sub && Notification.permission === 'granted';
    sw.disabled = false; sw.checked = on;
    sel.classList.toggle('hidden', !on); test.classList.toggle('hidden', !on);
    sel.value = String(pushHour());
    note.textContent = Notification.permission === 'denied' ? 'Notifications are blocked for this site. Allow them in your browser settings to use reminders.' : on ? 'One reminder a day at most, only when it helps your streak.' : '';
}
function pushBuildSettings(menu) {
    if (menu.querySelector('#aiPushRow')) return;
    const hours = Array.from({ length: 17 }, (_, i) => 6 + i).map(h => `<option value="${h}">${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? 'AM' : 'PM'}</option>`).join('');
    const row = document.createElement('div');
    row.id = 'aiPushRow'; row.className = 'ai-pop-section hidden';
    row.innerHTML = `<label class="ai-pop-row ai-pop-check"><span>Practice reminders</span><input type="checkbox" id="aiPushOn"></label>
        <div class="ai-pop-row"><label for="aiPushHour">Remind me around</label><select id="aiPushHour" class="tts-voice-select hidden">${hours}</select></div>
        <div class="ai-pop-row"><button type="button" id="aiPushTest" class="ai-pop-link hidden">Send me a test</button></div>
        <p class="ai-push-note" id="aiPushNote"></p>`;
    const anchor = menu.querySelector('#aiHandsFree');
    (anchor ? anchor.closest('label') : menu.lastElementChild).before(row);
    row.querySelector('#aiPushOn').addEventListener('change', async (e) => {
        const box = e.target; box.disabled = true;
        if (box.checked) {
            const res = await pushEnable();
            const note = row.querySelector('#aiPushNote');
            if (res === 'denied') note.textContent = 'Notifications are blocked for this site. Allow them in your browser settings to use reminders.';
            else if (res !== 'on') note.textContent = 'Could not turn on reminders on this device.';
        } else await pushDisable();
        box.disabled = false;
        pushRefreshSettings();
    });
    row.querySelector('#aiPushHour').addEventListener('change', async (e) => {
        try { localStorage.setItem('aiPushHour', e.target.value); } catch (er) {}
        const sub = await pushCurrent(); if (sub) pushSaveRow(sub, pushHour(), true);
    });
    row.querySelector('#aiPushTest').addEventListener('click', async (e) => {
        const b = e.target; b.textContent = 'Sending…';
        const ok = await pushSendTest();
        b.textContent = ok ? 'Sent! Check your notifications' : 'Could not send. Try again in a minute';
        setTimeout(() => { b.textContent = 'Send me a test'; }, 4000);
    });
    pushRefreshSettings();
}
// Shareable install link: aaron-learning.com/?install=1 opens the Home Screen guide straight away (even before signing in). Android Chrome gets the one-tap
// "Install now" button, iPhone gets the exact Safari steps (Apple has no way to install without the student tapping Share). The ?install=1 is removed from the
// address at once, so the shortcut iOS saves points at the plain portal address, not at the install link.
try {
    if (new URLSearchParams(location.search).get('install') === '1') {
        const wantEs = new URLSearchParams(location.search).get('lang') === 'es';   // aaron-learning.com/?install=1&lang=es : the guide in Spanish
        history.replaceState(null, '', location.pathname);
        document.addEventListener('DOMContentLoaded', () => setTimeout(() => { if (wantEs && window.i18n && window.i18n.set) window.i18n.set('es'); if (!installIsStandalone()) setTimeout(installOpenGuide, wantEs ? 300 : 0); }, 600));
    }
} catch (e) {}
// A tap on a reminder opens the portal with ?open=practice: go straight to the practice tab once signed in.
let pushOpenPractice = false;
try { const q = new URLSearchParams(location.search); if (q.get('open') === 'practice') { pushOpenPractice = true; history.replaceState(null, '', location.pathname); } } catch (e) {}
function pushMaybeOpenPractice() {
    if (!pushOpenPractice) return;
    pushOpenPractice = false;
    setTimeout(() => { const tab = document.getElementById('aiCompanionTab'); if (tab && tab.style.display !== 'none') tab.click(); }, 700);
}

// ---- weekly recap: the first time the chat opens in a new week, last week's numbers (students can reopen it from "My progress") ----
function aiWeekRecapMaybe() {
    if (!practiceActive()) return;
    const start = practiceWeekDue(aiProgressLoad(), practiceDayKey());
    if (!start || !aiWeekRecap(start).practiced) return;
    aiProgressSave({ ...aiProgressLoad(), wk: start });   // marked as shown now, so it appears once
    aiSyncSoon();
    setTimeout(() => { if (currentAiMode) aiOpenWeekRecap(start); }, 900);
}
function aiWeekRecap(start) {
    return practiceWeekRecap(aiProgressLoad(), { sessions: practiceCtx.sessions, focus: practiceCtx.focus, words: aiWordsLoad(), weekStart: start, todayKey: practiceDayKey() });
}
function aiOpenWeekRecap(start) {
    aiClosePopovers();
    const sheet = aiSheetShell('Your week', false);
    if (!sheet) return;
    const r = aiWeekRecap(start);
    const fmt = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
    const range = `${fmt(r.start)} – ${fmt(r.end)}`;
    const body = sheet.querySelector('.ai-sheet-body');
    const close = '<button type="button" class="ai-story-btn ai-wk-close">Start this week</button>';
    if (!r.practiced) {
        body.innerHTML = `<div class="ai-wk-hero"><div class="ai-wk-range">${range}</div><p class="ai-wk-empty">No practice that week. Today is a fresh start: ${PRACTICE_DAY_GOAL} messages begins a new streak.</p></div>${close}`;
    } else {
        const tiles = [[r.minutes ? '~' + r.minutes : '–', 'minutes practising'], [r.messages, 'messages sent'], [r.words, 'words written'], [r.cleanUses, 'focus-area uses done right'], [r.savedWords, 'words saved'], [r.xp ? '+' + r.xp : '–', 'XP earned']];
        const up = r.prev.messages > 0 && r.messages > r.prev.messages ? `<p class="ai-wk-note">Up from ${r.prev.messages} message${r.prev.messages === 1 ? '' : 's'} the week before.</p>` : '';
        const mastered = r.mastered.length ? `<div class="ai-wk-card is-mastered"><i class="fas fa-graduation-cap"></i><div><b>Mastered this week</b><span>${r.mastered.map(m => escapeHtml(practiceClip(m.area, 60))).join(', ')}</span></div></div>` : '';
        const streak = r.streak.current ? `<div class="ai-wk-card"><i class="fas fa-fire"></i><div><b>${r.streak.current}-day streak</b><span>${r.frozenDays ? `A streak freeze covered ${r.frozenDays === 1 ? 'a day' : r.frozenDays + ' days'} this week. ` : ''}Best so far: ${r.streak.best}.</span></div></div>` : '';
        const quote = r.quote ? `<div class="ai-wk-quote"><small>From your tutor</small><p>${escapeHtml(practiceClip(r.quote, 260))}</p></div>` : '';
        const next = r.next ? `<p class="ai-wk-next">Next up: <b>${escapeHtml(practiceClip(r.next, 70))}</b></p>` : '';
        body.innerHTML = `<div class="ai-wk-hero"><div class="ai-wk-range">${range}</div>
                <div class="ai-wk-big">${r.practiced}<span> of 7 days</span></div>
                <div class="ai-pr-week" aria-label="Days practised">${r.days.map(d => `<span class="ai-pr-day${d.on ? ' is-on' : ''}${d.frozen ? ' is-frozen' : ''}${d.some && !d.on ? ' is-some' : ''}"><i>${d.on ? '<i class="fas fa-check"></i>' : d.frozen ? '<i class="fas fa-snowflake"></i>' : ''}</i><b>${d.label}</b></span>`).join('')}</div></div>
            <div class="ai-pr-grid ai-wk-grid">${tiles.map(([v, l]) => `<div><b>${v}</b><span>${l}</span></div>`).join('')}</div>
            ${up}${mastered}${streak}${quote}${next}${close}`;
    }
    body.querySelector('.ai-wk-close').addEventListener('click', aiCloseSheet);
}
function aiShortDate(key) {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
}
function aiShowPending() {
    const pend = aiPending;
    aiPending = null;
    if (!pend || !pend.current) return;
    aiAwardXp(PRACTICE_XP.goal);
    aiFx(pend.milestone ? 'streak' : 'goal', pend.milestone ? 'big' : 'success');
    setTimeout(aiPushOffer, 2500);
    setTimeout(aiInstallCard, 4500);
    if (pend.milestone) {
        aiProgressSave({ ...aiProgressLoad(), cel: pend.milestone });
        aiSyncSoon();
        aiCelebrate(pend.milestone, pend.current);
    } else {
        aiNote('goal', `<i class="fas fa-fire"></i><div><b>Daily goal done</b><span>${pend.current}-day streak</span></div>`);
    }
}
function aiCelebrate(milestone, current) {
    const shell = document.querySelector('#aiChatView .ai-shell');
    if (!shell) return;
    document.getElementById('aiCelebrate')?.remove();
    const t = AI_MILESTONE_TEXT[milestone] || [current + ' days in a row', 'Keep it going.'];
    const el = document.createElement('div');
    el.id = 'aiCelebrate'; el.className = 'ai-celebrate';
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', t[0]);
    const burst = Array.from({ length: 14 }, (_, i) => `<s style="--a:${Math.round(i * 360 / 14)}deg;--d:${i % 2 ? 78 : 104}px;--c:${['#ff9600', '#ffc800', '#58cc02', '#1cb0f6', '#ce82ff'][i % 5]};--w:${(i % 3) * 0.06}s"></s>`).join('');
    el.innerHTML = `<div class="ai-cel-card"><div class="ai-cel-burst" aria-hidden="true">${burst}</div>
        <div class="ai-cel-flame"><i class="fas fa-fire"></i></div>
        <div class="ai-cel-num">${current}</div><div class="ai-cel-label">day streak</div>
        <h4>${escapeHtml(t[0])}</h4><p>${escapeHtml(t[1])}</p>
        <button type="button" class="ai-cel-btn">Keep going</button></div>`;
    shell.appendChild(el);
    const close = () => { el.classList.remove('is-open'); setTimeout(() => el.remove(), 250); document.removeEventListener('keydown', onKey); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    el.addEventListener('click', e => { if (e.target === el) close(); });
    el.querySelector('.ai-cel-btn').addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(() => { el.classList.add('is-open'); el.querySelector('.ai-cel-btn').focus({ preventScroll: true }); });
}
// When a streak freeze covered a missed day, say so the next time the student opens the chat (once per frozen day, on this device).
function aiFreezeNotice() {
    const info = aiStreakNow();
    const last = info.frozen[info.frozen.length - 1];
    if (!last || !info.current || info.current < 1) return;
    if (practiceDayNumber(practiceDayKey()) - practiceDayNumber(last) > 2) return;
    const key = 'aiFreezeSeen_' + ((currentUser && currentUser.id) || 'guest');
    try { if (localStorage.getItem(key) === last) return; localStorage.setItem(key, last); } catch (e) { return; }
    const back = info.freezeBack ? practiceDayNumber(info.freezeBack) - practiceDayNumber(practiceDayKey()) : 0;
    aiNote('freeze', `<i class="fas fa-snowflake"></i><div><b>Streak freeze used</b><span>You missed ${aiDayName(last)}, so a freeze kept your ${info.current}-day streak alive.${back > 0 ? ` The next one is ready in ${back} day${back === 1 ? '' : 's'}.` : ''}</span></div>`);
}
// The little flame in the chat header: the streak count; lit once today's goal is done. `bump` = just reached it.
function aiRefreshStreak(bump) {
    const btn = document.getElementById('aiStreakBtn');
    const info = aiStreakNow();
    if (btn) {
        const sn = btn.querySelector('.ai-streak-n'); if (sn) sn.textContent = String(info.current);
        const xpn = btn.querySelector('.ai-streak-xpn');
        if (xpn) xpn.textContent = String(aiXpNow().total);
        btn.classList.toggle('is-lit', info.doneToday);
        // Evening and today's goal not done yet: the flame gets restless (Duolingo does this too).
        btn.classList.toggle('is-risk', info.current > 0 && !info.doneToday && new Date().getHours() >= 17);
        btn.title = info.doneToday ? `${info.current}-day streak — today's goal is done` : `${info.current}-day streak — ${info.goal - info.todayM} more message${info.goal - info.todayM === 1 ? '' : 's'} today keeps it going`;
        if (bump) { btn.classList.remove('is-bump'); void btn.offsetWidth; btn.classList.add('is-bump'); }
    }
    const sub = document.getElementById('aiProgressSub');
    if (sub) sub.textContent = info.current ? `${info.current}-day streak` : 'Your practice';
    aiRefreshMission();
}

// ---- keeping saved words + streak across devices (table `student_app_state`, see supabase/student_app_state.sql) ----
// Pull once per sign-in and merge with what is on this device, then push after every change (debounced). If the table does not exist
// yet (the SQL has not been run) or the student is the admin previewing, none of this does anything and the data stays on the device.
const aiSync = { off: false, uid: '', pulled: false, timer: null };
function aiSyncOk() { return !aiSync.off && _accessToken && currentUser && currentUser.id && !currentUser.isAdmin && !currentUser.isPreview; }
function aiSyncLocal() { return { words: aiWordsLoad(), del: aiWordsDelLoad(), progress: aiProgressLoad() }; }
// Interface language (i18n.js) follows the student across devices: the choice is saved in their progress as ui:{l,t} and the newest choice wins.
function aiUiSave(l, t) {
    if (!aiSyncOk()) return;
    const prog = aiProgressLoad();
    if (prog.ui && prog.ui.t >= t) return;
    aiProgressSave({ ...prog, ui: { l, t } });
    aiSyncSoon();
}
document.addEventListener('uilangchange', e => { if (e.detail && e.detail.user) aiUiSave(e.detail.lang, e.detail.at || Date.now()); });
// After a pull: a newer choice from another device changes this device's language.
function aiUiAdopt(ui) {
    if (!ui || !window.i18n || ui.l === window.i18n.get()) return;
    window.i18n.set(ui.l, { at: ui.t });
}
function aiSyncApply(state) {
    try {
        localStorage.setItem(aiWordsKey(), JSON.stringify(state.words));
        localStorage.setItem(aiWordsDelKey(), JSON.stringify(state.del));
        localStorage.setItem(aiProgressKey(), JSON.stringify(state.progress));
    } catch (e) {}
    aiRefreshWordsCount();
    aiRefreshStreak();
}
async function aiSyncPull() {
    if (!aiSyncOk()) return;
    if (aiSync.uid !== currentUser.id) { aiSync.uid = currentUser.id; aiSync.pulled = false; }
    if (aiSync.pulled) return;
    aiSync.pulled = true;
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/student_app_state?user_id=eq.${currentUser.id}&select=words,progress`, { headers: _headers(_accessToken) });
        if (!r.ok) { if (r.status === 404 || r.status === 400 || r.status === 406) aiSync.off = true; else aiSync.pulled = false; return; }
        const row = (await r.json())[0];
        const remote = row ? { words: (row.words && row.words.list) || [], del: (row.words && row.words.del) || {}, progress: row.progress } : null;
        const local = aiSyncLocal();
        // A choice made on this device (e.g. on the sign-in screen) that is newer than what is saved takes part in the merge.
        const localAt = window.i18n ? window.i18n.choiceTime() : 0;
        if (localAt && (!local.progress.ui || local.progress.ui.t < localAt)) local.progress = { ...local.progress, ui: { l: window.i18n.get(), t: localAt } };
        const merged = practiceMergeState(local, remote);
        aiSyncApply(merged);
        aiUiAdopt(merged.progress.ui);
        if (merged.progress.app) document.getElementById('installTip')?.remove();
        if (!remote || JSON.stringify(merged.words.map(aiWordId).sort()) !== JSON.stringify(remote.words.map(aiWordId).sort()) || (merged.progress.m !== (remote.progress && remote.progress.m)) || JSON.stringify(merged.progress.skills || {}) !== JSON.stringify((remote.progress && remote.progress.skills) || {}) || JSON.stringify(merged.progress.mission || null) !== JSON.stringify((remote.progress && remote.progress.mission) || null) || JSON.stringify(merged.progress.ui || null) !== JSON.stringify((remote.progress && remote.progress.ui) || null)) aiSyncSoon();
    } catch (e) { aiSync.pulled = false; }
}
function aiSyncSoon() {
    if (!aiSyncOk()) return;
    clearTimeout(aiSync.timer);
    aiSync.timer = setTimeout(aiSyncPush, 2500);
}
async function aiSyncPush() {
    if (!aiSyncOk() || !aiSync.pulled) return;   // never push before the first pull: that could overwrite another device's data
    const st = aiSyncLocal();
    try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/student_app_state`, {
            method: 'POST',
            headers: { ..._headers(_accessToken), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify({ user_id: currentUser.id, words: { list: st.words, del: st.del }, progress: st.progress, updated_at: new Date().toISOString() })
        });
        if (r.status === 404) aiSync.off = true;
    } catch (e) { /* offline: the next change tries again */ }
}

// ---- learning path: "My path" map (the teacher writes the units; see practicePathInfo in practice.js) ----
function aiPathNow() {
    return practicePathInfo(practiceCtx.path || [], practiceCtx.focus, aiProgressLoad(), practiceDayKey());
}
function aiPathCardHtml() {
    const info = aiPathNow();
    if (!info.total) return '';
    const line = info.complete ? 'Path complete' : info.current ? `Unit ${info.cur + 1} of ${info.total}: <b>${escapeHtml(practiceClip(info.current.title, 60))}</b>` : `${info.done} of ${info.total} units done`;
    return `<div class="ai-gcard ai-gcard-amber">
        <small>YOUR PATH</small>
        <h4>${info.pct}% of the way</h4>
        <div class="ai-gbar"><div style="width:${info.pct}%"></div></div>
        <p>${line}</p>
        <button type="button" class="ai-gbtn" data-path>See my path</button>
    </div>`;
}
function aiOpenPath() {
    aiClosePopovers();
    const sheet = aiSheetShell('My path', false);
    if (!sheet) return;
    const info = aiPathNow();
    const body = sheet.querySelector('.ai-sheet-body');
    if (!info.total) { body.innerHTML = '<p class="ai-wk-empty">No path yet. Your teacher will set up the units of your course here.</p>'; return; }
    const skills = u => u.skills.length ? `<div class="ai-path-skills">${u.skills.map(k => `<div class="ai-path-skill${k.mastered ? ' is-mastered' : ''}"><span>${k.mastered ? '<i class="fas fa-check"></i> ' : ''}${escapeHtml(practiceClip(k.area, 60))}</span><div class="ai-pr-bar"><div style="width:${Math.round(k.frac * 100)}%"></div></div></div>`).join('')}</div>` : '';
    const node = u => `<li class="ai-path-node is-${u.state}" data-idx="${u.idx}">
            <span class="ai-path-dot">${u.state === 'done' ? '<i class="fas fa-check"></i>' : u.idx + 1}</span>
            <div class="ai-path-card">
                <b>${escapeHtml(practiceClip(u.title, 90))}</b>
                ${u.state === 'current' ? `${u.detail ? `<p>${escapeHtml(practiceClip(u.detail, 240))}</p>` : ''}${skills(u)}<button type="button" class="ai-path-go" data-practise="${u.idx}"><i class="fas fa-comments"></i> Practise this unit</button>` : ''}
            </div>
        </li>`;
    body.innerHTML = `<div class="ai-path-top"><div class="ai-wk-big">${info.pct}<span>% of the way</span></div>
            <div class="ai-pr-bar"><div style="width:${info.pct}%"></div></div>
            <p class="ai-wk-next">${info.complete ? 'You have finished every unit. Well done.' : `${info.done} of ${info.total} units done`}</p></div>
        <ol class="ai-path">${info.units.map(node).join('')}</ol>`;
    body.querySelectorAll('[data-practise]').forEach(b => b.addEventListener('click', () => {
        const u = info.units[+b.dataset.practise];
        aiCloseSheet();
        if (u && currentAiMode) submitAiMessage(`Let's practise this unit: ${u.title}.`, { help: true });
    }));
    const cur = body.querySelector('.ai-path-node.is-current');
    if (cur) setTimeout(() => cur.scrollIntoView({ block: 'center' }), 200);
}
// A unit the teacher marked done since the student last looked: a card when the chat opens (the very first look just records what is done).
function aiPathNotice() {
    const info = aiPathNow();
    if (!info.total) return;
    const key = 'aiPathSeen_' + ((currentUser && currentUser.id) || 'guest');
    const done = info.units.filter(u => u.state === 'done').map(u => u.title);
    let seen = null;
    try { seen = JSON.parse(localStorage.getItem(key) || 'null'); localStorage.setItem(key, JSON.stringify(done)); } catch (e) { return; }
    if (!Array.isArray(seen)) return;
    const fresh = done.filter(t => !seen.includes(t));
    if (!fresh.length) return;
    const next = info.current ? `Next: ${escapeHtml(practiceClip(info.current.title, 60))}` : 'You have finished your whole path.';
    aiFx('mission', 'big');
    aiNote('mastered', `<i class="fas fa-flag-checkered"></i><div><b>Unit complete</b><span>${escapeHtml(practiceClip(fresh[fresh.length - 1], 70))}${fresh.length > 1 ? ` and ${fresh.length - 1} more` : ''}. ${next}</span></div>`);
}
function aiFreezeLineHtml(i) {
    if (!i.current && !i.frozen.length) return '';
    const text = i.freezeReady
        ? 'Streak freeze ready: if you miss one day, your streak is safe.'
        : `Freeze used on ${aiShortDate(i.lastFreeze)}. The next one is ready on ${aiShortDate(i.freezeBack)}.`;
    return `<p class="ai-pr-freeze${i.freezeReady ? '' : ' is-used'}"><i class="fas fa-snowflake"></i> ${text}</p>`;
}
function aiMissionCardHtml() {
    const m = aiMissionNow();
    if (m.kind !== 'skill') return '';
    return `<div class="ai-gcard ai-gcard-violet${m.complete ? ' is-done' : ''}">
        <small>TODAY</small>
        <h4>${m.complete ? 'Mission complete!' : "Today's mission"}</h4>
        <div class="ai-gbarrow"><div class="ai-gbar"><div style="width:${Math.round(100 * m.done / m.goal)}%"></div></div><span>${m.done}/${m.goal}</span></div>
        <p>${m.complete ? 'You used' : 'Use'} <b>${escapeHtml(m.area)}</b> correctly${m.complete ? ' three times. Well done!' : ` ${m.goal} times in your messages.`}</p>
        ${m.complete ? '' : '<button type="button" class="ai-gbtn" data-mission-go>Do it now</button>'}
    </div>`;
}
// Every focus area on the student's plan with how close they are to mastering it.
function aiSkillsHtml() {
    const day = practiceDayKey(), prog = aiProgressLoad();
    const rows = (practiceCtx.focus || []).filter(f => f && f.key && f.status !== 'resolved')
        .map(f => ({ f, k: practiceSkillInfo(prog, f.key, day) }))
        .sort((a, b) => (a.k.mastered - b.k.mastered) || (b.k.frac - a.k.frac) || String(a.f.area).localeCompare(String(b.f.area)));
    if (!rows.length) return '';
    const label = k => k.mastered ? 'Mastered' : !k.points ? 'Not yet' : (k.points >= PRACTICE_MASTER_POINTS ? 'Almost: use it on another day' : Math.min(k.points, PRACTICE_MASTER_POINTS) + ' of ' + PRACTICE_MASTER_POINTS + ' clean uses');
    return `<div class="ai-pr-skills"><h5>Your focus areas</h5>${rows.map(({ f, k }) => `<div class="ai-pr-skill${k.mastered ? ' is-mastered' : ''}">
            <div class="ai-pr-skill-top"><span>${k.mastered ? '<i class="fas fa-check"></i> ' : ''}${escapeHtml(practiceClip(f.area, 70))}</span><small>${label(k)}</small></div>
            <div class="ai-pr-bar"><div style="width:${Math.round(k.frac * 100)}%"></div></div>
        </div>`).join('')}<p class="ai-mw-note">A clean use is a message your tutor found completely correct that used the focus area. Up to 2 count per day, so mastering one takes at least 3 days.</p></div>`;
}

// Last four weeks of XP as bars (this week in blue), like Loora's weekly chart.
function aiWeeklyXpHtml() {
    const prog = aiProgressLoad(), start = practiceWeekStart(practiceDayKey());
    const mon = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short' }).toUpperCase() + ' ' + d; };
    const weeks = [-3, -2, -1, 0].map(n => {
        const ws = practiceDayShift(start, 7 * n);
        let v = 0; for (let i = 0; i < 7; i++) v += (prog.xpd && +prog.xpd[practiceDayShift(ws, i)]) || 0;
        return { v, cur: n === 0, label: `${mon(ws)}–${practiceDayShift(ws, 6).split('-')[2].replace(/^0/, '')}` };
    });
    if (!weeks.some(w => w.v)) return '';
    const max = Math.max(1, ...weeks.map(w => w.v));
    return `<div class="ai-wxp"><h5>Weekly XP</h5><div class="ai-wxp-bars">${weeks.map(w => `<div class="ai-wxp-col"><div class="ai-wxp-bar${w.cur ? ' is-cur' : ''}" style="height:${Math.round(10 + 80 * w.v / max)}px">${w.v ? `<b>+${w.v}</b>` : ''}</div><small>${w.label}</small></div>`).join('')}</div></div>`;
}
// A "Did you know" card made from the student's own numbers (never invented comparisons).
function aiInsightHtml() {
    const prog = aiProgressLoad(), t = practiceDayKey(), i = aiStreakNow();
    const r = practiceWeekRecap(prog, { sessions: practiceCtx.sessions, focus: practiceCtx.focus, words: aiWordsLoad(), weekStart: practiceWeekStart(t), todayKey: t });
    let text;
    if (r.prev.words > 0 && r.words > r.prev.words) text = `You wrote <b>${Math.round(100 * (r.words / r.prev.words - 1))}% more words</b> this week than last week.`;
    else if (r.words > 0) text = `You have written <b>${r.words} words</b> in Spanish this week.`;
    else if (i.best > 1) text = `Your best streak so far is <b>${i.best} days</b>. Can you beat it?`;
    else text = `Five minutes a day beats an hour once a week. <b>${PRACTICE_DAY_GOAL} messages</b> keeps your streak alive.`;
    return `<div class="ai-insight"><div><small>DID YOU KNOW</small><p>${text}</p></div><i class="fas fa-lightbulb" aria-hidden="true"></i></div>`;
}

function aiOpenProgress() {
    aiClosePopovers();
    const sheet = aiSheetShell('My progress', false);
    if (!sheet) return;
    const i = aiStreakNow();
    const left = i.goal - i.todayM;
    const pct = Math.min(100, Math.round(100 * i.todayM / i.goal));
    const savedWords = aiWordsLoad().length;
    sheet.querySelector('.ai-sheet-body').innerHTML = `<div class="ai-pr-hero">
            <div class="ai-pr-flame${i.doneToday ? ' is-lit' : ''}"><i class="fas fa-fire"></i></div>
            <div class="ai-pr-num">${i.current}</div>
            <div class="ai-pr-label">day streak</div>
        </div>
        <div class="ai-pr-week" aria-label="The last 7 days">${i.week.map(d => `<span class="ai-pr-day${d.on ? ' is-on' : ''}${d.frozen ? ' is-frozen' : ''}${d.today ? ' is-today' : ''}"><i>${d.on ? '<i class="fas fa-check"></i>' : d.frozen ? '<i class="fas fa-snowflake"></i>' : ''}</i><b>${d.label}</b></span>`).join('')}</div>
        ${aiFreezeLineHtml(i)}
        ${aiLevelCardHtml()}
        ${aiPathCardHtml()}
        ${aiMissionCardHtml()}
        <div class="ai-pr-goal">
            <div class="ai-pr-goal-top"><span>Today</span><b>${Math.min(i.todayM, i.goal)} / ${i.goal} messages</b></div>
            <div class="ai-pr-bar"><div style="width:${pct}%"></div></div>
            <p>${i.doneToday ? 'Today\'s goal is done — nice work.' : `Send ${left} more message${left === 1 ? '' : 's'} today to ${i.current ? 'keep your streak going' : 'start a streak'}.`}</p>
        </div>
        ${aiSkillsHtml()}
        ${aiWeeklyXpHtml()}
        ${aiInsightHtml()}
        <button type="button" class="ai-wk-link" data-weekrecap><i class="fas fa-calendar-week"></i> Last week's recap</button>
        <div class="ai-pr-grid">
            <div><b>${i.best}</b><span>best streak</span></div>
            <div><b>${i.days}</b><span>practice days</span></div>
            <div><b>${i.messages}</b><span>messages sent</span></div>
            <div><b>${i.words}</b><span>words written</span></div>
            <div><b>${savedWords}</b><span>saved words</span></div>
        </div>
        <p class="ai-mw-note">Saved on this device.</p>`;
    sheet.querySelector('[data-path]')?.addEventListener('click', aiOpenPath);
    sheet.querySelector('[data-mission-go]')?.addEventListener('click', () => {
        const m = aiMissionNow();
        aiCloseSheet();
        if (m.kind === 'skill' && currentAiMode) submitAiMessage(`Let's practise this: ${m.area}.`, { help: true });
    });
    sheet.querySelector('[data-weekrecap]').addEventListener('click', () => aiOpenWeekRecap(practiceDayShift(practiceWeekStart(practiceDayKey()), -7)));
}

function aiOpenWords() {
    aiClosePopovers();
    const sheet = aiSheetShell('My words', false);
    if (!sheet) return;
    const body = sheet.querySelector('.ai-sheet-body');
    const draw = () => {
        const list = aiWordsLoad();
        if (!list.length) {
            body.innerHTML = `<div class="ai-mw-empty"><i class="far fa-bookmark"></i><p>No saved words yet.</p><small>Tap a word in a tutor message, then the bookmark, and it will be kept here.</small></div>`;
            return;
        }
        body.innerHTML = list.map((e, i) => `<div class="ai-mw">
                <div class="ai-mw-text"><b>${escapeHtml(e.w || e.lemma)}${e.lemma && practiceWordKey(e.lemma) !== practiceWordKey(e.w) ? ` <i>from ${escapeHtml(e.lemma)}</i>` : ''}</b><span>${escapeHtml(e.tr || '')}</span></div>
                <button type="button" class="ai-mw-btn" data-say="${i}" aria-label="Listen"><i class="fas fa-volume-high"></i></button>
                <button type="button" class="ai-mw-btn" data-del="${i}" aria-label="Remove"><i class="fas fa-xmark"></i></button>
            </div>`).join('')
            + `<button type="button" class="ai-story-btn ai-mw-go"><i class="fas fa-comments"></i> Practise these words</button>
               <p class="ai-mw-note">Saved on this device.</p>`;
        body.querySelectorAll('[data-say]').forEach(b => b.addEventListener('click', () => { const e = list[+b.dataset.say]; speakText(e.w || e.lemma, { force: true }); }));
        body.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => { const l = aiWordsLoad(); l.splice(+b.dataset.del, 1); aiWordsStore(l); draw(); }));
        body.querySelector('.ai-mw-go').addEventListener('click', () => {
            const words = list.slice(0, 8).map(e => e.w || e.lemma).join(', ');
            aiCloseSheet();
            submitAiMessage(`Let's practise my saved words: ${words}.`, { help: true });
        });
    };
    draw();
}

// The bar under the header fills as the student sends messages; at PRACTICE_LESSON_TURNS the lesson counts as complete
// (they can keep going) and End becomes a prominent Finish button.
function aiUpdateProgress() {
    const bar = document.getElementById('aiProgress');
    if (!bar) return;
    const done = aiLessonLog.filter(e => !e.help).length;
    const pct = Math.min(100, Math.round(100 * done / PRACTICE_LESSON_TURNS));
    bar.querySelector('.ai-progress-fill').style.width = pct + '%';
    const complete = done >= PRACTICE_LESSON_TURNS;
    bar.classList.toggle('is-complete', complete);
    bar.setAttribute('aria-valuenow', String(pct));
    const end = document.querySelector('#aiChatView .ai-end-btn');
    if (end) {
        end.classList.toggle('is-ready', complete);
        const label = end.querySelector('span');
        if (label) { if (!end.dataset.label) end.dataset.label = label.textContent; label.textContent = complete ? 'Finish' : end.dataset.label; }
    }
}

function aiScrollToEnd(box, instant) {
    box = box || document.getElementById('aiChatMessages');
    if (!box) return;
    if (instant || window.matchMedia('(prefers-reduced-motion: reduce)').matches) box.scrollTop = box.scrollHeight;
    else box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
}

// The message box grows with what is typed (up to a limit), and Send is only live when there is something to send.
function aiAutosize() {
    const el = document.getElementById('aiMessageInput');
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 140) + 'px';
    const send = document.getElementById('aiSendMessage');
    if (send) send.disabled = aiBusy || !el.value.trim();
}

let aiBusy = false; // one question at a time, so replies can't arrive out of order

function sendAiMessage() {
    const message = aiMessageInput.value.trim();
    if (!message) return;
    submitAiMessage(message, {});
}

// One-tap help from the student: shown in the chat like a normal message, but recorded as a help request
// (not graded, not counted as an attempt). The text box is left alone, so a half-typed answer survives.
const AI_HELP_MESSAGES = {
    hint: 'Can I have a hint?',
    explain: 'Can you explain that in English?',
    simpler: 'Can you say that more simply?'
};
function sendAiHelp(kind) {
    const message = AI_HELP_MESSAGES[kind];
    if (message) submitAiMessage(message, { help: true });
}

// Asking for a different kind of practice is just a message: the AI switches activity itself (see
// PRACTICE_ACTIVITIES_RULE in practice.js). Recorded like a help request: not graded, not an attempt.
const AI_ACTIVITY_MESSAGES = {
    plan: "Let's go back to my practice plan.",
    roleplay: "Let's do a roleplay.",
    picture: "Let's do a picture description.",
    grammar: "I'd like a grammar drill.",
    free: "Let's just chat freely."
};
function sendAiActivity(kind) {
    aiClosePopovers();
    const message = AI_ACTIVITY_MESSAGES[kind];
    if (message) submitAiMessage(message, { help: true });
}

// "My plan" only makes sense when the student has one.
function refreshAiActivityChips() {
    const plan = document.getElementById('aiChipPlan');
    if (plan) plan.classList.toggle('hidden', !(typeof practiceSessionTargets === 'function' && practiceSessionTargets().length));
}

async function submitAiMessage(message, opts) {
    if (!message || !currentAiMode || aiBusy) return;
    aiBusy = true;
    setAiBusyUI(true);
    if (convo.on) convoDetach();   // a typed message went out while the mic was open: the reply decides what happens next
    let spoken = null, reply = '', failed = false, entry = null;
    const xpLevelBefore = aiXpNow().level;
    aiXpTurn = 0;
    try {
        const userEl = appendAiMessage('user', (opts.voice ? '<i class="fas fa-microphone ai-voice-tag" title="Voice note"></i>' : '') + escapeHtml(message));
        entry = { el: userEl, text: message, voice: !!opts.voice, help: !!opts.help, fixes: [], graded: false };
        aiLessonLog.push(entry);
        if (!entry.help) { aiRecordProgress(message); aiFx('send', 'tap'); }
        if (!entry.help) userEl.querySelector('.ai-bubble').insertAdjacentHTML('beforeend', '<div class="ai-fb is-pending"><i class="fas fa-circle-notch fa-spin"></i></div>');
        aiUpdateProgress();
        if (!opts.help) { aiMessageInput.value = ''; aiAutosize(); }

        // Typing indicator
        const typing = appendAiMessage('bot', '<span class="typing-indicator"><span></span><span></span><span></span></span>');

        // Words the transcriber was unsure of go to the tutor (never to the screen or the saved chat) so it asks instead of marking them wrong.
        const unsure = opts.voice && Array.isArray(opts.uncertain) ? opts.uncertain : [];
        aiConversationHistory.push({ role: 'user', content: unsure.length ? `${message}\n[Reconocimiento de voz dudoso en: ${unsure.map(w => '«' + w + '»').join(', ')}]` : message });
        saveConversationTurn('user', message);
        practiceRecordTurn('user', message, opts.help ? { help: true } : (unsure.length ? { uncertain: unsure } : undefined));

        const systemPrompt = buildAISystemPrompt(currentAiMode, currentAiContext, studentInsightCache, { voice: !!opts.voice });
        const response = await callAnthropicAPI(aiConversationHistory, systemPrompt);

        failed = response.startsWith('⚠️');
        // The hidden {{ok:key}} marks stay in the model's own history (so it keeps using them) but never reach the screen, the voice or the saved chat.
        const marked = failed ? { text: response, keys: [], facts: [], notes: [] } : practiceStripHits(response);
        if (marked.forgets && marked.forgets.length) aiForgetFacts(marked.forgets);   // the student said a saved fact is wrong / out of date
        if (marked.facts && marked.facts.length) aiRememberFacts(marked.facts);
        if (marked.notes && marked.notes.length && practiceSession) practiceSession.notes = practiceNotesAdd(practiceSession.notes, marked.notes);   // short-term: this conversation only
        aiConversationHistory.push({ role: 'assistant', content: response });
        saveConversationTurn('assistant', marked.text);
        reply = marked.text;

        typing.remove();
        // The tutor's "[✓ corrected sentence — reason]" notes belong to the student's own message, not to the tutor's reply.
        const split = failed ? { text: marked.text, fixes: [] } : practiceSplitFixes(marked.text);
        const shown = split.text || (failed ? marked.text : '');
        let hits = [];
        if (entry && !entry.help) {
            if (failed) entry.el.querySelector('.ai-fb')?.remove();
            else {
                entry.fixes = split.fixes.filter(f => !practiceSameText(entry.text, f.sentence));
                entry.graded = true;
                // A clean use counts only when the whole message came back with no correction at all.
                if (!entry.fixes.length) hits = aiValidHits(marked.keys);
                entry.hits = hits;
                // XP: every real message, a bonus for a perfect one (very short messages earn nothing, so "ok" cannot be farmed).
                if (entry.text.split(/\s+/).filter(Boolean).length >= PRACTICE_XP_MIN_WORDS) {
                    aiAwardXp(PRACTICE_XP.message);
                    if (!entry.fixes.length) { aiAwardXp(PRACTICE_XP.perfect); entry.perfect = true; }
                }
                if (!aiXpLessonGiven && aiLessonLog.filter(e => !e.help).length >= PRACTICE_LESSON_TURNS) { aiXpLessonGiven = true; aiAwardXp(PRACTICE_XP.lesson); }
                aiRenderFeedback(entry);
                if (entry.fixes.length) aiFx('soft', 'soft');                 // a correction: one gentle low note, never a buzzer
                else if (entry.perfect || hits.length) aiFx('perfect', 'success');
            }
        }
        if (!failed) practiceRecordTurn('assistant', marked.text, hits.length ? { hits: hits.map(h => h.key) } : undefined);
        appendAiMessage('bot', practiceFormatReply(shown), failed ? '' : shown);
        spoken = speakText(shown);
        aiApplyHits(hits);
        aiShowPending();
        aiFlushXp(entry, xpLevelBefore);
    } finally {
        aiBusy = false;
        setAiBusyUI(false);
    }
    if (convo.on) {
        if (failed || spoken === null) convoPause(failed ? 'Something went wrong — tap the mic to try again' : undefined);
        else convoResume(spoken, reply.length);
    }
}

function setAiBusyUI(busy) {
    document.querySelectorAll('#aiQuickReplies button').forEach(b => { b.disabled = busy; });
    document.querySelector('#aiChatView .ai-composer')?.classList.toggle('is-busy', busy);
    document.getElementById('aiDock')?.classList.toggle('is-busy', busy);
    aiDockSync();
    aiAutosize();   // also decides whether Send is enabled
}

// Builds the pieces of the chat that need no markup of their own (settings menu, help chips, activity menu, voice panel).
// Idempotent: safe to call every time the tab opens.
function ensureAiExtras() {
    const footer = document.querySelector('#aiChatView .ai-footer');
    const composer = document.querySelector('#aiChatView .ai-chat-input-container');
    const actions = document.querySelector('#aiChatView .ai-header-actions');

    // Menu button at the left of the practice header (phones; the page header with its own ☰ is hidden while practising).
    const headerRow = document.querySelector('#aiChatView .ai-header');
    if (headerRow && !headerRow.querySelector('.nav-hamburger')) headerRow.prepend(navHamburger('nav-hamburger-ai'));
    // ... and a Home button next to it, so one tap always leads back to the start screen.
    if (headerRow && !headerRow.querySelector('.ai-home-btn')) {
        const hb = document.createElement('button');
        hb.type = 'button'; hb.className = 'ai-home-btn'; hb.setAttribute('aria-label', 'Home');
        hb.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/></svg>';
        hb.addEventListener('click', () => homeGo('home'));
        const ham = headerRow.querySelector('.nav-hamburger');
        if (ham) ham.after(hb); else headerRow.prepend(hb);
    }

    // Lesson progress bar under the header.
    const head = document.querySelector('#aiChatView .ai-header');
    if (head && !document.getElementById('aiProgress')) {
        const bar = document.createElement('div');
        bar.id = 'aiProgress'; bar.className = 'ai-progress';
        bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Lesson progress');
        bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', '0');
        bar.innerHTML = '<div class="ai-progress-fill"></div>';
        head.after(bar);
    }
    if (!document.getElementById('aiMission') && document.getElementById('aiProgress')) {
        const ms = document.createElement('button');
        ms.id = 'aiMission'; ms.type = 'button'; ms.className = 'ai-mission';
        ms.addEventListener('click', aiOpenProgress);
        document.getElementById('aiProgress').after(ms);
        aiRefreshMission();
    }

    // Streak flame (opens "My progress").
    if (actions && !document.getElementById('aiStreakBtn')) {
        const st = document.createElement('button');
        st.id = 'aiStreakBtn'; st.type = 'button'; st.className = 'ai-streak';
        st.setAttribute('aria-label', 'My progress and daily streak');
        st.innerHTML = '<span class="ai-chip-flame"><i class="fas fa-fire ai-streak-flame"></i><span class="ai-streak-n">0</span></span><span class="ai-chip-xp"><i class="fas fa-star ai-streak-star"></i><span class="ai-streak-xpn">0</span></span>';
        st.addEventListener('click', aiOpenProgress);
        actions.insertBefore(st, actions.firstChild);
        aiRefreshStreak();
    }

    // Voice settings (reading voice + pace) live behind one button in the header instead of loose controls.
    if (actions && !document.getElementById('aiSettingsBtn')) {
        const btn = document.createElement('button');
        btn.id = 'aiSettingsBtn'; btn.type = 'button'; btn.className = 'ai-icon-btn';
        btn.title = 'Voice settings'; btn.setAttribute('aria-label', 'Voice settings');
        btn.setAttribute('aria-haspopup', 'true'); btn.setAttribute('aria-expanded', 'false');
        btn.innerHTML = '<i class="fas fa-sliders"></i>';
        const menu = document.createElement('div');
        menu.id = 'aiSettingsMenu'; menu.className = 'ai-popover ai-popover-down hidden';
        menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', 'Voice settings');
        menu.innerHTML = `<div class="ai-pop-title">Voice</div>
            <div class="ai-pop-row"><span>Tutor voice</span><button type="button" id="aiVoicePick" class="ai-pop-link"></button></div>
            <div class="ai-pop-row"><label for="ttsVoiceSelect">Backup voice (this device)</label>${window.speechSynthesis
                ? '<select id="ttsVoiceSelect" class="tts-voice-select"></select>' : '<em>Not available here</em>'}</div>
            <div class="ai-pop-row"><span>Pace</span>
                <div class="ai-seg" id="aiPaceSeg" role="group" aria-label="Reading pace">
                    <button type="button" data-pace="normal">Normal</button><button type="button" data-pace="slow">Slow</button>
                </div></div>
            <label class="ai-pop-row ai-pop-check"><span>Sound effects</span><input type="checkbox" id="aiSfxOn"></label>
            ${navigator.vibrate ? '<label class="ai-pop-row ai-pop-check"><span>Vibration</span><input type="checkbox" id="aiHapticsOn"></label>' : ''}
            <div class="ai-pop-row"><button type="button" id="aiMemBtn" class="ai-pop-link">What your tutor remembers</button></div>
            <label class="ai-pop-row ai-pop-check"><span>Hands-free conversation <em>(beta)</em></span><input type="checkbox" id="aiHandsFree"></label>
            <div class="ai-pop-row"><span>Microphone problems?</span><button type="button" id="aiDiagBtn" class="ai-pop-link">Copy diagnostics</button></div>
            <pre id="aiDiagBox" class="ai-diag hidden"></pre>`;
        actions.insertBefore(btn, document.getElementById('ttsToggleBtn'));
        actions.appendChild(menu);
        btn.addEventListener('click', (e) => { e.stopPropagation(); aiTogglePopover('aiSettingsMenu', btn); });
        menu.querySelectorAll('#aiPaceSeg button').forEach(b => b.addEventListener('click', () => setSlowTTS(b.dataset.pace === 'slow')));
        const sel = menu.querySelector('#ttsVoiceSelect');
        if (sel) { sel.addEventListener('change', () => chooseTtsVoice(sel.value)); fillTtsVoiceSelect(); }
        setSlowTTS(ttsSlow);
        pushBuildSettings(menu);
        aiStyleBuild(menu);
        menu.querySelector('#aiMemBtn')?.addEventListener('click', aiOpenMemory);
        const sfxBox = menu.querySelector('#aiSfxOn');
        if (sfxBox) { sfxBox.checked = aiSfx.on; sfxBox.addEventListener('change', () => { aiSfx.on = sfxBox.checked; try { localStorage.setItem('aiSfx', aiSfx.on ? '1' : '0'); } catch (e) {} aiPlaySfx('perfect'); }); }
        const hapBox = menu.querySelector('#aiHapticsOn');
        if (hapBox) { hapBox.checked = aiSfx.haptics; hapBox.addEventListener('change', () => { aiSfx.haptics = hapBox.checked; try { localStorage.setItem('aiHaptics', aiSfx.haptics ? '1' : '0'); } catch (e) {} aiHaptic('success'); }); }
        const hf = menu.querySelector('#aiHandsFree');
        if (hf) { hf.checked = noteHandsFree(); hf.addEventListener('change', () => { try { localStorage.setItem('aiHandsFree', hf.checked ? '1' : '0'); } catch (e) {} if (!hf.checked && convo.on) convoStop(); }); }
        menu.querySelector('#aiVoicePick').addEventListener('click', aiOpenVoices);
        aiRefreshVoiceLabel();
        const diag = menu.querySelector('#aiDiagBtn');
        if (diag) diag.addEventListener('click', () => convoCopyDiagnostics(diag));
    }
    const msgBox = document.getElementById('aiChatMessages');
    if (msgBox && !msgBox.dataset.wordsBound) {
        msgBox.dataset.wordsBound = '1';
        msgBox.addEventListener('click', (e) => {
            const w = e.target.closest && e.target.closest('.ai-w');
            if (w && !(window.getSelection && String(window.getSelection()).trim())) aiOpenWord(w);
        });
    }
    if (!footer || !composer) return;

    // Footer, top to bottom: voice status line, voice call panel, help chips, composer.
    if (!document.getElementById('aiVoiceStatus')) {
        const bar = document.createElement('div');
        bar.id = 'aiVoiceStatus'; bar.className = 'ai-voice-status hidden';
        bar.setAttribute('role', 'status'); bar.setAttribute('aria-live', 'polite');
        bar.innerHTML = '<i class="fas fa-circle"></i><span></span>';
        footer.insertBefore(bar, composer);
    }
    if (!document.getElementById('aiNotePanel')) {
        const panel = document.createElement('div');
        panel.id = 'aiNotePanel'; panel.className = 'ai-note-panel hidden';
        panel.innerHTML = `<button type="button" id="aiNoteCancel" class="ai-icon-btn" title="Cancel this voice note" aria-label="Cancel this voice note"><i class="fas fa-xmark"></i></button>
            <div class="note-mid" role="status" aria-live="polite"><span class="note-dot" aria-hidden="true"></span><span id="aiNoteTime" class="note-time">0:00</span>
                <span class="note-bars" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span><span id="aiNoteLabel" class="note-label"></span></div>
            <button type="button" id="aiNoteSend" class="ai-send-btn" title="Send this voice note" aria-label="Send this voice note"><i class="fas fa-arrow-up"></i></button>`;
        footer.insertBefore(panel, composer);
        document.getElementById('aiNoteCancel').addEventListener('click', noteAbort);
        document.getElementById('aiNoteSend').addEventListener('click', noteSend);
    }
    if (!document.getElementById('aiQuickReplies')) {
        const row = document.createElement('div');
        row.id = 'aiQuickReplies'; row.className = 'ai-quick-replies';
        row.innerHTML = `<button type="button" onclick="sendAiHelp('hint')"><i class="fas fa-lightbulb"></i>Hint</button>
            <button type="button" onclick="sendAiHelp('explain')"><i class="fas fa-language"></i>Explain in English</button>
            <button type="button" onclick="sendAiHelp('simpler')"><i class="fas fa-feather"></i>Say it simpler</button>`;
        footer.insertBefore(row, composer);
    }
    if (!document.getElementById('aiVoicePanel')) {
        const panel = document.createElement('div');
        panel.id = 'aiVoicePanel'; panel.className = 'ai-voice-panel hidden';
        panel.innerHTML = `<button type="button" id="aiVoiceOrb" class="voice-orb" aria-label="Voice conversation: tap while it speaks to answer now"><i class="fas fa-microphone"></i></button>
            <div class="voice-text"><div id="aiVoiceState" class="voice-state" role="status" aria-live="polite"></div><div id="aiVoiceHeard" class="voice-heard"></div>
                <div class="voice-meter" aria-hidden="true"><i id="aiVoiceMeter"></i></div>
                <div id="aiVoiceHint" class="voice-hint" role="status"></div><div id="aiVoiceEngine" class="voice-engine"></div></div>
            <div class="voice-actions">
                <button type="button" id="aiVoiceType" title="Stop talking and type instead"><i class="fas fa-keyboard"></i><span>Type</span></button>
                <button type="button" id="aiVoiceEnd" class="is-end" title="End the voice conversation"><i class="fas fa-phone-slash"></i><span>End</span></button>
            </div>`;
        footer.insertBefore(panel, composer);
        document.getElementById('aiVoiceOrb').addEventListener('click', () => { if (convo.state === 'speaking') convoNext(); else convoSendNow(); });
        document.getElementById('aiVoiceEnd').addEventListener('click', convoStop);
        document.getElementById('aiVoiceType').addEventListener('click', () => { convoStop(); aiMessageInput.focus(); });
    }
    // Voice-first dock (laid out like Loora's lesson screen): a big raised mic in the middle, a small icon cluster on the left
    // (help, activities / progress / words, keyboard). Hold the mic to talk and let go to send (slide left to cancel), or just tap it
    // to start and tap again to send. It records the same voice note as the mic in the text box (see note*() below).
    if (footer && composer && !document.getElementById('aiDock')) {
        const dock = document.createElement('div');
        dock.id = 'aiDock'; dock.className = 'ai-dock';
        dock.innerHTML = `<div class="ai-dock-left">
                <div class="ai-dock-tools">
                    <button type="button" id="aiDockHelp" class="ai-dock-tool" title="Help: hint, explain, say it simpler" aria-label="Help" aria-haspopup="true" aria-expanded="false"><i class="fas fa-life-ring"></i></button>
                    <button type="button" id="aiDockPlus" class="ai-dock-tool" title="Activities, progress and words" aria-label="Activities, progress and words" aria-haspopup="true" aria-expanded="false"><i class="fas fa-table-cells-large"></i></button>
                    <button type="button" id="aiDockKeys" class="ai-dock-tool" title="Type instead" aria-label="Type instead"><i class="fas fa-keyboard"></i></button>
                </div>
                <div class="ai-dock-cancel" aria-hidden="true"><i class="fas fa-chevron-left"></i><span>Slide to cancel</span></div>
                <button type="button" id="aiDockX" class="ai-dock-x" aria-label="Cancel this recording"><i class="fas fa-xmark"></i><span>Cancel</span></button>
            </div>
            <div class="ai-dock-mid">
                <button type="button" id="aiDockMic" class="ai-dock-mic" aria-label="Talk: hold to speak and let go to send, or tap to start and tap again to send"><i class="fas fa-microphone"></i></button>
            </div>
            <div class="ai-dock-cap" id="aiDockCap" role="status" aria-live="polite">Hold to talk</div>`;
        footer.insertBefore(dock, composer);
        aiDockBind(dock);
        document.getElementById('aiDockKeys').addEventListener('click', () => aiSetDockMode('text', true));
        document.getElementById('aiDockPlus').addEventListener('click', (e) => { e.stopPropagation(); aiTogglePopover('aiActivityMenu', e.currentTarget); });
        document.getElementById('aiDockHelp').addEventListener('click', (e) => { e.stopPropagation(); aiTogglePopover('aiHelpMenu', e.currentTarget); });
        document.getElementById('aiDockX').addEventListener('click', () => noteAbort());
        const hm = document.createElement('div');
        hm.id = 'aiHelpMenu'; hm.className = 'ai-popover ai-popover-up hidden'; hm.setAttribute('role', 'menu');
        hm.innerHTML = `<div class="ai-pop-title">Need a hand?</div>
            <button type="button" role="menuitem" class="ai-pop-item" onclick="aiClosePopovers();sendAiHelp('hint')"><i class="fas fa-lightbulb"></i><span><b>Hint</b><small>A nudge for what to say</small></span></button>
            <button type="button" role="menuitem" class="ai-pop-item" onclick="aiClosePopovers();sendAiHelp('explain')"><i class="fas fa-language"></i><span><b>Explain in English</b><small>What the tutor just said</small></span></button>
            <button type="button" role="menuitem" class="ai-pop-item" onclick="aiClosePopovers();sendAiHelp('simpler')"><i class="fas fa-feather"></i><span><b>Say it simpler</b><small>Easier Spanish, same idea</small></span></button>`;
        footer.appendChild(hm);
        const back = document.createElement('button');
        back.id = 'aiToVoice'; back.type = 'button'; back.className = 'ai-icon-btn ai-to-voice';
        back.title = 'Talk instead'; back.setAttribute('aria-label', 'Talk instead');
        back.innerHTML = '<i class="fas fa-microphone"></i>';
        back.addEventListener('click', () => aiSetDockMode('voice'));
        composer.insertBefore(back, document.getElementById('aiRecordBtn'));
        aiApplyDockMode();
    }
    // "+" opens the activity menu (the AI switches activity when asked; see PRACTICE_ACTIVITIES_RULE in practice.js).
    if (!document.getElementById('aiActivityMenu')) {
        const menu = document.createElement('div');
        menu.id = 'aiActivityMenu'; menu.className = 'ai-popover ai-popover-up hidden'; menu.setAttribute('role', 'menu');
        const item = (id, kind, icon, title, sub, hidden) => `<button type="button" role="menuitem" class="ai-pop-item${hidden ? ' hidden' : ''}"${id ? ` id="${id}"` : ''} onclick="sendAiActivity('${kind}')"><i class="fas ${icon}"></i><span><b>${title}</b><small>${sub}</small></span></button>`;
        menu.innerHTML = `<div class="ai-pop-title">Switch activity</div>`
            + item('aiChipPlan', 'plan', 'fa-bullseye', 'My practice plan', 'Work on what you are focusing on', true)
            + item('', 'roleplay', 'fa-masks-theater', 'Roleplay', 'Practise a real situation: café, airport…')
            + item('', 'picture', 'fa-image', 'Describe a picture', 'Describe a scene in your own words')
            + item('', 'grammar', 'fa-spell-check', 'Grammar drill', 'Short, game-like exercises')
            + item('', 'free', 'fa-comments', 'Free chat', 'Talk about anything you like')
            + `<button type="button" role="menuitem" class="ai-pop-item" onclick="aiOpenProgress()"><i class="fas fa-fire"></i><span><b>My progress</b><small id="aiProgressSub">Your practice</small></span></button>`
            + `<button type="button" role="menuitem" class="ai-pop-item" onclick="aiOpenWords()"><i class="fas fa-bookmark"></i><span><b>My words</b><small id="aiWordsCount">Words you save from the chat</small></span></button>`;
        footer.appendChild(menu);
        aiRefreshWordsCount();
        aiRefreshStreak();
        const btn = document.getElementById('aiActivityBtn');
        if (btn) btn.addEventListener('click', (e) => { e.stopPropagation(); aiTogglePopover('aiActivityMenu', btn); });
    }
}

// ---- the dock's mic: hold to talk / tap to start + tap to send ----
// Recording starts the moment the finger goes down. Let go after a real hold = send; let go in the "slide to cancel" zone =
// throw it away; let go quickly (a tap) = keep recording, and the next tap sends. Keyboard / screen reader users get the tap
// behaviour through the button's click. The hands-free beta keeps its own tap behaviour.
const DOCK_HOLD_MS = 350;      // a press at least this long counts as "hold to talk"
const DOCK_CANCEL_PX = 80;     // slide this far to the left to cancel
const dockG = { down: false, pid: null, mode: '', t0: 0, x0: 0, cancel: false };

function aiDockSetCancel(on) {
    if (dockG.cancel === on) return;
    dockG.cancel = on;
    aiDockSync();
}

function aiDockBind(dock) {
    const mic = dock.querySelector('#aiDockMic');
    mic.addEventListener('contextmenu', (e) => e.preventDefault());
    mic.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        if (convo.on || noteHandsFree()) return;   // beta: the click handler below runs micPress()
        e.preventDefault();
        if (aiBusy && note.state === 'idle') { noteToast('One moment, I am still answering.'); return; }
        dockG.down = true; dockG.pid = e.pointerId; dockG.t0 = Date.now(); dockG.x0 = e.clientX; dockG.cancel = false;
        try { mic.setPointerCapture(e.pointerId); } catch (err) {}
        if (note.state === 'recording') { dockG.mode = 'stop'; return; }   // already recording (tap mode): this press ends it
        if (note.state !== 'idle') { dockG.down = false; return; }
        dockG.mode = 'start';
        noteStart();
        aiDockSync();
    });
    mic.addEventListener('pointermove', (e) => {
        if (!dockG.down || e.pointerId !== dockG.pid || dockG.mode !== 'start') return;
        aiDockSetCancel(e.clientX - dockG.x0 < -DOCK_CANCEL_PX);
    });
    const release = (e, cancelled) => {
        if (!dockG.down || e.pointerId !== dockG.pid) return;
        dockG.down = false;
        try { mic.releasePointerCapture(e.pointerId); } catch (err) {}
        const held = Date.now() - dockG.t0, mode = dockG.mode, cancel = dockG.cancel;
        dockG.cancel = false;
        if (mode === 'stop') { if (!cancelled) noteSend(); }
        else if (mode === 'start') {
            if (cancelled || cancel) noteAbort();
            else if (held >= DOCK_HOLD_MS && note.state === 'recording') noteSend();
            // a quick tap (or a hold that ended before the mic was ready) leaves it recording: the next tap sends
        }
        aiDockSync();
    };
    mic.addEventListener('pointerup', (e) => release(e, false));
    mic.addEventListener('pointercancel', (e) => release(e, true));
    mic.addEventListener('click', (e) => { if (e.detail === 0) micPress(); });   // keyboard / assistive tech (touch & mouse clicks have detail >= 1)
}

// Reflects what the recorder is doing in the dock (mic colour, caption, slide-to-cancel / cancel button).
function aiDockSync() {
    const dock = document.getElementById('aiDock');
    if (!dock) return;
    const rec = note.state === 'recording', busy = note.state === 'transcribing' || note.state === 'starting';
    const holding = dockG.down && dockG.mode === 'start';
    dock.classList.toggle('is-rec', rec || note.state === 'starting');
    dock.classList.toggle('is-hold', holding);
    dock.classList.toggle('is-cancel', holding && dockG.cancel);
    dock.classList.toggle('is-wait', note.state === 'transcribing');
    const mic = document.getElementById('aiDockMic');
    if (mic) mic.innerHTML = note.state === 'transcribing' ? '<i class="fas fa-circle-notch fa-spin"></i>' : '<i class="fas fa-microphone"></i>';
    const cap = document.getElementById('aiDockCap');
    if (cap) {
        cap.textContent = note.state === 'transcribing' ? 'Transcribing…'
            : note.state === 'starting' ? 'Getting ready…'
            : rec ? (holding ? (dockG.cancel ? 'Release to cancel' : 'Release to send') : 'Tap to send')
            : aiBusy ? 'Reply coming…' : 'Hold to talk';
    }
}

// Hold-to-talk is ALWAYS how the tutor opens; typing is the secondary option. Picking the keyboard lasts only until the chat is left or
// restarted (it is no longer remembered on the device: one tap on the keyboard used to keep a student in typing mode forever).
// Browsers that cannot record always get the text box.
let aiDockChoice = 'voice';
try { localStorage.removeItem('aiDockMode'); } catch (e) {}   // forget the old saved preference
function aiDockMode() {
    return convoSupported() ? aiDockChoice : 'text';
}
function aiApplyDockMode() {
    const view = document.getElementById('aiChatView');
    if (view) {
        view.classList.toggle('dock-voice', aiDockMode() === 'voice');
        view.classList.toggle('voice-ok', convoSupported());
    }
}
function aiSetDockMode(mode, focusInput) {
    aiDockChoice = mode === 'text' ? 'text' : 'voice';
    aiClosePopovers();
    if (convo.on) convoStop();
    aiApplyDockMode();
    if (mode === 'text' && focusInput) { const el = document.getElementById('aiMessageInput'); if (el) el.focus(); }
}

// Small popover menus (voice settings, activities): one open at a time, closed by a click elsewhere or Escape.
function aiTogglePopover(id, trigger) {
    const menu = document.getElementById(id);
    if (!menu) return;
    const willOpen = menu.classList.contains('hidden');
    aiClosePopovers();
    if (willOpen) {
        menu.classList.remove('hidden');
        if (trigger) trigger.setAttribute('aria-expanded', 'true');
        if (id === 'aiSettingsMenu' && typeof aiStyleRefresh === 'function') aiStyleRefresh();
    }
}
function aiClosePopovers() {
    document.querySelectorAll('.ai-popover').forEach(m => m.classList.add('hidden'));
    document.querySelectorAll('#aiChatView [aria-haspopup="true"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
}
document.addEventListener('click', (e) => { if (!e.target.closest('.ai-popover')) aiClosePopovers(); });
// On iPhones the keyboard covers the bottom of the page without resizing it, hiding the message box, and iOS pans the visual
// viewport to reveal the focused field. The visual viewport knows what is really visible: on the practice tab the whole app is
// pinned to it (--vvtop / --vvh, see styles.css "on-ai-tab"), so the message box always sits right above the keyboard.
// Nothing here scrolls the page: fighting iOS's own scrolling is what makes the field jump or lose focus.
(function () {
    const vv = window.visualViewport;
    if (!vv) return;
    const sync = () => {
        const root = document.documentElement.style;
        root.setProperty('--vvh', vv.height + 'px');
        root.setProperty('--vvtop', vv.offsetTop + 'px');
        const keyboard = window.innerHeight - vv.height > 140;
        const was = document.body.classList.contains('kb-open');
        document.body.classList.toggle('kb-open', keyboard);
        // A hardware keyboard (iPad / Simulator / Bluetooth) shows no on-screen keyboard, but iOS still floats its ^ v ✓ bar over the
        // bottom of the page without telling it: lift the message box clear of that bar while the box has focus.
        const typing = document.activeElement && document.activeElement.id === 'aiMessageInput';
        document.body.classList.toggle('kb-bar', typing && !keyboard && window.matchMedia('(pointer: coarse)').matches);
        if (keyboard !== was && document.body.classList.contains('on-ai-tab')) {
            const box = document.getElementById('aiChatMessages');
            if (box) setTimeout(() => aiScrollToEnd(box, true), 80);
        }
    };
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    // the software keyboard needs a moment to slide up before we can tell it from the hardware-keyboard bar
    document.addEventListener('focusin', () => { sync(); setTimeout(sync, 450); });
    document.addEventListener('focusout', () => setTimeout(sync, 60));
    sync();
})();
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') aiClosePopovers(); });

// Runs every time the student opens the tab. A chat or recap that is already on screen is left alone,
// so switching tabs and coming back never throws the conversation away.
async function initAiCompanion() {
    ensureAiExtras();
    // The admin's preview login is remembered: restore it before drawing the bar, so there is nothing to type.
    if (currentUser?.isAdmin && !_accessToken && typeof practiceAdminRestore === 'function') await practiceAdminRestore();
    if (currentUser?.isAdmin && typeof renderAiAdminBar === 'function') renderAiAdminBar();
    const recapShowing = !document.getElementById('aiRecapView').classList.contains('hidden');
    if (currentAiMode || recapShowing) return;
    studentInsightCache = null;
    startAiChat();
}

// ============================================================
// VOICE CONVERSATION — hands-free speaking practice
// ============================================================
// Tap the mic once and just talk, like a voice call: the microphone stays open for the whole conversation, the
// portal notices when you start and stop talking, the finished sentence is turned into text and sent by itself, the
// reply is read aloud, and the mic listens again. Tap "End" to stop. While it is on, the text box is replaced by a
// call panel (nothing is typed into a box). The transcript goes through the same send flow (submitAiMessage) as typing,
// flagged as voice so the AI and the teacher's report know.
//
// Two engines, same behaviour:
//  * server  (preferred): the microphone is opened ONCE (getUserMedia); speech start/end is detected here by volume;
//            each finished utterance is sent as a small WAV to the `ai-transcribe` function (ElevenLabs). Works in any
//            browser with a microphone, Firefox and iPhone included, and never has to "re-open" the mic between turns.
//  * browser (fallback): the browser's own SpeechRecognition, used when the server one is unavailable.
const CONVO_SILENCE_MS = 1700;      // quiet after the last word that counts as "finished" (learners pause a lot)
const CONVO_MAX_EMPTY_ROUNDS = 3;   // browser engine: rounds with no speech before pausing (~25 s)
const CONVO_IDLE_MS = 25000;        // server engine: no speech at all for this long -> pause
const CONVO_LABELS = {
    listening: 'Listening… just talk',
    thinking: 'Thinking…',
    speaking: 'Speaking… tap the circle to answer'
};
const AI_TRANSCRIBE_FUNCTION_URL = `${SUPABASE_URL}/functions/v1/ai-transcribe`;
const convo = { on: false, state: 'off', engine: '', rec: null, timer: null, empties: 0, granted: false, retries: 0, lastRecEnd: 0,
                ctx: null, stream: null, node: null, src: null, vad: null };
let sttServerUntil = 0;   // skip the server transcriber until this time (ms) after it failed

// A short rolling log of what the voice conversation did, so "it's glitchy" can be diagnosed: ⚙ → Voice diagnostics → Copy.
const convoLogLines = [];
function convoLog(msg) {
    const t = new Date();
    const stamp = t.toTimeString().slice(0, 8) + '.' + String(t.getMilliseconds()).padStart(3, '0');
    convoLogLines.push(`${stamp}  ${msg}`);
    if (convoLogLines.length > 80) convoLogLines.shift();
}
async function convoDiagnosticsText() {
    const v = convo.vad;
    let perm = 'unknown';
    try { if (navigator.permissions) perm = (await navigator.permissions.query({ name: 'microphone' })).state; } catch (e) {}
    const labels = convo.stream ? convo.stream.getAudioTracks().map(t => `${t.label || '(unnamed)'} [${t.readyState}]`).join('; ') : '(microphone not open)';
    return [
        'Voice diagnostics ' + new Date().toString(),
        'Browser: ' + navigator.userAgent,
        `Engine: ${convo.engine || '(none yet)'} | state: ${convo.state} | on: ${convo.on} | server transcriber retry after: ${sttServerUntil ? new Date(sttServerUntil).toTimeString().slice(0, 8) : 'n/a'}`,
        `Signed in with token: ${!!_accessToken} | microphone permission: ${perm} | speechSupported: ${speechSupported}`,
        `Microphone: ${labels}` + (convo.ctx ? ` | sample rate ${convo.ctx.sampleRate} | audio context ${convo.ctx.state}` : ''),
        v ? `Levels: floor ${v.floor.toFixed(4)}, on-threshold ${v.onThr.toFixed(4)}, off-threshold ${v.offThr.toFixed(4)}, last level ${v.level.toFixed(4)}, loudest since listening ${v.maxSince.toFixed(4)}` : 'Levels: (no detector running)',
        '--- recent events ---',
        ...convoLogLines
    ].join('\n');
}
async function convoCopyDiagnostics(btn) {
    const text = await convoDiagnosticsText();
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch (e) {}
    if (!ok) {   // clipboard blocked: show the text so it can be selected by hand
        const box = document.getElementById('aiDiagBox');
        if (box) { box.textContent = text; box.classList.remove('hidden'); }
    }
    if (btn) { const old = btn.textContent; btn.textContent = ok ? 'Copied ✓' : 'Select the text below'; setTimeout(() => { btn.textContent = old; }, 2200); }
}
function convoSetHint(text) {
    const h = document.getElementById('aiVoiceHint');
    if (h) h.textContent = text || '';
}

function convoSupported() {
    return !!(speechSupported || (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext)));
}

function convoServerOk() {
    return !!(_accessToken && Date.now() >= sttServerUntil && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
        && (window.AudioContext || window.webkitAudioContext));
}

// state: 'off' | 'listening' | 'thinking' | 'speaking' | 'paused'. `message` overrides the status text.
function setConvoState(state, message) {
    convo.state = state;
    const text = message || CONVO_LABELS[state] || (state === 'paused' ? 'Paused — tap the mic to keep talking' : '');
    const view = document.getElementById('aiChatView');
    if (view) view.classList.toggle('voice-on', convo.on);
    // While the conversation is on, the call panel carries the status; the thin bar is only for "paused / why it stopped".
    const bar = document.getElementById('aiVoiceStatus');
    if (bar) {
        const showBar = !convo.on && !!text && state !== 'off';
        bar.className = 'ai-voice-status state-' + state + (showBar ? '' : ' hidden');
        const label = bar.querySelector('span');
        if (label) label.textContent = text;
    }
    const panel = document.getElementById('aiVoicePanel');
    if (panel) {
        panel.className = 'ai-voice-panel state-' + state + (convo.on ? '' : ' hidden');
        const st = document.getElementById('aiVoiceState');
        if (st) st.textContent = text;
        if (state !== 'listening') { const h = document.getElementById('aiVoiceHeard'); if (h) h.textContent = ''; }
    }
    if (aiRecordBtn) {
        aiRecordBtn.classList.toggle('convo-on', convo.on);
        aiRecordBtn.title = 'Tap and just talk: it sends by itself';
    }
}

function convoSetHeard(text) {
    const h = document.getElementById('aiVoiceHeard');
    if (h) h.textContent = text || '';
}

async function convoToggle() {
    if (convo.on) {
        if (convo.state === 'speaking') convoNext();   // the student wants to answer now: cut the reply short and listen
        else convoStop();
        return;
    }
    if (!currentAiMode || !convoSupported()) return;
    convo.on = true;
    convo.empties = 0;
    convo.retries = 0;
    setTtsEnabled(true);   // a spoken conversation needs the replies read aloud
    convoLog('conversation started');
    convo.engine = 'browser';
    if (convoServerOk()) {
        setConvoState('thinking', 'Getting ready…');
        // The audio context must be created inside the tap, so open the microphone first and check the transcriber while it opens.
        const [opened, serverUp] = await Promise.all([convoOpenMic(), convoProbeServer()]);
        if (!convo.on) return;   // the microphone could not be opened (already reported) or the student ended it meanwhile
        if (opened && serverUp) convo.engine = 'server';
        else if (opened) convoCloseMic();   // the transcriber is not available: use the browser recognizer instead
    }
    convoLog('engine: ' + convo.engine);
    const label = document.getElementById('aiVoiceEngine');
    if (label) label.textContent = convo.engine === 'browser' ? 'Basic recognition (your browser)' : '';
    convoNext();
}

// Ask the transcriber once (a 0.4 s silent clip, costs nothing noticeable) whether it works for this login, BEFORE opening the
// microphone: if it doesn't, start on the browser recognizer straight away instead of losing the first sentence to a failure.
let convoProbe = { at: 0, ok: false };
async function convoProbeServer() {
    if (Date.now() - convoProbe.at < 20 * 60000) return convoProbe.ok;
    const rate = 16000, n = Math.floor(rate * 0.4);
    const chunk = [new Float32Array(n)];
    let ok = false, why = '';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const r = await fetch(`${AI_TRANSCRIBE_FUNCTION_URL}?lang=es`, {
            method: 'POST',
            headers: { 'Content-Type': 'audio/wav', 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + _accessToken },
            body: convoEncodeWav(chunk, rate, rate), signal: controller.signal
        });
        if (r.ok) { ok = true; why = 'ok'; }
        else {
            let body = {};
            try { body = await r.json(); } catch (e) {}
            // The clip is silence: a 400/422 from ElevenLabs means "reachable and allowed, but nothing to transcribe".
            ok = r.status === 502 && (body.status === 400 || body.status === 422);
            why = `HTTP ${r.status} ${body.error || ''}${body.status ? ' (upstream ' + body.status + ')' : ''}`;
        }
    } catch (e) {
        why = 'no answer (' + (e && e.name) + ')';
    } finally {
        clearTimeout(timer);
    }
    convoProbe = { at: Date.now(), ok };
    convoLog('probe of the server transcriber: ' + (ok ? 'works' : 'NOT available — ' + why));
    if (!ok) sttServerUntil = Date.now() + 30 * 60000;
    return ok;
}

// ---- server engine: one open microphone + volume-based speech detection ----
async function convoOpenMic() {
    if (convo.stream) return true;
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC();
        try { await ctx.resume(); } catch (e) {}
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
        if (!convo.on) { stream.getTracks().forEach(t => t.stop()); try { ctx.close(); } catch (e) {} return false; }   // ended while the permission box was up
        const src = ctx.createMediaStreamSource(stream);
        const node = ctx.createScriptProcessor(2048, 1, 1);
        const mute = ctx.createGain();
        mute.gain.value = 0;   // the processor must be connected to run; nothing is played back
        src.connect(node); node.connect(mute); mute.connect(ctx.destination);
        convo.vad = { rate: ctx.sampleRate, frameMs: 2048 / ctx.sampleRate * 1000, floor: 0.004, level: 0, onThr: 0.006, offThr: 0.005,
                      loud: 0, speaking: false, silentMs: 0, speechMs: 0, idleMs: 0, peak: 0, speechLevel: 0, maxSince: 0, listenStart: 0, hinted: false,
                      chunks: [], pre: [], ignoreUntil: 0 };
        convoLog(`microphone open: ${stream.getAudioTracks().map(t => t.label || 'unnamed').join(', ')} @ ${ctx.sampleRate} Hz`);
        node.onaudioprocess = (e) => convoVadFrame(e.inputBuffer.getChannelData(0));
        convo.ctx = ctx; convo.stream = stream; convo.node = node; convo.src = src;
        return true;
    } catch (err) {
        console.error('Microphone open failed:', err);
        const name = err && err.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') {
            convoStop();
            alert('Por favor permite el acceso al micrófono.');
        } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
            convoPause('No microphone found — connect one and tap the mic');
        } else {
            convoPause('Could not open the microphone — tap the mic to try again');
        }
        return false;
    }
}

function convoCloseMic() {
    try { if (convo.node) { convo.node.onaudioprocess = null; convo.node.disconnect(); } } catch (e) {}
    try { if (convo.src) convo.src.disconnect(); } catch (e) {}
    try { if (convo.stream) convo.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (convo.ctx) convo.ctx.close(); } catch (e) {}
    convo.node = convo.src = convo.stream = convo.ctx = convo.vad = null;
}

function convoVadReset() {
    const v = convo.vad;
    if (!v) return;
    v.loud = 0; v.speaking = false; v.silentMs = 0; v.speechMs = 0; v.idleMs = 0; v.peak = 0; v.speechLevel = 0; v.chunks = []; v.pre = [];
    v.maxSince = 0; v.hinted = false; v.listenStart = performance.now();
    convoSetHint('');
}

// One 2048-sample slice (~43 ms) of microphone audio. Speech is found by LOUDNESS RELATIVE TO THE ROOM: the detector keeps
// learning the quietest recent level (the background) and counts something as speech when it is clearly above that,
// so a quiet laptop microphone and a noisy room both work (fixed volume limits do not).
function convoVadFrame(buf) {
    const v = convo.vad;
    if (!v || !convo.on) return;
    let sum = 0, peak = 0;
    for (let i = 0; i < buf.length; i++) { const x = buf[i]; sum += x * x; const a = x < 0 ? -x : x; if (a > peak) peak = a; }
    const rms = Math.sqrt(sum / buf.length);
    v.level = v.level * 0.5 + rms * 0.5;
    // background estimate: drops to a quieter level at once, creeps up slowly (so a long loud stretch isn't taken for "background")
    v.floor = Math.max(0.0015, Math.min(v.level, v.floor * 1.004 + 0.00001));
    v.onThr = Math.max(0.006, v.floor * 3.2);
    v.offThr = Math.max(0.0045, v.floor * 1.9);
    // live feedback: the circle swells and the meter moves with the voice
    const lvl = Math.min(1, v.level * 9);
    const orb = document.getElementById('aiVoiceOrb');
    if (orb) orb.style.setProperty('--level', String(lvl));
    const meter = document.getElementById('aiVoiceMeter');
    if (meter) { meter.style.width = (convo.state === 'listening' ? Math.min(100, v.level * 800) : 0) + '%'; meter.classList.toggle('hot', v.speaking); }
    // Only listen while it is the student's turn (not while the AI thinks or speaks, and not for the tail of its voice).
    const now = performance.now();
    if (convo.state !== 'listening' || now < v.ignoreUntil) { v.pre = []; v.loud = 0; return; }
    if (v.level > v.maxSince) v.maxSince = v.level;
    const copy = new Float32Array(buf);   // the browser reuses its buffer
    if (!v.speaking) {
        v.pre.push(copy);
        if (v.pre.length > 10) v.pre.shift();   // ~0.4 s before the first loud frame, so the first word is not clipped
        if (v.level > v.onThr) {
            if (++v.loud >= 2) {
                v.speaking = true; v.chunks = v.pre; v.pre = []; v.silentMs = 0; v.speechMs = v.chunks.length * v.frameMs; v.idleMs = 0; v.peak = peak; v.speechLevel = v.level;
                convoSetHint('');
                convoLog(`speech started (level ${v.level.toFixed(4)} > ${v.onThr.toFixed(4)}, background ${v.floor.toFixed(4)})`);
            }
        } else {
            v.loud = 0;
            v.idleMs += v.frameMs;
            if (!v.hinted && now - v.listenStart > 7000 && v.maxSince < 0.004) {
                v.hinted = true;
                convoSetHint("I can't hear you. Check that the right microphone is selected and not muted.");
                convoLog(`no sound for 7 s (loudest ${v.maxSince.toFixed(4)})`);
            }
            if (v.idleMs > CONVO_IDLE_MS) { v.idleMs = 0; convoLog('paused: no speech for a long time'); setTimeout(() => { if (convo.on && convo.state === 'listening') convoPause('Paused — tap the mic to keep talking'); }, 0); }
        }
    } else {
        v.chunks.push(copy);
        v.speechMs += v.frameMs;
        if (peak > v.peak) v.peak = peak;
        // "Quiet again" is judged against how loud THIS speaker was, not only against the background: in a noisy room the
        // hiss may stay above the quiet-line forever, but it is always far below the voice itself.
        v.speechLevel = Math.max(v.level, v.speechLevel * 0.995);
        const quietLine = Math.max(v.offThr, v.speechLevel * 0.18);
        if (v.level > quietLine) v.silentMs = 0; else v.silentMs += v.frameMs;
        if (v.silentMs >= CONVO_SILENCE_MS || v.speechMs > 45000) convoVadEnd();
    }
}

// The sentence is over (quiet long enough, or the student tapped the circle): send what was captured.
function convoVadEnd(force) {
    const v = convo.vad;
    if (!v || !v.speaking) return;
    const chunks = v.chunks, spokenMs = v.speechMs - (force ? 0 : v.silentMs), rate = v.rate, peak = v.peak;
    v.speaking = false; v.chunks = []; v.loud = 0; v.silentMs = 0; v.speechMs = 0;
    convoLog(`speech ended: ${Math.round(spokenMs)} ms of speech, peak ${peak.toFixed(3)}${force ? ' (student tapped)' : ''}`);
    if (spokenMs < 450) { convoLog('  too short: ignored'); return; }   // a click or a cough, not a sentence: keep listening
    setConvoState('thinking', 'Transcribing…');
    convoTranscribe(convoEncodeWav(chunks, rate, 16000));
}

// Tapping the circle while it is listening to you = "I'm done, send it" (for noisy rooms where it would keep waiting).
function convoSendNow() {
    if (convo.on && convo.engine === 'server' && convo.state === 'listening' && convo.vad && convo.vad.speaking) convoVadEnd(true);
}

// Float32 chunks at `inRate` -> a 16 kHz mono 16-bit WAV (about 32 KB per second).
function convoEncodeWav(chunks, inRate, outRate) {
    let total = 0;
    chunks.forEach(c => { total += c.length; });
    const ratio = inRate / outRate;
    const outLen = Math.floor(total / ratio);
    const pcm = new Int16Array(outLen);
    // quiet microphones: lift the recording to a healthy level (at most 10x) so the transcriber can hear it
    let peakAll = 0;
    chunks.forEach(c => { for (let i = 0; i < c.length; i++) { const a = c[i] < 0 ? -c[i] : c[i]; if (a > peakAll) peakAll = a; } });
    const boost = peakAll > 0.0005 && peakAll < 0.6 ? Math.min(10, 0.7 / peakAll) : 1;
    let ci = 0, offset = 0;   // read position inside the chunk list
    const at = (i) => {       // sample i of the concatenation
        while (ci < chunks.length && i - offset >= chunks[ci].length) { offset += chunks[ci].length; ci++; }
        return ci < chunks.length ? chunks[ci][i - offset] : 0;
    };
    for (let o = 0; o < outLen; o++) {
        const start = Math.floor(o * ratio), end = Math.max(start + 1, Math.floor((o + 1) * ratio));
        let acc = 0;
        for (let i = start; i < end; i++) acc += at(i);   // averaging = a simple low-pass before dropping samples
        const x = Math.max(-1, Math.min(1, acc / (end - start) * boost));
        pcm[o] = x < 0 ? x * 0x8000 : x * 0x7fff;
    }
    const header = new ArrayBuffer(44), dv = new DataView(header);
    const str = (off, t) => { for (let i = 0; i < t.length; i++) dv.setUint8(off + i, t.charCodeAt(i)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, outRate, true); dv.setUint32(28, outRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, pcm.length * 2, true);
    return new Blob([header, pcm.buffer], { type: 'audio/wav' });
}

// Sends one finished recording to the transcriber. Returns { text } or { failure: 'slow' | 'down' }.
async function transcribeWav(wav) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        const r = await fetch(`${AI_TRANSCRIBE_FUNCTION_URL}?lang=es`, {
            method: 'POST',
            headers: { 'Content-Type': 'audio/wav', 'apikey': SUPABASE_KEY, 'Authorization': 'Bearer ' + _accessToken },
            body: wav,
            signal: controller.signal
        });
        if (r.ok) {
            const d = await r.json();
            // `uncertain`: words the transcriber was unsure of (absent on an older function version).
            return { text: String(d.text || '').trim(), uncertain: Array.isArray(d.uncertain) ? d.uncertain.filter(w => typeof w === 'string').slice(0, 8) : [] };
        }
        return { failure: r.status === 429 ? 'slow' : 'down' };   // 503 not set up, 502 no permission/upstream error, 401, 413...
    } catch (e) {
        return { failure: 'down' };
    } finally {
        clearTimeout(timer);
    }
}

async function convoTranscribe(wav) {
    const { text = '', failure = '', uncertain = [] } = await transcribeWav(wav);
    if (!convo.on) return;
    convoLog(`transcribe: ${failure || 'ok'} → "${text.slice(0, 60)}"`);
    if (failure === 'slow') { convoPause('Vas muy rápido — wait a moment, then tap the mic'); return; }
    if (failure === 'down') { convoFallbackToBrowser(); return; }
    if (!text) { setConvoState('listening'); convoVadReset(); return; }   // nothing recognised: keep listening
    convo.empties = 0;
    practiceMarkVoice();
    setConvoState('thinking');
    submitAiMessage(text, { voice: true, uncertain });
}

// The server transcriber failed (not set up, no permission, down): use the browser's own recognizer instead.
function convoFallbackToBrowser() {
    convoLog('server transcriber failed: switching to the browser recognizer');
    sttServerUntil = Date.now() + 30 * 60000;
    const label = document.getElementById('aiVoiceEngine');
    if (label) label.textContent = 'Basic recognition (your browser)';
    convoCloseMic();
    if (speechSupported) {
        convo.engine = 'browser';
        convoListen();
    } else {
        convoPause('Voice transcription is unavailable right now — you can type instead');
    }
}

// ---- turn handling shared by both engines ----
// Opens the mic, unless a reply is still being written (submitAiMessage hands control back when it is done).
function convoNext() {
    if (!convo.on || convo.rec) return;          // off, or the browser recognizer is already open
    if (convo.engine === 'server' && convo.state === 'listening') return;   // already listening
    if (aiBusy) { setConvoState('thinking'); return; }
    stopSpeaking();
    convoListen();
}

function convoListen() {
    if (!convo.on) return;
    if (convo.engine === 'server') {
        convoVadReset();
        if (convo.vad) convo.vad.ignoreUntil = performance.now() + 500;   // let the tail of the AI's voice die away first
        setConvoState('listening');
        convoSetHeard('');
        convoLog('listening');
    } else {
        convoListenBrowser();
    }
}

// ---- browser engine (fallback) ----
function convoListenBrowser() {
    if (!convo.on) return;
    // Chrome sometimes refuses a new recognition right after the last one ended: leave it a moment.
    const wait = 700 - (Date.now() - convo.lastRecEnd);
    if (wait > 50) { setTimeout(convoListenBrowser, wait); return; }
    const rec = new SpeechRecognitionCtor();
    rec.lang = 'es-ES';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    let heard = '', done = false;

    const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(convo.timer); convo.timer = null;
        try { rec.stop(); } catch (e) {}
        if (convo.rec === rec) convo.rec = null;
        convo.lastRecEnd = Date.now();
        if (!convo.on) return;
        const text = heard.replace(/\s+/g, ' ').trim();
        if (!text) { convoEmptyRound(); return; }
        convo.empties = 0;
        convo.retries = 0;
        convoSetHeard('');
        practiceMarkVoice();
        setConvoState('thinking');
        submitAiMessage(text, { voice: true });
    };

    rec.onaudiostart = () => { convo.granted = true; };
    rec.onresult = (event) => {
        convo.granted = true;
        convo.retries = 0;
        // Rebuild the whole sentence from every result so far (never append piece by piece: that is how text doubles up).
        heard = Array.from(event.results).map(r => r[0].transcript).join(' ');
        convoSetHeard(heard);   // shown in the call panel, not in the text box
        clearTimeout(convo.timer);
        convo.timer = setTimeout(finish, CONVO_SILENCE_MS);
    };
    rec.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;   // onend handles both
        done = true;
        clearTimeout(convo.timer); convo.timer = null;
        if (convo.rec === rec) convo.rec = null;
        convo.lastRecEnd = Date.now();
        if (!convo.on) return;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
            if (convo.granted) convoPause('Tap the mic to keep talking');
            else { convoStop(); alert('Por favor permite el acceso al micrófono.'); }
        } else if (event.error === 'audio-capture' && convo.retries < 3) {
            // Usually a hiccup while the browser lets go of the microphone: try again shortly, a few times.
            convo.retries++;
            setConvoState('listening');
            setTimeout(convoListenBrowser, 600 * convo.retries);
        } else if (event.error === 'audio-capture') {
            convoPause("Can't reach the microphone — check that no other app is using it, then tap the mic");
        } else {
            convoPause('Voice input lost its connection — tap the mic to try again');
        }
    };
    rec.onend = () => {
        if (done || convo.rec !== rec) return;   // finished, errored, or replaced already
        // The browser closed the round by itself (silence, or its time limit).
        convo.lastRecEnd = Date.now();
        if (heard.trim()) finish();
        else { done = true; clearTimeout(convo.timer); convo.timer = null; convo.rec = null; convoEmptyRound(); }
    };

    convo.rec = rec;
    try {
        rec.start();
        setConvoState('listening');
        convoSetHeard('');
    } catch (err) {
        console.error('SpeechRecognition start failed:', err);
        convo.rec = null;
        convo.lastRecEnd = Date.now();
        if (convo.retries < 3) { convo.retries++; setTimeout(convoListenBrowser, 600 * convo.retries); }
        else convoPause('Could not start the microphone — tap the mic to try again');
    }
}

function convoEmptyRound() {
    convo.empties++;
    if (convo.empties >= CONVO_MAX_EMPTY_ROUNDS) { convoPause('Paused — tap the mic to keep talking'); return; }
    convoListenBrowser();   // keep the mic open for the student's next try
}

// Stops listening without sending anything (a typed message is about to go out instead).
function convoDetach() {
    clearTimeout(convo.timer); convo.timer = null;
    if (convo.rec) { const rec = convo.rec; convo.rec = null; try { rec.abort(); } catch (e) {} convo.lastRecEnd = Date.now(); }
    convoVadReset();
    setConvoState('thinking');
}

// After the reply has been spoken, open the mic again.
async function convoResume(spoken, replyLength) {
    if (!convo.on) return;
    setConvoState('speaking');
    // Browsers sometimes never report the end of a spoken reply: don't let the conversation hang on it.
    const cap = Math.min(45000, 4000 + replyLength * 110);
    await Promise.race([spoken, new Promise(resolve => setTimeout(resolve, cap))]);
    if (!convo.on) return;
    setTimeout(() => { if (convo.on && !aiBusy) convoNext(); }, 450);
}

// The conversation stops but the status line stays, saying why and how to carry on.
function convoPause(message) {
    convoStop();
    setConvoState('paused', message);
}

function convoStop() {
    noteAbort();
    if (convo.on) convoLog('conversation stopped');
    convo.on = false;
    clearTimeout(convo.timer); convo.timer = null;
    if (convo.rec) { const rec = convo.rec; convo.rec = null; try { rec.abort(); } catch (e) {} convo.lastRecEnd = Date.now(); }
    convoCloseMic();
    stopSpeaking();
    convoSetHeard('');
    convoSetHint('');
    const engineLabel = document.getElementById('aiVoiceEngine');
    if (engineLabel) engineLabel.textContent = '';
    setConvoState('off');
}

// ============================================================
// VOICE NOTES — tap to record, tap to send (the default microphone behaviour)
// ============================================================
// The microphone button records a voice note: tap to start, tap Send (or the arrow) to finish, ✕ to throw it away. The recording is
// transcribed, shown in the chat as your message and answered (and read aloud) like any other message. Nothing is guessed about when you
// have stopped talking, so there is nothing to glitch; it behaves the same on every phone. The hands-free conversation above is an
// opt-in beta (⚙ → Hands-free) for people who want it.
const NOTE_START_MS = 12000;   // longest wait for the microphone / transcriber check before a voice note gives up
const NOTE_MAX_MS = 60000;           // a voice note ends and sends itself after a minute
const NOTE_MIN_MS = 600;             // shorter than this is a mis-tap
const NOTE_KEEP_MIC_MS = 45000;      // the microphone stays open this long after a note (no permission box between notes), then is released
const note = { state: 'idle', engine: '', ctx: null, stream: null, node: null, src: null, chunks: [], rate: 44100,
               startedAt: 0, tick: null, idle: null, rec: null, heard: '', peak: 0 };

function noteHandsFree() { try { return localStorage.getItem('aiHandsFree') === '1'; } catch (e) { return false; } }

// The mic button: a voice note by default; the hands-free conversation when that beta is switched on.
function micPress() {
    if (convo.on || noteHandsFree()) { convoToggle(); return; }
    if (note.state === 'recording') noteSend();
    else if (note.state === 'idle') noteStart();
}

function noteSetState(state) {
    note.state = state;
    const view = document.getElementById('aiChatView');
    if (view) view.classList.toggle('note-on', state !== 'idle');
    const panel = document.getElementById('aiNotePanel');
    if (panel) {
        panel.className = 'ai-note-panel state-' + state + (state === 'idle' ? ' hidden' : '');
        const label = document.getElementById('aiNoteLabel');
        if (label) label.textContent = state === 'starting' ? 'Getting ready…' : state === 'transcribing' ? 'Transcribing…' : '';
        const send = document.getElementById('aiNoteSend');
        if (send) send.disabled = state !== 'recording';
    }
    aiDockSync();
    aiVoicePending(state === 'transcribing');
}

// While a voice note is being transcribed, a placeholder bubble (spinner) sits where the student's message will appear.
let aiVoicePendingEl = null;
function aiVoicePending(on) {
    if (on && !aiVoicePendingEl && document.getElementById('aiChatMessages')) {
        aiVoicePendingEl = appendAiMessage('user', '<span class="ai-voice-pending"><i class="fas fa-circle-notch fa-spin" aria-hidden="true"></i><em>Transcribing…</em></span>');
    } else if (!on && aiVoicePendingEl) {
        aiVoicePendingEl.remove();
        aiVoicePendingEl = null;
    }
}

// A short message above the composer (e.g. "Too short"), gone after a few seconds.
let noteToastTimer = null;
function noteToast(message) {
    const bar = document.getElementById('aiVoiceStatus');
    if (!bar) return;
    bar.className = 'ai-voice-status state-paused';
    const label = bar.querySelector('span');
    if (label) label.textContent = message;
    clearTimeout(noteToastTimer);
    noteToastTimer = setTimeout(() => { if (!convo.on) bar.classList.add('hidden'); }, 5000);
}

async function noteOpenMic() {
    clearTimeout(note.idle);
    if (note.stream) return true;
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        const ctx = new AC();
        try { await ctx.resume(); } catch (e) {}
        const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
        const src = ctx.createMediaStreamSource(stream);
        const node = ctx.createScriptProcessor(2048, 1, 1);
        const mute = ctx.createGain();
        mute.gain.value = 0;   // the processor must be connected to run; nothing is played back
        src.connect(node); node.connect(mute); mute.connect(ctx.destination);
        node.onaudioprocess = (e) => noteFrame(e.inputBuffer.getChannelData(0));
        Object.assign(note, { ctx, stream, node, src, rate: ctx.sampleRate });
        return true;
    } catch (err) {
        console.error('Microphone open failed:', err);
        const name = err && err.name;
        if (name === 'NotAllowedError' || name === 'SecurityError') alert('Por favor permite el acceso al micrófono.');
        else if (name === 'NotFoundError' || name === 'OverconstrainedError') noteToast('No microphone found. Connect one and try again.');
        else noteToast('Could not open the microphone. Try again.');
        return false;
    }
}

function noteCloseMic() {
    clearTimeout(note.idle);
    try { if (note.node) { note.node.onaudioprocess = null; note.node.disconnect(); } } catch (e) {}
    try { if (note.src) note.src.disconnect(); } catch (e) {}
    try { if (note.stream) note.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
    try { if (note.ctx) note.ctx.close(); } catch (e) {}
    note.node = note.src = note.stream = note.ctx = null;
}

// One 2048-sample slice of microphone audio: drives the level bars and, while recording, is kept.
function noteFrame(buf) {
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const level = Math.min(1, Math.sqrt(sum / buf.length) * 9);
    const panel = document.getElementById('aiNotePanel');
    if (panel && note.state === 'recording') panel.style.setProperty('--level', String(level));
    if (note.state === 'recording') { const dk = document.getElementById('aiDock'); if (dk) dk.style.setProperty('--level', String(level)); }
    if (note.state === 'recording' && note.engine === 'server') note.chunks.push(new Float32Array(buf));
}

async function noteStart() {
    if (!currentAiMode || !convoSupported() || note.state !== 'idle') return;
    if (aiBusy) { noteToast('One moment, I am still answering.'); return; }
    stopSpeaking();   // don't record the AI's own voice
    noteSetState('starting');
    note.chunks = []; note.heard = ''; note.peak = 0;
    let engine = 'browser';
    if (convoServerOk()) {
        // A permission box that is dismissed (not answered) can leave getUserMedia waiting forever, which would leave the
        // recording bar up in place of the message box: give up after a while and hand the message box back.
        const gaveUp = Symbol('timeout');
        const result = await Promise.race([
            Promise.all([noteOpenMic(), convoProbeServer()]),
            new Promise(resolve => setTimeout(() => resolve(gaveUp), NOTE_START_MS))
        ]);
        if (note.state !== 'starting') return;   // cancelled while the permission box was up
        if (result === gaveUp) { noteCloseMic(); noteSetState('idle'); noteToast('The microphone did not start. You can type instead.'); return; }
        const [opened, serverUp] = result;
        if (!opened) { noteSetState('idle'); return; }
        if (serverUp) engine = 'server';
        else noteCloseMic();   // the transcriber is not available: use the browser recognizer instead
    }
    if (engine === 'browser' && !speechSupported) {
        noteSetState('idle');
        noteToast('Voice is unavailable on this device right now. You can type instead.');
        return;
    }
    note.engine = engine;
    note.startedAt = Date.now();
    if (engine === 'browser') noteStartBrowser();
    noteSetState('recording');
    const time = document.getElementById('aiNoteTime');
    if (time) time.textContent = '0:00';
    clearInterval(note.tick);
    note.tick = setInterval(() => {
        const ms = Date.now() - note.startedAt;
        const t = document.getElementById('aiNoteTime');
        if (t) t.textContent = Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0');
        if (ms >= NOTE_MAX_MS) noteSend();
    }, 250);
}

// Browser-recognizer fallback: the words are collected while recording and used when the note is sent.
function noteStartBrowser() {
    const rec = new SpeechRecognitionCtor();
    rec.lang = 'es-ES'; rec.continuous = true; rec.interimResults = true;
    rec.onresult = (event) => { note.heard = Array.from(event.results).map(r => r[0].transcript).join(' '); };
    rec.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        if (note.state === 'recording' && (event.error === 'not-allowed' || event.error === 'service-not-allowed')) { noteAbort(); alert('Por favor permite el acceso al micrófono.'); }
        else if (note.state === 'recording') { noteAbort(); noteToast("The microphone stopped working. Try again."); }
    };
    rec.onend = () => { if (note.rec === rec && note.state === 'recording') { try { rec.start(); } catch (e) {} } };   // Chrome ends it after a pause: keep it going
    note.rec = rec;
    try { rec.start(); } catch (e) { console.error(e); }
}

async function noteSend() {
    if (note.state !== 'recording') return;
    clearInterval(note.tick);
    const ms = Date.now() - note.startedAt;
    if (ms < NOTE_MIN_MS) { noteAbort(); noteToast('That was very short. Hold on a little longer, then send.'); return; }
    noteSetState('transcribing');
    let text = '', failure = '', uncertain = [];
    if (note.engine === 'server') {
        const wav = convoEncodeWav(note.chunks, note.rate, 16000);
        note.chunks = [];
        ({ text = '', failure = '', uncertain = [] } = await transcribeWav(wav));
    } else {
        const rec = note.rec; note.rec = null;
        try { rec.stop(); } catch (e) {}
        await new Promise(r => setTimeout(r, 700));   // let the last words arrive
        text = note.heard.replace(/\s+/g, ' ').trim();
    }
    if (note.state !== 'transcribing') return;   // cancelled meanwhile
    noteSetState('idle');
    note.idle = setTimeout(noteCloseMic, NOTE_KEEP_MIC_MS);
    if (failure === 'slow') { noteToast('Vas muy rápido. Wait a moment, then try again.'); return; }
    if (failure === 'down') { sttServerUntil = Date.now() + 30 * 60000; noteToast("Couldn't transcribe that. Try once more, or type instead."); return; }
    if (!text) { noteToast("I didn't catch that. Try again a little louder."); return; }
    practiceMarkVoice();
    submitAiMessage(text, { voice: true, uncertain });
}

// Throw the recording away (✕, leaving the chat, the app going to the background…).
function noteAbort() {
    clearInterval(note.tick);
    if (note.rec) { const rec = note.rec; note.rec = null; try { rec.abort(); } catch (e) {} }
    note.chunks = [];
    if (note.state !== 'idle') noteSetState('idle');
    clearTimeout(note.idle);
    note.idle = setTimeout(noteCloseMic, NOTE_KEEP_MIC_MS);
}

// ============================================================
// UPDATES — tell an open copy of the portal that a newer version is live
// ============================================================
// A home-screen app (and any long-open tab) keeps running the code it loaded, sometimes for days. build.js (loaded with the
// page) says which version is running; version.json (fetched fresh) says which is live. Both are stamped together by the
// repo's pre-commit hook whenever site files change. When they differ a small banner offers "Update"; nothing reloads by itself,
// so no one loses a half-written message or an unsaved course edit.
const APP_BUILD_LOADED = window.APP_BUILD || '';
async function checkForUpdate() {
    if (!APP_BUILD_LOADED || document.getElementById('updateBanner')) return;
    try {
        const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) return;
        const live = (await r.json()).build;
        if (live && live !== APP_BUILD_LOADED) showUpdateBanner();
    } catch (e) { /* offline: try again later */ }
}
function showUpdateBanner() {
    const bar = document.createElement('div');
    bar.id = 'updateBanner';
    bar.className = 'update-banner';
    bar.setAttribute('role', 'status');
    bar.innerHTML = '<span><i class="fas fa-arrows-rotate"></i> A new version of the portal is ready.</span><button type="button" class="update-now">Update</button><button type="button" class="update-later" aria-label="Dismiss">Later</button>';
    bar.querySelector('.update-now').addEventListener('click', () => { window.location.reload(); });
    bar.querySelector('.update-later').addEventListener('click', () => bar.remove());
    document.body.appendChild(bar);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
setInterval(checkForUpdate, 15 * 60 * 1000);
setTimeout(checkForUpdate, 20000);

// ============================================================
// COURSES TAB — Student View (two-column player)
// ============================================================

let currentCourseId = null;
let currentLessonId = null;
let quillInstance = null;

function getLastLesson(courseId) {
    return localStorage.getItem('lastLesson_' + courseId);
}

function saveLastLesson(courseId, lessonId) {
    localStorage.setItem('lastLesson_' + courseId, lessonId);
}

async function renderCourseList() {
    // Admin: show only the active portal's courses (the shared list itself is untouched).
    const courses = currentUser?.isAdmin
        ? getCourses().filter(c => (c.subject || 'spanish') === activePortal())
        : getCourses();
    const progress = await getProgress();
    const grid = document.getElementById('courseGrid');
    const noMsg = document.getElementById('noCoursesMsg');

    if (!courses || courses.length === 0) {
        grid.innerHTML = '';
        const p = noMsg.querySelector('p');
        if (p) p.textContent = currentUser?.isAdmin
            ? `No ${activePortal() === 'music' ? 'music' : 'Spanish'} courses yet. Open the tools button (bottom-left) → New Course, and the subject is already set to ${activePortal() === 'music' ? 'Music' : 'Spanish'}.`
            : 'No courses yet — Aaron will add them here soon!';
        noMsg.classList.remove('hidden');
        return;
    }
    noMsg.classList.add('hidden');

    grid.innerHTML = courses.map(course => {
        const total = course.lessons.length;
        const done = course.lessons.filter(l => progress[course.id + '_' + l.id]).length;
        const pct = total > 0 ? Math.round((done / total) * 100) : 0;
        const levelClass = course.level === 'Beginner' ? 'level-beginner' :
                           course.level === 'Intermediate' ? 'level-intermediate' : 'level-advanced';
        const coverHtml = course.coverImage
            ? `<img src="${course.coverImage}" class="course-cover-img" alt="${course.title}" onerror="this.style.display='none'">`
            : `<div class="course-cover-placeholder"><i class="fas fa-book-open"></i></div>`;
        return `
            <div class="course-card" onclick="openCourse('${course.id}')" style="${isEditMode && currentUser.isAdmin ? 'position:relative;' : ''}">
                ${coverHtml}
                ${(isEditMode && currentUser.isAdmin) ? `<div class="course-card-edit-overlay"><button onclick="event.stopPropagation();openCourseEditor('${course.id}')" class="admin-btn small"><i class="fas fa-cog"></i></button><button onclick="event.stopPropagation();deleteCourse('${course.id}')" class="admin-btn small danger"><i class="fas fa-trash"></i></button></div>` : ''}
                <div class="course-card-body">
                    <div class="course-card-top">
                        <span class="course-level-badge ${levelClass}">${course.level}</span>
                        ${currentUser.isAdmin ? `<span class="course-level-badge" style="background:var(--bg-secondary);color:var(--text-secondary);">${(course.subject || 'spanish') === 'music' ? '🎵 Music' : '🗣️ Spanish'}</span>` : ''}
                        <span class="course-lesson-count"><i class="fas fa-list"></i> ${total} lesson${total !== 1 ? 's' : ''}</span>
                    </div>
                    <h4 class="course-title">${course.title}</h4>
                    <p class="course-description">${course.description}</p>
                </div>
                <div class="course-card-footer">
                    <div class="course-progress-bar">
                        <div class="course-progress-fill" style="width:${pct}%"></div>
                    </div>
                    <span class="course-progress-label">${done}/${total} complete</span>
                </div>
            </div>`;
    }).join('');
}

async function openCourse(courseId) {
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (!course) return;

    currentCourseId = courseId;
    document.getElementById('courseListView').classList.add('hidden');
    document.getElementById('coursePlayerView').classList.remove('hidden');

    // Build sidebar
    document.getElementById('sidebarCourseTitle').textContent = course.title;
    await refreshSidebar(course);

    // Open last visited lesson or first lesson
    const lastLesson = getLastLesson(courseId);
    const target = (lastLesson && course.lessons.find(l => l.id === lastLesson))
        ? lastLesson
        : (course.lessons[0] ? course.lessons[0].id : null);

    if (target) openLesson(courseId, target);
}

async function refreshSidebar(course) {
    const progress = await getProgress();
    const total = course.lessons.length;
    const done = course.lessons.filter(l => progress[course.id + '_' + l.id]).length;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;

    document.getElementById('sidebarProgressFill').style.width = pct + '%';
    document.getElementById('sidebarProgressLabel').textContent = pct + '% complete';

    // Group lessons by section
    const sections = {};
    const noSection = [];
    course.lessons.forEach(lesson => {
        if (lesson.section && lesson.section.trim()) {
            if (!sections[lesson.section]) sections[lesson.section] = [];
            sections[lesson.section].push(lesson);
        } else {
            noSection.push(lesson);
        }
    });

    let html = '';

    // Lessons without a section
    if (noSection.length > 0) {
        noSection.forEach(lesson => {
            const isComplete = progress[course.id + '_' + lesson.id];
            const isActive = lesson.id === currentLessonId;
            html += sidebarLessonRow(lesson, course.id, isComplete, isActive);
        });
    }

    // Lessons grouped by section
    Object.entries(sections).forEach(([sectionName, lessons]) => {
        html += `<div class="sidebar-section-title">${sectionName}</div>`;
        lessons.forEach(lesson => {
            const isComplete = progress[course.id + '_' + lesson.id];
            const isActive = lesson.id === currentLessonId;
            html += sidebarLessonRow(lesson, course.id, isComplete, isActive);
        });
    });

    document.getElementById('sidebarLessonList').innerHTML = html;
}

function sidebarLessonRow(lesson, courseId, isComplete, isActive) {
    return `
        <div class="sidebar-lesson-row ${isActive ? 'active' : ''}" onclick="openLesson('${courseId}', '${lesson.id}')">
            <span class="sidebar-lesson-icon">
                ${isComplete
                    ? '<i class="fas fa-check-circle" style="color:#22c55e;font-size:14px;"></i>'
                    : '<i class="far fa-circle" style="color:var(--text-light);font-size:14px;"></i>'}
            </span>
            <span class="sidebar-lesson-name">${lesson.title}</span>
        </div>`;
}

async function openLesson(courseId, lessonId) {
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    const lesson = course && course.lessons.find(l => l.id === lessonId);
    if (!lesson) return;

    currentLessonId = lessonId;
    saveLastLesson(courseId, lessonId);

    // Refresh sidebar to update active state
    const courses2 = getCourses();
    const course2 = courses2.find(c => c.id === courseId);
    await refreshSidebar(course2);

    // Admin edit mode — render editable version in place
    if (isEditMode && currentUser.isAdmin) {
        renderEditableLesson(courseId, lessonId, lesson);
        return;
    }


    const progress = await getProgress();
    const isComplete = progress[courseId + '_' + lessonId];

    let html = `<div class="lesson-view-content">`;
    html += `<h3 class="lesson-view-title">${lesson.title}</h3>`;

    if (lesson.videoUrl) {
        const embedUrl = videoToEmbed(lesson.videoUrl);
        if (embedUrl) {
            html += `<div class="lesson-video-wrapper">
                <iframe src="${embedUrl}" frameborder="0" allowfullscreen
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture">
                </iframe>
            </div>`;
            // A Drive video has nothing but Drive's own player behind it, so always give the student a way out to the plain Drive page.
            const driveId = driveFileId(lesson.videoUrl);
            if (driveId) {
                html += `<p class="lesson-video-fallback"><a href="https://drive.google.com/file/d/${driveId}/view" target="_blank" rel="noopener">Trouble playing the video? Open it in a new tab</a></p>`;
            }
        }
    }

    if (lesson.content) {
        html += `<div class="lesson-text-content">${lesson.content}</div>`;
    }

    if (lesson.audioUrl) {
        html += `<div class="lesson-audio-section">
            <h4><i class="fas fa-headphones"></i> Listen</h4>
            <audio controls src="${lesson.audioUrl}" style="width:100%;margin-top:8px;"></audio>
        </div>`;
    }

    if (lesson.quiz && lesson.quiz.length > 0) {
        html += renderQuiz(lesson.quiz, courseId, lessonId);
    }

    // Prev / Next navigation
    const lessonIndex = course.lessons.findIndex(l => l.id === lessonId);
    const prevLesson = lessonIndex > 0 ? course.lessons[lessonIndex - 1] : null;
    const nextLesson = lessonIndex < course.lessons.length - 1 ? course.lessons[lessonIndex + 1] : null;

    html += `<div class="lesson-nav-row">
        <div>
            ${prevLesson ? `<button class="back-btn" onclick="openLesson('${courseId}', '${prevLesson.id}')"><i class="fas fa-arrow-left"></i> ${prevLesson.title}</button>` : ''}
        </div>
        <button id="markCompleteBtn" class="mark-complete-btn ${isComplete ? 'completed' : ''}"
            onclick="toggleComplete('${courseId}', '${lessonId}')">
            ${isComplete ? '<i class="fas fa-check-circle"></i> Completed!' : '<i class="far fa-circle"></i> Mark as Complete'}
        </button>
        <div>
            ${nextLesson ? `<button class="back-btn" style="flex-direction:row-reverse;" onclick="openLesson('${courseId}', '${nextLesson.id}')">${nextLesson.title} <i class="fas fa-arrow-right"></i></button>` : ''}
        </div>
    </div>
    </div>`;

    document.getElementById('lessonContent').innerHTML = html;
    document.getElementById('courseContentArea').scrollTop = 0;
}

let inlineQuill = null;
let inlineQuizQuestions = [];

function renderEditableLesson(courseId, lessonId, lesson) {
    inlineQuizQuestions = lesson.quiz ? JSON.parse(JSON.stringify(lesson.quiz)) : [];

    const container = document.getElementById('lessonContent');
    container.innerHTML = `
        <div class="lesson-view-content admin-edit-mode-content">
            <div class="edit-mode-banner">✏️ Edit Mode — changes save when you click Save or switch lessons</div>

            <div class="editable-field-label">Section</div>
            <input id="ilSection" type="text" class="editable-inline-input" value="${escapeAttr(lesson.section||'')}" placeholder="e.g. BASICS (optional)">

            <div class="editable-field-label">Lesson title</div>
            <h3 class="lesson-view-title" id="ilTitle" contenteditable="true" style="border-bottom:2px dashed #c7d2fe;outline:none;padding-bottom:4px;">${lesson.title}</h3>

            <div class="editable-field-label">Video link (YouTube or Google Drive) <span style="font-weight:400;opacity:.7;">(optional)</span></div>
            <input id="ilVideo" type="url" class="editable-inline-input" value="${escapeAttr(lesson.videoUrl||'')}" placeholder="YouTube or Google Drive link" oninput="updateInlineVideo(this.value)">
            <div id="ilVideoPreview" style="margin-bottom:20px;">${lesson.videoUrl ? `<div class="lesson-video-wrapper"><iframe src="${videoToEmbed(lesson.videoUrl)}" frameborder="0" allowfullscreen allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>` : ''}</div>

            <div class="editable-field-label">Lesson notes</div>
            <div id="ilQuillContainer" style="border:1px dashed #c7d2fe;border-radius:var(--radius-md);overflow:hidden;margin-bottom:20px;min-height:160px;"></div>

            <div class="editable-field-label">Audio URL <span style="font-weight:400;opacity:.7;">(optional)</span></div>
            <input id="ilAudio" type="url" class="editable-inline-input" value="${escapeAttr(lesson.audioUrl||'')}" placeholder="https://... (mp3 or wav)" oninput="updateInlineAudio(this.value)" style="margin-bottom:8px;">
            <div id="ilAudioPreview" style="margin-bottom:20px;">${lesson.audioUrl ? `<div class="lesson-audio-section"><h4><i class="fas fa-headphones"></i> Listen</h4><audio controls src="${lesson.audioUrl}" style="width:100%;margin-top:8px;"></audio></div>` : ''}</div>

            <div class="editable-field-label" style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <span>Quiz questions</span>
                <button onclick="addInlineQuizQuestion()" class="admin-btn small primary"><i class="fas fa-plus"></i> Add question</button>
            </div>
            <div id="ilQuizContainer" style="margin-bottom:24px;"></div>

            <div style="display:flex;gap:12px;padding-top:20px;border-top:1px solid var(--border-light);">
                <button onclick="saveInlineLesson('${courseId}','${lessonId}')" class="login-btn" style="flex:1;"><i class="fas fa-save"></i> Save Lesson</button>
                <button onclick="deleteLesson('${courseId}','${lessonId}')" class="admin-btn danger"><i class="fas fa-trash"></i> Delete</button>
            </div>
        </div>`;

    setTimeout(() => {
        if (inlineQuill) inlineQuill = null;
        document.getElementById('ilQuillContainer').innerHTML = '';
        inlineQuill = new Quill('#ilQuillContainer', {
            theme: 'snow',
            modules: {
                toolbar: {
                    container: [
                        [{ header: [1,2,3,false] }],
                        ['bold','italic','strike','code'],
                        [{ list:'ordered' },{ list:'bullet' }],
                        ['blockquote'],['link'],['hr'],['clean']
                    ],
                    handlers: {
                        hr: function() {
                            const r = this.quill.getSelection(true);
                            this.quill.insertText(r.index,'\n','user');
                            this.quill.insertEmbed(r.index+1,'divider',true,'user');
                            this.quill.setSelection(r.index+2,'silent');
                        }
                    }
                }
            }
        });
        if (lesson.content) {
            inlineQuill.clipboard.dangerouslyPasteHTML(0, lesson.content);
            inlineQuill._originalContent = lesson.content;
            inlineQuill._changed = false;
        }
        inlineQuill.on('text-change', () => { inlineQuill._changed = true; });
        renderInlineQuiz();
    }, 60);

    document.getElementById('courseContentArea').scrollTop = 0;
}

function updateInlineVideo(url) {
    const embed = videoToEmbed(url);
    document.getElementById('ilVideoPreview').innerHTML = embed
        ? `<div class="lesson-video-wrapper"><iframe src="${embed}" frameborder="0" allowfullscreen></iframe></div>` : '';
}

function updateInlineAudio(url) {
    document.getElementById('ilAudioPreview').innerHTML = url
        ? `<div class="lesson-audio-section"><h4><i class="fas fa-headphones"></i> Listen</h4><audio controls src="${url}" style="width:100%;margin-top:8px;"></audio></div>` : '';
}

function renderInlineQuiz() {
    const c = document.getElementById('ilQuizContainer');
    if (!c) return;
    if (!inlineQuizQuestions.length) {
        c.innerHTML = '<p style="font-size:13px;color:var(--text-secondary);">No quiz yet.</p>';
        return;
    }
    c.innerHTML = inlineQuizQuestions.map((q, qi) => `
        <div class="quiz-q-editor" style="margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;margin-bottom:6px;">
                <label style="font-size:12px;font-weight:600;">Question ${qi+1}</label>
                <button class="admin-btn small danger" onclick="inlineQuizQuestions.splice(${qi},1);renderInlineQuiz()"><i class="fas fa-trash"></i></button>
            </div>
            <input type="text" value="${escapeAttr(q.question)}" oninput="inlineQuizQuestions[${qi}].question=this.value" placeholder="Question..." style="width:100%;margin-bottom:6px;">
            ${q.options.map((opt,oi)=>`
                <div class="quiz-option-editor">
                    <input type="radio" name="ilq_${qi}" ${q.correct===oi?'checked':''} onchange="inlineQuizQuestions[${qi}].correct=${oi}" title="Correct answer">
                    <input type="text" value="${escapeAttr(opt)}" oninput="inlineQuizQuestions[${qi}].options[${oi}]=this.value" placeholder="Option ${String.fromCharCode(65+oi)}">
                </div>${quizWhyInput('inlineQuizQuestions', qi, oi, q)}`).join('')}
            ${quizExplanationInput('inlineQuizQuestions', qi, q)}
        </div>`).join('');
}

function addInlineQuizQuestion() {
    inlineQuizQuestions.push({ question:'', options:['','','',''], correct:0 });
    renderInlineQuiz();
}

function saveInlineLesson(courseId, lessonId) {
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    const lesson = course?.lessons.find(l => l.id === lessonId);
    if (!lesson) return;

    lesson.section = document.getElementById('ilSection')?.value.trim() || '';
    lesson.title = document.getElementById('ilTitle')?.innerText.trim() || lesson.title;
    lesson.videoUrl = document.getElementById('ilVideo')?.value.trim() || '';
    lesson.audioUrl = document.getElementById('ilAudio')?.value.trim() || '';
    lesson.content = (inlineQuill?._changed) ? inlineQuill.root.innerHTML : (inlineQuill?._originalContent || lesson.content);
    lesson.quiz = inlineQuizQuestions.filter(q => q.question.trim());

    saveCourses(courses);
    showImportSuccess('Lesson saved!');
    openCourse(courseId); // refresh sidebar
    openLesson(courseId, lessonId); // re-render
}

function youtubeToEmbed(url) {
    try {
        const u = new URL(url);
        let videoId = u.searchParams.get('v');
        if (!videoId && u.hostname === 'youtu.be') videoId = u.pathname.slice(1);
        if (!videoId) return null;
        return `https://www.youtube.com/embed/${videoId}`;
    } catch { return null; }
}

// A lesson's video can be a YouTube link or a Google Drive file shared as "anyone with the link"
// (drive.google.com/file/d/<id>/view or /preview, or the older /open?id=<id> form).
function driveFileId(url) {
    try {
        const u = new URL(url);
        if (u.hostname !== 'drive.google.com') return null;
        const m = u.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]+)/);
        if (m) return m[1];
        const id = u.pathname === '/open' ? u.searchParams.get('id') : null;
        return id && /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
    } catch { return null; }
}

// The iframe address for a lesson's videoUrl (YouTube or Drive), or null when it is neither.
function videoToEmbed(url) {
    const driveId = driveFileId(url);
    if (driveId) return `https://drive.google.com/file/d/${driveId}/preview`;
    return youtubeToEmbed(url);
}

const _quizData = {};   // quiz id -> { lessonId, questions }, so checkAnswer can show each question's explanation
// Built-in explanations (quiz-explanations.json, keyed by lesson id) fill in for questions that have none of their own, so they work without
// editing the course data. Anything written in the quiz editor wins; a built-in one is used only while the question text, options and
// correct answer still match what it was written for.
let _quizExtras = null;
async function loadQuizExtras() {
    if (_quizExtras) return;
    _quizExtras = {};
    try {
        const r = await fetch('quiz-explanations.json?v=' + (window.APP_BUILD || ''));
        if (r.ok) _quizExtras = await r.json();
    } catch (e) {}
}
function quizWithExtras(lessonId, q) {
    if (q.explanation || (Array.isArray(q.why) && q.why.some(Boolean))) return q;
    const norm = t => String(t == null ? '' : t).trim().toLowerCase().replace(/\s+/g, ' ');
    const sameOptions = (a, b) => JSON.stringify((a || []).map(norm)) === JSON.stringify((b || []).map(norm));
    const x = ((_quizExtras && _quizExtras[lessonId]) || []).find(e => norm(e.q) === norm(q.question) && e.correct === q.correct && sameOptions(e.options, q.options));
    return x ? { ...q, explanation: x.explanation, why: x.why } : q;
}
function renderQuiz(questions, courseId, lessonId) {
    const quizId = 'quiz_' + courseId + '_' + lessonId;
    _quizData[quizId] = { lessonId, questions };
    loadQuizExtras();
    let html = `<div class="lesson-quiz-section" id="${quizId}">`;
    html += `<h4><i class="fas fa-question-circle"></i> Quick Quiz</h4>`;
    questions.forEach((q, qi) => {
        html += `<div class="quiz-question" id="${quizId}_q${qi}">
            <p class="quiz-question-text">${qi + 1}. ${q.question}</p>
            <div class="quiz-options">
                ${q.options.map((opt, oi) => `
                    <button class="quiz-option" onclick="checkAnswer('${quizId}', ${qi}, ${oi}, ${q.correct})">
                        <span class="quiz-option-letter">${String.fromCharCode(65 + oi)}</span> ${opt}
                    </button>`).join('')}
            </div>
            <div class="quiz-feedback hidden" id="${quizId}_f${qi}"></div>
        </div>`;
    });
    html += `</div>`;
    return html;
}

function checkAnswer(quizId, qi, selected, correct) {
    const questionEl = document.getElementById(`${quizId}_q${qi}`);
    const feedbackEl = document.getElementById(`${quizId}_f${qi}`);
    if (!questionEl || questionEl.dataset.answered) return;
    questionEl.dataset.answered = 'true';
    const opts = questionEl.querySelectorAll('.quiz-option');
    opts.forEach((btn, i) => {
        btn.disabled = true;
        if (i === correct) btn.classList.add('correct');
        else if (i === selected) btn.classList.add('incorrect');
    });
    feedbackEl.classList.remove('hidden');
    const qd = _quizData[quizId];
    const q = qd ? quizWithExtras(qd.lessonId, qd.questions[qi] || {}) : {};
    const letter = i => String.fromCharCode(65 + i);
    const clean = v => escapeHtml(String(v == null ? '' : v).trim());
    const why = clean((q.why || [])[selected]);      // why the chosen answer does not work
    const expl = clean(q.explanation);               // why the right answer works
    if (selected === correct) {
        feedbackEl.innerHTML = '<span class="quiz-correct-msg"><i class="fas fa-check"></i> Correct!</span>' + (expl ? `<div class="quiz-why is-right"><p>${expl}</p></div>` : '');
    } else {
        feedbackEl.innerHTML = `<span class="quiz-wrong-msg"><i class="fas fa-times"></i> Not quite — the right answer is <strong>${letter(correct)}</strong></span>`
            + (why || expl ? `<div class="quiz-why is-wrong">${why ? `<p><b>Why not ${letter(selected)}?</b> ${why}</p>` : ''}${expl ? `<p><b>Why ${letter(correct)}?</b> ${expl}</p>` : ''}</div>` : '');
    }
}

// Editors: optional explanation per question and a "why it is wrong" note per option (shown to the student after answering).
function quizArr(name) { return name === 'inlineQuizQuestions' ? inlineQuizQuestions : name === 'visualEditorQuizQuestions' ? visualEditorQuizQuestions : pendingQuizQuestions; }
function quizSetWhy(name, qi, oi, v) { const q = quizArr(name)[qi]; if (!Array.isArray(q.why)) q.why = []; q.why[oi] = v; }
function quizWhyInput(name, qi, oi, q) {
    return `<input type="text" class="quiz-extra-input" value="${escapeAttr((q.why || [])[oi] || '')}" oninput="quizSetWhy('${name}',${qi},${oi},this.value)" placeholder="Why this answer is wrong (optional, shown if the student picks it)">`;
}
function quizExplanationInput(name, qi, q) {
    return `<label class="quiz-expl-label">Explanation (optional, shown after the student answers)</label><input type="text" class="quiz-extra-input" style="margin-left:0;width:100%;" value="${escapeAttr(q.explanation || '')}" oninput="quizArr('${name}')[${qi}].explanation=this.value" placeholder="Why the right answer is right">`;
}

async function toggleComplete(courseId, lessonId) {
    const progress = await getProgress();
    const key = courseId + '_' + lessonId;
    const btn = document.getElementById('markCompleteBtn');

    if (progress[key]) {
        await sbDeleteProgress(currentUser.id, courseId, lessonId);
        btn.className = 'mark-complete-btn';
        btn.innerHTML = '<i class="far fa-circle"></i> Mark as Complete';
    } else {
        await sbUpsertProgress(currentUser.id, courseId, lessonId);
        btn.className = 'mark-complete-btn completed';
        btn.innerHTML = '<i class="fas fa-check-circle"></i> Completed!';
    }

    // Refresh sidebar progress
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (course) await refreshSidebar(course);
}

// Render courses when tab is clicked
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.getAttribute('data-tab') === 'courses') {
                document.getElementById('courseListView').classList.remove('hidden');
                document.getElementById('coursePlayerView').classList.add('hidden');
                currentCourseId = null;
                currentLessonId = null;
                renderCourseList();
            }
        });
    });
    document.getElementById('backToCourses').addEventListener('click', () => {
        document.getElementById('coursePlayerView').classList.add('hidden');
        document.getElementById('courseListView').classList.remove('hidden');
        currentCourseId = null;
        currentLessonId = null;
        renderCourseList();
    });
});


// Register horizontal rule blot for Quill
// (Quill loads asynchronously so a slow CDN can't block the portal: this runs when the page is ready and again when Quill arrives.)
function registerQuillDivider() {
    if (!window.Quill || registerQuillDivider.done) return;
    registerQuillDivider.done = true;
    const BlockEmbed = Quill.import('blots/block/embed');
    class DividerBlot extends BlockEmbed {
        static create() { return document.createElement('hr'); }
        static value() { return true; }
    }
    DividerBlot.blotName = 'divider';
    DividerBlot.tagName = 'hr';
    Quill.register(DividerBlot);
}
window.registerQuillDivider = registerQuillDivider;
document.addEventListener('DOMContentLoaded', registerQuillDivider);

// ============================================================
// ADMIN PANEL
// ============================================================

let editingCourseId = null;
let editingLessonId = null;
let editingLessonCourseId = null;
let pendingQuizQuestions = [];

function switchAdminTab(tab) {
    ['courses','students','settings'].forEach(t => {
        const pane = document.getElementById('adminPane' + t.charAt(0).toUpperCase() + t.slice(1));
        const btn = document.getElementById('adminTab' + t.charAt(0).toUpperCase() + t.slice(1));
        if (pane) pane.classList.toggle('hidden', t !== tab);
        if (btn) btn.classList.toggle('active', t === tab);
    });
    if (tab === 'students') loadAdminStudents();
}

function saveApiKey() {
    const key = document.getElementById('anthropicKeyInput').value.trim();
    if (!key) { document.getElementById('apiKeyStatus').innerHTML = '<span style="color:#dc2626;">Please enter a key.</span>'; return; }
    localStorage.setItem('anthropicApiKey', key);
    document.getElementById('apiKeyStatus').innerHTML = '<span style="color:#22c55e;"><i class="fas fa-check-circle"></i> Saved!</span>';
}

function _adminCourseCardHtml(course) {
    return `
        <div class="admin-course-card">
            <div class="admin-course-header">
                <div>
                    <h4 class="admin-course-title">${course.title}</h4>
                    <span class="admin-course-meta">${course.level} · ${course.lessons.length} lesson${course.lessons.length !== 1 ? 's' : ''}</span>
                    <p class="admin-course-desc">${course.description}</p>
                </div>
                <div class="admin-course-actions">
                    <button class="admin-btn small primary" onclick="openVisualEditor('${course.id}', null)">
                        <i class="fas fa-edit"></i> Open Editor
                    </button>
                    <button class="admin-btn small" onclick="openCourseEditor('${course.id}')">
                        <i class="fas fa-cog"></i>
                    </button>
                    <button class="admin-btn small danger" onclick="deleteCourse('${course.id}')">
                        <i class="fas fa-trash"></i>
                    </button>
                </div>
            </div>
            <div class="admin-lesson-list">
                ${course.lessons.map((lesson, i) => `
                    <div class="admin-lesson-row">
                        <span class="admin-lesson-num">${i + 1}</span>
                        <span class="admin-lesson-title">${lesson.title}</span>
                        <div class="admin-lesson-tags">
                            ${lesson.videoUrl ? '<span class="admin-tag">Video</span>' : ''}
                            ${lesson.content ? '<span class="admin-tag">Notes</span>' : ''}
                            ${lesson.audioUrl ? '<span class="admin-tag">Audio</span>' : ''}
                            ${lesson.quiz && lesson.quiz.length > 0 ? `<span class="admin-tag">Quiz (${lesson.quiz.length})</span>` : ''}
                        </div>
                        <div class="admin-lesson-actions">
                            <button class="admin-btn small" onclick="openVisualEditor('${course.id}', '${lesson.id}')">
                                <i class="fas fa-edit"></i>
                            </button>
                            <button class="admin-btn small danger" onclick="deleteLesson('${course.id}', '${lesson.id}')">
                                <i class="fas fa-trash"></i>
                            </button>
                        </div>
                    </div>
                `).join('')}
                <button class="admin-add-lesson-btn" onclick="addNewLessonVisual('${course.id}')">
                    <i class="fas fa-plus"></i> Add Lesson
                </button>
            </div>
        </div>
    `;
}

function renderAdminCourseList() {
    const courses = getCourses();
    const container = document.getElementById('adminCourseList');
    if (!container) return;

    if (courses.length === 0) {
        container.innerHTML = `<div style="text-align:center;padding:48px;color:var(--text-secondary);">
            <i class="fas fa-book-open" style="font-size:32px;margin-bottom:16px;display:block;"></i>
            <p>No courses yet. Click <strong>New Course</strong> to get started.</p>
        </div>`;
        return;
    }

    // Group by subject so Spanish and Music courses are always visually separate
    const spanishCourses = courses.filter(c => (c.subject || 'spanish') === 'spanish');
    const musicCourses = courses.filter(c => c.subject === 'music');

    let html = '';
    html += `<div class="admin-course-subject-header"><i class="fas fa-language"></i> SPANISH</div>`;
    html += spanishCourses.length
        ? spanishCourses.map(_adminCourseCardHtml).join('')
        : `<p style="color:var(--text-secondary);font-size:13px;padding:0 4px 20px;">No Spanish courses yet.</p>`;
    html += `<div class="admin-course-subject-header"><i class="fas fa-music"></i> MUSIC</div>`;
    html += musicCourses.length
        ? musicCourses.map(_adminCourseCardHtml).join('')
        : `<p style="color:var(--text-secondary);font-size:13px;padding:0 4px;">No Music courses yet.</p>`;

    container.innerHTML = html;
}

function handleCoverImageUpload(input) {
    const file = input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        document.getElementById('editCourseCover').value = e.target.result;
        document.getElementById('coverPreview').innerHTML = `<img src="${e.target.result}" style="max-height:80px;border-radius:var(--radius-sm);border:1px solid var(--border-color);">`;
    };
    reader.readAsDataURL(file);
}

function openCourseEditor(courseId) {
    editingCourseId = courseId;
    const courses = getCourses();
    const course = courseId ? courses.find(c => c.id === courseId) : null;

    document.getElementById('courseEditorTitle').textContent = course ? 'Edit Course' : 'New Course';
    document.getElementById('editCourseTitle').value = course ? course.title : '';
    document.getElementById('editCourseDesc').value = course ? course.description : '';
    document.getElementById('editCourseSubject').value = course ? (course.subject || 'spanish') : (currentUser?.isAdmin ? activePortal() : 'spanish');
    document.getElementById('editCourseLevel').value = course ? course.level : 'Beginner';
    document.getElementById('editCourseCover').value = course ? (course.coverImage || '') : '';
    const prev = document.getElementById('coverPreview');
    if (prev) prev.innerHTML = course?.coverImage ? `<img src="${course.coverImage}" style="max-height:80px;border-radius:var(--radius-sm);border:1px solid var(--border-color);">` : '';
    document.getElementById('courseEditorModal').classList.remove('hidden');
}

function closeCourseEditor() {
    document.getElementById('courseEditorModal').classList.add('hidden');
    editingCourseId = null;
}

function saveCourseEdit() {
    const title = document.getElementById('editCourseTitle').value.trim();
    const desc = document.getElementById('editCourseDesc').value.trim();
    const subject = document.getElementById('editCourseSubject').value;
    const level = document.getElementById('editCourseLevel').value;
    const coverImage = document.getElementById('editCourseCover').value.trim();
    if (!title) { alert('Please enter a course title.'); return; }

    const courses = getCourses();
    if (editingCourseId) {
        const course = courses.find(c => c.id === editingCourseId);
        if (course) { course.title = title; course.description = desc; course.subject = subject; course.level = level; course.coverImage = coverImage; }
    } else {
        courses.push({ id: 'course-' + Date.now(), subject, title, description: desc, level, coverImage, lessons: [] });
    }
    saveCourses(courses);
    closeCourseEditor();
    renderAdminCourseList();
    renderCourseList();
}

function deleteCourse(courseId) {
    if (!confirm('Delete this course and all its lessons? This cannot be undone.')) return;
    const courses = getCourses().filter(c => c.id !== courseId);
    saveCourses(courses);
    renderAdminCourseList();
    renderCourseList();
}

// ============================================================
// VISUAL LESSON EDITOR (WYSIWYG)
// ============================================================

let visualEditorCourseId = null;
let visualEditorLessonId = null;
let visualEditorQuill = null;
let visualEditorQuizQuestions = [];

function openVisualEditor(courseId, lessonId) {
    visualEditorCourseId = courseId;
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (!course) return;

    // Default to first lesson if none specified
    visualEditorLessonId = lessonId || (course.lessons[0]?.id) || null;

    document.getElementById('visualLessonEditor').classList.remove('hidden');
    document.getElementById('visualEditorCourseTitle').textContent = course.title;
    renderVisualEditorSidebar(course);
    if (visualEditorLessonId) renderVisualEditorLesson(courseId, visualEditorLessonId);
}

function closeVisualEditor() {
    document.getElementById('visualLessonEditor').classList.add('hidden');
    if (visualEditorQuill) { visualEditorQuill = null; }
    renderAdminCourseList();
}

function renderVisualEditorSidebar(course) {
    const sidebar = document.getElementById('visualEditorSidebar');
    const sections = {};
    const noSection = [];

    course.lessons.forEach(lesson => {
        if (lesson.section?.trim()) {
            if (!sections[lesson.section]) sections[lesson.section] = [];
            sections[lesson.section].push(lesson);
        } else { noSection.push(lesson); }
    });

    let html = `<div class="course-sidebar-header">
        <h4>${course.title}</h4>
    </div>`;

    noSection.forEach(lesson => {
        html += visualSidebarRow(lesson, course.id);
    });
    Object.entries(sections).forEach(([name, lessons]) => {
        html += `<div class="sidebar-section-title">${name}</div>`;
        lessons.forEach(lesson => { html += visualSidebarRow(lesson, course.id); });
    });

    html += `<div style="padding:12px 16px;border-top:1px solid var(--border-light);margin-top:8px;">
        <button onclick="addNewLessonVisual('${course.id}')" class="admin-add-lesson-btn" style="margin:0;">
            <i class="fas fa-plus"></i> Add Lesson
        </button>
    </div>`;

    sidebar.innerHTML = html;
}

function visualSidebarRow(lesson, courseId) {
    const isActive = lesson.id === visualEditorLessonId;
    return `<div class="sidebar-lesson-row ${isActive ? 'active' : ''}" onclick="renderVisualEditorLesson('${courseId}', '${lesson.id}')">
        <span class="sidebar-lesson-icon"><i class="fas fa-${isActive ? 'edit' : 'circle'}" style="font-size:10px;color:${isActive ? 'var(--accent-color)' : 'var(--text-light)'};"></i></span>
        <span class="sidebar-lesson-name">${lesson.title}</span>
    </div>`;
}

function renderVisualEditorLesson(courseId, lessonId) {
    // Save current before switching
    if (visualEditorLessonId && visualEditorLessonId !== lessonId && visualEditorQuill) {
        persistVisualEditorChanges(false);
    }

    visualEditorCourseId = courseId;
    visualEditorLessonId = lessonId;
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    const lesson = course?.lessons.find(l => l.id === lessonId);
    if (!lesson) return;

    // Update sidebar active state
    renderVisualEditorSidebar(course);
    visualEditorQuizQuestions = lesson.quiz ? JSON.parse(JSON.stringify(lesson.quiz)) : [];

    const content = document.getElementById('visualEditorContent');
    content.innerHTML = `
        <div class="lesson-view-content">

            <!-- Editable title -->
            <div class="visual-edit-block">
                <div class="visual-edit-label">Lesson title</div>
                <h3 class="lesson-view-title" contenteditable="true" id="veTitle"
                    style="outline:none;border-bottom:2px dashed #c7d2fe;padding-bottom:4px;"
                    >${lesson.title}</h3>
            </div>

            <!-- Section tag -->
            <div class="visual-edit-block" style="margin-bottom:16px;">
                <div class="visual-edit-label">Section / chapter <span style="font-weight:400;">(optional)</span></div>
                <input id="veSection" type="text" value="${escapeAttr(lesson.section || '')}"
                    placeholder="e.g. BASICS"
                    style="font-size:12px;padding:6px 10px;border:1px dashed #c7d2fe;border-radius:var(--radius-sm);background:var(--bg-secondary);width:100%;max-width:300px;">
            </div>

            <!-- Video -->
            <div class="visual-edit-block">
                <div class="visual-edit-label">Video link (YouTube or Google Drive) <span style="font-weight:400;">(optional)</span></div>
                <input id="veVideoUrl" type="url" value="${escapeAttr(lesson.videoUrl || '')}"
                    placeholder="YouTube or Google Drive link"
                    oninput="updateVideoPreview(this.value)"
                    style="font-size:13px;padding:8px 12px;border:1px dashed #c7d2fe;border-radius:var(--radius-sm);background:var(--bg-secondary);width:100%;margin-bottom:10px;">
                <div id="veVideoPreview">
                    ${lesson.videoUrl ? `<div class="lesson-video-wrapper"><iframe src="${videoToEmbed(lesson.videoUrl)}" frameborder="0" allowfullscreen allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>` : ''}
                </div>
            </div>

            <!-- Content / notes (Quill) -->
            <div class="visual-edit-block">
                <div class="visual-edit-label">Lesson notes</div>
                <div id="veQuillContainer" style="border:1px dashed #c7d2fe;border-radius:var(--radius-md);overflow:hidden;min-height:160px;"></div>
            </div>

            <!-- Audio -->
            <div class="visual-edit-block">
                <div class="visual-edit-label">Audio URL <span style="font-weight:400;">(optional — mp3/wav)</span></div>
                <input id="veAudioUrl" type="url" value="${escapeAttr(lesson.audioUrl || '')}"
                    placeholder="https://..."
                    oninput="updateAudioPreview(this.value)"
                    style="font-size:13px;padding:8px 12px;border:1px dashed #c7d2fe;border-radius:var(--radius-sm);background:var(--bg-secondary);width:100%;margin-bottom:10px;">
                <div id="veAudioPreview">
                    ${lesson.audioUrl ? `<div class="lesson-audio-section"><h4><i class="fas fa-headphones"></i> Listen</h4><audio controls src="${lesson.audioUrl}" style="width:100%;margin-top:8px;"></audio></div>` : ''}
                </div>
            </div>

            <!-- Quiz -->
            <div class="visual-edit-block">
                <div class="visual-edit-label" style="display:flex;justify-content:space-between;align-items:center;">
                    <span>Quiz questions</span>
                    <button onclick="addVisualQuizQuestion()" class="admin-btn small primary"><i class="fas fa-plus"></i> Add question</button>
                </div>
                <div id="veQuizContainer"></div>
            </div>

            <!-- Delete lesson -->
            <div style="margin-top:24px;padding-top:20px;border-top:1px solid var(--border-light);">
                <button onclick="deleteLessonVisual('${courseId}','${lessonId}')" class="admin-btn danger" style="font-size:12px;">
                    <i class="fas fa-trash"></i> Delete this lesson
                </button>
            </div>
        </div>`;

    // Init Quill
    setTimeout(() => {
        if (visualEditorQuill) visualEditorQuill = null;
        document.getElementById('veQuillContainer').innerHTML = '';
        visualEditorQuill = new Quill('#veQuillContainer', {
            theme: 'snow',
            modules: {
                toolbar: {
                    container: [
                        [{ header: [1,2,3,false] }],
                        ['bold','italic','strike','code'],
                        [{ list:'ordered' },{ list:'bullet' }],
                        ['blockquote'],['link'],['hr'],['clean']
                    ],
                    handlers: {
                        hr: function() {
                            const r = this.quill.getSelection(true);
                            this.quill.insertText(r.index,'\n','user');
                            this.quill.insertEmbed(r.index+1,'divider',true,'user');
                            this.quill.setSelection(r.index+2,'silent');
                        }
                    }
                }
            }
        });
        if (lesson.content) {
            visualEditorQuill.clipboard.dangerouslyPasteHTML(0, lesson.content);
            visualEditorQuill._originalContent = lesson.content;
            visualEditorQuill._changed = false;
        }
        visualEditorQuill.on('text-change', () => { visualEditorQuill._changed = true; });
        renderVisualQuiz();
    }, 60);
}

function updateVideoPreview(url) {
    const embed = videoToEmbed(url);
    document.getElementById('veVideoPreview').innerHTML = embed
        ? `<div class="lesson-video-wrapper"><iframe src="${embed}" frameborder="0" allowfullscreen allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"></iframe></div>`
        : '';
}

function updateAudioPreview(url) {
    document.getElementById('veAudioPreview').innerHTML = url
        ? `<div class="lesson-audio-section"><h4><i class="fas fa-headphones"></i> Listen</h4><audio controls src="${url}" style="width:100%;margin-top:8px;"></audio></div>`
        : '';
}

function renderVisualQuiz() {
    const container = document.getElementById('veQuizContainer');
    if (!container) return;
    if (visualEditorQuizQuestions.length === 0) {
        container.innerHTML = '<p style="font-size:13px;color:var(--text-secondary);padding:12px 0;">No quiz questions yet.</p>';
        return;
    }
    container.innerHTML = visualEditorQuizQuestions.map((q, qi) => `
        <div class="quiz-q-editor" style="margin-bottom:12px;">
            <div style="display:flex;justify-content:space-between;margin-bottom:8px;">
                <label style="font-size:12px;font-weight:600;">Question ${qi + 1}</label>
                <button class="admin-btn small danger" onclick="visualEditorQuizQuestions.splice(${qi},1);renderVisualQuiz()"><i class="fas fa-trash"></i></button>
            </div>
            <input type="text" value="${escapeAttr(q.question)}" oninput="visualEditorQuizQuestions[${qi}].question=this.value"
                placeholder="Question text..." style="width:100%;margin-bottom:8px;">
            ${q.options.map((opt, oi) => `
                <div class="quiz-option-editor">
                    <input type="radio" name="vq_correct_${qi}" ${q.correct===oi?'checked':''} onchange="visualEditorQuizQuestions[${qi}].correct=${oi}" title="Correct answer">
                    <input type="text" value="${escapeAttr(opt)}" oninput="visualEditorQuizQuestions[${qi}].options[${oi}]=this.value" placeholder="Option ${String.fromCharCode(65+oi)}">
                </div>${quizWhyInput('visualEditorQuizQuestions', qi, oi, q)}`).join('')}
            ${quizExplanationInput('visualEditorQuizQuestions', qi, q)}
            <p style="font-size:11px;color:var(--text-secondary);margin-top:4px;">Select the radio button next to the correct answer</p>
        </div>`).join('');
}

function addVisualQuizQuestion() {
    visualEditorQuizQuestions.push({ question: '', options: ['','','',''], correct: 0 });
    renderVisualQuiz();
}

function addNewLessonVisual(courseId) {
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (!course) return;
    const newLesson = { id: 'lesson-' + Date.now(), section: '', title: 'New Lesson', videoUrl: '', content: '', audioUrl: '', quiz: [] };
    course.lessons.push(newLesson);
    saveCourses(courses);
    openVisualEditor(courseId, newLesson.id);
}

function deleteLessonVisual(courseId, lessonId) {
    if (!confirm('Delete this lesson? This cannot be undone.')) return;
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (course) course.lessons = course.lessons.filter(l => l.id !== lessonId);
    saveCourses(courses);
    const nextLesson = course?.lessons[0]?.id || null;
    if (nextLesson) { renderVisualEditorLesson(courseId, nextLesson); }
    else { closeVisualEditor(); }
}

function persistVisualEditorChanges(showToast = true) {
    if (!visualEditorCourseId || !visualEditorLessonId) return;
    const courses = getCourses();
    const course = courses.find(c => c.id === visualEditorCourseId);
    const lesson = course?.lessons.find(l => l.id === visualEditorLessonId);
    if (!lesson) return;

    lesson.title = document.getElementById('veTitle')?.innerText?.trim() || lesson.title;
    lesson.section = document.getElementById('veSection')?.value?.trim() || '';
    lesson.videoUrl = document.getElementById('veVideoUrl')?.value?.trim() || '';
    lesson.audioUrl = document.getElementById('veAudioUrl')?.value?.trim() || '';
    lesson.content = (visualEditorQuill?._changed) ? visualEditorQuill.root.innerHTML : (visualEditorQuill?._originalContent || lesson.content);
    lesson.quiz = visualEditorQuizQuestions.filter(q => q.question.trim());

    saveCourses(courses);
    if (showToast) showImportSuccess('Lesson saved!');
}

function saveVisualLesson() {
    persistVisualEditorChanges(true);
    renderVisualEditorSidebar(getCourses().find(c => c.id === visualEditorCourseId));
}

function openLessonEditor(courseId, lessonId) {
    editingLessonCourseId = courseId;
    editingLessonId = lessonId;
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    const lesson = lessonId && course ? course.lessons.find(l => l.id === lessonId) : null;

    document.getElementById('lessonEditorTitle').textContent = lesson ? 'Edit Lesson' : 'New Lesson';
    document.getElementById('editLessonSection').value = lesson ? (lesson.section || '') : '';
    document.getElementById('editLessonTitle').value = lesson ? lesson.title : '';
    document.getElementById('editLessonVideo').value = lesson ? lesson.videoUrl : '';
    document.getElementById('editLessonAudio').value = lesson ? lesson.audioUrl : '';

    pendingQuizQuestions = lesson && lesson.quiz ? JSON.parse(JSON.stringify(lesson.quiz)) : [];
    renderQuizEditor();

    document.getElementById('lessonEditorModal').classList.remove('hidden');

    // Destroy previous Quill instance completely before creating a new one
    setTimeout(() => {
        const editorContainer = document.getElementById('quillEditor');
        // Remove any existing Quill toolbar sibling
        const modal = editorContainer.closest('.admin-modal-content');
        modal.querySelectorAll('.ql-toolbar').forEach(el => el.remove());
        editorContainer.innerHTML = '';
        editorContainer.className = '';

        quillInstance = new Quill('#quillEditor', {
            theme: 'snow',
            modules: {
                toolbar: {
                    container: [
                        [{ header: [1, 2, 3, false] }],
                        ['bold', 'italic', 'strike', 'code'],
                        [{ list: 'ordered' }, { list: 'bullet' }],
                        ['blockquote', 'code-block'],
                        ['link', 'image'],
                        ['hr'],
                        ['clean']
                    ],
                    handlers: {
                        hr: function() {
                            const range = this.quill.getSelection(true);
                            this.quill.insertText(range.index, '\n', 'user');
                            this.quill.insertEmbed(range.index + 1, 'divider', true, 'user');
                            this.quill.setSelection(range.index + 2, 'silent');
                        }
                    }
                }
            }
        });
        if (lesson && lesson.content) {
            quillInstance.clipboard.dangerouslyPasteHTML(0, lesson.content);
            quillInstance._originalContent = lesson.content;
            quillInstance._changed = false;
        }
        quillInstance.on('text-change', () => { quillInstance._changed = true; });
    }, 50);
}

function closeLessonEditor() {
    document.getElementById('lessonEditorModal').classList.add('hidden');
    editingLessonId = null;
    editingLessonCourseId = null;
}

function renderQuizEditor() {
    const container = document.getElementById('quizQuestionsEditor');
    if (pendingQuizQuestions.length === 0) {
        container.innerHTML = `<p style="color:var(--text-secondary);font-size:13px;margin-bottom:8px;">No questions yet. Click "Add Question" to start building a quiz.</p>`;
        return;
    }
    container.innerHTML = pendingQuizQuestions.map((q, qi) => `
        <div class="quiz-q-editor">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                <label style="font-weight:600;font-size:13px;">Question ${qi + 1}</label>
                <button type="button" class="admin-btn small danger" onclick="removeQuizQuestion(${qi})">
                    <i class="fas fa-trash"></i>
                </button>
            </div>
            <input type="text" value="${escapeAttr(q.question)}" oninput="pendingQuizQuestions[${qi}].question=this.value" placeholder="Enter question...">
            ${q.options.map((opt, oi) => `
                <div class="quiz-option-editor">
                    <input type="radio" name="correct_${qi}" ${q.correct === oi ? 'checked' : ''}
                        onchange="pendingQuizQuestions[${qi}].correct=${oi}" title="Mark as correct answer">
                    <input type="text" value="${escapeAttr(opt)}" oninput="pendingQuizQuestions[${qi}].options[${oi}]=this.value" placeholder="Option ${String.fromCharCode(65 + oi)}">
                </div>${quizWhyInput('pendingQuizQuestions', qi, oi, q)}
            `).join('')}
            ${quizExplanationInput('pendingQuizQuestions', qi, q)}
            <p style="font-size:11px;color:var(--text-secondary);">Select the radio button next to the correct answer</p>
        </div>
    `).join('');
}

function escapeAttr(str) {
    return (str || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function addQuizQuestion() {
    pendingQuizQuestions.push({ question: '', options: ['', '', '', ''], correct: 0 });
    renderQuizEditor();
}

function removeQuizQuestion(qi) {
    pendingQuizQuestions.splice(qi, 1);
    renderQuizEditor();
}

function saveLessonEdit() {
    const section = document.getElementById('editLessonSection').value.trim();
    const title = document.getElementById('editLessonTitle').value.trim();
    const videoUrl = document.getElementById('editLessonVideo').value.trim();
    const content = (quillInstance?._changed) ? quillInstance.root.innerHTML : (quillInstance?._originalContent || '');
    const audioUrl = document.getElementById('editLessonAudio').value.trim();
    if (!title) { alert('Please enter a lesson title.'); return; }

    const quiz = pendingQuizQuestions.filter(q => q.question.trim());

    const courses = getCourses();
    const course = courses.find(c => c.id === editingLessonCourseId);
    if (!course) return;

    if (editingLessonId) {
        const lesson = course.lessons.find(l => l.id === editingLessonId);
        if (lesson) { lesson.section = section; lesson.title = title; lesson.videoUrl = videoUrl; lesson.content = content; lesson.audioUrl = audioUrl; lesson.quiz = quiz; }
    } else {
        course.lessons.push({ id: 'lesson-' + Date.now(), section, title, videoUrl, content, audioUrl, quiz });
    }

    saveCourses(courses);
    closeLessonEditor();
    renderAdminCourseList();
}

function deleteLesson(courseId, lessonId) {
    if (!confirm('Delete this lesson? This cannot be undone.')) return;
    const courses = getCourses();
    const course = courses.find(c => c.id === courseId);
    if (course) course.lessons = course.lessons.filter(l => l.id !== lessonId);
    saveCourses(courses);
    renderAdminCourseList();
}

// ============================================================
// STUDENTS DASHBOARD
// ============================================================

// Admin functions know who is asking from the signed-in admin's token (see supabase/admin_auth.sql). Everyone else
// (and the anonymous catalog calls) keeps using the public key. `token` forces a specific token.
async function sbRpc(funcName, params, token, retried) {
    const bearer = token || ((currentUser && currentUser.isAdmin && _accessToken) ? _accessToken : SUPABASE_KEY);
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${funcName}`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'apikey': SUPABASE_KEY,
            'Authorization': 'Bearer ' + bearer
        },
        body: JSON.stringify(params)
    });
    // An admin token that expired mid-session: renew it once and repeat the call.
    if (r.status === 401 && !token && !retried && bearer !== SUPABASE_KEY && currentUser?.isAdmin) {
        const s = sbLoadSession();
        if (s && s.refresh_token) {
            const renewed = await sbRefreshSession(s.refresh_token);
            if (renewed && renewed.access_token) return sbRpc(funcName, params, undefined, true);
        }
    }
    // Void/upsert-style RPCs (e.g. save_courses_admin) succeed with a 204 and no
    // body — r.json() throws on an empty body, so only parse when there's content.
    const text = await r.text();
    return text ? JSON.parse(text) : (r.ok ? null : { code: r.status, message: r.statusText });
}

async function saveStudentProfile(userId) {
    const driveFolder = document.getElementById(`drive_${userId}`)?.value.trim() || '';
    const type = document.getElementById(`type_${userId}`)?.value || 'spanish';
    const thisWeek = document.getElementById(`thisweek_${userId}`)?.value.trim() || '';
    const email = document.getElementById(`email_${userId}`)?.value.trim() || '';
    const phone = document.getElementById(`phone_${userId}`)?.value.trim() || '';
    const btn = document.querySelector(`button[onclick="saveStudentProfile('${userId}')"]`);
    const originalText = btn ? btn.innerHTML : '';
    if (btn) { btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...'; btn.disabled = true; }

    const result = await sbRpc('admin_update_profile', {
        admin_secret: ADMIN_SECRET,
        p_id: userId,
        p_drive_folder: driveFolder,
        p_type: type,
        p_this_week: thisWeek,
        p_email: email,
        p_phone: phone
    });
    const failed = result && typeof result === 'object' && !Array.isArray(result) && result.message;

    if (btn) {
        btn.disabled = false;
        if (!failed) {
            // Update cache so Preview reflects the latest saved data
            if (_studentCache[userId]) {
                _studentCache[userId].drive_folder = driveFolder;
                _studentCache[userId].type = type;
                _studentCache[userId].this_week = thisWeek;
                _studentCache[userId].email = email;
                _studentCache[userId].phone = phone;
            }
            btn.innerHTML = '<i class="fas fa-check"></i> Saved!';
            btn.style.background = '#22c55e';
            btn.style.color = 'white';
            setTimeout(() => { btn.innerHTML = originalText; btn.style.background = ''; btn.style.color = ''; }, 2500);
        } else {
            btn.innerHTML = '<i class="fas fa-times"></i> Failed';
            alert('Save failed: ' + result.message);
            setTimeout(() => { btn.innerHTML = originalText; }, 2500);
        }
    }
}

async function loadAdminStudents() {
    const container = document.getElementById('adminStudentList');
    container.innerHTML = '<p style="color:var(--text-secondary);">Loading...</p>';

    try {
        // Query profiles via the admin-gated RPC (direct table access is
        // locked down by RLS to "own row only" now)
        const profiles = await sbRpc('admin_list_profiles', { admin_secret: ADMIN_SECRET });

        // Supabase returns an error object if something's wrong
        if (!Array.isArray(profiles)) {
            container.innerHTML = `<p style="color:#dc2626;">Could not load students. Supabase error: ${JSON.stringify(profiles)}</p>`;
            return;
        }

        // Each portal lists only its own students (the cache below keeps everyone, for Preview).
        const portalProfiles = profiles.filter(s => (s.type || 'spanish') === activePortal());
        if (portalProfiles.length === 0) {
            container.innerHTML = `<p style="color:var(--text-secondary);">No ${activePortal() === 'music' ? 'music' : 'Spanish'} students signed up yet.</p>`;
            return;
        }

        // Query insights (non-critical, ignore if fails)
        let insights = [];
        try {
            const insightsData = await sbRpc('get_all_insights_admin', { admin_secret: ADMIN_SECRET });
            if (Array.isArray(insightsData)) insights = insightsData;
        } catch(e) {}

        const insightMap = {};
        insights.forEach(i => { insightMap[i.user_id] = i; });

        // Cache all student data for preview
        _studentCache = {};
        profiles.forEach(s => { _studentCache[s.id] = s; });

        container.innerHTML = portalProfiles.map(student => {
            const insight = insightMap[student.id];
            const hasInsight = insight && insight.insight_text;
            const preview = hasInsight ? insight.insight_text.slice(0, 120) + '...' : '';
            const date = hasInsight ? new Date(insight.generated_at).toLocaleDateString() : '';
            const driveVal = (student.drive_folder || '').replace(/"/g, '&quot;');
            const thisWeekVal = (student.this_week || '').replace(/"/g, '&quot;').replace(/</g, '&lt;');
            const emailVal = (student.email || '').replace(/"/g, '&quot;');
            const phoneVal = (student.phone || '').replace(/"/g, '&quot;');

            return `
            <details class="admin-student-card" id="stu_${escapeHtml(String(student.id))}" data-name="${escapeHtml(String(student.name || '').toLowerCase())}">
                <summary>
                    <span class="stu-name">${escapeHtml(String(student.name || 'Unknown'))}</span>
                    <span class="stu-meta">${student.type === 'music' ? '🎵 Music' : '🗣️ Spanish'} · ${driveLinkFor(student.drive_folder)
                        ? `<a href="${escapeHtml(driveLinkFor(student.drive_folder))}" target="_blank" rel="noopener" onclick="event.stopPropagation()">notes ↗</a>`
                        : '<span class="stu-warn">no notes link</span>'}${student.email ? '' : ' · <span class="stu-warn">no email</span>'}</span>
                    <button type="button" class="admin-btn small stu-viewas" onclick="event.preventDefault();event.stopPropagation();enterStudentView('${escapeHtml(String(student.id))}')"><i class="fas fa-eye"></i> View as</button>
                </summary>
                <div class="stu-body">
                <p style="font-size:12px;color:var(--text-secondary);margin-bottom:14px;">joined ${new Date(student.created_at).toLocaleDateString()}</p>

                <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
                    <div>
                        <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Email</label>
                        <input type="email" id="email_${student.id}" value="${emailVal}" placeholder="student@email.com"
                            style="width:100%;font-size:12px;padding:6px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);">
                    </div>
                    <div>
                        <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Phone</label>
                        <input type="tel" id="phone_${student.id}" value="${phoneVal}" placeholder="+1 234 567 8900"
                            style="width:100%;font-size:12px;padding:6px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);">
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:80px 1fr;gap:8px;align-items:center;margin-bottom:8px;">
                    <div>
                        <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Type</label>
                        <select id="type_${student.id}" style="width:100%;font-size:12px;padding:6px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);">
                            <option value="spanish" ${student.type==='spanish'?'selected':''}>Spanish</option>
                            <option value="music" ${student.type==='music'?'selected':''}>Music</option>
                        </select>
                    </div>
                    <div>
                        <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">Google Drive Folder ${driveLinkFor(student.drive_folder) ? `<a href="${escapeHtml(driveLinkFor(student.drive_folder))}" target="_blank" rel="noopener" style="font-weight:500;margin-left:6px;">open ↗</a>` : ''}</label>
                        <input type="url" id="drive_${student.id}" value="${driveVal}" placeholder="https://drive.google.com/drive/folders/..."
                            style="width:100%;font-size:12px;padding:6px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);">
                    </div>
                </div>

                <div style="margin-bottom:14px;">
                    <label style="font-size:11px;font-weight:600;display:block;margin-bottom:3px;">📌 This Week</label>
                    <textarea id="thisweek_${student.id}" placeholder="What should this student focus on this week? Homework, tips, next steps..."
                        style="width:100%;font-size:12px;padding:8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);resize:vertical;min-height:70px;line-height:1.5;">${thisWeekVal}</textarea>
                </div>

                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    <button class="admin-btn small primary" onclick="saveStudentProfile('${student.id}')"><i class="fas fa-save"></i> Save</button>
                    <button class="admin-btn small" onclick="previewAsSpecificStudent('${student.id}')"><i class="fas fa-eye"></i> Preview</button>
                    <button class="admin-btn small" onclick="notifyStudentByEmail('${student.id}')" style="background:#f0fdf4;border-color:#86efac;color:#166534;"><i class="fas fa-envelope"></i> Notify via Email</button>
                </div>
                ${hasInsight ? `<p style="font-size:12px;color:var(--text-secondary);margin-top:10px;">${preview} (${date})</p>` : ''}
                </div>
            </details>`;
        }).join('');
        if (portalProfiles.length > 6) {
            container.insertAdjacentHTML('afterbegin', `<input type="search" id="adminStudentSearch" placeholder="Search ${portalProfiles.length} students…" autocomplete="off"
                style="width:100%;margin-bottom:16px;padding:10px 14px;font-size:14px;font-family:inherit;border:1px solid var(--border-color);border-radius:var(--radius-md);background:#fff;">`);
            document.getElementById('adminStudentSearch').addEventListener('input', e => {
                const q = e.target.value.trim().toLowerCase();
                container.querySelectorAll('.admin-student-card[data-name]').forEach(c => { c.style.display = !q || c.dataset.name.includes(q) ? '' : 'none'; });
            });
        }
    } catch(e) {
        container.innerHTML = `<p style="color:#dc2626;">Error loading students: ${escapeHtml(String(e.message))}</p>`;
    }
}

function notifyStudentByEmail(studentId) {
    const email = document.getElementById('email_' + studentId)?.value.trim() || '';
    const name = _studentCache[studentId]?.name || 'there';
    const thisWeek = document.getElementById('thisweek_' + studentId)?.value.trim() || '';
    if (!email) {
        alert('Add this student\'s email address first, then click Notify via Email.');
        return;
    }
    if (!thisWeek) {
        alert('Write a "This Week" message first, then click Notify via Email.');
        return;
    }
    const subject = encodeURIComponent('This week from Aaron — ' + new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric' }));
    const body = encodeURIComponent(
        'Hi ' + name + ',\n\n' +
        thisWeek + '\n\n' +
        'You can find your full course and materials at:\nhttps://aaron-learning.com\n\n' +
        'See you soon,\nAaron'
    );
    window.open('mailto:' + email + '?subject=' + subject + '&body=' + body);
}

async function generateInsightForStudent(userId, studentName) {
    const apiKey = localStorage.getItem('anthropicApiKey');
    if (!apiKey) { alert('Add your Anthropic API key in Settings first.'); return; }

    showImportSuccess(`Generating insights for ${studentName}...`);

    // Fetch conversations for this student
    const conversations = await sbRpc('get_all_conversations_admin', {
        admin_secret: ADMIN_SECRET,
        p_user_id: userId
    });

    if (!Array.isArray(conversations) || conversations.length < 2) {
        alert(`${studentName} hasn't had enough AI practice conversations yet.`);
        return;
    }

    // Fetch existing insight (if any) for cumulative analysis
    const existingInsights = await sbRpc('get_all_insights_admin', { admin_secret: ADMIN_SECRET });
    const existing = Array.isArray(existingInsights)
        ? existingInsights.find(i => i.user_id === userId)
        : null;

    // Build conversation text
    const convText = conversations
        .map(c => `${c.role === 'user' ? studentName : 'AI'}: ${c.content}`)
        .join('\n');

    const previousInsight = existing?.insight_text
        ? `Previous cumulative insight (build on this, don't repeat it):\n${existing.insight_text}\n\n`
        : '';

    const prompt = `You are helping a Spanish teacher named Aaron understand how his student ${studentName} is progressing with AI conversation practice.

${previousInsight}New conversation transcripts to analyse:
${convText}

Please provide a cumulative teacher's insight report that:
1. Identifies the student's TOP 3 recurring grammatical or vocabulary mistakes with specific examples from the conversations
2. Notes any patterns in what they struggle with vs. what they're improving on
3. Suggests 2-3 specific things Aaron could focus on in their next lesson
4. Gives an overall progress note (be honest but encouraging)

Format clearly with headers. Be specific — quote actual mistakes from the transcripts. Keep the total report under 400 words.`;

    try {
        const r = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
                'anthropic-dangerous-direct-browser-access': 'true'
            },
            body: JSON.stringify({
                model: 'claude-haiku-4-5-20251001',
                max_tokens: 600,
                messages: [{ role: 'user', content: prompt }]
            })
        });
        const data = await r.json();
        const insightText = data.content?.[0]?.text;
        if (!insightText) { alert('Could not generate insight. Check your API key.'); return; }

        // Save to Supabase
        await sbRpc('upsert_insight_admin', {
            admin_secret: ADMIN_SECRET,
            p_user_id: userId,
            p_insight: insightText,
            p_count: conversations.length
        });

        showImportSuccess(`Insights saved for ${studentName}!`);
        loadAdminStudents();

        // Show the result
        viewStudentInsightDirect(studentName, insightText, conversations.length);

    } catch(e) {
        alert('Error calling AI: ' + e.message);
    }
}

async function generateAllInsights() {
    const apiKey = localStorage.getItem('anthropicApiKey');
    if (!apiKey) { alert('Add your Anthropic API key in Settings first.'); return; }

    const profiles = await sbRpc('admin_list_profiles', { admin_secret: ADMIN_SECRET });
    if (!Array.isArray(profiles) || profiles.length === 0) { alert('No students yet.'); return; }

    for (const student of profiles) {
        await generateInsightForStudent(student.id, student.name);
    }
}

async function viewStudentInsight(userId, studentName) {
    const insights = await sbRpc('get_all_insights_admin', { admin_secret: ADMIN_SECRET });
    const insight = Array.isArray(insights) ? insights.find(i => i.user_id === userId) : null;
    if (!insight) return;
    viewStudentInsightDirect(studentName, insight.insight_text, insight.conversation_count);
}

function viewStudentInsightDirect(studentName, insightText, convCount) {
    document.getElementById('insightModalTitle').textContent = `${studentName} — AI Practice Insights`;
    document.getElementById('insightModalContent').innerHTML = `
        <p style="font-size:12px;color:var(--text-secondary);margin-bottom:16px;">${convCount} conversation turns analysed</p>
        <div style="font-size:14px;line-height:1.7;white-space:pre-wrap;">${insightText}</div>`;
    document.getElementById('studentInsightModal').classList.remove('hidden');
}

async function resetCoursesToDefaults() {
    if (!confirm('This will clear all saved course data and reload from defaults. Your videos will need to be re-added. Continue?')) return;
    localStorage.removeItem('coursesCatalog');
    // Delete from Supabase
    try {
        await fetch(`${SUPABASE_URL}/rest/v1/courses_catalog?id=eq.catalog`, {
            method: 'DELETE',
            headers: _headers(_accessToken || SUPABASE_KEY)
        });
    } catch(e) {}
    _coursesCache = JSON.parse(JSON.stringify(defaultCourses));
    document.getElementById('adminSettingsOverlay').classList.add('hidden');
    showImportSuccess('Reset complete — reload the page to see the defaults.');
}

// focusId (optional): open that student's card and scroll to it.
async function loadAdminStudentsOverlay(focusId) {
    document.getElementById('adminStudentsOverlay').classList.remove('hidden');
    await loadAdminStudents();
    const card = focusId && document.getElementById('stu_' + focusId);
    if (card) { card.open = true; card.scrollIntoView({ block: 'start' }); }
}

function openLessonPrep() {
    document.getElementById('lessonPrepOverlay').classList.remove('hidden');
    loadLessonPrep();
}

function openAdminCoursesOverlay() {
    document.getElementById('adminCoursesOverlay').classList.remove('hidden');
    renderAdminCourseList();
}

async function loadLessonPrep() {
    const container = document.getElementById('lessonPrepContent');
    container.innerHTML = '<p style="color:var(--text-secondary);">Loading summaries...</p>';
    try {
        const allRows = await sbRpc('admin_list_lesson_summaries', { admin_secret: ADMIN_SECRET });
        const rows = Array.isArray(allRows) ? allRows.slice(0, 30) : allRows;
        if (!rows || rows.length === 0) {
            container.innerHTML = `<div style="text-align:center;padding:48px;color:var(--text-secondary);">
                <i class="fas fa-brain" style="font-size:32px;margin-bottom:16px;display:block;opacity:0.3;"></i>
                <p>No lesson summaries yet.</p>
                <p style="font-size:13px;margin-top:8px;">The nightly agent will generate one after your next lesson.</p>
            </div>`;
            return;
        }
        const byStudent = {};
        rows.forEach(r => {
            if (!byStudent[r.student_name]) byStudent[r.student_name] = [];
            byStudent[r.student_name].push(r);
        });
        container.innerHTML = Object.entries(byStudent).map(([name, entries]) => {
            const latest = entries[0];
            const dateStr = new Date(latest.lesson_date + 'T12:00:00').toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' });
            const older = entries.slice(1, 3);
            return `
            <div style="background:#fff;border:1px solid var(--border-color);border-radius:var(--radius-lg);padding:24px;margin-bottom:16px;">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:16px;">
                    <div>
                        <h3 style="font-size:17px;font-weight:700;margin:0 0 4px;">${escapeHtml(String(name))}</h3>
                        <span style="font-size:12px;color:var(--text-secondary);">Last lesson: ${dateStr}</span>
                    </div>
                    <span style="background:#eff6ff;color:#2563eb;font-size:11px;font-weight:600;padding:4px 10px;border-radius:20px;">Latest</span>
                </div>
                <div style="margin-bottom:16px;">
                    <h4 style="font-size:13px;font-weight:700;color:var(--accent-color);text-transform:uppercase;letter-spacing:0.05em;margin-bottom:8px;"><i class="fas fa-chalkboard-teacher" style="margin-right:6px;"></i>Lesson Plan</h4>
                    <p style="font-size:14px;line-height:1.8;white-space:pre-wrap;font-family:inherit;">${latest.summary}</p>
                </div>
                ${latest.activities ? `<div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:var(--radius-md);padding:20px;margin-top:4px;">
                    <h4 style="font-size:13px;font-weight:700;color:#15803d;text-transform:uppercase;letter-spacing:0.05em;margin-bottom:8px;"><i class="fas fa-home" style="margin-right:6px;"></i>Homework</h4>
                    <p style="font-size:14px;line-height:1.8;white-space:pre-wrap;font-family:inherit;">${latest.activities}</p>
                </div>` : ''}
                ${older.length > 0 ? `<details style="margin-top:16px;">
                    <summary style="font-size:13px;color:var(--text-secondary);cursor:pointer;">Show previous summaries</summary>
                    ${older.map(o => {
                        const d = new Date(o.lesson_date + 'T12:00:00').toLocaleDateString('en-US', { month:'short', day:'numeric' });
                        return `<div style="margin-top:12px;padding-top:12px;border-top:1px solid var(--border-light);">
                            <p style="font-size:12px;color:var(--text-secondary);margin-bottom:6px;">${d}</p>
                            <p style="font-size:13px;line-height:1.6;white-space:pre-wrap;">${o.summary}</p>
                        </div>`;
                    }).join('')}
                </details>` : ''}
            </div>`;
        }).join('');
    } catch(e) {
        container.innerHTML = `<p style="color:#dc2626;">Error loading summaries. Make sure the lesson_summaries table exists in Supabase.</p>`;
    }
}

let _billingCache = [];

// sbRpc() resolves (doesn't throw) even on a PostgREST error — it just
// returns the parsed error body ({code, message, ...}). Billing writes are
// real money records, so every call site here checks the shape explicitly
// instead of trusting a resolved promise to mean success.
function _rpcErrorMessage(result) {
    return (result && !Array.isArray(result) && result.message) ? result.message : null;
}

function openBillingOverlay() {
    document.getElementById('adminBillingOverlay').classList.remove('hidden');
    loadAdminBilling();
}

async function loadAdminBilling() {
    const container = document.getElementById('adminBillingContent');
    container.innerHTML = '<p style="color:var(--text-secondary);">Loading...</p>';
    try {
        const [rows, profiles] = await Promise.all([
            sbRpc('admin_list_billing', { admin_secret: ADMIN_SECRET }),
            sbRpc('admin_list_profiles', { admin_secret: ADMIN_SECRET })
        ]);
        const rowsErr = _rpcErrorMessage(rows);
        if (rowsErr) throw new Error(rowsErr);
        _billingCache = Array.isArray(rows) ? rows : [];

        const nameSet = new Set((Array.isArray(profiles) ? profiles : []).map(p => p.name));
        _billingCache.forEach(r => nameSet.add(r.student_name));
        document.getElementById('billingStudentNames').innerHTML =
            Array.from(nameSet).sort().map(n => `<option value="${n}">`).join('');

        const outstanding = _billingCache
            .filter(r => r.status !== 'paid')
            .reduce((sum, r) => sum + Number(r.amount || 0), 0);
        document.getElementById('billingOutstandingTotal').textContent =
            outstanding > 0 ? `$${outstanding.toFixed(2)} outstanding` : 'Nothing outstanding';

        if (_billingCache.length === 0) {
            container.innerHTML = `<div style="text-align:center;padding:48px;color:var(--text-secondary);">
                <i class="fas fa-file-invoice-dollar" style="font-size:32px;margin-bottom:16px;display:block;opacity:0.3;"></i>
                <p>No charges logged yet. Click "Add Charge" to log the first one.</p>
            </div>`;
            return;
        }

        const byStudent = {};
        _billingCache.forEach(r => {
            if (!byStudent[r.student_name]) byStudent[r.student_name] = [];
            byStudent[r.student_name].push(r);
        });

        container.innerHTML = Object.entries(byStudent).map(([name, entries]) => {
            return `
            <div class="admin-course-card">
                <h3 style="font-size:16px;font-weight:700;margin:0 0 12px;">${escapeHtml(String(name))}</h3>
                ${entries.map(e => `
                    <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-top:1px solid var(--border-light);">
                        <div>
                            <div style="font-size:14px;font-weight:600;">${e.period_label || ''} — $${Number(e.amount).toFixed(2)}
                                <span style="font-size:11px;font-weight:600;margin-left:8px;padding:2px 8px;border-radius:20px;background:${e.status === 'paid' ? '#f0fdf4;color:#15803d' : '#fffbeb;color:#b45309'};">${e.status}</span>
                            </div>
                            <div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">${e.lesson_count || 0} lessons${e.lesson_dates ? ' — ' + e.lesson_dates : ''} · ${e.payment_method || ''}</div>
                            ${e.notes ? `<div style="font-size:12px;color:var(--text-secondary);margin-top:2px;">${e.notes}</div>` : ''}
                        </div>
                        <div style="display:flex;gap:8px;flex-shrink:0;">
                            ${e.status !== 'paid' ? `<button class="admin-btn small" onclick="markBillingPaid(${e.id})">Mark Paid</button>` : ''}
                            <button class="admin-btn small" onclick='openBillingEntryModal(${JSON.stringify(e)})'>Edit</button>
                            <button class="admin-btn small danger" onclick="deleteBillingEntry(${e.id})">Delete</button>
                        </div>
                    </div>
                `).join('')}
            </div>`;
        }).join('');
    } catch (e) {
        container.innerHTML = `<p style="color:#dc2626;">Error loading billing entries. Make sure billing_entries and the admin_*_billing RPCs exist in Supabase (see supabase/billing_setup.sql).</p>`;
    }
}

function openBillingEntryModal(entry) {
    document.getElementById('billingEntryModalTitle').textContent = entry ? 'Edit Charge' : 'Add Charge';
    document.getElementById('billingEntryId').value = entry ? entry.id : '';
    document.getElementById('billingStudentName').value = entry ? entry.student_name : '';
    document.getElementById('billingPeriodLabel').value = entry ? (entry.period_label || '') : '';
    document.getElementById('billingLessonDates').value = entry ? (entry.lesson_dates || '') : '';
    document.getElementById('billingLessonCount').value = entry ? (entry.lesson_count || '') : '';
    document.getElementById('billingAmount').value = entry ? entry.amount : '';
    document.getElementById('billingPaymentMethod').value = entry ? (entry.payment_method || 'PayPal') : 'PayPal';
    document.getElementById('billingStatus').value = entry ? entry.status : 'charged';
    document.getElementById('billingNotes').value = entry ? (entry.notes || '') : '';
    document.getElementById('billingSaveStatus').textContent = '';
    document.getElementById('billingEntryModal').classList.remove('hidden');
}

async function saveBillingEntry() {
    const statusEl = document.getElementById('billingSaveStatus');
    const idVal = document.getElementById('billingEntryId').value;
    const studentName = document.getElementById('billingStudentName').value.trim();
    const amount = parseFloat(document.getElementById('billingAmount').value);
    if (!studentName || isNaN(amount)) {
        statusEl.innerHTML = '<span style="color:#dc2626;">Student name and amount are required.</span>';
        return;
    }
    try {
        const result = await sbRpc('admin_upsert_billing_entry', {
            admin_secret: ADMIN_SECRET,
            p_id: idVal ? parseInt(idVal, 10) : null,
            p_student_name: studentName,
            p_period_label: document.getElementById('billingPeriodLabel').value.trim(),
            p_lesson_count: parseInt(document.getElementById('billingLessonCount').value, 10) || null,
            p_lesson_dates: document.getElementById('billingLessonDates').value.trim(),
            p_amount: amount,
            p_payment_method: document.getElementById('billingPaymentMethod').value,
            p_status: document.getElementById('billingStatus').value,
            p_notes: document.getElementById('billingNotes').value.trim()
        });
        const err = _rpcErrorMessage(result);
        if (err) throw new Error(err);
        document.getElementById('billingEntryModal').classList.add('hidden');
        loadAdminBilling();
    } catch (e) {
        statusEl.innerHTML = `<span style="color:#dc2626;">Failed to save (${e.message || 'unknown error'}). Check that the Supabase billing setup (supabase/billing_setup.sql) has been run.</span>`;
    }
}

async function markBillingPaid(id) {
    const result = await sbRpc('admin_mark_billing_paid', { admin_secret: ADMIN_SECRET, p_id: id });
    const err = _rpcErrorMessage(result);
    if (err) { alert('Failed to update: ' + err); return; }
    loadAdminBilling();
}

async function deleteBillingEntry(id) {
    if (!confirm('Delete this charge? This cannot be undone.')) return;
    const result = await sbRpc('admin_delete_billing_entry', { admin_secret: ADMIN_SECRET, p_id: id });
    const err = _rpcErrorMessage(result);
    if (err) { alert('Failed to delete: ' + err); return; }
    loadAdminBilling();
}

function openSettingsOverlay() {
    const savedKey = localStorage.getItem('anthropicApiKey');
    if (savedKey) {
        document.getElementById('anthropicKeyInput').value = savedKey;
        document.getElementById('apiKeyStatus').innerHTML = '<span style="color:#22c55e;"><i class="fas fa-check-circle"></i> API key saved</span>';
    }
    document.getElementById('adminSettingsOverlay').classList.remove('hidden');
}

// "Preview" now opens the student's page in this same tab (see enterStudentView), no new window.
function previewAsSpecificStudent(studentId) {
    enterStudentView(studentId);
}

// Generic subject preview — doesn't need a real registered student, just
// opens the portal as a synthetic student of the given type in a new tab.
function previewAsSubject(subject) {
    sessionStorage.setItem('adminPreviewStudent', JSON.stringify({
        id: 'preview-' + subject,
        name: subject === 'music' ? 'Preview (Music)' : 'Preview (Spanish)',
        type: subject,
        driveFolder: '',
        thisWeek: '',
        isPreview: true
    }));
    window.open(window.location.href.split('?')[0] + '?preview=1', '_blank');
}

// ============================================================
// RESOURCES EDITOR
// ============================================================
let pendingMovies = [];
let _studentCache = {}; // cache for student preview

// Get a validated TMDB key (prompts once, then reuses). Returns null if unavailable.
async function getValidTmdbKey() {
    let key = (localStorage.getItem('tmdbApiKey') || '').trim();
    if (!key) {
        key = (prompt('One-time setup: paste your free TMDB API key.\n\nGet it at themoviedb.org → Settings → API → "API Key (v3 auth)" (a long letters/numbers string). After this, pasting IMDb links just works.') || '').trim();
        if (!key) return null;
    }
    try {
        const test = await fetch(`https://api.themoviedb.org/3/movie/550?api_key=${key}`);
        if (!test.ok) {
            localStorage.removeItem('tmdbApiKey');
            const body = await test.json().catch(() => ({}));
            alert(`That TMDB key didn't work (${body.status_message || 'invalid key'}). Make sure it's the "API Key (v3 auth)", then try again.`);
            return null;
        }
    } catch(e) {
        alert('Could not reach TMDB. Check your connection and try again.');
        return null;
    }
    localStorage.setItem('tmdbApiKey', key);
    return key;
}

// Paste an IMDb link → auto-fill title, year, poster, and add it to the list.
async function addFromImdbLink() {
    const input = document.getElementById('imdbQuickAdd');
    const category = document.getElementById('imdbQuickCategory').value;
    const raw = (input.value || '').trim();
    if (!raw) return;

    // Extract the tt ID from any IMDb URL or a bare ID
    const m = raw.match(/(tt\d{6,9})/);
    if (!m) {
        alert('That doesn\'t look like an IMDb link. It should contain something like tt1234567.');
        return;
    }
    const imdbId = m[1];

    const key = await getValidTmdbKey();
    if (!key) return;

    const btn = document.querySelector('button[onclick="addFromImdbLink()"]');
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Looking up...';

    try {
        const r = await fetch(`https://api.themoviedb.org/3/find/${imdbId}?api_key=${key}&external_source=imdb_id`);
        const data = await r.json();
        const movie = (data.movie_results || [])[0];
        const tv = (data.tv_results || [])[0];
        const hit = movie || tv;

        if (!hit) {
            alert('Couldn\'t find that title on TMDB. You can add it manually instead.');
            btn.disabled = false; btn.innerHTML = orig;
            return;
        }

        const isTv = !!tv && !movie;
        const title = hit.title || hit.name || '';
        const dateStr = hit.release_date || hit.first_air_date || '';
        const year = dateStr ? parseInt(dateStr.slice(0,4)) : '';
        const poster = hit.poster_path ? `https://image.tmdb.org/t/p/w500${hit.poster_path}` : '';

        pendingMovies.push({
            title,
            year,
            director: '',
            type: isTv ? 'tv' : 'movie',
            poster,
            url: `https://www.imdb.com/title/${imdbId}/`,
            category
        });

        renderMovieEditorList();
        input.value = '';
        btn.disabled = false;
        btn.innerHTML = orig;
    } catch(e) {
        alert('Something went wrong looking that up: ' + e.message);
        btn.disabled = false; btn.innerHTML = orig;
    }
}

async function autoFetchPosters() {
    let tmdbKey = (localStorage.getItem('tmdbApiKey') || '').trim();

    // Always re-prompt if no key, and validate it before trusting it
    if (!tmdbKey) {
        tmdbKey = (prompt('Paste your free TMDB API key.\n\nGet one at themoviedb.org → Settings → API → "API Key (v3 auth)". It is a long string of letters and numbers.') || '').trim();
        if (!tmdbKey) return;
    }

    const btn = document.getElementById('autoFetchPostersBtn');
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Checking key...';

    // Validate the key with a known movie (Fight Club, id 550) before doing anything
    try {
        const test = await fetch(`https://api.themoviedb.org/3/movie/550?api_key=${tmdbKey}`);
        if (!test.ok) {
            const body = await test.json().catch(() => ({}));
            btn.disabled = false; btn.innerHTML = original;
            localStorage.removeItem('tmdbApiKey');
            alert(`That TMDB key didn't work (error ${test.status}: ${body.status_message || 'invalid key'}).\n\nMake sure you copied the "API Key (v3 auth)" — a long letter/number string, NOT the longer "Read Access Token". Try again.`);
            return;
        }
    } catch(e) {
        btn.disabled = false; btn.innerHTML = original;
        alert('Could not reach TMDB. Check your internet connection and try again.');
        return;
    }

    // Key works — save it
    localStorage.setItem('tmdbApiKey', tmdbKey);

    let found = 0;
    const missed = [];
    for (let i = 0; i < pendingMovies.length; i++) {
        const movie = pendingMovies[i];
        if (!movie.title) continue;
        btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${i+1}/${pendingMovies.length}...`;

        try {
            const type = movie.type === 'tv' ? 'tv' : 'movie';
            const yearParam = movie.year ? (type === 'tv' ? `&first_air_date_year=${movie.year}` : `&year=${movie.year}`) : '';
            const url = `https://api.themoviedb.org/3/search/${type}?api_key=${tmdbKey}&query=${encodeURIComponent(movie.title)}${yearParam}`;
            const r = await fetch(url);
            const data = await r.json();
            const hit = (data.results || []).find(x => x.poster_path);
            if (hit) {
                pendingMovies[i].poster = `https://image.tmdb.org/t/p/w500${hit.poster_path}`;
                found++;
            } else {
                missed.push(movie.title);
            }
        } catch(e) { missed.push(movie.title); }
        await new Promise(res => setTimeout(res, 200));
    }

    renderMovieEditorList();
    btn.disabled = false;
    btn.innerHTML = original;
    let msg = `Found posters for ${found} of ${pendingMovies.length} titles.`;
    if (missed.length) msg += `\n\nCouldn't find: ${missed.join(', ')}. You can upload those manually.`;
    msg += `\n\n⚠️ Click SAVE to keep these posters.`;
    alert(msg);
}

function handleMoviePosterUpload(index, input) {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 500000) {
        alert('Image too large. Please use an image under 500KB.');
        return;
    }
    const reader = new FileReader();
    reader.onload = (e) => {
        pendingMovies[index].poster = e.target.result;
        renderMovieEditorList();
    };
    reader.readAsDataURL(file);
}

// ── Resources Editor ──────────────────────────────────────────
let pendingSections = [];

function getYoutubeThumbnail(url) {
    const m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([^&\n?#]{8,})/);
    return m ? `https://img.youtube.com/vi/${m[1]}/mqdefault.jpg` : null;
}

function getLinkIcon(url) {
    if (/youtube\.com|youtu\.be/.test(url)) return 'fab fa-youtube';
    if (/instagram\.com/.test(url)) return 'fab fa-instagram';
    if (/spotify\.com/.test(url)) return 'fab fa-spotify';
    if (/twitter\.com|x\.com/.test(url)) return 'fab fa-twitter';
    if (/facebook\.com/.test(url)) return 'fab fa-facebook';
    if (/tiktok\.com/.test(url)) return 'fab fa-tiktok';
    return 'fas fa-link';
}

function switchResTab(tab) {
    const isSections = tab === 'sections';
    document.getElementById('resPanelSections').style.display = isSections ? '' : 'none';
    document.getElementById('resPanelMovies').style.display = isSections ? 'none' : '';
    document.getElementById('resTabSections').style.borderBottomColor = isSections ? 'var(--accent-color)' : 'transparent';
    document.getElementById('resTabSections').style.color = isSections ? 'var(--accent-color)' : 'var(--text-secondary)';
    document.getElementById('resTabMovies').style.borderBottomColor = isSections ? 'transparent' : 'var(--accent-color)';
    document.getElementById('resTabMovies').style.color = isSections ? 'var(--text-secondary)' : 'var(--accent-color)';
}

function openResourcesEditor() {
    if (activePortal() === 'music') {
        alert("The Music portal's Resources tab can't be edited from here yet — it is still the \"Coming Soon\" placeholder. (This editor changes the Spanish resources.)");
        return;
    }
    const resources = getResources();

    // Deep copy sections
    pendingSections = JSON.parse(JSON.stringify(resources.sections || []));

    // Flatten movies
    pendingMovies = [];
    (resources.mediaContent?.categories || []).forEach(cat => {
        cat.items.forEach(item => pendingMovies.push({ ...item, category: cat.name }));
    });

    renderResSections();
    renderMovieEditorList();

    document.getElementById('resourcesEditorModal').classList.remove('hidden');
    switchResTab('sections');

    document.getElementById('addMovieBtn').onclick = () => {
        pendingMovies.push({ title: '', year: new Date().getFullYear(), director: '', type: 'movie', poster: '', url: '', category: 'Deep / Dark but Amazing' });
        renderMovieEditorList();
    };
    document.getElementById('saveResourcesBtn').onclick = saveResourcesEdit;
    document.getElementById('closeResourcesBtn').onclick = () => document.getElementById('resourcesEditorModal').classList.add('hidden');
}

function addResSection() {
    pendingSections.push({ title: 'New Section', icon: 'fas fa-link', links: [] });
    renderResSections();
}

function addResLink(sectionIdx) {
    pendingSections[sectionIdx].links.push({ label: '', url: '', icon: 'fas fa-link' });
    renderResSections();
}

function removeResSection(sectionIdx) {
    if (!confirm('Remove this section and all its links?')) return;
    pendingSections.splice(sectionIdx, 1);
    renderResSections();
}

function removeResLink(sectionIdx, linkIdx) {
    pendingSections[sectionIdx].links.splice(linkIdx, 1);
    renderResSections();
}

function updateResLink(sectionIdx, linkIdx, field, value) {
    pendingSections[sectionIdx].links[linkIdx][field] = value;
    // Auto-detect icon from URL
    if (field === 'url') {
        pendingSections[sectionIdx].links[linkIdx].icon = getLinkIcon(value);
    }
    renderResSections();
}

function renderResSections() {
    const container = document.getElementById('resSectionList');
    if (pendingSections.length === 0) {
        container.innerHTML = '<p style="font-size:13px;color:var(--text-secondary);text-align:center;padding:24px;">No sections yet. Click "Add Section" to get started.</p>';
        return;
    }

    container.innerHTML = pendingSections.map((section, si) => `
        <div class="res-section-card">
            <div class="res-section-header">
                <i class="${section.icon || 'fas fa-link'}" style="color:var(--accent-color);font-size:13px;width:16px;text-align:center;flex-shrink:0;"></i>
                <input value="${escapeAttr(section.title)}"
                    oninput="pendingSections[${si}].title=this.value"
                    placeholder="Section title">
                <input value="${escapeAttr(section.icon || '')}"
                    oninput="pendingSections[${si}].icon=this.value;renderResSections()"
                    placeholder="fas fa-link"
                    style="width:130px;flex:none;font-size:11px;color:var(--text-secondary);border:1px solid var(--border-color);border-radius:4px;padding:3px 6px;background:#fff;">
                <button class="admin-btn small primary" onclick="addResLink(${si})" style="flex-shrink:0;white-space:nowrap;">
                    <i class="fas fa-plus"></i> Link
                </button>
                <button class="admin-btn small danger" onclick="removeResSection(${si})" style="flex-shrink:0;">
                    <i class="fas fa-trash"></i>
                </button>
            </div>

            <div class="res-links-list">
                ${section.links.length === 0
                    ? `<p style="font-size:12px;color:var(--text-light);padding:6px 0;">No links yet — click + Link above.</p>`
                    : section.links.map((link, li) => {
                        const thumb = getYoutubeThumbnail(link.url || '');
                        const autoIcon = getLinkIcon(link.url || '');
                        return `
                        <div class="res-link-row">
                            <div class="res-link-thumb">
                                ${thumb
                                    ? `<img src="${thumb}" alt="" onerror="this.parentElement.innerHTML='<span class=\\"no-thumb\\"><i class=\\"${autoIcon}\\" style=\\"font-size:14px;color:#9ca3af;\\"></i></span>'">`
                                    : `<span class="no-thumb"><i class="${autoIcon}" style="font-size:14px;color:#9ca3af;"></i></span>`}
                            </div>
                            <input class="res-link-input" value="${escapeAttr(link.label)}"
                                oninput="pendingSections[${si}].links[${li}].label=this.value"
                                placeholder="Label">
                            <input class="res-link-input" type="url" value="${escapeAttr(link.url || '')}"
                                onblur="updateResLink(${si},${li},'url',this.value)"
                                placeholder="https://...">
                            <button class="admin-btn small danger" onclick="removeResLink(${si},${li})" style="padding:4px 8px;">
                                <i class="fas fa-times"></i>
                            </button>
                        </div>`;
                    }).join('')}
            </div>
        </div>
    `).join('');
}

function saveResourcesEdit() {
    const resources = getResources();

    // Save sections
    resources.sections = pendingSections;

    // Rebuild movie categories
    const categoryMap = {};
    pendingMovies.forEach(movie => {
        const cat = movie.category || 'Other';
        if (!categoryMap[cat]) categoryMap[cat] = [];
        const { category, ...item } = movie;
        categoryMap[cat].push(item);
    });
    if (resources.mediaContent) {
        resources.mediaContent.categories = Object.entries(categoryMap).map(([name, items]) => ({ name, items }));
    }

    saveResources(resources);
    document.getElementById('resourcesEditorModal').classList.add('hidden');
    populateResources();
    showImportSuccess('Resources saved!');
}

function renderMovieEditorList() {
    const container = document.getElementById('movieEditorList');
    if (!container) return;
    if (pendingMovies.length === 0) {
        container.innerHTML = '<p style="font-size:13px;color:var(--text-secondary);text-align:center;padding:24px;">No films yet. Click + Add Film/Show.</p>';
        return;
    }
    container.innerHTML = pendingMovies.map((movie, i) => `
        <div class="admin-course-card" style="margin-bottom:10px;padding:14px;">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:8px;">
                <div class="form-group" style="margin:0;">
                    <label style="font-size:11px;">Title</label>
                    <input type="text" value="${escapeAttr(movie.title)}" oninput="pendingMovies[${i}].title=this.value" placeholder="Film title">
                </div>
                <div class="form-group" style="margin:0;">
                    <label style="font-size:11px;">Category</label>
                    <input type="text" value="${escapeAttr(movie.category || '')}" oninput="pendingMovies[${i}].category=this.value" placeholder="e.g. Deep / Dark but Amazing">
                </div>
                <div class="form-group" style="margin:0;">
                    <label style="font-size:11px;">Director</label>
                    <input type="text" value="${escapeAttr(movie.director || '')}" oninput="pendingMovies[${i}].director=this.value" placeholder="Director name">
                </div>
                <div class="form-group" style="margin:0;">
                    <label style="font-size:11px;">Year</label>
                    <input type="number" value="${movie.year || ''}" oninput="pendingMovies[${i}].year=parseInt(this.value)" placeholder="2024">
                </div>
            </div>
            <div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:end;">
                <div class="form-group" style="margin:0;">
                    <label style="font-size:11px;">IMDb / Link URL</label>
                    <input type="url" value="${escapeAttr(movie.url || '')}" oninput="pendingMovies[${i}].url=this.value" placeholder="https://www.imdb.com/title/...">
                </div>
                <div style="display:flex;gap:6px;align-items:center;">
                    <select oninput="pendingMovies[${i}].type=this.value" style="padding:7px 8px;border:1px solid var(--border-color);border-radius:var(--radius-sm);font-size:12px;">
                        <option value="movie" ${movie.type==='movie'?'selected':''}>Film</option>
                        <option value="tv" ${movie.type==='tv'?'selected':''}>TV</option>
                    </select>
                    <button class="admin-btn small danger" onclick="pendingMovies.splice(${i},1);renderMovieEditorList()"><i class="fas fa-trash"></i></button>
                </div>
            </div>
        </div>
    `).join('');
}

function openImportModal() {
    document.getElementById('importJsonInput').value = '';
    document.getElementById('importError').classList.add('hidden');
    document.getElementById('importModal').classList.remove('hidden');
    document.getElementById('doImportBtn').onclick = doImport;
    document.getElementById('closeImportBtn').onclick = () => document.getElementById('importModal').classList.add('hidden');
}

function doImport() {
    const raw = document.getElementById('importJsonInput').value.trim();
    const errEl = document.getElementById('importError');
    errEl.classList.add('hidden');

    let parsed;
    try {
        parsed = JSON.parse(raw);
    } catch(e) {
        errEl.textContent = 'Invalid JSON — check for missing commas, brackets, or quotes.';
        errEl.classList.remove('hidden');
        return;
    }

    const courses = getCourses();

    // Support three formats:
    // 1. Array of courses  → merge all
    // 2. Single course object (has .lessons) → merge one
    // 3. Lesson notes update (has .courseId + .lessonId + .content) → update one lesson

    if (Array.isArray(parsed)) {
        // Format 1: full courses array
        parsed.forEach(incomingCourse => mergeCourse(courses, incomingCourse));
        saveCourses(courses);
        document.getElementById('importModal').classList.add('hidden');
        renderAdminCourseList();
        showImportSuccess(`${parsed.length} course${parsed.length !== 1 ? 's' : ''} imported`);

    } else if (parsed.lessons !== undefined) {
        // Format 2: single course
        mergeCourse(courses, parsed);
        saveCourses(courses);
        document.getElementById('importModal').classList.add('hidden');
        renderAdminCourseList();
        showImportSuccess(`Course "${parsed.title}" imported`);

    } else if (parsed.courseId && parsed.lessonId && parsed.content !== undefined) {
        // Format 3: lesson notes update
        const course = courses.find(c => c.id === parsed.courseId);
        if (!course) {
            errEl.textContent = `Course ID "${parsed.courseId}" not found.`;
            errEl.classList.remove('hidden');
            return;
        }
        const lesson = course.lessons.find(l => l.id === parsed.lessonId);
        if (!lesson) {
            errEl.textContent = `Lesson ID "${parsed.lessonId}" not found in that course.`;
            errEl.classList.remove('hidden');
            return;
        }
        lesson.content = parsed.content;
        if (parsed.title) lesson.title = parsed.title;
        if (parsed.section !== undefined) lesson.section = parsed.section;
        if (parsed.videoUrl !== undefined) lesson.videoUrl = parsed.videoUrl;
        if (parsed.audioUrl !== undefined) lesson.audioUrl = parsed.audioUrl;
        if (parsed.quiz !== undefined) lesson.quiz = parsed.quiz;
        saveCourses(courses);
        document.getElementById('importModal').classList.add('hidden');
        renderAdminCourseList();
        showImportSuccess(`Lesson "${lesson.title}" updated`);

    } else {
        errEl.textContent = 'Unrecognised format. See the expected JSON structure in the docs.';
        errEl.classList.remove('hidden');
    }
}

function mergeCourse(courses, incomingCourse) {
    // Ensure required fields
    if (!incomingCourse.id) incomingCourse.id = 'course-' + Date.now();
    if (!incomingCourse.subject) incomingCourse.subject = 'spanish';
    if (!incomingCourse.lessons) incomingCourse.lessons = [];
    incomingCourse.lessons.forEach(l => { if (!l.id) l.id = 'lesson-' + Date.now() + Math.random(); });

    const existing = courses.find(c => c.id === incomingCourse.id);
    if (existing) {
        // Merge: update course fields and merge lessons
        Object.assign(existing, { ...incomingCourse, lessons: existing.lessons });
        incomingCourse.lessons.forEach(incomingLesson => {
            const existingLesson = existing.lessons.find(l => l.id === incomingLesson.id);
            if (existingLesson) {
                Object.assign(existingLesson, incomingLesson);
            } else {
                existing.lessons.push(incomingLesson);
            }
        });
    } else {
        courses.push(incomingCourse);
    }
}

function showImportSuccess(msg) {
    const banner = document.createElement('div');
    banner.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#22c55e;color:white;padding:12px 24px;border-radius:99px;font-size:14px;font-weight:500;z-index:9999;box-shadow:0 4px 12px rgba(0,0,0,0.15);';
    banner.innerHTML = `<i class="fas fa-check"></i> ${msg}`;
    document.body.appendChild(banner);
    setTimeout(() => banner.remove(), 3000);
}

function openExportModal() {
    const courses = getCourses();
    document.getElementById('exportJson').value = JSON.stringify(courses, null, 2);
    document.getElementById('exportModal').classList.remove('hidden');
}

function copyExportJson() {
    const ta = document.getElementById('exportJson');
    ta.select();
    document.execCommand('copy');
    const btn = document.getElementById('copyJsonBtn');
    btn.innerHTML = '<i class="fas fa-check"></i> Copied!';
    setTimeout(() => { btn.innerHTML = '<i class="fas fa-copy"></i> Copy to Clipboard'; }, 2000);
}

// Wire up courses tab back buttons (called after DOM is ready)
document.addEventListener('DOMContentLoaded', () => {
    const backToCourses = document.getElementById('backToCourses');
    if (backToCourses) backToCourses.addEventListener('click', () => {
        document.getElementById('coursePlayerView').classList.add('hidden');
        document.getElementById('courseListView').classList.remove('hidden');
        currentCourseId = null;
        currentLessonId = null;
        renderCourseList();
    });
});

// Render courses when tab is clicked
document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            if (btn.getAttribute('data-tab') === 'courses') {
                const listView = document.getElementById('courseListView');
                const playerView = document.getElementById('coursePlayerView');
                if (listView) listView.classList.remove('hidden');
                if (playerView) playerView.classList.add('hidden');
                renderCourseList();
            }
        });
    });
});

// ============================================================
// MOBILE NAVIGATION — a side menu on phones (the tab row stays on desktop)
// ============================================================
// On a phone the tab row used up a strip of the screen on every page and made Practice share its space. Below 640px the row is
// hidden and a menu button (☰) opens a drawer from the left instead; Practice then takes the whole screen. The drawer is built
// from the real tab buttons (whatever is visible for this student / the music portal / the admin), so it can never list a tab
// that doesn't exist, and choosing an item simply clicks that tab button. Accessibility: a modal dialog (focus moves in and is
// kept there, Escape / scrim / ✕ / swipe-left close it, focus goes back to the ☰ that opened it, the page behind is inert).
const navMQ = window.matchMedia('(max-width: 640px)');
let navOpener = null, navCloseTimer = null, navSwipe = null;

function navTabs() {
    return [...document.querySelectorAll('#tabNav .tab-btn')].filter(b => b.style.display !== 'none');
}
function navLabel(btn) {
    const short = btn.querySelector('.tab-short') || btn.querySelector('.tab-long');
    return (short ? short.textContent : btn.textContent).replace(/\s+/g, ' ').trim();
}

// Creates the drawer once. It lives on <body>, outside #mainApp, so the app can be made inert while it is open.
function navEnsure() {
    if (document.getElementById('navDrawer')) return;
    const scrim = document.createElement('div');
    scrim.id = 'navScrim'; scrim.className = 'nav-scrim'; scrim.hidden = true;
    const drawer = document.createElement('aside');
    drawer.id = 'navDrawer'; drawer.className = 'nav-drawer'; drawer.hidden = true;
    drawer.setAttribute('role', 'dialog'); drawer.setAttribute('aria-modal', 'true'); drawer.setAttribute('aria-label', 'Account');
    document.body.append(scrim, drawer);
    scrim.addEventListener('click', () => navClose());
    drawer.addEventListener('click', (e) => {
        const item = e.target.closest('[data-nav-tab]');
        if (item) { navGo(item.dataset.navTab); return; }
        if (e.target.closest('.nav-close')) navClose();
        else if (e.target.closest('[data-nav-book]')) { navClose(false); window.open('https://calendly.com/aaronsiebertsio/lesson', '_blank'); }
        else if (e.target.closest('[data-nav-logout]')) { navClose(false); document.getElementById('logoutBtn')?.click(); }
    });
    drawer.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        const f = [...drawer.querySelectorAll('button:not([disabled])')];
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    // swipe right to close (the drawer opens from the right)
    drawer.addEventListener('touchstart', (e) => { const t = e.touches[0]; navSwipe = { x: t.clientX, y: t.clientY }; }, { passive: true });
    drawer.addEventListener('touchmove', (e) => {
        if (!navSwipe) return;
        const t = e.touches[0];
        if (t.clientX - navSwipe.x > 60 && Math.abs(t.clientY - navSwipe.y) < 40) { navSwipe = null; navClose(); }
    }, { passive: true });
    drawer.addEventListener('touchend', () => { navSwipe = null; }, { passive: true });
}

function navRender() {
    const drawer = document.getElementById('navDrawer');
    if (!drawer) return;
    const active = document.querySelector('#tabNav .tab-btn.active');
    const items = navTabs().map(b => {
        const icon = (b.querySelector('i') || {}).className || 'fas fa-circle';
        const on = b === active;
        return `<button type="button" class="nav-item${on ? ' is-active' : ''}" data-nav-tab="${escapeAttr(b.dataset.tab)}"${on ? ' aria-current="page"' : ''}>
            <span class="nav-ico"><i class="${escapeAttr(icon)}"></i></span><span class="nav-txt">${escapeHtml(navLabel(b))}</span></button>`;
    }).join('');
    const name = (currentUser && currentUser.name) || '';
    const title = document.getElementById('portalTitle')?.textContent || 'Menu';
    const role = currentUser ? (currentUser.isAdmin ? 'Admin' : currentUser.type === 'music' ? 'Music student' : 'Spanish student') : '';
    const book = document.getElementById('bookLessonBtn')
        ? `<button type="button" class="nav-item" data-nav-book><span class="nav-ico"><i class="fas fa-calendar-plus"></i></span><span class="nav-txt">Book a lesson</span></button>` : '';
    drawer.innerHTML = `<div class="nav-head">
            <div class="nav-brand">${escapeHtml(title)}</div>
            <button type="button" class="nav-close" aria-label="Close menu"><i class="fas fa-xmark"></i></button>
        </div>
        <div class="nav-user"><span class="nav-avatar" aria-hidden="true">${escapeHtml((name.trim()[0] || '?').toUpperCase())}</span>
            <span class="nav-user-txt"><b>${escapeHtml(name || 'Welcome')}</b><small>${escapeHtml(role)}</small></span></div>
        <div class="nav-foot">${book}<button type="button" class="nav-item nav-logout" data-nav-logout><span class="nav-ico"><i class="fas fa-arrow-right-from-bracket"></i></span><span class="nav-txt">Log out</span></button></div>`;
    if (window.i18n && window.i18n.ensureToggles) window.i18n.ensureToggles();   // the EN | ES switch in the menu (the drawer is rebuilt every time it opens)
}

function navSetExpanded(on) {
    document.querySelectorAll('.nav-hamburger').forEach(b => b.setAttribute('aria-expanded', on ? 'true' : 'false'));
}

function navOpen(opener) {
    if (!navMQ.matches) return;
    navEnsure();
    navRender();
    clearTimeout(navCloseTimer);
    const drawer = document.getElementById('navDrawer'), scrim = document.getElementById('navScrim');
    navOpener = opener || document.activeElement;
    drawer.hidden = false; scrim.hidden = false;
    document.getElementById('mainApp').inert = true;
    document.getElementById('bookLessonBtn')?.setAttribute('inert', '');
    document.body.classList.add('nav-open');
    navSetExpanded(true);
    try { history.pushState({ navDrawer: true }, ''); navHistory = true; } catch (e) {}
    requestAnimationFrame(() => { drawer.classList.add('is-open'); scrim.classList.add('is-open'); });
    (drawer.querySelector('.nav-item.is-active') || drawer.querySelector('.nav-item'))?.focus({ preventScroll: true });
}

function navClose(restoreFocus, fromPop) {
    const drawer = document.getElementById('navDrawer'), scrim = document.getElementById('navScrim');
    if (!drawer || drawer.hidden || !document.body.classList.contains('nav-open')) return;
    if (navHistory && !fromPop) { navHistory = false; try { history.back(); } catch (e) {} }
    drawer.classList.remove('is-open'); scrim.classList.remove('is-open');
    document.getElementById('mainApp').inert = false;
    document.getElementById('bookLessonBtn')?.removeAttribute('inert');
    document.body.classList.remove('nav-open');
    navSetExpanded(false);
    clearTimeout(navCloseTimer);
    navCloseTimer = setTimeout(() => { drawer.hidden = true; scrim.hidden = true; }, 260);
    if (restoreFocus !== false && navOpener && document.contains(navOpener)) { try { navOpener.focus({ preventScroll: true }); } catch (e) {} }
}

function navGo(tab) {
    navClose(false);
    const btn = document.querySelector(`#tabNav .tab-btn[data-tab="${tab}"]`);
    if (btn) btn.click();
    window.scrollTo(0, 0);
}

// The account button (the student's initial): one in the page header, one in the practice header, one on the practice end screens. It opens the account
// menu (language, book a lesson, log out). Navigation itself is the Home screen, the "‹ Home" button and the tab row on wide screens.
function navInitial() { const n = (currentUser && currentUser.name || '').trim(); return n ? n[0].toUpperCase() : ''; }
function navPaintAvatar(b) { const i = navInitial(); b.innerHTML = i ? `<span class="nav-avatar-btn">${escapeHtml(i)}</span>` : '<span class="nav-avatar-btn"><i class="fas fa-user"></i></span>'; }
function navRefreshAvatars() { document.querySelectorAll('.nav-hamburger').forEach(navPaintAvatar); }
function navHamburger(extraClass) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'nav-hamburger' + (extraClass ? ' ' + extraClass : '');
    b.setAttribute('aria-label', 'Account menu'); b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
    navPaintAvatar(b);
    b.addEventListener('click', () => navOpen(b));
    return b;
}

function navInit() {
    const top = document.querySelector('#mainApp .header-top');
    if (top && !top.querySelector('.nav-hamburger')) top.append(navHamburger('nav-hamburger-header'));
    const recap = document.getElementById('aiRecapView');
    if (recap && !recap.querySelector('.nav-hamburger')) recap.prepend(navHamburger('nav-hamburger-recap'));
}
document.addEventListener('DOMContentLoaded', navInit);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('nav-open')) navClose(); });
navMQ.addEventListener('change', (e) => { if (!e.matches) navClose(false); });

// ============================================================
// START-UP SPLASH — no blank / login flash while a saved login is being restored
// ============================================================
(function () {
    // The splash is plain HTML in index.html (it must show before any script arrives); build it here only if it is missing.
    if (!document.getElementById('bootSplash')) {
        const splash = document.createElement('div');
        splash.id = 'bootSplash';
        splash.setAttribute('role', 'status');
        splash.setAttribute('aria-label', 'Loading');
        splash.innerHTML = '<i class="fas fa-graduation-cap" aria-hidden="true"></i><span class="boot-dots" aria-hidden="true"><i></i><i></i><i></i></span><p class="boot-slow" hidden>Taking longer than usual. Check your connection.<br><button type="button" onclick="location.reload()">Try again</button></p>';
        document.body.appendChild(splash);
    }
    // If start-up is still unfinished after 8 s, say so and offer a retry (never fall through to a blank page).
    setTimeout(() => { const slow = document.querySelector('#bootSplash .boot-slow'); if (slow) slow.hidden = false; }, 8000);
})();
function bootSplashHide() {
    const s = document.getElementById('bootSplash');
    if (!s) return;
    s.classList.add('is-out');
    setTimeout(() => s.remove(), 260);
}

// ---- menu: the Back button / back gesture closes it, and an edge swipe opens it in the installed app ----
// (In a normal Safari tab the left edge belongs to the browser's own back swipe, so the edge swipe is for the home-screen app only.)
let navHistory = false;   // true while the drawer owns a history entry
window.addEventListener('popstate', () => {
    if (navHistory) { navHistory = false; navClose(false, true); }
});
(function () {
    const standalone = () => navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    let s = null;
    document.addEventListener('touchstart', (e) => {
        const t = e.touches[0];
        s = (e.touches.length === 1 && t.clientX < 18 && standalone() && navMQ.matches && !document.body.classList.contains('nav-open')) ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true });
    document.addEventListener('touchmove', (e) => {
        if (!s) return;
        const t = e.touches[0];
        if (t.clientX - s.x > 56 && Math.abs(t.clientY - s.y) < 36) {
            s = null;
            if (!document.getElementById('mainApp').classList.contains('hidden') && !document.getElementById('aiSheet')) navOpen(document.querySelector('.nav-hamburger:not([hidden])'));
        }
    }, { passive: true });
    document.addEventListener('touchend', () => { s = null; }, { passive: true });
})();
