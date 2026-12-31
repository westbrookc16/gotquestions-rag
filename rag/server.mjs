import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const port = Number(process.env.PORT || 3000);
const files = new Map([['/', 'index.html'], ['/chat.js', 'chat.js'], ['/style.css', 'style.css']]);
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css' };
const publicUrl = process.env.PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL;
const publicOrigin = publicUrl ? new URL(publicUrl) : null;
const host = publicOrigin ? '0.0.0.0' : '127.0.0.1';
const password = process.env.PILOT_PASSWORD;
if ((process.env.RENDER === 'true' && !publicOrigin) ||
    (publicOrigin && (publicOrigin.protocol !== 'https:' || !password))) {
  throw new Error('Hosted chat requires an HTTPS public origin and PILOT_PASSWORD.');
}
const digest = value => createHash('sha256').update(value).digest();
const expected = publicOrigin ? digest('pilot:' + password) : null;

function askAgent(question, history, signal, send) {
  const args = ['run', 'agent_search.py', '--stdin', '--stream'];
  if (process.env.GOTQUESTIONS_DEMO === '1') args.push('--demo');
  return new Promise((resolve, reject) => {
    let final;
    let stage = 'Starting the Python agent and waiting for OpenAI';
    console.info('Chat: ' + stage);
    const child = execFile('uv', args, {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      signal, timeout: 180_000,
    }, (error, _stdout, stderr) => {
      if (error) {
        const reason = stderr.trim() || (error.killed ? 'Python agent timed out.' : error.message);
        return reject(new Error(stage + ': ' + reason));
      }
      if (!final) return reject(new Error('Agent stream ended without a final answer.'));
      resolve(final);
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.status) {
          stage = event.status;
          console.info('Chat: ' + stage);
        }
        if (event.done) final = event;
        else if (!signal.aborted) send(event);
      } catch (error) {
        reject(error);
        child.kill();
      }
    });
    child.stdin.on('error', reject);
    child.stdin.end(JSON.stringify({ question, history }));
  });
}

createServer(async (req, res) => {
  const fail = code => res.writeHead(code).end();
  const controller = new AbortController();
  res.on('close', () => controller.abort());
  res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Cache-Control', 'no-store');
  try {
    if (req.method === 'GET' && req.url === '/healthz') return fail(204);
    const requestHost = req.headers.host;
    const allowedHosts = publicOrigin ? [publicOrigin.host] : [host + ':' + port, 'localhost:' + port];
    if (!allowedHosts.includes(requestHost)) return fail(403);
    if (expected) {
      const authorization = req.headers.authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/i);
      if (!authorization || !timingSafeEqual(expected, digest(Buffer.from(authorization[1], 'base64')))) {
        res.setHeader('WWW-Authenticate', 'Basic realm="GotQuestions pilot", charset="UTF-8"');
        return fail(401);
      }
    }
    if (req.method === 'GET' && files.has(req.url)) {
      const file = files.get(req.url);
      res.setHeader('Content-Type', types[file.split('.')[1]] + '; charset=utf-8');
      return res.end(await readFile(new URL('../web/' + file, import.meta.url)));
    }
    if (req.method !== 'POST' || !['/ask', '/speech'].includes(req.url)) return fail(404);
    if (req.headers.origin !== (publicOrigin?.origin ?? 'http://' + requestHost) ||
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
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' });
    const send = event => res.write(JSON.stringify(event) + '\n');
    const signal = controller.signal;
    send({ status: 'Waiting for the answer model…' });
    const result = await askAgent(question, history, signal, send);
    signal.throwIfAborted();
    send(result);
    res.end();
  } catch (error) {
    if (res.destroyed) return;
    if (!res.headersSent) return fail(error instanceof SyntaxError ? 400 : 500);
    console.error(error.message);
    res.end(JSON.stringify({ error: 'Could not complete the answer. Check the server terminal and try again.' }) + '\n');
  }
}).listen(port, host, () => console.log('Chat ready at ' + (publicOrigin?.origin ?? 'http://' + host + ':' + port)));
