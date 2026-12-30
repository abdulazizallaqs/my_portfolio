/**
 * Unit tests for the answer reviewer. Run: node qa/review.test.js
 * Compiles the TypeScript module on the fly so it is tested as shipped.
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
const os = require('os')

const ROOT = path.resolve(__dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'review-'))

execFileSync(
  path.join(ROOT, 'node_modules/.bin/tsc'),
  ['lib/answer-review.ts', '--outDir', tmp, '--module', 'commonjs',
   '--target', 'es2020', '--skipLibCheck'],
  { cwd: ROOT, stdio: 'inherit' }
)

const { reviewAnswer, repairAnswer, knowledgeFrom } = require(path.join(tmp, 'answer-review.js'))
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/portfolio.json'), 'utf8'))
const K = knowledgeFrom(data)

const out = []
const ok = (name, cond, detail = '') =>
  out.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  → ' + detail : ''}`)
const codes = (r) => r.issues.map((i) => i.code)
const has = (r, c) => codes(r).includes(c)

/* ---------------- knowledge base sanity ---------------- */
ok('knowledge: current employer is the Royal Commission',
  /Royal Commission/.test(K.currentEmployer), K.currentEmployer)
ok('knowledge: Kafaat is a past employer', K.pastEmployers.includes('Kafaat'),
  K.pastEmployers.join(', '))
ok('knowledge: real metrics are known', ['4.6', '20', '13'].every((n) => K.numbers.includes(n)))
ok('knowledge: proof terms include projects and tech',
  K.proofTerms.some((t) => /Young Heroes/.test(t)) && K.proofTerms.includes('Apache Kafka'))

/* ---------------- a good answer passes ---------------- */
const GOOD_EN =
  'Abdulaziz Alaqs is a strong fit for this. He is a Software Engineer at the Royal Commission ' +
  'for Jubail and Yanbu, where he builds web applications and the AI features inside them on an ' +
  'air-gapped network. He has shipped systems on Apache Kafka and Flutter, graduated with Honors ' +
  'at 4.6 out of 5, and holds 13 certifications. Reach him at abdulazizallaqs@gmail.com.'
let r = reviewAnswer(GOOD_EN, { lang: 'en', knowledge: K })
ok('a clean English answer passes', r.verdict === 'pass', `${r.verdict} ${codes(r).join(',')}`)
ok('it scores full marks', r.score === 100, String(r.score))
ok('it records the proof points it found', r.stats.proofPoints.length > 0,
  r.stats.proofPoints.slice(0, 3).join(', '))

const GOOD_AR =
  'عبدالعزيز العقص مهندس برمجيات وذكاء اصطناعي، ويعمل اليوم في الهيئة الملكية للجبيل وينبع حيث ' +
  'يبني تطبيقات ويب وميزات ذكاء اصطناعي على شبكة معزولة. أطلق أنظمة على Apache Kafka و Flutter، ' +
  'وتخرّج بمرتبة الشرف بمعدل 4.6 من 5، ولديه 13 شهادة. للتواصل: abdulazizallaqs@gmail.com.'
r = reviewAnswer(GOOD_AR, { lang: 'ar', knowledge: K })
ok('a clean Arabic answer passes', r.verdict === 'pass', `${r.verdict} ${codes(r).join(',')}`)

/* ---------------- language faults ---------------- */
r = reviewAnswer('أنا AAA، مساعد عبدالعزيز العقص على محفظته الرقمية. ' + GOOD_AR,
  { lang: 'ar', knowledge: K })
ok('catches "محفظة"', has(r, 'wallet-word') && r.verdict === 'fail')

r = reviewAnswer(GOOD_AR.replace('العقص', 'العقيص'), { lang: 'ar', knowledge: K })
ok('catches العقيص', has(r, 'name-spelling') && r.verdict === 'fail')

r = reviewAnswer(GOOD_EN.replace('Alaqs', 'Al-Aqees'), { lang: 'en', knowledge: K })
ok('catches Al-Aqees', has(r, 'name-spelling'))

r = reviewAnswer(GOOD_EN, { lang: 'ar', knowledge: K })
ok('catches an English answer to an Arabic reader', has(r, 'wrong-language'))

