import { articleWithHash, indexArticles } from './cli.mjs';
import { isPlaceholderAnswer, parseArticle } from './content.mjs';
import { isLibrarySource, matchesLibrarySource } from './retrieval.mjs';

const maxMarkdownBytes = 256 * 1024;

export async function importUpload(req, res, signal) {
  const reply = (status, result) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
  };

  // JSON escaping can expand the Markdown before it is decoded.
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 7 * maxMarkdownBytes) return reply(413, { error: 'The upload is too large.' });
    chunks.push(chunk);
  }

  let article;
  try {
    const { filename, markdown, source } = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {};
    if (typeof filename !== 'string' || !/^[^/\\\u0000-\u001f]{1,255}\.md$/i.test(filename) ||
        typeof markdown !== 'string' || Buffer.byteLength(markdown) > maxMarkdownBytes) {
      return reply(400, { error: 'Choose a Markdown (.md) file up to 256 KiB.' });
    }
    if (source === 'all' || !isLibrarySource(source)) return reply(400, { error: 'Select a source.' });
    article = parseArticle(markdown, filename);
    if (!matchesLibrarySource(article.url, source)) {
      return reply(422, { error: 'The file’s source URL does not match the selected source.' });
    }
    if (isPlaceholderAnswer(article.answer)) {
      return reply(422, { error: 'The file contains only a “Coming Soon” placeholder.' });
    }
  } catch (error) {
    const message = error instanceof SyntaxError ? 'The upload request is invalid.' : error.message;
    return reply(422, { error: message });
  }

  signal.throwIfAborted();
  const result = await indexArticles([articleWithHash(article)], { waitForLock: false });
  if (!result) return reply(409, { error: 'Another import is running. Try again when it finishes.' });
  return reply(200, {
    status: result.indexed ? 'imported' : 'unchanged',
    title: article.question,
    url: article.url,
  });
}
