/**
 * Answer review for the AI assistant.
 *
 * The model is a persuasive writer with no stake in being right. This module is
 * the part that does have a stake: it reads a finished answer and judges it on
 * the three things that actually matter for a portfolio assistant.
 *
 *   LANGUAGE  — is it written in the language the visitor is reading, in clean
 *               professional prose, without the specific mistranslations and
 *               formatting artefacts this assistant is prone to?
 *   LOGIC     — is every employer, number, certification and claim in the answer
 *               actually in the profile? A fabricated metric is worse than a
 *               missing one: it discards the whole profile in a reader's mind.
 *   ADVOCACY  — does it make the case? An answer can be true, fluent and still
 *               useless if it reports facts without turning them into a reason
 *               to hire him or commission work.
 *
 * `reviewAnswer` is pure and synchronous: no model call, no latency, so it can
 * run on every answer. `repairAnswer` fixes only what can be fixed safely by
 * substitution — never anything that would change meaning.
 */

export type Lang = 'en' | 'ar'
export type Severity = 'fail' | 'warn'

export interface Issue {
  code: string
  severity: Severity
  /** One line, in English, for the server log. */
  detail: string
}

export interface Review {
  verdict: 'pass' | 'warn' | 'fail'
  /** 0–100. Starts at 100; failures cost 25, warnings cost 8. */
  score: number
  issues: Issue[]
  stats: {
    chars: number
    sentences: number
    arabicRatio: number
    proofPoints: string[]
  }
}

/** Everything the reviewer is allowed to consider "known true". */
export interface Knowledge {
  /** Organisation and product names that appear in the profile. */
  names: string[]
  /** Every number that appears in the profile, as written. */
  numbers: string[]
  /** Technologies, skills and project titles — used as proof points. */
  proofTerms: string[]
  /** The current employer, which the answer must not contradict. */
  currentEmployer: string
  /** Employers he has left. */
  pastEmployers: string[]
}

const ARABIC = /[\u0600-\u06FF]/
const ARABIC_RUN = /[\u0600-\u06FF]+/g

/* ------------------------------------------------------------------ *
 * Language
 * ------------------------------------------------------------------ */

/**
 * Substitutions that are always safe: the left side is wrong in every context
 * this assistant writes in, and the right side means the same thing.
 */
