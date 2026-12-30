import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { bibleReferences, tokenCount } from './content.mjs';
import { embed } from './embeddings.mjs';

export function positiveInteger(value, fallback, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > max) {
    throw new Error(`--limit must be an integer from 1 to ${max}.`);
  }
  return number;
}

export async function connect() {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to connect to PostgreSQL.');
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  await db.connect();
  return db;
}

export async function retrieve(question, options = {}) {
  if (!question) throw new Error('Provide a search question.');
  if (tokenCount(question) > 2000) throw new Error('Use a search question of at most 2,000 tokens.');
  const limit = positiveInteger(options.limit, 6, 50);
  const db = await connect();
  try {
    const { rows: [status] } = await db.query(
      "SELECT to_regclass('gotquestions_rag.passages') IS NOT NULL AS ready",
    );
    if (!status.ready) throw new Error('Run npm run ingest to initialize the search index.');
    const [vector] = await embed([question], options.signal);
    const references = bibleReferences(question).split(' ').filter(Boolean).join(' | ');
    const sql = await readFile(new URL('./search.sql', import.meta.url), 'utf8');
    const { rows } = await db.query(sql, [question, references, vector, Math.max(40, limit * 8), limit]);
    return rows;
  } finally {
    await db.end();
  }
}

export async function lookup(name, query, limit, articles, signal) {
  if (name === 'search_articles') return retrieve(query, { limit, signal });
  let sql, params;
  if (name === 'read_article') {
    const url = articles.get(query);
    if (!url) return [];
    sql = `SELECT a.url, a.question, p.position + 1 AS passage, p.body AS text
           FROM gotquestions_rag.passages p JOIN gotquestions_rag.articles a ON a.url=p.article_url
           WHERE a.url=$1 ORDER BY p.position`;
    params = [url];
  } else if (name === 'search_scripture_reference') {
    const refs = bibleReferences(query).split(' ').filter(Boolean);
    if (!refs.length) return [];
    sql = `WITH matches AS (
      SELECT a.url, a.question, p.position + 1 AS passage, p.body AS text,
             ts_rank(p.bible_refs, q) AS score
      FROM gotquestions_rag.passages p JOIN gotquestions_rag.articles a ON a.url=p.article_url
      CROSS JOIN to_tsquery('simple', $1) AS q
      WHERE p.bible_refs @@ q
    ) SELECT * FROM matches ORDER BY score DESC, url, passage LIMIT $2`;
    params = [refs.join(' | '), limit];
  } else throw new Error('Unknown retrieval tool.');
  const db = await connect();
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.end();
  }
}

