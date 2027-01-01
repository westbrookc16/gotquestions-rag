import { getEncoding } from 'js-tiktoken';

const tokenizer = getEncoding('cl100k_base');
const passageLimit = 450;
const books = [
  'genesis gen ge gn', 'exodus exod ex', 'leviticus lev lv', 'numbers num nm',
  'deuteronomy deut dt', 'joshua josh jos', 'judges judg jdg', 'ruth ru',
  '1 samuel 1sam', '2 samuel 2sam', '1 kings 1kgs 1ki', '2 kings 2kgs 2ki',
  '1 chronicles 1chron 1chr', '2 chronicles 2chron 2chr', 'ezra ezr',
  'nehemiah neh', 'esther est', 'job', 'psalms psalm ps psa', 'proverbs prov pr',
  'ecclesiastes eccl ecc', 'song-of-solomon song-of-songs song sos',
  'isaiah isa is', 'jeremiah jer', 'lamentations lam', 'ezekiel ezek', 'daniel dan',
  'hosea hos', 'joel jl', 'amos am', 'obadiah obad', 'jonah jon', 'micah mic',
  'nahum nah', 'habakkuk hab', 'zephaniah zeph', 'haggai hag', 'zechariah zech',
  'malachi mal', 'matthew matt mt', 'mark mk mrk', 'luke lk luk', 'john jn jhn',
  'acts act', 'romans rom ro', '1 corinthians 1cor', '2 corinthians 2cor',
  'galatians gal', 'ephesians eph', 'philippians phil php', 'colossians col',
  '1 thessalonians 1thess 1thes', '2 thessalonians 2thess 2thes',
  '1 timothy 1tim', '2 timothy 2tim', 'titus tit', 'philemon philem phm',
  'hebrews heb', 'james jas jm', '1 peter 1pet 1pe', '2 peter 2pet 2pe',
  '1 john 1jn 1jhn', '2 john 2jn 2jhn', '3 john 3jn 3jhn', 'jude jud',
  'revelation revelations rev',
];

const aliases = new Map();
for (const book of books) {
  const names = book.toLowerCase().replace(/^([1-3]) /, '$1').split(' ');
  for (const name of names) aliases.set(name, names[0].replaceAll('-', ''));
}
const bookPattern = [...aliases.keys()].sort((a, b) => b.length - a.length)
  .map(name => name.replace(/^([1-3])/, '$1\\s*').replaceAll('-', '\\s+')).join('|');
const referencePattern = new RegExp(
  `\\b(${bookPattern})\\.?\\s+(\\d{1,3}):(\\d{1,3})(?:[–—-](\\d{1,3}))?\\b`, 'gi',
);
const chapterPattern = new RegExp(
  `\\b(${bookPattern})\\.?\\s+(?:chapter\\s+)?(\\d{1,3})\\b(?!\\s*:\\s*\\d)`, 'gi',
);

function canonicalBook(name) {
  return aliases.get(name.toLowerCase().replace(/\s+/g, '-').replace(/^([1-3])-/, '$1'));
}

export function bibleReferences(text) {
  const references = new Set();
  for (const [, name, chapter, first, last] of text.matchAll(referencePattern)) {
    const book = canonicalBook(name);
    const start = Number(first);
    const end = Math.min(Number(last ?? first), start + 175);
    for (let verse = start; verse <= Math.max(start, end); verse++) {
      references.add(`bibleref${book}${Number(chapter)}v${verse}`);
    }
  }
  return [...references].join(' ');
}

export function scriptureQuery(text) {
  const references = new Set(bibleReferences(text).split(' ').filter(Boolean));
  const chapterPhrases = new Set();
  for (const [, name, rawChapter] of text.matchAll(chapterPattern)) {
    const book = canonicalBook(name);
    const chapter = Number(rawChapter);
    references.add(`bibleref${book}${chapter}v:*`);
    const title = book.replace(/^([1-3])/, '$1 ');
    chapterPhrases.add(`"${title} ${chapter}"`);
    chapterPhrases.add(`"${title} chapter ${chapter}"`);
  }
  return {
    references: [...references].join(' | '),
    chapterKeywords: [...chapterPhrases].join(' OR '),
  };
}

export function isPlaceholderAnswer(answer) {
  return /^coming\s+soon[.!]?$/i.test(answer.trim());
}

