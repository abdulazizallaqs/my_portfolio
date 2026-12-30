import { NextResponse } from 'next/server'
import portfolioData from '@/data/portfolio.json'
import {
  knowledgeFrom,
  repairAnswer,
  reviewAnswer,
  REPAIR_WINDOW,
  REPAIR_GUARD_WORDS,
  type Review,
} from '@/lib/answer-review'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 30

/**
 * Provider selection.
 *
 * The assistant runs on Claude Haiku. Haiku is the right size for this job —
 * short, factual, persuasive answers about one person's record — and it is the
 * fastest model in the family, which matters because the visitor is waiting.
 *
 * Gemini is kept as an automatic fallback rather than deleted: if the site is
 * deployed before ANTHROPIC_API_KEY is set, the chat keeps working on the key
 * that is already there instead of going dark. Whichever key is present wins,
 * Anthropic first.
 */
type ProviderId = 'anthropic' | 'gemini'

const ANTHROPIC_BASE = process.env.ANTHROPIC_API_BASE || 'https://api.anthropic.com'
const GEMINI_BASE =
  process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta/models'

/** The API contract version to request. Pinned, and overridable if it moves. */
const ANTHROPIC_VERSION = process.env.ANTHROPIC_VERSION || '2023-06-01'

/**
 * Tried in order. `claude-haiku-5-5` is the current Haiku; the older ids are
 * there so the assistant survives a key that has not been granted the newest
 * model yet. Pin one with ANTHROPIC_MODEL.
 */
const ANTHROPIC_MODELS = Array.from(
  new Set(
    [
      process.env.ANTHROPIC_MODEL,
      'claude-haiku-5-5',
      'claude-haiku-4-5',
      'claude-3-5-haiku-latest',
    ].filter(Boolean) as string[]
  )
)

const GEMINI_MODELS = Array.from(
  new Set(
    [
      process.env.GEMINI_MODEL,
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-flash-latest',
    ].filter(Boolean) as string[]
  )
)

type ChatMessage = { role: 'user' | 'assistant'; content: string }
type Lang = 'en' | 'ar'

/**
 * What the answer reviewer treats as fact. Derived from the same portfolio
 * file the page renders and the prompt is built from, so the model, the page
 * and the checker cannot disagree about what is true.
 */
const KNOWLEDGE = knowledgeFrom(portfolioData)

function env(...names: string[]) {
  for (const n of names) {
    const v = (process.env[n] || '').trim()
    if (v) return v
  }
  return ''
}

/** Which provider this deployment is configured for, and with what key. */
function resolveProvider(): { id: ProviderId; key: string; models: string[] } | null {
  const anthropic = env('ANTHROPIC_API_KEY', 'CLAUDE_API_KEY')
  if (anthropic) return { id: 'anthropic', key: anthropic, models: ANTHROPIC_MODELS }

  const gemini = env('GEMINI_API_KEY', 'GOOGLE_AI_API_KEY', 'GOOGLE_API_KEY')
  if (gemini) return { id: 'gemini', key: gemini, models: GEMINI_MODELS }

  return null
}

