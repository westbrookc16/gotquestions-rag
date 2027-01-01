import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { scriptureQuery, tokenCount } from './content.mjs';
import { embed } from './embeddings.mjs';

const sourcePrefixes = new Map([
  ['all', null],
  ['gotquestions', ['https://www.gotquestions.org/']],
  ['bibleref', ['https://www.bibleref.com/']],
  ['trinity-gospel-church', ['https://www.youtube.com/watch?v=', 'https://trinitygospelchurch.org/media/']],
]);

export function isLibrarySource(source) {
  return sourcePrefixes.has(source);
}

function prefixesForSource(source = 'all') {
  if (!isLibrarySource(source)) throw new Error('Unknown library source.');
  return sourcePrefixes.get(source);
}

export function matchesLibrarySource(url, source) {
  const prefixes = prefixesForSource(source);
  return !prefixes || prefixes.some(prefix => url.startsWith(prefix));
}

function patternsForSource(source) {
  return prefixesForSource(source)?.map(prefix => prefix + '%') ?? null;
}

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
  const patterns = patternsForSource(options.source);
  const db = await connect();
  try {
    const { rows: [status] } = await db.query(
      "SELECT to_regclass('gotquestions_rag.passages') IS NOT NULL AS ready",
    );
    if (!status.ready) throw new Error('Run npm run ingest to initialize the search index.');
    const [vector] = await embed([question], options.signal);
    const { references, chapterKeywords } = scriptureQuery(question);
    const sql = await readFile(new URL('./search.sql', import.meta.url), 'utf8');
    const { rows } = await db.query(sql, [
      question, references, vector, Math.max(40, limit * 8), limit, chapterKeywords, patterns,
    ]);
    return rows;
  } finally {
    await db.end();
  }
}

export async function lookup(name, query, limit, articleUrl, source) {
  if (name === 'search_articles') return retrieve(query, { limit, source });
  let sql, params;
  if (name === 'read_article') {
    if (!articleUrl || !matchesLibrarySource(articleUrl, source)) return [];
    sql = `SELECT a.url, a.question, p.position + 1 AS passage, p.body AS text
           FROM gotquestions_rag.passages p JOIN gotquestions_rag.articles a ON a.url=p.article_url
           WHERE a.url=$1 ORDER BY p.position LIMIT $2`;
    params = [articleUrl, limit];
  } else if (name === 'search_scripture_reference') {
    const { references, chapterKeywords } = scriptureQuery(query);
    if (!references) return [];
    sql = `WITH matches AS (
      SELECT a.url, a.question, p.position + 1 AS passage, p.body AS text,
             ts_rank(p.bible_refs, q.refs) + ts_rank_cd(p.keywords, q.chapter) AS score
      FROM gotquestions_rag.passages p JOIN gotquestions_rag.articles a ON a.url=p.article_url
      CROSS JOIN (SELECT to_tsquery('simple', $1) AS refs,
                         websearch_to_tsquery('english', $3) AS chapter) q
      WHERE ($4::text[] IS NULL OR p.article_url LIKE ANY($4))
        AND (p.bible_refs @@ q.refs OR p.keywords @@ q.chapter)
    )
    SELECT url, question, passage, text, score FROM matches
    ORDER BY score DESC, url, passage
    LIMIT $2`;
    params = [references, limit, chapterKeywords, patternsForSource(source)];
  } else throw new Error('Unknown retrieval tool.');
  const db = await connect();
  try {
    return (await db.query(sql, params)).rows;
  } finally {
    await db.end();
  }
}

