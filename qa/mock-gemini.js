const http = require('http')
const WORDS = 'Gemini fallback is still alive and answering. Email abdulazizallaqs@gmail.com.'.split(' ')
http.createServer((req, res) => {
  let b=''; req.on('data',c=>b+=c); req.on('end',()=>{
    if (!req.url.includes('streamGenerateContent')) {
      res.writeHead(200,{'Content-Type':'application/json'})
      return res.end(JSON.stringify({candidates:[{content:{parts:[{text:'ok'}]}}]}))
    }
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    let i=0
    const t=setInterval(()=>{
      if(i>=WORDS.length){clearInterval(t);return res.end()}
      res.write('data: '+JSON.stringify({candidates:[{content:{parts:[{text:WORDS[i++]+' '}]}}]})+'\n\n')
    },50)
  })
}).listen(4599, ()=>console.log('mock gemini on 4599'))
