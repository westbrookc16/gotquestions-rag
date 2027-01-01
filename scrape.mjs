import { load } from 'cheerio';
import robotsParser from 'robots-parser';
import { createHash } from 'node:crypto';
import { mkdir, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { bibleRefCommentaryUrl, isPlaceholderAnswer } from './rag/content.mjs';

const { values } = parseArgs({ options: {
  source: { type: 'string', default: 'gotquestions' },
  out: { type: 'string' },
  limit: { type: 'string' },
  delay: { type: 'string', default: '2' },
  url: { type: 'string', multiple: true },
  refresh: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} });
if (!['gotquestions', 'bibleref'].includes(values.source)) {
  throw new Error('--source must be gotquestions or bibleref.');
}
const bibleRef = values.source === 'bibleref';
const origin = bibleRef ? 'https://www.bibleref.com' : 'https://www.gotquestions.org';
const agent = bibleRef ? 'BibleRefCommentaryExporter' : 'GotQuestionsRagExporter';
const robotsUrl = origin + '/robots.txt';
const out = values.out ?? 'data/' + values.source;

function articleUrl(value) {
  if (bibleRef) return bibleRefCommentaryUrl(value);
  try {
    const url = new URL(value);
    if (url.origin === origin && /^\/[^/]+\.html$/i.test(url.pathname)) {
      return origin + url.pathname;
    }
  } catch {
    return undefined;
  }
}

function extract(html, source) {
  const $ = load(html);
  if (!/^en(?:-|$)/i.test($('html').attr('lang') ?? '')) return;
  let body, question;

  if (bibleRef) {
    // The translation blocks and sidebar are siblings outside this commentary box.
    body = $('.comment.leftcomment').first();
    const heading = body.children('h1').first();
    question = heading.text().replace(/\s+/g, ' ').trim();
    if (!/^What does .+ mean\?$/i.test(question)) return;
    heading.remove();
  } else {
    if (!/\/Article\/?$/i.test($('html').attr('itemtype') ?? '')) return;
    body = $('main [itemprop~="articleBody"]').first();
    const label = body.find('.label').filter((_, el) => $(el).text().trim() === 'Answer');
    if (!label.length) return;
    question = $('main h1').first().text().replace(/\s+/g, ' ').trim();
    label.remove();
  }
  body.find('script, style, noscript, audio, video, iframe, [hidden], .youtube-player').remove();
  body.find('br').replaceWith('\n');
  body.find('p, div, blockquote, h2, h3, h4, ul, ol').after('\n\n');
  body.find('li').prepend('- ').after('\n');
  const answer = body.text().replace(/\r/g, '').replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!question || !answer) return;

  const canonical = $('link[rel="canonical"]').attr('href');
  return { question, answer, url: articleUrl(canonical) ?? source };
}

function filename(url) {
  const slug = new URL(url).pathname.slice(1, -5).toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-').slice(0, 100);
  const suffix = createHash('sha256').update(url).digest('hex').slice(0, 12);
  return slug + '-' + suffix + '.md';
}