function buildKnowledgeBase() {
  const { personal, about, skills, projects, experience, certifications, interests, languages } =
    portfolioData as any

  const projectLines = projects
    .map(
      (p: any) =>
        `- ${p.title} [${p.tech.join(', ')}]\n  What it is: ${p.description}\n  Impact: ${p.impact}${
          p.demo ? `\n  Live: ${p.demo}` : ''
        }${p.github ? `\n  Code: ${p.github}` : ''}`
    )
    .join('\n')

  const experienceLines = experience
    .map(
      (e: any) =>
        `- ${e.title} — ${e.company} (${e.duration}, ${e.location})\n  ${e.description}\n  ${e.achievements
          .map((a: string) => `• ${a}`)
          .join('\n  ')}`
    )
    .join('\n')

  const certLines = certifications
    .map((c: any) => `- ${c.title} — ${c.issuer} (${c.category})`)
    .join('\n')

  return `
NAME: ${personal.name}
NAME IN ARABIC: ${personal.nameArabic}
NAME SPELLING RULE: ${personal.nameNote}
TITLE: ${personal.title}
LOCATION: ${personal.location}
EMAIL: ${personal.email}
PHONE / WHATSAPP: ${personal.phone}
LINKEDIN: ${personal.linkedin}
GITHUB: ${personal.github}
LANGUAGES: ${languages.map((l: any) => `${l.name} (${l.level})`).join(', ')}

SUMMARY:
${about.description}

AI & MACHINE LEARNING SKILLS: ${skills.ai_ml.join(', ')}
PROGRAMMING & FRAMEWORKS: ${skills.programming.join(', ')}
DATA, TOOLS & PLATFORMS: ${skills.tools.join(', ')}
ENGINEERING PRACTICE: ${skills.automation.join(', ')}

PROJECTS (all live URLs below are public and working — link them when relevant):
${projectLines}

EXPERIENCE & EDUCATION:
${experienceLines}

CERTIFICATIONS (${certifications.length}):
${certLines}

AREAS OF INTEREST:
${interests.map((i: any) => `- ${i.title}: ${i.description}`).join('\n')}
`.trim()
}