export function parseArticle(markdown, filename) {
  const match = /^# ([^\n]+)\n+Source: ([^\n]+)\nAuthor: ([^\n]+)\n+## (Answer|Transcript)\n+([\s\S]+)$/
    .exec(markdown.replace(/\r\n/g, '\n').trim());
  if (!match) throw new Error(`Invalid article or transcript Markdown in ${filename}.`);

  const [, rawQuestion, rawUrl, author, section, answer] = match;
  const url = URL.parse(rawUrl.trim());
  const question = rawQuestion.trim();
  if (!question) throw new Error(`Missing title in ${filename}.`);
  if (section === 'Transcript') {
    if (author.trim() !== 'Trinity Gospel Church') {
      throw new Error(`Transcript author must be Trinity Gospel Church in ${filename}.`);
    }
    const videoUrl = sermonVideoUrl(url);
    if (!videoUrl) throw new Error(`Invalid HTTPS YouTube or Trinity Gospel Church media URL in ${filename}.`);
    const transcript = answer.split('\n')
      .filter(line => !isTranscriptTimestamp(line.trim()))
      .join('\n').trim();
    if (!transcript) throw new Error(`Missing transcript text in ${filename}.`);
    return { url: videoUrl, question, answer: transcript };
  }
  if (url?.origin === 'https://www.bibleref.com') {
    const canonical = bibleRefCommentaryUrl(rawUrl.trim());
    if (!canonical) {
      throw new Error(`Invalid BibleRef chapter or verse URL in ${filename}.`);
    }
    if (author.trim() !== 'BibleRef.com') {
      throw new Error(`BibleRef commentary author must be BibleRef.com in ${filename}.`);
    }
    return { url: canonical, question, answer };
  }
  if (url?.origin !== 'https://www.gotquestions.org' || !/^\/[^/]+\.html$/i.test(url.pathname)) {
    throw new Error(`Invalid source URL in ${filename}.`);
  }
  return { url: url.origin + url.pathname, question, answer };
}

export function bibleRefCommentaryUrl(value) {
  const url = URL.parse(value ?? '');
  if (url?.origin !== 'https://www.bibleref.com' || url.username || url.password) return;
  const path = /^\/[a-z0-9-]+\/(\d+)\/[a-z0-9-]+?(?:-chapter-(\d+)|-(\d+)-(\d+))\.html$/i.exec(url.pathname);
  if (path && path[1] === (path[2] ?? path[3])) return url.origin + url.pathname;
}

function isTranscriptTimestamp(line) {
  return /^(?:\d+:)?\d+:[0-5]\d$/.test(line)
    || /^(?:\d+ hours?(?:, \d+ minutes?)?(?:, \d+ seconds?)?|\d+ minutes?(?:, \d+ seconds?)?|\d+ seconds?)$/i.test(line);
}

function sermonVideoUrl(url) {
  if (url?.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (['trinitygospelchurch.org', 'www.trinitygospelchurch.org'].includes(url.hostname)) {
    const path = /^(\/media\/[a-z0-9_-]+\/[a-z0-9-]+)\/?$/i.exec(url.pathname)?.[1];
    return path && 'https://trinitygospelchurch.org' + path;
  }
  const id = youtubeVideoId(url);
  return id && 'https://www.youtube.com/watch?v=' + id;
}

function youtubeVideoId(url) {
  let id;
  if (url.hostname === 'youtu.be') id = url.pathname.slice(1);
  else if (['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v');
    else id = /^\/(?:live|shorts)\/([\w-]+)\/?$/.exec(url.pathname)?.[1];
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id ?? '') ? id : null;
}

export function tokenCount(text) {
  return tokenizer.encode(text, [], []).length;
}

export function chunkAnswer(answer) {
  const passages = [];
  let current = '';
  for (const paragraph of answer.split(/\n{2,}/)) {
    const combined = current ? current + '\n\n' + paragraph : paragraph;
    if (tokenCount(combined) <= passageLimit) {
      current = combined;
      continue;
    }
    if (current) passages.push(current);
    current = '';
    if (tokenCount(paragraph) <= passageLimit) {
      current = paragraph;
      continue;
    }
    // Split unusually long paragraphs on whitespace and retain the original text.
    for (const word of paragraph.match(/\S+\s*/gu) ?? []) {
      if (tokenCount(current + word) > passageLimit) {
        if (current) passages.push(current.trimEnd());
        current = '';
      }
      if (tokenCount(word) > passageLimit) {
        const characters = Array.from(word);
        while (characters.length) {
          const part = characters.splice(0, 100).join('');
          if (characters.length) passages.push(part);
          else current = part;
        }
      } else {
        current += word;
      }
    }
    current = current.trimEnd();
  }
  if (current) passages.push(current);
  return passages;
}