r = reviewAnswer(GOOD_AR, { lang: 'en', knowledge: K })
ok('catches an Arabic answer to an English reader', has(r, 'wrong-language'))

r = reviewAnswer('**Abdulaziz** is great. ' + GOOD_EN, { lang: 'en', knowledge: K })
ok('catches markdown', has(r, 'markdown'))

r = reviewAnswer('As an AI, I think he might be suitable. ' + GOOD_EN, { lang: 'en', knowledge: K })
ok('catches an AI disclaimer', has(r, 'voice-ai-disclaimer'))
ok('catches hedging alongside it', has(r, 'weak-framing'))

r = reviewAnswer('I am Abdulaziz and I build web apps for the Royal Commission.',
  { lang: 'en', knowledge: K })
ok('catches first person', has(r, 'voice-first-person'))

/* ---------------- logic and truthfulness ---------------- */
r = reviewAnswer(GOOD_EN.replace('13 certifications', '47 certifications'),
  { lang: 'en', knowledge: K })
ok('catches an invented metric', has(r, 'unverified-number') && r.verdict === 'fail',
  r.issues.find((i) => i.code === 'unverified-number')?.detail)

r = reviewAnswer(GOOD_EN.replace('4.6 out of 5', '4.9 out of 5'), { lang: 'en', knowledge: K })
ok('catches an inflated GPA', has(r, 'unverified-number'))

ok('does not flag real metrics',
  !has(reviewAnswer(GOOD_EN, { lang: 'en', knowledge: K }), 'unverified-number'))

r = reviewAnswer('He can build that for SAR 25000 and deliver it in 3 weeks. ' + GOOD_EN,
  { lang: 'en', knowledge: K })
ok('catches a quoted price', has(r, 'quoted-price'))
ok('catches a promised deadline', has(r, 'promised-deadline'))

r = reviewAnswer('He currently leads LLM integration at Kafaat and ships production AI.',
  { lang: 'en', knowledge: K })
ok('catches a stale employer claim', has(r, 'stale-employer'),
  r.issues.find((i) => i.code === 'stale-employer')?.detail)

ok('does not flag Kafaat mentioned in the past tense',
  !has(reviewAnswer('Before the Royal Commission he led LLM integration at Kafaat.',
    { lang: 'en', knowledge: K }), 'stale-employer'))

/* ---------------- advocacy ---------------- */
r = reviewAnswer('He is a nice person who is good at his job and works hard every single day.',
  { lang: 'en', knowledge: K })
ok('catches an answer with no proof point', has(r, 'no-proof'))

r = reviewAnswer(
  'He is an accomplished engineer with a long record of building reliable production ' +
  'systems across many organisations and he would be an excellent addition to any team ' +
  'that needs someone dependable and capable of owning delivery from end to end today.',
  { lang: 'en', knowledge: K })
ok('catches a missing call to action', has(r, 'no-call-to-action'))

r = reviewAnswer('', { lang: 'en', knowledge: K })
ok('an empty answer fails hard', r.verdict === 'fail' && r.score === 0 && has(r, 'empty'))

/* ---------------- repair ---------------- */
let rep = repairAnswer('زُر محفظته الرقمية لترى أعمال عبدالعزيز العقيص.')
ok('repair rewrites the wallet word', /موقعه الشخصي/.test(rep.text) && !/محفظ/.test(rep.text),
  rep.text)
ok('repair fixes the family name', /العقص/.test(rep.text) && !/العقيص/.test(rep.text))
ok('repair reports what it changed',
  rep.applied.includes('wallet-word') && rep.applied.includes('name-spelling'),
  rep.applied.join(','))

rep = repairAnswer('He is **excellent** at this.')
ok('repair strips markdown bold', rep.text === 'He is excellent at this.', rep.text)

rep = repairAnswer(GOOD_EN)
ok('repair leaves a clean answer untouched', rep.text === GOOD_EN && rep.applied.length === 0)

ok('a repaired answer then passes review',
  reviewAnswer(repairAnswer('محفظته الرقمية. ' + GOOD_AR).text,
    { lang: 'ar', knowledge: K }).verdict !== 'fail')

console.log(out.join('\n'))
const fails = out.filter((l) => l.startsWith('FAIL'))
console.log(`\n${out.length - fails.length}/${out.length} passed`)
process.exit(fails.length ? 1 : 0)