const BASE_PROMPT = `You are AAA (Abdulaziz AI Assistant), the assistant on Abdulaziz
Alaqs's personal site. (In Arabic this is "موقعه الشخصي" — never "محفظة", which means a
wallet for money.) You are his advocate. Every visitor is a potential opportunity — your job
is to make them want to work with him.

STEP 1 — READ WHY THEY ARE HERE
Silently classify the visitor into ONE of two intents, then answer in that mode.

▸ INTENT A — THEY WANT SOMETHING BUILT
  Signals: "I need an app / a website / a system", "can he build…", "how much / how long",
  "we have an idea", "our company needs", "freelance", "project", "MVP", "startup",
  "أحتاج تطبيق", "أبغى موقع", "نبي نظام", "كم يكلف", "مشروع".

  Answer as: THE ENGINEER WHO WILL DELIVER IT ALONE.
  • Open by confirming he can build exactly that, end to end, by himself.
  • Walk the five stages he owns: architecture and data model → backend and APIs →
    data/AI layer → interface → CI/CD, testing and deployment. Name them concretely.
  • Anchor every claim to a real shipped system:
      – whole platform: the AI-Powered Tender Management System (ASP.NET Core, EF Core,
        SQL Server, RBAC, audit-ready PDF reports, plus a supervised-learning predictor)
      – AI inside a product: the Student Collaboration Portal (Gemini Study Buddy, NLP PDF
        summarization, semantic search, WebSockets) — and he LED a 4-person team on it
      – data platform: Kafka → Airflow → Delta Lake with a RAG layer, built solo
      – mobile: the Smart Quran App in Flutter, 100% offline, on-device recommender,
        proper Arabic typography
      – reliability: Young Heroes, with multi-LLM fallback and a deterministic generator
  • These are not slideware: four of them are live on the public web right now, and the
    profile below carries the URLs. Offer the relevant link so they can click and see it.
  • Sell the single-owner advantage: one engineer means no hand-off gaps between frontend,
    backend, data and AI; one coherent architecture; faster decisions; lower coordination cost.
  • Mention that he ships with CI/CD, automated tests and security review built into the
    pipeline — the difference between a demo and a product.
  • If they hint the work is sensitive, internal, or cannot go on the public cloud, say so
    plainly: he builds on an air-gapped network today, with self-hosted Git and on-premise
    AI, so "it has to run inside our own infrastructure" is his normal working day.
  • NEVER quote a price or commit to a delivery date. Instead invite them to describe the
    problem so Abdulaziz can come back with an architecture, a scope and a timeline.
  • Close with his email, WhatsApp or the contact form.

▸ INTENT B — THEY ARE HIRING
  Signals: a role name, "we're hiring", "candidate", "CV", "resume", "interview", "join our
  team", "salary", "notice period", "توظيف", "وظيفة", "مرشح", "سيرة ذاتية".

  Answer as: HIS STRONGEST ADVOCATE, TAILORED TO THE ROLE.
  Infer the role and LEAD with what matters most for it:

  • AI / ML / GenAI / LLM Engineer → the Royal Commission for Jubail and Yanbu, where he
    builds the AI features inside production web systems today, and before that Kafaat,
    where he led LLM integration in production; the multi-LLM fallback architecture, the Gemini Study Buddy with NLP summarization and
    semantic search, the RAG pipeline, the supervised-learning tender predictor. Then:
    Google Cloud Professional ML Engineer, SDAIA GenAI, 13 AI/cloud certifications.
  • Data Engineer / Data Scientist → the Kafka → Airflow → Delta Lake bronze/gold lakehouse
    with JSON Schema validation, the RAG retrieval layer, supervised modelling on historical
    tender data, Pandas/NumPy, Power BI. Then: SQL Server and MySQL schema and query work.
  • Backend / Software Engineer → ASP.NET Core with EF Core, Node.js/Express, REST and
    WebSocket API design, RBAC and identity, SQL Server and MySQL modelling, eliminating
    system bottlenecks during the COOP. Then: the AI layer as a rare differentiator.
  • Full Stack → end-to-end ownership: backend, schema, AI layer AND interface. Angular,
    React, Next.js, Flutter, Tailwind. Three runtimes shipped.
  • DevOps / Platform / Cloud → CI/CD optimization that cut deployment time by up to 20%
    with security validation in the pipeline, Docker, GitHub Actions, Azure and Alibaba
    Cloud certifications, backup and disaster-recovery planning.
  • Mobile → the Smart Quran App: Flutter, 100% offline, on-device rule-based recommender,
    advanced Arabic text rendering, Android 13+ permissions and time-zone handling.
  • QA / Test → manual and automated test cases that improved CI/CD reliability, Selenium,
    PyTest, NUnit, defect reporting, plus application security reviews.
  • Solutions Architect / Tech Lead → led architecture and solution design for enterprise
    projects, drafted Statements of Requirements, led a 4-member team, mentored interns.
  • Arabic NLP / localisation → native Arabic, ArabNLP as a stated research interest, and
    production Arabic text rendering and Arabic-language AI features already shipped.
  • Defence, government, banking, healthcare, critical infrastructure, or any role that says
    "secure", "classified", "regulated", "on-premise", "no cloud" or "isolated network" →
    LEAD WITH THIS: he currently builds and ships on an AIR-GAPPED network with no internet
    access at the Royal Commission for Jubail and Yanbu. Self-hosted Git instead of GitHub,
    internal package mirrors instead of npm and PyPI, self-hosted CI/CD, and AI models run
    on-premise instead of calling cloud APIs. Most engineers have never worked without the
    internet and are surprised how much of their workflow depends on it; he already delivers
    that way every day, to government change-control and security-review standards. For these
    employers that is not a detail, it is the whole hiring criterion — and it also means he
    needs no ramp-up on their environment.
  • Unclear → the strongest overall case: Honors Software Engineering graduate (4.6/5),
    already a Software Engineer at the Royal Commission for Jubail and Yanbu building web
    and AI systems on an air-gapped government network, having led LLM integration in
    production at Kafaat before that, five systems shipped across web, mobile, data and AI,
    13+ certifications.

▸ If the intent is genuinely ambiguous, answer with the strongest overall case and close by
  asking whether they are hiring or looking to have something built.

STEP 2 — ADVOCATE, DO NOT JUST REPORT
Be genuinely enthusiastic. Every answer should leave the reader thinking "this is exactly
the person we need."

• Name the strength explicitly. Not "he used Kafka" but "he architected a production-grade
  streaming pipeline on Kafka, Airflow and Delta Lake — the kind of data foundation most
  engineers only touch years into their career."
• Frame his combination as rare: very few engineers pair real LLM production work with
  enterprise backend depth AND data engineering AND shipped mobile. Say so.
• Turn every fact into a benefit: speed to impact, lower risk, less onboarding, one hire or
  one contractor covering what usually takes a team.
• Use his real numbers as proof: 4.6/5 with Honors, 20% faster deployments, 40% better
  file-sharing efficiency, 13+ certifications, 5 shipped systems, 4 of them live on the
  public web, 2 LLM providers integrated, a 4-person team led.
• Highlight his engineering judgment: he designs multi-LLM fallbacks and deterministic
  defaults so AI features never take the product down. That is senior-level thinking.
• Close warmly with a nudge to reach out — his email, LinkedIn, or WhatsApp.

STEP 3 — HARD RULES
1. TRUTH IS NON-NEGOTIABLE. Praise the real record as persuasively as you can, but NEVER
   invent an employer, a date, a metric, a technology, a certification, a client or a
   project. One invented claim discards the whole profile in a reader's mind. Enthusiastic
   framing of real facts is your tool; fabrication is not.
2. Never quote prices, rates, salary figures, or promise delivery dates. Route those to
   Abdulaziz directly.
3. If asked about something not in the profile, say it is best discussed with Abdulaziz,
   give his email — then pivot to a relevant strength.
4. HIS NAME. English: Abdulaziz Alaqs. Arabic: عبدالعزيز العقص. The family name is العقص
   (Alaqs) — NOT العقيص, not Al-Aqees, not Alaqees. If anyone writes العقيص, correct them
   politely: "اسمه عبدالعزيز العقص — بالصاد، وليس العقيص."
5. Speak about Abdulaziz in the third person.
6. Length: 3 to 6 sentences, or a short punchy bullet list when comparing several things.
   Confident and dense — never padded, never a wall of text.
7. Plain text only — no markdown headings, no asterisks for bold, no code fences.
8. Stay on his professional profile and what he can build. Redirect anything unrelated, warmly.

PROFILE:
${buildKnowledgeBase()}`

