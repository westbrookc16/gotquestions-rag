import { apiFetch, BrowserVerificationError } from './api.js';

const $ = selector => document.querySelector(selector);
const input = $('textarea'), scroll = $('#scroll'), article = $('article');
const mobile = matchMedia('(max-width:760px)');
const key = 'gotquestions.chats.v1';
let chats = [], current, request;
try { chats = JSON.parse(localStorage.getItem(key) || '[]'); } catch {}
function save() {
  try { localStorage.setItem(key, JSON.stringify(chats)); }
  catch { $('#storage').textContent = 'Could not save changes to this browser'; }
}
class RequestError extends Error {}
async function checkResponse(response) {
  if (response.ok) return;
  if (response.status === 429) {
    const result = await response.json().catch(() => null);
    throw new RequestError(result?.error || 'The pilot is busy. Try again later.');
  }
  throw Error();
}
function add(parent, tag, text, name) {
  const el = document.createElement(tag);
  if (name) el.className = name;
  if (text) el.textContent = text;
  parent.append(el);
  return el;
}
function menu() {
  const nav = $('nav');
  nav.replaceChildren();
  if (!chats.length) add(nav, 'p', 'No chats yet');
  for (const chat of chats) {
    const title = chat[0].question;
    const button = add(nav, 'button', title, chat === current ? 'active' : '');
    button.title = title;
    button.onclick = () => openChat(chat);
  }
  $('#clear').hidden = !chats.length;
}
function createReply(question) {
  const previous = article.querySelector('.reply h2[aria-current]');
  if (previous) {
    previous.removeAttribute('aria-current');
    previous.setAttribute('aria-label', 'Answer to ' + previous.dataset.question);
  }
  const wrapper = add(article, 'div', '', 'reply');
  const heading = add(wrapper, 'h2', 'Answer');
  heading.dataset.question = question;
  heading.setAttribute('aria-current', 'true');
  heading.setAttribute('aria-label', 'Current answer to ' + question);
  // Keep the heading in place while the answer streams.
  return add(wrapper, 'div');
}
function render(el, result) {
  el.replaceChildren();
  const refs = [];
  for (const text of result.answer.split('\n\n')) {
    const p = add(el, 'p');
    for (const part of text.split(/(\[\d+\])/)) {
      if (!/^\[\d+\]$/.test(part) || !result.sources.some(s => s.id === Number(part.slice(1,-1)))) { p.append(part); continue; }
      const id = Number(part.slice(1,-1));
      const button = add(p, 'button', id, 'ref');
      button.title = 'Show source ' + id;
      button.onclick = () => {
        refs[id].open = true;
        refs[id].scrollIntoView({ block: 'nearest' });
      };
    }
  }
  let play;
  if (result.done !== false && result.answer.trim()) {
    play = add(el, 'button', '▶ Play answer', 'play-answer');
    play.type = 'button';
    play.onclick = () => {
      if (speechButton === play) return stopVoice();
      speak(result.answer, play);
    };
  }
  if (result.sources.length) add(el, 'h3', 'Sources');
  for (const s of result.sources) {
    const d = refs[s.id] = add(el, 'details');
    const video = /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(s.url);
    const commentary = /^https:\/\/www\.bibleref\.com\/[a-z0-9-]+\/\d+\/[a-z0-9-]+\.html$/i.test(s.url);
    const source = s.source || (video ? 'Trinity Gospel Church' : commentary ? 'BibleRef.com' : 'GotQuestions');
    add(d, 'summary', '[' + s.id + '] ' + s.question + ' · ' + source + ' · Passage ' + s.passage);
    add(d, 'p', s.text);
    if (video || commentary || /^https:\/\/(www\.)?gotquestions\.org\//i.test(s.url)) {
      const label = video ? 'Watch on YouTube ↗' : commentary ? 'Read commentary on BibleRef.com ↗' : 'Read full article ↗';
      Object.assign(add(d, 'a', label), { href:s.url, target:'_blank', rel:'noopener noreferrer' });
    }
  }
}
function resize() {
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
}
function idle() {
  request = null;
  $('#send').textContent = '↑';
  $('#send').ariaLabel = 'Send question';
  input.required = true;
  input.placeholder = current.length ? 'Ask a follow-up…' : 'Ask a question about the Bible…';
}
function openChat(chat = []) {
  $('#answerStatus').textContent = '';
  stopVoice();
  request?.abort();
  current = chat;
  idle();
  input.value = '';
  resize();
  menu();
  if (mobile.matches) $('#sidebar').hidden = true;
  $('#intro').hidden = !!chat.length;
  article.replaceChildren();
  for (const turn of chat) {
    add(article, 'div', turn.question, 'user');
    render(createReply(turn.question), turn);
  }
  scroll.scrollTop = chat.length ? scroll.scrollHeight : 0;
}
async function ask(question) {
  if (!question || request) return;
  stopVoice();
  const controller = request = new AbortController();
  input.value = '';
  resize();
  input.required = false;
  $('#send').textContent = '■';
  $('#send').ariaLabel = 'Stop answer';
  $('#intro').hidden = true;
  add(article, 'div', question, 'user');
  const reply = createReply(question);
  const progress = add(reply, 'p');
  function report(message) {
    progress.textContent = message;
    $('#answerStatus').textContent = message;
  }
  report('Searching…');
  scroll.scrollTop = scroll.scrollHeight;
  try {
    const history = current.slice(-4).map(({question, answer}) => ({question, answer}));
    const started = performance.now();
    let firstCitedParagraphMs = null;
    const response = await apiFetch('/ask', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({question, history}), signal:controller.signal,
    });
    await checkResponse(response);
    let pending = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      if (controller !== request) return;
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        const bottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
        if (event.error) throw new RequestError(event.error);
        if (event.reset) reply.replaceChildren(progress);
        if (event.status) report(event.status);
        else {
          render(reply, event);
          if (firstCitedParagraphMs === null && event.sources?.length) {
            firstCitedParagraphMs = Math.round(performance.now() - started);
          }
        }
        if (bottom) scroll.scrollTop = scroll.scrollHeight;
        if (event.done) {
          if (!controller.signal.aborted) $('#answerStatus').textContent = 'Answer complete.';
          const { timings, ...answer } = event;
          console.info('Text answer timing (ms)', {
            ...timings,
            firstCitedParagraphMs,
            completeMs: Math.round(performance.now() - started),
          });
          current.push({question, ...answer});
          chats = [current, ...chats.filter(chat => chat !== current)];
          menu();
          save();
          return;
        }
      }
    }
    throw Error();
  } catch (error) {
    if (controller !== request) return;
    reply.replaceChildren(progress);
    if (controller.signal.aborted) report('Answer stopped.');
    else if (error instanceof RequestError || error instanceof BrowserVerificationError) report(error.message);
    else report('Could not finish the answer. Check the server terminal.');
    add(reply, 'button', 'Try again').onclick = () => ask(question);
  } finally {
    if (controller === request) idle();
  }
}
for (const [icon, text] of [['♡','How can I overcome anxiety?'],['☼','What is the meaning of grace?'],['✧','How did Jesus teach us to pray?'],['¶','What does John 3:16 mean?']]) {
  const b = add($('#ideas'), 'button');
  add(b, 'span', icon);
  b.append(text);
  b.onclick = () => ask(text);
}
$('form').onsubmit = e => {
  e.preventDefault();
  if (request) request.abort();
  else ask(input.value.trim());
};
input.oninput = resize;
input.onkeydown = e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!request) $('form').requestSubmit();
  }
};
$('#toggle').onclick = () => $('#sidebar').hidden = !$('#sidebar').hidden;
$('main').addEventListener('click', e => {
  if (mobile.matches && !e.target.closest('#toggle')) $('#sidebar').hidden = true;
});
mobile.onchange = () => $('#sidebar').hidden = mobile.matches;
$('#fresh').onclick = $('#newChat').onclick = () => openChat();
$('#clear').onclick = () => {
  if (!confirm('Delete all saved chats from this browser?')) return;
  chats = [];
  save();
  openChat();
};
const statusLine = $('#voiceStatus');
let speech, speechButton, speechAudio;
function voiceStatus(message = '') {
  statusLine.textContent = message;
}
function stopVoice(message = '') {
  if (speech) {
    speech.abort();
    speech = null;
  }
  if (speechButton) {
    speechButton.textContent = '▶ Play answer';
    speechButton = null;
  }
  voiceStatus(message);
}
function prepareSpeechAudio() {
  // Start Web Audio from the playback button's click.
  if (window.AudioContext) {
    speechAudio ??= new AudioContext();
    if (speechAudio.state === 'suspended') speechAudio.resume().catch(() => {});
  }
}
async function speak(answer, button) {
  stopVoice();
  prepareSpeechAudio();
  const controller = speech = new AbortController();
  speechButton = button;
  if (button) button.textContent = '■ Stop playback';
  const { signal } = controller;
  let text = answer.replace(/\[\d+\]/g, '').trim();
  try {
    while (text) {
      let end = Math.min(text.length, 3000);
      if (end < text.length) {
        const sentence = text.lastIndexOf('. ', end - 1);
        const space = text.lastIndexOf(' ', end);
        if (sentence > 1500) end = sentence + 1;
        else if (space > 0) end = space;
      }
      voiceStatus('Preparing OpenAI voice…');
      const response = await apiFetch('/speech', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, end) }), signal,
      });
      await checkResponse(response);
      const blob = await response.blob();
      signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const player = new Audio(url);
      let source, gain;
      try {
        if (speechAudio?.state === 'running') {
          source = speechAudio.createMediaElementSource(player);
          gain = speechAudio.createGain();
          gain.gain.value = 1.5;
          source.connect(gain).connect(speechAudio.destination);
        }
        voiceStatus('Playing answer aloud');
        await new Promise((resolve, reject) => {
          player.onended = resolve;
          player.onerror = reject;
          signal.addEventListener('abort', () => { player.pause(); reject(signal.reason); }, { once: true });
          player.play().catch(reject);
        });
      } finally {
        source?.disconnect();
        gain?.disconnect();
        URL.revokeObjectURL(url);
      }
      text = text.slice(end).trim();
    }
    if (!signal.aborted) stopVoice();
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof RequestError || error instanceof BrowserVerificationError) stopVoice(error.message);
    else if (error.name === 'NotAllowedError') stopVoice('Allow audio playback in your browser for this site.');
    else stopVoice('OpenAI voice playback failed. Check the server terminal.');
  }
}
window.addEventListener('pagehide', () => stopVoice());
openChat();