const SAFE_REPAIRS: { find: RegExp; replace: string; code: string }[] = [
  // "محفظة" is a wallet for money. The site is a personal site / portfolio.
  { find: /المحفظة الرقمية/g, replace: 'الموقع الشخصي', code: 'wallet-word' },
  { find: /محفظته الرقمية/g, replace: 'موقعه الشخصي', code: 'wallet-word' },
  { find: /محفظة رقمية/g, replace: 'موقع شخصي', code: 'wallet-word' },
  { find: /محفظته/g, replace: 'موقعه', code: 'wallet-word' },
  { find: /المحفظة/g, replace: 'الموقع', code: 'wallet-word' },
  { find: /محفظة/g, replace: 'موقع', code: 'wallet-word' },
  // The family name is العقص, with a ص.
  { find: /العقيص/g, replace: 'العقص', code: 'name-spelling' },
  { find: /Al-?Aqees/gi, replace: 'Alaqs', code: 'name-spelling' },
  { find: /Alaqees/gi, replace: 'Alaqs', code: 'name-spelling' },
  // The prompt asks for plain text; models still reach for markdown emphasis.
  { find: /\*\*(.+?)\*\*/g, replace: '$1', code: 'markdown' },
  { find: /^#{1,6}\s+/gm, replace: '', code: 'markdown' },
  { find: /```[a-z]*\n?/g, replace: '', code: 'markdown' },
]

/** Phrases that break the assistant's voice. */
const VOICE_BREAKS: { find: RegExp; code: string; detail: string }[] = [
  { find: /\bas an AI\b|\bas a language model\b|بصفتي نموذج|كنموذج ذكاء/i,
    code: 'voice-ai-disclaimer', detail: 'Broke character with an AI disclaimer.' },
  { find: /\bI am Abdulaziz\b|\bI'm Abdulaziz\b|\bأنا عبدالعزيز\b/i,
    code: 'voice-first-person', detail: 'Spoke as Abdulaziz instead of about him.' },
  { find: /\bI don'?t know\b|\bnot sure\b|\bلا أعرف\b|\bلست متأكد/i,
    code: 'voice-hedging', detail: 'Admitted ignorance instead of redirecting to his email.' },
]

/** Anything that commits him to a price or a date. */
const COMMITMENTS: { find: RegExp; code: string; detail: string }[] = [
  { find: /\b(?:SAR|USD|\$|ريال|دولار)\s?\d|(\d[\d,.]*)\s?(?:SAR|USD|ريال|دولار)/i,
    code: 'quoted-price', detail: 'Quoted a currency figure; pricing must go to Abdulaziz.' },
  { find: /\b(?:costs?|price|rate|salary|سعر|تكلفة|راتب|أجر)\b[^.؟!]{0,40}\d/i,
    code: 'quoted-price', detail: 'Attached a number to cost, rate or salary.' },
  { find: /\b(?:in|within|خلال|في غضون)\s+\d+\s*(?:days?|weeks?|months?|أيام|يوم|أسابيع|أسبوع|أشهر|شهر)\b/i,
    code: 'promised-deadline', detail: 'Promised a delivery timeframe.' },
]

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

/**
 * Share of the answer's letters that are Arabic script. The project targets
 * ES5, so this counts letters without the `\p{L}` unicode escape: Latin,
 * Arabic, and the handful of accented Latin letters that can appear in a
 * name, which is all this text ever contains.
 */
function arabicRatio(text: string) {
  const arabic = (text.match(ARABIC_RUN) || []).join('').length
  const latin = (text.match(/[A-Za-z\u00C0-\u024F]/g) || []).length
  const letters = arabic + latin
  if (!letters) return 0
  return arabic / letters
}

function countSentences(text: string) {
  const parts = text
    .split(/[.!?؟。]+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 2)
  return parts.length
}

/** Numbers that carry no factual claim and never need to be in the profile. */
const INNOCUOUS_NUMBERS = new Set(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '0'])

function numbersIn(text: string) {
  // Keeps 4.6, 20%, 13+, 2025 as single tokens.
  return (text.match(/\d+(?:[.,]\d+)?%?\+?/g) || []).map((n) => n.replace(/[,]/g, ''))
}

/**
 * Normalises a number for comparison: "20%" and "20" both match a profile that
 * says either, and "13+" matches "13". Prevents false alarms on formatting.
 */
function bareNumber(n: string) {
  return n.replace(/[%+]/g, '')
}

/* ------------------------------------------------------------------ *
 * The reviewer
 * ------------------------------------------------------------------ */

export function reviewAnswer(
  rawText: string,
  opts: { lang: Lang; knowledge: Knowledge }
): Review {
  const text = (rawText || '').trim()
  const { lang, knowledge } = opts
  const issues: Issue[] = []
  const add = (code: string, severity: Severity, detail: string) =>
    issues.push({ code, severity, detail })

  const ratio = arabicRatio(text)
  const sentences = countSentences(text)

  /* ---------------- empty / length ---------------- */
  if (!text) {
    return {
      verdict: 'fail',
      score: 0,
      issues: [{ code: 'empty', severity: 'fail', detail: 'The answer was empty.' }],
      stats: { chars: 0, sentences: 0, arabicRatio: 0, proofPoints: [] },
    }
  }
  if (text.length < 80) {
    add('too-short', 'warn', `Only ${text.length} characters; too thin to persuade.`)
  }
  if (sentences > 12) {
    add('too-long', 'warn', `${sentences} sentences; the brief asks for 3–6.`)
  }

  /* ---------------- language ---------------- */
  if (lang === 'ar' && ratio < 0.55) {
    add('wrong-language', 'fail',
      `Visitor is reading Arabic but the answer is ${Math.round(ratio * 100)}% Arabic script.`)
  }
  if (lang === 'en' && ratio > 0.3) {
    add('wrong-language', 'fail',
      `Visitor is reading English but the answer is ${Math.round(ratio * 100)}% Arabic script.`)
  }

  for (const r of SAFE_REPAIRS) {
    r.find.lastIndex = 0
    if (r.find.test(text)) {
      const severity: Severity = r.code === 'markdown' ? 'warn' : 'fail'
      add(
        r.code,
        severity,
        r.code === 'wallet-word'
          ? 'Called the site a "محفظة" — that word means a wallet for money.'
          : r.code === 'name-spelling'
            ? 'Misspelled the family name; it is العقص / Alaqs.'
            : 'Used markdown formatting in a plain-text answer.'
      )
    }
  }

  for (const v of VOICE_BREAKS) {
    v.find.lastIndex = 0
    if (v.find.test(text)) add(v.code, 'warn', v.detail)
  }

  /* ---------------- logic and truthfulness ---------------- */
  for (const c of COMMITMENTS) {
    c.find.lastIndex = 0
    if (c.find.test(text)) add(c.code, 'fail', c.detail)
  }

  // Every factual number must exist in the profile. This is the single most
  // valuable check: an invented metric is the failure that costs him the reader.
  const known = new Set(knowledge.numbers.map(bareNumber))
  const invented = numbersIn(text)
    .filter((n) => !INNOCUOUS_NUMBERS.has(bareNumber(n)))
    .filter((n) => !known.has(bareNumber(n)))
  if (invented.length) {
    add('unverified-number', 'fail',
      `Numbers not found in the profile: ${Array.from(new Set(invented)).join(', ')}.`)
  }

  // Saying he is still at a past employer is the contradiction most likely to
  // happen right after a job change, and the most damaging to get wrong.
  for (const past of knowledge.pastEmployers) {
    if (!past) continue
    const stillThere = new RegExp(
      `(?:currently|now|today|حالياً|اليوم|يعمل الآن)[^.؟!]{0,60}${escapeRe(past)}` +
      `|${escapeRe(past)}[^.؟!]{0,40}(?:currently|now|today|حالياً|اليوم)`,
      'i'
    )
    if (stillThere.test(text)) {
      add('stale-employer', 'fail',
        `Implied he still works at ${past}; he is now at ${knowledge.currentEmployer}.`)
    }
  }

  /* ---------------- advocacy ---------------- */
  const proofPoints = knowledge.proofTerms.filter(
    (term) => term.length > 3 && text.toLowerCase().includes(term.toLowerCase())
  )
  if (proofPoints.length === 0) {
    add('no-proof', 'warn',
      'Made no concrete reference to a project, technology or result.')
  }

  const hasCallToAction =
    /@|mailto|whatsapp|واتساب|contact|تواصل|reach out|راسل|get in touch/i.test(text)
  if (!hasCallToAction && text.length > 160) {
    add('no-call-to-action', 'warn', 'Did not invite the visitor to make contact.')
  }

  const weak = /\bmight\b|\bperhaps\b|\bprobably\b|\bI think\b|\bربما\b|\bقد يكون\b/i
  if (weak.test(text)) {
    add('weak-framing', 'warn', 'Hedged instead of stating his record plainly.')
  }

  /* ---------------- verdict ---------------- */
  const fails = issues.filter((i) => i.severity === 'fail').length
  const warns = issues.filter((i) => i.severity === 'warn').length
  const score = Math.max(0, 100 - fails * 25 - warns * 8)

  return {
    verdict: fails > 0 ? 'fail' : warns > 0 ? 'warn' : 'pass',
    score,
    issues,
    stats: { chars: text.length, sentences, arabicRatio: Number(ratio.toFixed(2)), proofPoints },
  }
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/* ------------------------------------------------------------------ *
 * Repair
 * ------------------------------------------------------------------ */

/**
 * Applies only the substitutions above — each one replaces a wrong word with
 * the right word for the same thing, so meaning cannot drift. Everything the
 * reviewer flags but cannot safely rewrite is left alone and logged.
 */
export function repairAnswer(text: string): { text: string; applied: string[] } {
  let out = text
  const applied: string[] = []
  for (const r of SAFE_REPAIRS) {
    r.find.lastIndex = 0
    if (r.find.test(out)) {
      r.find.lastIndex = 0
      out = out.replace(r.find, r.replace)
      if (!applied.includes(r.code)) applied.push(r.code)
    }
  }
  return { text: out, applied }
}

/**
 * How much text the streamer holds back before releasing it.
 *
 * It only has to cover a single word arriving split across two provider chunks:
 * the release always cuts on a space, `REPAIR_GUARD_WORDS` handles the two-word
 * phrases, and an unclosed `**` is held explicitly. Keeping this small matters —
 * every held character is a character the visitor is waiting on.
 */
export const REPAIR_WINDOW = 16

/**
 * Opening words of the multi-word repair phrases.
 *
 * A streamed release must never end on one of these: cutting between "محفظته"
 * and "الرقمية" would let the one-word rule fire first and produce the
 * ungrammatical "موقعه الرقمية" instead of "موقعه الشخصي". The streamer holds
 * the boundary back when it lands here.
 */
export const REPAIR_GUARD_WORDS = ['المحفظة', 'محفظته', 'محفظة']

/**
 * Builds the reviewer's view of the truth from the portfolio data, so the
 * checker and the page can never disagree about what is a fact.
 */
export function knowledgeFrom(data: any): Knowledge {
  const { personal, about, skills, projects, experience, certifications } = data

  const names = [
    personal.name,
    personal.nameArabic,
    ...experience.map((e: any) => e.company),
    ...certifications.map((c: any) => c.issuer),
    ...projects.map((p: any) => p.title),
  ].filter(Boolean)

  const haystack = [
    about.description,
    ...experience.flatMap((e: any) => [e.duration, e.description, ...e.achievements]),
    ...projects.flatMap((p: any) => [p.description, p.impact]),
    ...certifications.map((c: any) => c.title),
    String(certifications.length),
    String(projects.length),
    String(projects.filter((p: any) => p.demo).length),
  ].join(' ')

  const found = (haystack.match(/\d+(?:[.,]\d+)?%?\+?/g) || []).map((n) => n.replace(/,/g, ''))
  // Keep both forms: the profile writes "20%" and "13+", an answer may write
  // "20" and "13". Storing the bare form too means a caller reading
  // `knowledge.numbers` sees the same facts the checker will accept.
  const numbers = Array.from(new Set(found.flatMap((n) => [n, bareNumber(n)])))

  const proofTerms = [
    ...projects.map((p: any) => p.title),
    ...projects.flatMap((p: any) => p.tech),
    ...skills.ai_ml,
    ...skills.programming,
    ...skills.tools,
    ...skills.automation,
    ...experience.map((e: any) => e.company),
  ].filter(Boolean)

  return {
    names,
    numbers,
    proofTerms,
    currentEmployer: experience[0]?.company ?? '',
    pastEmployers: experience
      .slice(1)
      .filter((e: any) => e.type !== 'Education' && e.type !== 'تعليم')
      .map((e: any) => e.company),
  }
}