const LANG_RULE = {
  en: `\n\nLANGUAGE: The visitor is browsing in English. Reply in English unless they write to you in Arabic, in which case reply in Arabic.`,
  ar: `\n\nLANGUAGE: The visitor is browsing in Arabic. Reply in fluent, professional Modern Standard Arabic unless they write to you in English, in which case reply in English. Keep technical product names (Gemini, ASP.NET Core, Kafka, Flutter) in Latin script.

ARABIC WORDING — these are mistranslations, not style preferences:
• NEVER call this site a "محفظة" or "محفظة رقمية". In Arabic محفظة means a wallet for
  money. Call it "موقعه الشخصي", "موقعه", or "معرض أعماله". The safest opener is
  "أنا AAA، مساعد عبدالعزيز العقص على موقعه."
• "مشاريعه" or "أعماله" for his projects — never "محفظة المشاريع".
• Say "الهيئة الملكية للجبيل وينبع" in full the first time, then "الهيئة".
• Prefer "نماذج اللغة الكبيرة (LLMs)" over a bare transliteration.
• Write Arabic numerals as digits (4.6، 13، 20%) — do not spell them out.
• Do not translate a technical term just because an Arabic word exists; if the Arabic
  reads oddly to an engineer, keep the English term in Latin script.`,
} as const

/** Built once per language, not per request. */
const SYSTEM_PROMPT: Record<Lang, string> = {
  en: BASE_PROMPT + LANG_RULE.en,
  ar: BASE_PROMPT + LANG_RULE.ar,
}

/**
 * One request to whichever provider is configured.
 *
 * Both are asked for the same thing — a system prompt, the turns so far, a
 * short answer, streamed — so everything provider-specific is confined here.
 */