async function main() {
  if (values.help) {
    console.log('Usage: node scrape.mjs [--source gotquestions|bibleref] [--out DIRECTORY] [--limit COUNT] [--delay SECONDS] [--url URL ...] [--refresh]');
    return;
  }
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) {
    throw new Error('--limit must be a positive integer.');
  }
  const delay = Number(values.delay) * 1000;
  if (!Number.isFinite(delay) || delay < 1000 || delay > 2147483647) {
    throw new Error('--delay must be a valid number of seconds and at least 1.');
  }
  const selected = values.url?.map(url => {
    const normalized = articleUrl(url);
    if (!normalized) throw new Error('Unexpected commentary or article URL for ' + values.source + ': ' + url);
    return normalized;
  });
  if (values.refresh && !selected?.length) throw new Error('--refresh requires at least one --url.');

  let nextRequest = 0;
  let interval = delay;
  let robots;
  async function get(url, redirects = 0) {
    if (robots?.isAllowed(url, agent) === false) return;
    let response;
    for (let attempt = 0; attempt < 3; attempt++) {
      await sleep(Math.max(0, nextRequest - Date.now()));
      nextRequest = Date.now() + interval;
      try {
        response = await fetch(url, {
          headers: { 'User-Agent': agent },
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
        });
      } catch (error) {
        if (attempt === 2) throw new Error('Request failed for ' + url, { cause: error });
        console.warn('Request failed for ' + url + '. Retrying (' + (attempt + 1) + '/2).');
        nextRequest = Math.max(nextRequest, Date.now() + 2000 * 2 ** attempt);
        continue;
      }
      if (response.status !== 429 && response.status < 500) break;
      const retry = response.headers.get('retry-after');
      const retryMs = retry === null ? 0 : /^\d+$/.test(retry)
        ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
      await response.body?.cancel();
      if (attempt === 2 || retryMs > 300_000) {
        throw new Error('Server returned HTTP ' + response.status + ' for ' + url + '. Crawl stopped.');
      }
      console.warn('HTTP ' + response.status + ' for ' + url + '. Retrying (' + (attempt + 1) + '/2).');
      nextRequest = Math.max(nextRequest, Date.now() + (retryMs > 0 ? retryMs : 2000 * 2 ** attempt));
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects >= 5) throw new Error('Invalid redirect for ' + url);
      const target = new URL(location, url);
      if (target.origin !== origin) return;
      return get(target.href, redirects + 1);
    }
    if (!response.ok) {
      await response.body?.cancel();
      if ([404, 410].includes(response.status)) return;
      throw new Error('HTTP ' + response.status + ' for ' + url);
    }
    return { url, text: await response.text() };
  }

  console.log('Checking robots.txt...');
  const rules = await get(robotsUrl);
  if (!rules) throw new Error('Could not read ' + robotsUrl);
  robots = robotsParser(robotsUrl, rules.text);
  interval = Math.max(delay, (robots.getCrawlDelay(agent) ?? 0) * 1000);

  let candidates = selected;
  if (!candidates) {
    console.log('Reading the English sitemap...');
    const sitemap = await get(origin + '/sitemap.xml');
    if (!sitemap) throw new Error('Could not read the English sitemap.');
    const $ = load(sitemap.text, { xml: true });
    candidates = $('urlset > url > loc').map((_, el) => {
      const url = articleUrl($(el).text().trim());
      // Topic and theme indexes have separate sitemap entries from their articles.
      if (url && (bibleRef || !/^\/(?:questions_|content_|content\.html$)/i.test(new URL(url).pathname))) return url;
    }).get();
    if (!candidates.length) throw new Error('The English sitemap contained no matching URLs.');
    if (bibleRef) {
      // Collect broad overviews first, then the much larger set of verse pages.
      const isChapter = url => Number(/-chapter-\d+\.html$/i.test(url));
      candidates.sort((a, b) => isChapter(b) - isChapter(a));
    }
  }

  await mkdir(out, { recursive: true });
  const existing = new Set(await readdir(out));
  const pending = [...new Set(candidates)].filter(url => values.refresh || !existing.has(filename(url)));
  console.log('Checking up to ' + pending.length + ' URLs with at least ' + interval / 1000 +
    ' seconds between requests. Output: ' + out);
  let written = 0;
  let skipped = new Set(candidates).size - pending.length;
  for (const [index, url] of pending.entries()) {
    if (written >= limit) break;
    console.log('[' + (index + 1) + '/' + pending.length + '] Checking ' + url + ' (' + written + ' saved)');
    const page = await get(url);
    const article = page && extract(page.text, page.url);
    if (!article || isPlaceholderAnswer(article.answer)) {
      skipped++;
      continue;
    }
    const name = filename(article.url);
    if (existing.has(name) && !values.refresh) {
      skipped++;
      continue;
    }
    const target = join(out, name);
    const temp = target + '.' + process.pid + '.tmp';
    await writeFile(temp, [
      '# ' + article.question,
      '',
      'Source: ' + article.url,
      'Author: ' + (bibleRef ? 'BibleRef.com' : 'Got Questions Ministries'),
      '',
      '## Answer',
      '',
      article.answer,
      '',
    ].join('\n'), 'utf8');
    await rename(temp, target);
    const updated = existing.has(name);
    existing.add(name);
    written++;
    console.log((updated ? 'Refreshed ' : 'Saved ') + name);
  }
  console.log('Wrote ' + written + ' file(s). Skipped ' + skipped + ' URL(s).');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
