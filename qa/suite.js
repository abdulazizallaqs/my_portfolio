// Regression suite for the portfolio: behaviour, bilingual routing, SEO and
// the streaming assistant. Run against a server started with the Anthropic
// mock so the chat path is exercised for real.
//
//   node /root/qa/suite.js http://localhost:PORT
const { chromium } = require('playwright')

const BASE = (process.argv[2] || 'http://localhost:3400').replace(/\/$/, '')
const out = []
const ok = (n, c, d = '') => out.push(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  → ' + d : ''}`)
const NO_SMOOTH = 'html{scroll-behavior:auto !important}'

;(async () => {
  const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium' })

  // ================= 1. theme + language routing =================
  {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } })
    const errs = []
    p.on('pageerror', (e) => errs.push(String(e)))
    await p.goto(BASE, { waitUntil: 'networkidle' })

    const st = () =>
      p.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        light: document.documentElement.classList.contains('light'),
      }))

    ok('default is English + dark', JSON.stringify(await st()) === '{"lang":"en","dir":"ltr","light":false}',
      JSON.stringify(await st()))

    await p.click('nav button[aria-label*="light mode" i]')
    await p.waitForTimeout(400)
    ok('theme toggle → light', (await st()).light)
    ok('theme stored', (await p.evaluate(() => localStorage.getItem('aa.theme'))) === 'light')
    await p.reload({ waitUntil: 'networkidle' })
    await p.waitForTimeout(600)
    ok('theme survives reload', (await st()).light)

    await p.click('nav a[aria-label*="Arabic" i]')
    await p.waitForLoadState('networkidle')
    await p.waitForTimeout(900)
    ok('language switch navigates to /ar', new URL(p.url()).pathname === '/ar', p.url())
    const ar = await st()
    ok('/ar is Arabic + RTL', ar.lang === 'ar' && ar.dir === 'rtl', JSON.stringify(ar))
    ok('theme survives the language switch', ar.light)

    const navAr = await p.$$eval('nav a', (ns) => ns.map((n) => n.textContent.trim()).slice(1, 4))
    ok('nav text is Arabic', /[\u0600-\u06FF]/.test(navAr.join('')), navAr.join(', '))

    const greeting = await p.evaluate(() => document.body.innerText.slice(0, 400))
    ok('Arabic greeting is السلام عليكم', /السلام عليكم/.test(greeting) && !/مرحبا/.test(greeting))

    await p.click('nav a[aria-label*="الإنجليزية"]')
    await p.waitForLoadState('networkidle')
    await p.waitForTimeout(700)
    ok('switches back to /', new URL(p.url()).pathname === '/' && (await st()).lang === 'en')

    ok('no uncaught page errors', errs.length === 0, errs.slice(0, 2).join(' | '))
    await p.close()
  }

  // ================= 2. experience: the new role =================
  for (const [path, company, duration, bits] of [
    ['/', 'Royal Commission for Jubail and Yanbu', 'Oct 2026 — Present',
      [/security systems/i, /integrat/i, /web application/i,
       /air-gapped/i, /self-hosted Git/i, /on-premise|on-premises/i,
       /package mirror/i, /supply-chain|change-control/i]],
    ['/ar', 'الهيئة الملكية للجبيل وينبع', 'أكتوبر 2026',
      [/أمنية/, /دمج/, /تطبيقات ويب/,
       /معزولة عن الإنترنت/, /Git الداخلي/, /محلي/,
       /مرايا حزم/, /سلسلة التوريد|ضبط التغيير/]],
  ]) {
    const p = await b.newPage({ viewport: { width: 1440, height: 950 } })
    await p.goto(BASE + path, { waitUntil: 'networkidle' })
    await p.addStyleTag({ content: NO_SMOOTH })
    await p.evaluate(() => document.querySelector('#experience').scrollIntoView())
    await p.waitForTimeout(1400)

    const text = await p.$eval('#experience', (n) => n.innerText)
    ok(`${path}: the new role is listed`, text.includes(company), company)
    ok(`${path}: dated from last October`, text.includes(duration), duration)

    // It must be the first entry — a portfolio that buries the current job is wrong.
    const firstCompany = await p.evaluate(() => {
      const sec = document.querySelector('#experience')
      const t = sec.innerText
      return t.indexOf('Royal Commission') >= 0 || t.indexOf('الهيئة الملكية') >= 0
        ? Math.min(...[t.indexOf('Royal Commission'), t.indexOf('الهيئة الملكية')].filter((i) => i >= 0))
        : -1
    })
    const kafaatAt = await p.evaluate(() => {
      const t = document.querySelector('#experience').innerText
      return Math.max(t.indexOf('Kafaat'), t.indexOf('كفاءات'))
    })
    ok(`${path}: the current role comes first`, firstCompany >= 0 && firstCompany < kafaatAt,
      `${firstCompany} < ${kafaatAt}`)

    // Expand it and check the detail actually rendered.
    await p.click('#experience button, #experience [role="button"]').catch(() => {})
    await p.waitForTimeout(700)
    const full = await p.$eval('#experience', (n) => n.innerText)
    ok(`${path}: the detail mentions what he does there`, bits.every((r) => r.test(full)),
      bits.filter((r) => !r.test(full)).join(' '))

    ok(`${path}: only one role says "present"`,
      (full.match(/Present|حتى الآن/g) || []).length === 1,
      String((full.match(/Present|حتى الآن/g) || []).length))
    await p.close()
  }

  // ================= 2b. the new skills render =================
  for (const [path, needles] of [
    ['/', ['Air-Gapped Development', 'Self-Hosted Git', 'On-Premise Deployment',
           'Self-Hosted CI/CD', 'Internal Package Mirrors', 'Dependency Vetting',
           'Offline Model Serving', 'Security Systems']],
    ['/ar', ['التطوير على شبكات معزولة', 'Git مُستضاف داخلياً',
             'النشر داخل البنية المحلية', 'CI/CD مُستضاف ذاتياً',
             'مرايا حزم داخلية', 'فحص الاعتماديات', 'تشغيل النماذج دون اتصال']],
  ]) {
    const p = await b.newPage({ viewport: { width: 1440, height: 950 } })
    await p.goto(BASE + path, { waitUntil: 'networkidle' })
    await p.addStyleTag({ content: NO_SMOOTH })
    await p.evaluate(() => document.querySelector('#skills').scrollIntoView())
    await p.waitForTimeout(1200)
    // The carousel shows one category at a time, so click through them all.
    const tabs = await p.$$('#skills button')
    const seen = new Set()
    for (const t of tabs) {
      await t.click().catch(() => {})
      await p.waitForTimeout(450)
      const txt = await p.$eval('#skills', (n) => n.innerText)
      needles.forEach((x) => { if (txt.includes(x)) seen.add(x) })
    }
    const missing = needles.filter((x) => !seen.has(x))
    ok(`${path}: the air-gapped skills are listed`, missing.length === 0, missing.join(' | '))

    // Present in the DOM is not the same as on screen: an RTL carousel can slide
    // the active panel clean out of its container and still "contain" the text.
    // Each click resets the 10s auto-advance timer, so stepping through at ~2.5s
    // an entry keeps the carousel under the test's control and measures it at rest.
    const offscreen = []
    for (let i = 0; i < tabs.length; i++) {
      await tabs[i].click().catch(() => {})
      await p.waitForTimeout(2500)
      const m = await p.evaluate((idx) => {
        const host = document.querySelector('#skills .overflow-hidden')
        const panel = document.querySelectorAll('#skills .flex-shrink-0')[idx]
        const pb = panel.getBoundingClientRect()
        const hb = host.getBoundingClientRect()
        const overlap = (Math.min(pb.right, hb.right) - Math.max(pb.left, hb.left)) / pb.width
        const dots = [...document.querySelectorAll('#skills .justify-center.mt-10 > div')]
        return {
          active: dots.findIndex((d) => d.className.includes('w-12')),
          pct: Math.round(overlap * 100),
          label: document.querySelectorAll('#skills button')[idx]?.textContent?.trim(),
        }
      }, i)
      // Only judge the panel the carousel actually settled on.
      if (m.active === i && m.pct < 99) offscreen.push(`${m.label} (${m.pct}%)`)
    }
    ok(`${path}: every skills category sits fully inside the panel`,
      offscreen.length === 0, offscreen.join(' | '))

    if (path === '/ar') {
      const txt = await p.$eval('#skills', (n) => n.innerText)
      ok('/ar: skill labels are translated, not left in English',
        /دمج نماذج اللغة/.test(txt) || /نمذجة البيانات/.test(txt) || /التطوير على شبكات معزولة/.test(txt))
    }
    await p.close()
  }

  // ================= 3. the About copy follows =================
  {
    const p = await b.newPage({ viewport: { width: 1440, height: 950 } })
    await p.goto(BASE, { waitUntil: 'networkidle' })
    const about = await p.$eval('#about', (n) => n.innerText)
    ok('About names the current employer', /Royal Commission/i.test(about))
    ok('About no longer says he is "now" at Kafaat', !/now[^.]{0,40}Kafaat/i.test(about))
    ok('About mentions the air-gapped network', /air-gapped/i.test(about))

    const contact = await p.$eval('#contact', (n) => n.innerText)
    ok('Contact says he is based in Jubail', /Jubail/.test(contact) && !/based in Riyadh/.test(contact))
    const loc = await p.evaluate(() => {
      const h3 = [...document.querySelectorAll('#contact h3')].find((n) => /Get in Touch/i.test(n.textContent))
      const rows = [...h3.parentElement.querySelectorAll('a')]
      return rows[2]?.querySelector('p:last-child')?.textContent?.trim()
    })
    ok('the Location card shows Jubail', /Jubail/.test(loc || ''), loc)

    const exp = await p.$eval('#experience', (n) => n.innerText)
    ok('the COOP keeps its real city', /Riyadh/.test(exp), 'Clear Vision was in Riyadh')
    await p.close()
  }

  // ================= 4. SEO, both pages =================
  for (const [path, canon, nameRe, locale] of [
    ['/', 'https://abdulazizallaqs.com/', /Abdulaziz Alaqs/, 'en_US'],
    ['/ar', 'https://abdulazizallaqs.com/ar', /عبدالعزيز العقص/, 'ar_SA'],
  ]) {
    const p = await b.newPage()
    const res = await p.goto(BASE + path, { waitUntil: 'networkidle' })
    const seo = await p.evaluate(() => {
      const meta = (s) => document.querySelector(s)?.content || ''
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')]
        .map((s) => JSON.parse(s.textContent))
      const graph = ld.flatMap((g) => g['@graph'] || [g])
      return {
        title: document.title,
        desc: meta('meta[name="description"]'),
        canonical: document.querySelector('link[rel="canonical"]')?.href || '',
        locale: meta('meta[property="og:locale"]'),
        h1: [...document.querySelectorAll('h1')].map((n) => n.textContent.trim()),
        alts: [...document.querySelectorAll('link[rel="alternate"]')].map((l) => `${l.hreflang}:${l.href}`),
        types: graph.map((n) => n['@type']),
        worksFor: graph.find((n) => n['@type'] === 'Person')?.worksFor?.name,
        locality: graph.find((n) => n['@type'] === 'Person')?.address?.addressLocality,
      }
    })
    ok(`${path}: serves 200`, res.status() === 200, String(res.status()))
    ok(`${path}: title carries the right name`, nameRe.test(seo.title), seo.title.slice(0, 60))
    ok(`${path}: exactly one H1 with the name`, seo.h1.length === 1 && nameRe.test(seo.h1[0]),
      seo.h1.join(' | '))
    ok(`${path}: canonical`, seo.canonical === canon, seo.canonical)
    ok(`${path}: og:locale`, seo.locale === locale, seo.locale)
    ok(`${path}: hreflang both ways`,
      seo.alts.some((a) => a.startsWith('en:')) && seo.alts.some((a) => a.startsWith('ar:')),
      seo.alts.join(' '))
    ok(`${path}: JSON-LD graph complete`,
      ['Person', 'ProfessionalService', 'WebSite', 'SoftwareApplication'].every((t) => seo.types.includes(t)),
      seo.types.join(','))
    ok(`${path}: structured data names the current employer`,
      /Royal Commission|الهيئة الملكية/.test(seo.worksFor || ''), seo.worksFor)
    ok(`${path}: structured data places him in Jubail`,
      /Jubail|الجبيل/.test(seo.locality || ''), seo.locality)
    ok(`${path}: the description says Jubail, not Riyadh`,
      /Jubail|الجبيل/.test(seo.desc) && !/Riyadh|الرياض/.test(seo.desc))
    await p.close()
  }

  // ================= 5. projects, contact, hero stability =================
  {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } })
    await p.goto(BASE, { waitUntil: 'networkidle' })
    await p.addStyleTag({ content: NO_SMOOTH })
    await p.evaluate(() => document.querySelector('#projects').scrollIntoView())
    await p.waitForTimeout(1300)

    ok('heading is "Projects"', (await p.$eval('#projects h2', (n) => n.textContent.trim())) === 'Projects')
    const live = await p.$$eval('#projects a[target="_blank"]', (ns) =>
      ns.filter((n) => n.textContent.trim() === 'Live').map((n) => n.href))
    ok('four LIVE buttons', live.length === 4, String(live.length))
    ok('no "Featured" label survives', await p.$$eval('#projects', (n) => !/Featured/i.test(n[0].textContent)))
    const titles = await p.$$eval('#projects h3', (ns) => ns.map((n) => n.textContent))
    ok('Young Heroes, not Math Heroes',
      titles.some((t) => /Young Heroes/.test(t)) && !titles.some((t) => /Math Heroes/.test(t)))

    await p.evaluate(() => document.querySelector('#contact').scrollIntoView())
    await p.waitForTimeout(1200)
    const labels = await p.evaluate(() => {
      const h3 = [...document.querySelectorAll('#contact h3')].find((n) => /Get in Touch/i.test(n.textContent))
      return [...h3.parentElement.querySelectorAll('a')].map((a) => a.querySelector('p')?.textContent?.trim())
    })
    ok('Get in Touch has the five entries',
      JSON.stringify(labels) === JSON.stringify(['Email', 'Phone', 'Location', 'GitHub', 'WhatsApp']),
      labels.join(', '))

    // Scroll the whole page first: lazy images only decode once in view.
    const height = await p.evaluate(() => document.body.scrollHeight)
    for (let y = 0; y < height; y += 600) {
      await p.evaluate((v) => window.scrollTo(0, v), y)
      await p.waitForTimeout(120)
    }
    await p.waitForTimeout(1200)
    const imgs = await p.$$eval('img', (ns) => ns.map((i) => ({ ok: i.naturalWidth > 0, alt: i.alt })))
    ok('all images load with alt text', imgs.every((i) => i.ok && i.alt), JSON.stringify(imgs.filter((i) => !i.ok || !i.alt)))

    const anchors = await p.$$eval('a[href^="#"]', (ns) =>
      ns.map((n) => n.getAttribute('href')).filter((h) => h !== '#')
        .filter((h) => !document.querySelector(h)))
    ok('every in-page anchor resolves', anchors.length === 0, anchors.join(' '))
    await p.close()
  }

  {
    // The hero's rotating role line must not resize and shove the page around.
    const p = await b.newPage({ viewport: { width: 390, height: 844 } })
    await p.goto(BASE, { waitUntil: 'networkidle' })
    await p.waitForTimeout(2500)
    const sample = () => p.evaluate(() => ({
      cta: Math.round(document.querySelector('a[href="#assistant"]').getBoundingClientRect().top),
      h: Math.round(document.querySelector('section h2 + p').getBoundingClientRect().height),
    }))
    const xs = []
    for (let i = 0; i < 20; i++) { xs.push(await sample()); await p.waitForTimeout(500) }
    const tops = xs.map((s) => s.cta)
    ok('hero does not jump while roles rotate', Math.max(...tops) - Math.min(...tops) === 0,
      `${Math.max(...tops) - Math.min(...tops)}px over 10s`)
    ok('role line keeps one reserved height', new Set(xs.map((s) => s.h)).size === 1,
      [...new Set(xs.map((s) => s.h))].join(','))
    await p.close()
  }

  // ================= 6. the assistant streams =================
  for (const [path, question] of [['/', 'Where does he work now?'], ['/ar', 'أين يعمل الآن؟']]) {
    const p = await b.newPage({ viewport: { width: 1280, height: 900 } })
    await p.goto(BASE + path, { waitUntil: 'networkidle' })
    await p.addStyleTag({ content: NO_SMOOTH })
    await p.evaluate(() => document.querySelector('#assistant').scrollIntoView())
    await p.waitForTimeout(800)
    await p.fill('#assistant input', question)
    const t0 = Date.now()
    await p.press('#assistant input', 'Enter')

    const bubble = '#assistant .whitespace-pre-wrap >> nth=1'
    await p.waitForSelector(bubble, { timeout: 15000 })
    const firstPaint = Date.now() - t0
    const lens = []
    for (let i = 0; i < 10; i++) { lens.push((await p.textContent(bubble)).length); await p.waitForTimeout(300) }
    ok(`${path}: first words appear fast`, firstPaint < 1500, `${firstPaint}ms`)
    ok(`${path}: the answer streams in`, lens.some((l, i) => i > 0 && l > lens[i - 1]), lens.join('→'))
    const final = await p.textContent(bubble)
    ok(`${path}: full answer arrives`, final.includes('abdulazizallaqs@gmail.com'), `${final.length} chars`)
    ok(`${path}: no thinking text leaks into the bubble`, !/IGNORE-ME/.test(final))
    await p.close()
  }

  // ============ 7. what actually goes over the wire ============
  // The Arabic reply once called the site a "محفظة" (a wallet for money).
  // That is a prompt problem, so assert the instruction really reaches the model.
  {
    const MOCK = process.env.MOCK_BASE || 'http://127.0.0.1:4600'
    await fetch(MOCK + '/__seen', { method: 'DELETE' }).catch(() => {})

    for (const lang of ['ar', 'en']) {
      await fetch(BASE + '/api/assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'من هو؟' }], lang }),
      }).then((r) => r.text()).catch(() => '')
    }

    const seen = await fetch(MOCK + '/__seen').then((r) => r.json()).catch(() => [])
    const ar = seen.find((x) => /ARABIC WORDING/.test(x.system || ''))
    const en = seen.find((x) => !/ARABIC WORDING/.test(x.system || ''))

    ok('the Arabic request carries the wording rules', !!ar)
    ok('the rule forbids محفظة by name', /NEVER call this site a "محفظة"/.test(ar?.system || ''))
    ok('it prescribes the right word instead', /موقعه الشخصي/.test(ar?.system || ''))
    ok('the English request does not carry Arabic-only rules', !!en && seen.length === 2,
      `${seen.length} requests`)
    ok('the prompt teaches the air-gapped differentiator',
      /AIR-GAPPED network/.test(ar?.system || '') && /isolated network/.test(ar?.system || ''))
    ok('the prompt names the current employer first',
      /Royal Commission for Jubail and Yanbu/.test(ar?.system || ''))
    ok('the knowledge base carries the new achievements',
      /self-hosted Git server/i.test(ar?.system || '') &&
      /package mirrors/i.test(ar?.system || ''))
    ok('the system prompt is sent as a plain string', typeof ar?.system === 'string')
  }

  // ============ 8. the answer reviewer, end to end ============
  // The mock is restarted in bad mode by the runner; these assertions prove the
  // repair reaches the browser rather than only the server log.
  if (process.env.MOCK_BAD === '1') {
    const body = await fetch(BASE + '/api/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'من هو؟' }], lang: 'ar' }),
    }).then((r) => r.text())

    ok('repair: the wallet word never reaches the browser', !/محفظ/.test(body), body.slice(0, 60))
    ok('repair: it becomes grammatical Arabic, not "موقعه الرقمية"',
      /موقعه الشخصي/.test(body) && !/موقعه الرقمية/.test(body), body.slice(0, 40))
    ok('repair: the family name is corrected', /العقص/.test(body) && !/العقيص/.test(body))
    ok('repair: markdown is stripped', !/\*\*/.test(body))
    ok('repair: the rest of the answer is untouched',
      /الهيئة الملكية للجبيل وينبع/.test(body) && /abdulazizallaqs@gmail\.com/.test(body))
  }

  await b.close()
  console.log(out.join('\n'))
  const fails = out.filter((r) => r.startsWith('FAIL'))
  console.log(`\n${out.length - fails.length}/${out.length} passed`)
  process.exit(fails.length ? 1 : 0)
})()
