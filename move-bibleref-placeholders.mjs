import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, realpath, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseArticle } from './rag/content.mjs';

const { values } = parseArgs({
  options: {
    dir: { type: 'string', default: 'data/bibleref' },
    out: { type: 'string', default: 'data/bibleref-coming-soon' },
    'dry-run': { type: 'boolean' },
  },
});

const source = await realpath(values.dir);
const destination = resolve(values.out);
const entries = await readdir(source, { withFileTypes: true });
const files = entries.filter(entry => entry.isFile() && entry.name.endsWith('.md'));
const placeholder = /^coming\s+soon[.!]?$/i;
const matches = [];
const batchSize = 32;

async function isPlaceholder(filename) {
  const markdown = await readFile(join(source, filename), 'utf8');
  if (!/coming\s+soon[.!]?\s*$/i.test(markdown)) return false;
  const article = parseArticle(markdown, filename);
  return article.url.startsWith('https://www.bibleref.com/') && placeholder.test(article.answer.trim());
}

for (let offset = 0; offset < files.length; offset += batchSize) {
  const names = files.slice(offset, offset + batchSize).map(entry => entry.name);
  const placeholders = await Promise.all(names.map(isPlaceholder));
  for (const [index, name] of names.entries()) {
    if (placeholders[index]) matches.push(name);
  }
}

if (values['dry-run']) {
  console.log(`Would move ${matches.length} BibleRef placeholder file(s) to ${destination}.`);
} else if (!matches.length) {
  console.log('No BibleRef placeholder files found.');
} else {
  await mkdir(destination, { recursive: true });
  const archive = await realpath(destination);
  if (archive === source) throw new Error('Choose an archive directory different from the import directory.');

  const existing = new Set((await readdir(archive)).map(name => name.toLowerCase()));
  const collision = matches.find(name => existing.has(name.toLowerCase()));
  if (collision) throw new Error(`Archive already contains ${collision}. No files were moved.`);

  for (const name of matches) {
    const original = join(source, name);
    await copyFile(original, join(archive, name), constants.COPYFILE_EXCL);
    await unlink(original);
  }
  console.log(`Moved ${matches.length} BibleRef placeholder file(s) to ${archive}.`);
}
