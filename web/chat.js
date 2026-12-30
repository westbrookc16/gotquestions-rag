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
  const heading = add(wrapper, 'h2', 'GotQuestions');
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
      if (!/^\[\d+\]$/.test(part)) { p.append(part); continue; }
      const id = Number(part.slice(1,-1));
      const button = add(p, 'button', id, 'ref');
      button.title = 'Show source ' + id;
      button.onclick = () => {
        refs[id].open = true;
        refs[id].scrollIntoView({ block: 'nearest' });
      };
    }
  }
  if (result.sources.length) add(el, 'h3', 'Sources');
  for (const s of result.sources) {
    const d = refs[s.id] = add(el, 'details');
    add(d, 'summary', '[' + s.id + '] ' + s.question + ' · Passage ' + s.passage);
    add(d, 'p', s.text);
    if (/^https:\/\/(www\.)?gotquestions\.org\//i.test(s.url)) {
      Object.assign(add(d, 'a', 'Read full article ↗'), { href:s.url, target:'_blank', rel:'noopener noreferrer' });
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
  const controller = request = new AbortController();
  input.value = '';
  resize();
  input.required = false;
  $('#send').textContent = '■';
  $('#send').ariaLabel = 'Stop answer';
  $('#intro').hidden = true;
  add(article, 'div', question, 'user');
  const reply = createReply(question);
  add(reply, 'p', 'Searching…');
  scroll.scrollTop = scroll.scrollHeight;
  try {
    const history = current.slice(-4).map(({question, answer}) => ({question, answer}));
    const response = await fetch('/ask', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({question, history}), signal:controller.signal,
    });
    if (!response.ok) throw Error();
    let pending = '';
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      if (controller !== request) return;
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        const bottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 60;
        if (event.error) throw Error();
        if (event.status) reply.querySelector('p').textContent = event.status;
        else render(reply, event);
        if (bottom) scroll.scrollTop = scroll.scrollHeight;
        if (event.done) {
          current.push({question, ...event});
          chats = [current, ...chats.filter(chat => chat !== current)];
          menu();
          save();
          return;
        }
      }
    }
    throw Error();
  } catch {
    if (controller !== request) return;
    reply.replaceChildren();
    add(reply, 'p', controller.signal.aborted ? 'Answer stopped.' : 'Could not finish the answer. Check the server terminal.');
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
openChat();
