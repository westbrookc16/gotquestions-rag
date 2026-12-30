import test from 'node:test';
import assert from 'node:assert/strict';
import { answerQuestion, formatAnswer } from './answer.mjs';

const rows = [1, 2].map(passage => ({ question: 'Title', url: 'https://example.org', passage }));

test('numbers sources by first use and reuses citations', () => {
  const result = formatAnswer([
    { text: 'First.', citations: [2, 2] },
    { text: 'Second.', citations: [2, 1] },
  ], rows);
  assert.equal(result.answer, 'First. [1]\n\nSecond. [1] [2]');
  assert.deepEqual(result.sources, [{ id: 1, ...rows[1] }, { id: 2, ...rows[0] }]);
});

test('withholds unsupported responses and invented references', async () => {
  assert.equal((await answerQuestion('question', [])).supported, false);
  assert.equal(formatAnswer([], rows).supported, false);
  for (const citations of [[], [0], [1, 3], ['1']]) {
    assert.equal(formatAnswer([{ text: 'Claim', citations }], rows).supported, false);
  }
  assert.equal(formatAnswer([{ text: 'Claim [8]', citations: [1] }], rows).supported, false);
});

import { streamAnswer } from './answer.mjs';

test('streams cited paragraphs across split UTF-8 and escaped delimiters', async () => {
  const paragraphs = [{text:'“Grace” } "quoted"', citations:[2]}, {text:'Mercy', citations:[1]}];
  const json = JSON.stringify({paragraphs});
  const events = [json.slice(0, 15), json.slice(15)].map(content => ({delta:{content}}));
  events.push({finish_reason:'stop'});
  const bytes = new TextEncoder().encode(events.map(choice =>
    'data: ' + JSON.stringify({choices:[choice]}) + '\n\n').join(''));
  const body = new ReadableStream({start(controller) {
    for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  }});
  const updates = [];
  const result = await streamAnswer(body, rows, update => updates.push(update));
  assert.deepEqual(updates, [formatAnswer(paragraphs.slice(0,1),rows), result]);
  assert.deepEqual(result, formatAnswer(paragraphs,rows));
});

test('rejects an interrupted stream', async () => {
  await assert.rejects(streamAnswer(new Response('').body, rows, () => {}), /Incomplete/);
});
