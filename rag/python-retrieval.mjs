import { lookup, positiveInteger } from './retrieval.mjs';

try {
  const [name, query, articleUrl] = JSON.parse(process.argv[2]);
  const limit = positiveInteger(process.argv[3], 6, 50);
  const articles = new Map(articleUrl ? [[query, articleUrl]] : []);
  const rows = await lookup(name, query, limit, articles);
  console.log(JSON.stringify(rows.slice(0, limit)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
