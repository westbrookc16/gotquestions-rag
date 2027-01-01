import { lookup, positiveInteger } from './retrieval.mjs';

// The Python agent resolves article IDs before calling the shared Node retrieval code.
try {
  const [name, query, articleUrl, source] = JSON.parse(process.argv[2]);
  const limit = positiveInteger(process.argv[3], 6, 50);
  console.log(JSON.stringify(await lookup(name, query, limit, articleUrl, source)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
