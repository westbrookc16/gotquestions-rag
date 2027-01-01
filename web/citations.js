export function add(parent, tag, text, name) {
  const element = document.createElement(tag);
  if (name) element.className = name;
  if (text) element.textContent = text;
  parent.append(element);
  return element;
}

export function renderCitedAnswer(container, result, renderActions) {
  container.replaceChildren();
  const sources = [...result.sources].sort((left, right) => left.id - right.id);
  const sourceIds = new Set(sources.map(source => source.id));
  const detailsById = new Map();

  for (const text of result.answer.split('\n\n')) {
    const paragraph = add(container, 'p');
    for (const part of text.split(/(\[\d+\])/)) {
      const id = /^\[\d+\]$/.test(part) ? Number(part.slice(1, -1)) : undefined;
      if (!sourceIds.has(id)) {
        paragraph.append(part);
        continue;
      }
      const button = add(paragraph, 'button', String(id), 'ref');
      button.type = 'button';
      button.title = 'Show source ' + id;
      button.onclick = () => {
        const details = detailsById.get(id);
        details.open = true;
        details.scrollIntoView({ block: 'nearest' });
      };
    }
  }

  renderActions?.(container);
  if (sources.length) add(container, 'h3', 'Sources');
  for (const source of sources) {
    const details = add(container, 'details');
    detailsById.set(source.id, details);
    const video = /^https:\/\/www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}$/.test(source.url);
    const churchVideo = /^https:\/\/trinitygospelchurch\.org\/media\/[a-z0-9_-]+\/[a-z0-9-]+$/i.test(source.url);
    const commentary = /^https:\/\/www\.bibleref\.com\/[a-z0-9-]+\/\d+\/[a-z0-9-]+\.html$/i.test(source.url);
    const publisher = source.source || (video || churchVideo ? 'Trinity Gospel Church' : commentary ? 'BibleRef.com' : 'GotQuestions');
    add(details, 'summary', '[' + source.id + '] ' + source.question + ' · ' + publisher + ' · Passage ' + source.passage);
    add(details, 'p', source.text);
    if (video || churchVideo || commentary || /^https:\/\/(www\.)?gotquestions\.org\//i.test(source.url)) {
      const label = video ? 'Watch on YouTube ↗'
        : churchVideo ? 'Watch on Trinity Gospel Church ↗'
        : commentary ? 'Read commentary on BibleRef.com ↗' : 'Read full article ↗';
      Object.assign(add(details, 'a', label), { href: source.url, target: '_blank', rel: 'noopener noreferrer' });
    }
  }
}

export function renderFollowUps(container, result, onSelect) {
  if (result.done === false || !result.supported || !result.follow_up_questions?.length) return;
  add(container, 'h3', 'Suggested follow-up questions');
  const list = add(container, 'ul', '', 'follow-ups');
  for (const question of result.follow_up_questions) {
    const item = add(list, 'li');
    if (onSelect) {
      const button = add(item, 'button', question);
      button.type = 'button';
      button.onclick = () => onSelect(question);
    } else {
      item.textContent = question;
    }
  }
}
