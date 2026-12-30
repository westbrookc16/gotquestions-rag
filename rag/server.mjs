import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { research } from './agent.mjs';
import { answerQuestion } from './answer.mjs';

const port = Number(process.env.PORT || 3000);
const files = new Map([['/', 'index.html'], ['/chat.js', 'chat.js'], ['/style.css', 'style.css']]);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const host = '127.0.0.1';
createServer(async (req, res) => {
  const fail = code => res.writeHead(code).end();
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (![host, 'localhost'].some(name => req.headers.host === name + ':' + port)) return fail(403);
    if (req.method === 'GET' && files.has(req.url)) {
      const file = files.get(req.url);
      res.setHeader('Content-Type', types[file.split('.')[1]] + '; charset=utf-8');
      return res.end(await readFile(new URL('../web/' + file, import.meta.url)));
    }
    if (req.method !== 'POST' || !['/ask', '/speech'].includes(req.url)) return fail(404);
    if (req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['content-type'] !== 'application/json') return fail(403);
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > 64000) return fail(413);
    }
    const { question, history = [], text } = JSON.parse(raw) ?? {};
    if (req.url === '/speech') {
      if (typeof text !== 'string' || !text.trim() || text.length > 3000) return fail(400);
      if (!process.env.OPENAI_API_KEY) return fail(503);
      const audio = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + process.env.OPENAI_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'gpt-4o-mini-tts', voice: process.env.OPENAI_TTS_VOICE || 'coral',
          input: text, response_format: 'mp3',
          instructions: 'Read the text verbatim in a warm, conversational voice at a comfortable pace.',
        }),
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]),
      });
      if (!audio.ok) {
        console.error('OpenAI speech request failed:', audio.status);
        await audio.body?.cancel();
        return fail(502);
      }
      const mp3 = Buffer.from(await audio.arrayBuffer());
      res.setHeader('Content-Type', 'audio/mpeg');
      return res.end(mp3);
    }
    if (typeof question !== 'string' || !question.trim() || question.length > 1500 ||
        !Array.isArray(history) || history.length > 4 ||
        history.some(t => typeof t?.question !== 'string' || typeof t.answer !== 'string')) return fail(400);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    const send = event => res.write(JSON.stringify(event) + '\n');
    const signal = controller.signal;
    const rows = await research(question, { history, signal, onStatus: status => send({ status }) });
    signal.throwIfAborted();
    send({ status: 'Reading passages…' });
    function publish(result, done = false) {
      const sources = result.sources.map(s => ({
        ...s, text: rows.find(r => r.url === s.url && r.passage === s.passage).text,
      }));
      send({ ...result, sources, done });
    }
    const result = await answerQuestion(question, rows, { history, signal, onUpdate: publish });
    publish(result, true);
    res.end();
  } catch (error) {
    if (res.destroyed) return;
    if (!res.headersSent) return fail(error instanceof SyntaxError ? 400 : 500);
    console.error(error.message);
    res.end(JSON.stringify({ error: 'Could not complete the answer. Check the server terminal and try again.' }) + '\n');
  }
}).listen(port, host, () => console.log('Chat ready at http://' + host + ':' + port));
