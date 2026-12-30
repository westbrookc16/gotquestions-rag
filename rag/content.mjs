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

export function bibleReferences(text) {
  const references = new Set();
  for (const [, name, chapter, first, last] of text.matchAll(referencePattern)) {
    const book = aliases.get(name.toLowerCase().replace(/\s+/g, '-').replace(/^([1-3])-/, '$1'));
    const start = Number(first);
    const end = Math.min(Number(last ?? first), start + 175);
    for (let verse = start; verse <= Math.max(start, end); verse++) {
      references.add(`bibleref${book}${Number(chapter)}v${verse}`);
    }
  }
  return [...references].join(' ');
}

export function parseArticle(markdown, filename) {
  const match = /^# ([^\n]+)\n+Source: ([^\n]+)\nAuthor: [^\n]+\n+## Answer\n+([\s\S]+)$/
    .exec(markdown.replace(/\r\n/g, '\n').trim());
  if (!match) throw new Error(`Invalid article Markdown in ${filename}.`);

  const [, rawQuestion, rawUrl, answer] = match;
  const url = URL.parse(rawUrl.trim());
  if (url?.origin !== 'https://www.gotquestions.org' || !/^\/[^/]+\.html$/i.test(url.pathname)) {
    throw new Error(`Invalid source URL in ${filename}.`);
  }
  return { url: url.origin + url.pathname, question: rawQuestion.trim(), answer };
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
