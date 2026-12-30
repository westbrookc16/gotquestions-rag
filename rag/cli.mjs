import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connect, positiveInteger, retrieve } from './retrieval.mjs';
import { research } from './agent.mjs';
import { answerQuestion } from './answer.mjs';
import { bibleReferences, chunkAnswer, parseArticle, tokenCount } from './content.mjs';
import { dimensions, embed, model } from './embeddings.mjs';

const usage = [
  'npm run ask -- [--limit PASSAGES] [--json] "your question"',
  'npm run ingest -- [--dir DIRECTORY] [--limit ARTICLES] [--dry-run]',
  'npm run search -- [--limit RESULTS] [--json] "your question"',
].join('\n');
const batchSize = 48;
const indexVersion = `1:${model}:${dimensions}`;

async function readArticles(directory, limit) {
  const files = (await readdir(directory, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.md'))
    .map(entry => entry.name).sort().slice(0, limit);
  if (!files.length) throw new Error(`No Markdown articles found in ${directory}.`);

  const articles = new Map();
  for (const filename of files) {
    const article = parseArticle(await readFile(join(directory, filename), 'utf8'), filename);
    const hash = createHash('sha256').update(JSON.stringify([
      indexVersion, article.question, article.answer,
    ])).digest('hex');
    const existing = articles.get(article.url);
    if (existing && existing.hash !== hash) {
      throw new Error(`Conflicting Markdown files for ${article.url}.`);
    }
    articles.set(article.url, { ...article, hash });
  }
  return [...articles.values()];
}

function prepareArticle(article) {
  const title = article.question;
  const titleReferences = bibleReferences(title);
  const passages = chunkAnswer(article.answer).map(body => ({
    body,
    input: `${title}\n\n${body}`,
    references: `${titleReferences} ${bibleReferences(body)}`,
  }));
  return { ...article, passages };
}

async function storeBatch(db, articles) {
  const passages = articles.flatMap(article => article.passages);
  for (let offset = 0; offset < passages.length; offset += batchSize) {
    const batch = passages.slice(offset, offset + batchSize);
    const vectors = await embed(batch.map(passage => passage.input));
    for (const [index, passage] of batch.entries()) passage.vector = vectors[index];
  }

  await db.query('BEGIN');
  try {
    for (const article of articles) {
      await db.query(`
        INSERT INTO gotquestions_rag.articles (url, question, answer, index_hash)
        VALUES ($1, $2, $3, $4)
        ON CONFLICT (url) DO UPDATE
        SET question = EXCLUDED.question, answer = EXCLUDED.answer, index_hash = EXCLUDED.index_hash
      `, [article.url, article.question, article.answer, article.hash]);
      await db.query('DELETE FROM gotquestions_rag.passages WHERE article_url = $1', [article.url]);
      await db.query(`
        INSERT INTO gotquestions_rag.passages
          (article_url, position, body, embedding, keywords, bible_refs)
        SELECT $1, ordinal - 1, body, embedding::vector,
               setweight(to_tsvector('english', $2), 'A') ||
               setweight(to_tsvector('english', body), 'B'),
               to_tsvector('simple', refs)
        FROM unnest($3::text[], $4::text[], $5::text[])
          WITH ORDINALITY AS passage(body, embedding, refs, ordinal)
      `, [
        article.url, article.question,
        article.passages.map(passage => passage.body),
        article.passages.map(passage => passage.vector),
        article.passages.map(passage => passage.references),
      ]);
    }
    await db.query('COMMIT');
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  }
}

async function ingest(options) {
  const articles = await readArticles(options.dir, positiveInteger(options.limit, undefined));
  if (options['dry-run']) {
    const passages = articles.flatMap(article => prepareArticle(article).passages);
    const tokens = passages.reduce((sum, passage) => sum + tokenCount(passage.input), 0);
    console.log(`${articles.length} articles, ${passages.length} passages, ${tokens} embedding input tokens.`);
    return;
  }

  const db = await connect();
  try {
    // Serialize index writers. Closing the session releases the lock even if ingestion fails.
    await db.query('SELECT pg_advisory_lock(1589764343, 1)');
    await db.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
    const { rows } = await db.query('SELECT url, index_hash FROM gotquestions_rag.articles');
    const indexed = new Map(rows.map(row => [row.url, row.index_hash]));
    const changed = articles.filter(article => indexed.get(article.url) !== article.hash);
    let batch = [];
    let passageCount = 0;
    let completed = 0;
    for (const article of changed) {
      const prepared = prepareArticle(article);
      if (batch.length && passageCount + prepared.passages.length > batchSize) {
        await storeBatch(db, batch);
        completed += batch.length;
        console.log(`Indexed ${completed}/${changed.length} changed articles.`);
        batch = [];
        passageCount = 0;
      }
      batch.push(prepared);
      passageCount += prepared.passages.length;
    }
    if (batch.length) await storeBatch(db, batch);
    console.log(`Indexed ${changed.length} articles. Skipped ${articles.length - changed.length} unchanged.`);
  } finally {
    await db.end();
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!['ingest', 'search', 'ask'].includes(command)) {
    if (command && command !== '--help') throw new Error(`Unknown command ${command}.\n${usage}`);
    console.log(usage);
    return;
  }
  const options = { help: { type: 'boolean', short: 'h' }, limit: { type: 'string' } };
  if (command === 'ingest') {
    options.dir = { type: 'string', default: 'data/gotquestions' };
    options['dry-run'] = { type: 'boolean' };
  } else {
    options.json = { type: 'boolean' };
  }
  const { values, positionals } = parseArgs({ args, options, allowPositionals: command !== 'ingest' });
  if (values.help) console.log(usage);
  else if (command === 'ingest') await ingest(values);
  else {
    const question = positionals.join(' ').trim();
    if (!question) throw new Error("Provide a question.");
    if (command === 'ask') {
      const rows = await research(question, { limit: values.limit, onStatus: message => {
        if (!values.json) console.error(message);
      } });
      const result = await answerQuestion(question, rows);
      if (values.json) return console.log(JSON.stringify(result, null, 2));
      console.log(result.answer);
      if (result.sources.length) console.log('\nSources');
      for (const source of result.sources) {
        console.log(`[${source.id}] ${source.question} (passage ${source.passage})\n${source.url}`);
      }
      return;
    }
    const rows = await retrieve(question, values);
    if (values.json) console.log(JSON.stringify(rows, null, 2));
    else if (!rows.length) console.log('No indexed passages found.');
    else {
      for (const [index, row] of rows.entries()) {
        console.log(`${index + 1}. ${row.question} [passage ${row.passage}, score ${row.score.toFixed(4)}]\n${row.url}\n${row.text}\n`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