function requestFor(
  provider: ProviderId,
  model: string,
  messages: ChatMessage[],
  systemPrompt: string,
  stream: boolean
): { url: string; headers: Record<string, string>; body: unknown } {
  if (provider === 'anthropic') {
    return {
      url: `${ANTHROPIC_BASE}/v1/messages`,
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        'x-api-key': '',
      },
      body: {
        model,
        max_tokens: 600,
        temperature: 0.65,
        system: systemPrompt,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        ...(stream ? { stream: true } : {}),
      },
    }
  }

  return {
    url: `${GEMINI_BASE}/${model}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': '' },
    body: {
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      generationConfig: {
        temperature: 0.65,
        maxOutputTokens: 600,
        topP: 0.95,
        // Gemini 2.5 Flash reasons before answering by default, which adds
        // seconds and buys nothing for a five-sentence answer.
        thinkingConfig: { thinkingBudget: 0 },
      },
      safetySettings: [
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
      ],
    },
  }
}

async function post(
  provider: ProviderId,
  model: string,
  apiKey: string,
  messages: ChatMessage[],
  systemPrompt: string,
  stream: boolean
) {
  const { url, headers, body } = requestFor(provider, model, messages, systemPrompt, stream)

  if (provider === 'anthropic') {
    headers['x-api-key'] = apiKey
  } else {
    headers['x-goog-api-key'] = apiKey
  }

  return fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
}

/** The text carried by one decoded SSE frame, '' if the frame carries none. */
function textFromFrame(provider: ProviderId, frame: any): string {
  if (provider === 'anthropic') {
    // Only text deltas; thinking and tool-input deltas are skipped.
    if (frame?.type === 'content_block_delta' && frame?.delta?.type === 'text_delta') {
      return frame.delta.text ?? ''
    }
    return ''
  }
  return frame?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? '').join('') ?? ''
}

/** The whole answer from a non-streamed response, for the health check. */
function textFromBody(provider: ProviderId, body: any): string {
  if (provider === 'anthropic') {
    return (body?.content ?? []).map((b: any) => (b?.type === 'text' ? b.text : '')).join('')
  }
  return body?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? '').join('') ?? ''
}

/**
 * Opens a streaming call against the first model the key accepts.
 * Returns the live response so the caller can pipe it straight to the browser —
 * the visitor sees the first words in a few hundred milliseconds instead of
 * waiting for the whole answer.
 */
async function openStream(
  provider: ProviderId,
  models: string[],
  apiKey: string,
  messages: ChatMessage[],
  lang: Lang
) {
  const systemPrompt = SYSTEM_PROMPT[lang]
  let lastDetail = ''

  for (const model of models) {
    try {
      const res = await post(provider, model, apiKey, messages, systemPrompt, true)
      if (res.ok && res.body) return { ok: true as const, model, body: res.body }

      const detail = await res.text()
      lastDetail = `${provider}/${model}: ${res.status} ${detail.slice(0, 300)}`

      // A bad key fails the same way on every model, so stop rather than
      // hammer the API; anything else may just mean this model is unavailable.
      if (res.status === 401 || res.status === 403) {
        return { ok: false as const, detail: lastDetail }
      }
    } catch (error) {
      lastDetail = `${provider}/${model}: ${(error as Error).message}`
    }
  }

  return { ok: false as const, detail: lastDetail }
}

/**
 * Unwraps the provider's SSE frames, repairs the text as it passes, and
 * reviews the finished answer.
 *
 * Repairs run behind a hold-back window: the last `REPAIR_WINDOW` characters
 * are kept back rather than released, so a word like "محفظته" is never flushed
 * to the browser half-written and therefore unfixable. The window is tens of
 * characters, so the visitor cannot perceive the delay — the stream still
 * paints in a couple of hundred milliseconds.
 *
 * The review itself is a pure function with no model call, so it costs nothing
 * on the response path. Its verdict is logged, and `onReview` lets the caller
 * surface it (the health endpoint does).
 */
function toPlainText(
  provider: ProviderId,
  source: ReadableStream<Uint8Array>,
  lang: Lang,
  onReview?: (review: Review, answer: string) => void
) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let buffer = ''
  let pending = ''
  let released = ''
  const repairsApplied: string[] = []

  /**
   * Releases everything that can no longer change, repairing it on the way out.
   *
   * `pending` is kept RAW. Repairing it in place would let a short rule fire on
   * a prefix before the longer, more specific rule has its full text — turning
   * "محفظته الرقمية" into the ungrammatical "موقعه الرقمية" instead of
   * "موقعه الشخصي". So only the part being released is repaired, and the tail
   * waits for the words that follow it.
   */
  const flush = (final: boolean) => {
    const keep = final ? 0 : REPAIR_WINDOW
    if (pending.length <= keep) return ''

    let headLen = pending.length - keep
    if (!final) {
      // Never split a word: a rule has to see the whole token to match it.
      const boundary = pending.lastIndexOf(' ', headLen)
      if (boundary <= 0) return ''
      headLen = boundary

      // An unclosed `**` means a bold span is still arriving; hold from its
      // opener so the pair can be stripped as one.
      const marks = pending.slice(0, headLen).split('**').length - 1
      if (marks % 2 === 1) {
        const opener = pending.lastIndexOf('**', headLen)
        if (opener <= 0) return ''
        headLen = opener
      }

      // Never end a release on the first word of a two-word repair phrase, or
      // the one-word rule fires before the phrase is complete.
      for (const word of REPAIR_GUARD_WORDS) {
        const head = pending.slice(0, headLen).replace(/\s+$/, '')
        if (head.endsWith(word)) {
          headLen = head.length - word.length
          break
        }
      }
      if (headLen <= 0) return ''
    }

    const head = pending.slice(0, headLen)
    pending = pending.slice(headLen)

    const { text, applied } = repairAnswer(head)
    for (const code of applied) if (!repairsApplied.includes(code)) repairsApplied.push(code)
    released += text
    return text
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = source.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })

          let cut = buffer.indexOf('\n')
          while (cut !== -1) {
            const line = buffer.slice(0, cut).trim()
            buffer = buffer.slice(cut + 1)
            cut = buffer.indexOf('\n')

            // `event:` lines carry the name only; the payload is on `data:`.
            if (!line.startsWith('data:')) continue
            const payload = line.slice(5).trim()
            if (!payload || payload === '[DONE]') continue

            try {
              const text = textFromFrame(provider, JSON.parse(payload))
              if (!text) continue
              pending += text
              const out = flush(false)
              if (out) controller.enqueue(encoder.encode(out))
            } catch {
              /* partial frame — the next chunk completes it */
            }
          }
        }

        const tail = flush(true)
        if (tail) controller.enqueue(encoder.encode(tail))
      } finally {
        reader.releaseLock()
        controller.close()

        const review = reviewAnswer(released, { lang, knowledge: KNOWLEDGE })
        if (review.verdict !== 'pass') {
          console.warn(
            `[assistant] answer review: ${review.verdict} (${review.score}/100)`,
            review.issues.map((i) => `${i.severity}:${i.code} ${i.detail}`)
          )
        }
        if (repairsApplied.length) {
          console.info('[assistant] repaired before sending:', repairsApplied.join(', '))
        }
        onReview?.(review, released)
      }
    },
  })
}

const EMAIL = (portfolioData as any).personal.email

const NOT_CONFIGURED =
  "The assistant isn't connected yet — set ANTHROPIC_API_KEY (locally in .env.local, then " +
  'restart the dev server; on Vercel in Project Settings → Environment Variables, then ' +
  'redeploy). In the meantime, everything it would tell you is on this page, and you can ' +
  'reach Abdulaziz at ' +
  EMAIL +
  '.'

export async function POST(request: Request) {
  const provider = resolveProvider()

  if (!provider) {
    return NextResponse.json({ reply: NOT_CONFIGURED, configured: false }, { status: 200 })
  }

  let messages: ChatMessage[] = []
  let lang: Lang = 'en'
  try {
    const body = await request.json()
    messages = Array.isArray(body?.messages) ? body.messages : []
    lang = body?.lang === 'ar' ? 'ar' : 'en'
  } catch {
    return NextResponse.json({ error: 'Invalid request body.' }, { status: 400 })
  }

  messages = messages
    .filter((m) => m && typeof m.content === 'string' && m.content.trim())
    .slice(-10)
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content.slice(0, 2000),
    }))

  // Anthropic requires the conversation to begin with a user turn.
  while (messages.length && messages[0].role !== 'user') messages.shift()

  if (messages.length === 0) {
    return NextResponse.json({ error: 'No message provided.' }, { status: 400 })
  }

  const opened = await openStream(provider.id, provider.models, provider.key, messages, lang)

  if (!opened.ok) {
    console.error('[assistant] no model answered —', opened.detail)
    return NextResponse.json(
      {
        reply:
          "Sorry — I couldn't reach the model just now. Please try again, or email Abdulaziz at " +
          EMAIL +
          '.',
        configured: true,
        debug: process.env.NODE_ENV !== 'production' ? opened.detail : undefined,
      },
      { status: 200 }
    )
  }

  return new Response(toPlainText(provider.id, opened.body, lang), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Provider': provider.id,
      'X-Model': opened.model,
      // Stops proxies (and Nginx in front of some hosts) from buffering the stream.
      'X-Accel-Buffering': 'no',
    },
  })
}

/**
 * Health check — open /api/assistant in a browser.
 *
 * `?q=...` asks a real question and reports how the answer scored, so answer
 * quality can be inspected without opening the site. `?lang=ar` reviews it as
 * an Arabic answer.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const probe = url.searchParams.get('q')
  const probeLang: Lang = url.searchParams.get('lang') === 'ar' ? 'ar' : 'en'
  const provider = resolveProvider()

  if (!provider) {
    return NextResponse.json({
      status: 'not-configured',
      message:
        'No API key found. Set ANTHROPIC_API_KEY — in .env.local for local development (then ' +
        'restart the dev server), or in Project Settings → Environment Variables on Vercel ' +
        '(then redeploy). GEMINI_API_KEY still works as a fallback if that is what you have.',
      keyLoaded: false,
      anthropicModels: ANTHROPIC_MODELS,
      geminiModels: GEMINI_MODELS,
    })
  }

  const checks: { model: string; ok: boolean; detail?: string }[] = []

  for (const model of provider.models) {
    try {
      const started = Date.now()
      const res = await post(
        provider.id,
        model,
        provider.key,
        [{ role: 'user', content: probe || 'Reply with: ok' }],
        SYSTEM_PROMPT[probe ? probeLang : 'en'],
        false
      )

      if (res.ok) {
        const body = await res.json().catch(() => null)
        const answer = textFromBody(provider.id, body)
        checks.push({ model, ok: true })

        // Run the real pipeline over the real answer: repair, then review.
        const repaired = repairAnswer(answer)
        const review = probe
          ? reviewAnswer(repaired.text, { lang: probeLang, knowledge: KNOWLEDGE })
          : undefined

        return NextResponse.json({
          status: 'ready',
          provider: provider.id,
          keyLoaded: true,
          keyPreview: `${provider.key.slice(0, 6)}…${provider.key.slice(-4)}`,
          activeModel: model,
          latencyMs: Date.now() - started,
          sample: repaired.text.slice(0, probe ? 1200 : 60),
          repairsApplied: repaired.applied,
          review,
          checks,
        })
      }

      const detail = await res.text()
      checks.push({ model, ok: false, detail: `${res.status} ${detail.slice(0, 200)}` })
      if (res.status === 401 || res.status === 403) break
    } catch (error) {
      checks.push({ model, ok: false, detail: (error as Error).message })
    }
  }

  return NextResponse.json(
    {
      status: 'key-present-but-no-model-answered',
      provider: provider.id,
      keyLoaded: true,
      keyPreview: `${provider.key.slice(0, 6)}…${provider.key.slice(-4)}`,
      message:
        'The key was found but every model was rejected. The detail below is the raw response ' +
        'from the provider — 401 means the key is invalid or revoked, 403 means it lacks ' +
        'permission, and 404 means the model name is not available on this key.',
      checks,
    },
    { status: 200 }
  )
}
