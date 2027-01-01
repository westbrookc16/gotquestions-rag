import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseArticle, scriptureQuery } from './content.mjs';

test('BibleRef commentary keeps its canonical deep link and original text', () => {
  const url = 'https://www.bibleref.com/Romans/8/Romans-chapter-8.html';
  const markdown = `# Romans chapter 8\n\nSource: ${url}?example=1\nAuthor: BibleRef.com\n\n## Answer\n\nSample commentary.`;
  assert.deepEqual(parseArticle(markdown, 'romans-8.md'), {
    url, question: 'Romans chapter 8', answer: 'Sample commentary.',
  });
  assert.throws(() => parseArticle(markdown.replace('Author: BibleRef.com', 'Author: Other'),
    'romans-8.md'), /BibleRef commentary author/);
});

test('chapter searches match existing verse tokens and transcript wording', () => {
  assert.deepEqual(scriptureQuery('What does Romans 8 say?'), {
    references: 'biblerefromans8v:*',
    chapterKeywords: '"romans 8" OR "romans chapter 8"',
  });
  assert.deepEqual(scriptureQuery('Romans 8:28-29'), {
    references: 'biblerefromans8v28 | biblerefromans8v29',
    chapterKeywords: '',
  });
});

const transcript = (url, author = 'Trinity Gospel Church') =>
  `# Grace\n\nSource: ${url}\nAuthor: ${author}\n\n## Transcript\n\nGrace is a gift.`;

test('a sermon has one source URL across YouTube link formats', () => {
  for (const url of [
    'https://youtu.be/AbCdEf12345?t=45',
    'https://www.youtube.com/live/AbCdEf12345',
    'https://www.youtube.com/watch?v=AbCdEf12345&list=example',
  ]) {
    assert.deepEqual(parseArticle(transcript(url), 'grace.md'), {
      url: 'https://www.youtube.com/watch?v=AbCdEf12345',
      question: 'Grace',
      answer: 'Grace is a gift.',
    });
  }
});

test('invalid or unattributed transcript sources are rejected', () => {
  for (const url of [
    'https://www.youtube.com.evil.example/watch?v=AbCdEf12345',
    'https://www.youtube.com/watch?v=short',
    'http://youtu.be/AbCdEf12345',
    'https://trinitygospelchurch.org.evil.example/media/829jtt7/the-powerful-love-of-god',
    'https://trinitygospelchurch.org/about',
    'http://trinitygospelchurch.org/media/829jtt7/the-powerful-love-of-god',
  ]) {
    assert.throws(() => parseArticle(transcript(url), 'grace.md'), /Invalid HTTPS YouTube or Trinity Gospel Church media URL/);
  }
  assert.throws(() => parseArticle(transcript('https://youtu.be/AbCdEf12345', 'Other'), 'grace.md'),
    /Transcript author/);
});

test('church-hosted transcripts use the canonical media page as their source', () => {
  const url = 'https://trinitygospelchurch.org/media/829jtt7/the-powerful-love-of-god';
  const alternate = url.replace('://', '://www.') + '/?share=1#player';
  for (const input of [url, alternate]) {
    assert.deepEqual(parseArticle(transcript(input), 'grace.md'), {
      url,
      question: 'Grace',
      answer: 'Grace is a gift.',
    });
  }
});

test('transcript timestamps are removed and Bible references in captions are kept', () => {
  const markdown = transcript('https://youtu.be/AbCdEf12345')
    .replace('Grace is a gift.', ' 0:07 \nGrace is a gift.\n1:02:15\nRead John 3:16.');
  assert.equal(parseArticle(markdown, 'grace.md').answer, 'Grace is a gift.\nRead John 3:16.');
  assert.throws(() => parseArticle(markdown.replace('Grace is a gift.\n1:02:15\nRead John 3:16.', ''),
    'grace.md'), /Missing transcript text/);
});

test('spoken timestamp labels are removed without stripping durations in sentences', () => {
  const markdown = transcript('https://youtu.be/AbCdEf12345').replace(
    'Grace is a gift.',
    '46 minutes, 40 seconds\nGrace is a gift.\n1 hour, 2 minutes, 1 second\nWe waited 2 minutes.',
  );
  assert.equal(parseArticle(markdown, 'grace.md').answer, 'Grace is a gift.\nWe waited 2 minutes.');
});

test('GotQuestions articles keep their existing canonical URL and text', () => {
  const article = '# What is grace?\r\n\r\nSource: https://www.gotquestions.org/grace.html?example=1' +
    '\r\nAuthor: GotQuestions\r\n\r\n## Answer\r\n\r\nGrace is a gift.';
  assert.deepEqual(parseArticle(article, 'grace.md'), {
    url: 'https://www.gotquestions.org/grace.html',
    question: 'What is grace?',
    answer: 'Grace is a gift.',
  });
});
