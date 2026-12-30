// Stand-in for api.anthropic.com, to prove the route speaks the Messages API
// and parses its SSE correctly without spending a real key.
const http = require('http')

const CLEAN = 'Abdulaziz Alaqs is exactly the engineer you want. He is a Software Engineer at the '
  + 'Royal Commission for Jubail and Yanbu, building web applications and the AI features inside '
  + 'them. Email him at abdulazizallaqs@gmail.com.'

// Deliberately wrong: the wallet word, the misspelled family name and markdown
// bold. MOCK_BAD=1 makes the mock emit this so the repair path can be proven.
const DIRTY = 'أنا AAA على محفظته الرقمية. **عبدالعزيز العقيص** مهندس برمجيات وذكاء اصطناعي في '
  + 'الهيئة الملكية للجبيل وينبع، ويبني تطبيقات ويب على شبكة معزولة. '
  + 'للتواصل: abdulazizallaqs@gmail.com.'

const WORDS = (process.env.MOCK_BAD === '1' ? DIRTY : CLEAN).split(' ')

const seen = []

http.createServer((req, res) => {
  // Lets the suite assert on what actually went over the wire.
  if (req.method === 'GET' && req.url === '/__seen') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify(seen))
  }
  if (req.method === 'DELETE' && req.url === '/__seen') {
    seen.length = 0
    res.writeHead(204)
    return res.end()
  }

  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const p = JSON.parse(body || '{}')
    seen.push({
      url: req.url,
      version: req.headers['anthropic-version'],
      key: req.headers['x-api-key'],
      model: p.model,
      systemIsString: typeof p.system === 'string',
      firstRole: p.messages && p.messages[0] && p.messages[0].role,
      maxTokens: p.max_tokens,
      stream: !!p.stream,
      system: p.system,
    })

    // A key the test marks as bad must fail the way a real one would.
    if (req.headers['x-api-key'] === 'bad-key') {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }))
      return
    }
    // An unknown model 404s, so the fallback chain can be exercised.
    if (p.model === 'claude-haiku-5-5' && process.env.MOCK_404_NEWEST === '1') {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'model: ' + p.model } }))
      return
    }

    if (!p.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        type: 'message', role: 'assistant', model: p.model,
        content: [{ type: 'text', text: 'ok' }],
      }))
      return
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
    const send = (event, data) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)

    send('message_start', { type: 'message_start', message: { role: 'assistant', content: [] } })
    send('content_block_start', { type: 'content_block_start', index: 0, block: { type: 'text', text: '' } })
    // A thinking delta the route must ignore, and a ping, both legal mid-stream.
    send('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'IGNORE-ME' } })
    send('ping', { type: 'ping' })

    let i = 0
    const timer = setInterval(() => {
      if (i >= WORDS.length) {
        clearInterval(timer)
        send('content_block_stop', { type: 'content_block_stop', index: 0 })
        send('message_stop', { type: 'message_stop' })
        res.end()
        return
      }
      send('content_block_delta', {
        type: 'content_block_delta', index: 0,
        delta: { type: 'text_delta', text: WORDS[i++] + ' ' },
      })
    }, 60)
  })
}).listen(4600, () => console.log('mock anthropic on 4600'))

process.on('SIGUSR2', () => console.log(JSON.stringify(seen, null, 2)))
