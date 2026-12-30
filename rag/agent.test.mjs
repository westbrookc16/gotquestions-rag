import test from 'node:test';
import assert from 'node:assert/strict';
import { research } from './agent.mjs';
import { lookup } from './retrieval.mjs';

function call(name, query) {
  return { id: query, type: 'function', function: { name, arguments: JSON.stringify({ query }) } };
}
const first = { url: 'local', passage: 1, question: 'Election?', text: 'First' };

test('planner receives history and previous evidence, and can expand a search', async () => {
  const calls = [call('search_articles', 'Romans 9'), call('read_article', 'A1')];
  const result = await research('How about Rommans?', {
    history: [{question: 'Election?', answer: 'Earlier'}],
    plan(messages) {
      assert.match(messages[1].content, /Earlier/);
      if (calls.length === 1) assert.match(messages.at(-1).content, /First/);
      return calls.shift();
    },
    run(name, query, limit, articles) {
      if (name === 'search_articles') return [first];
      assert.equal(articles.get(query), first.url);
      return [first, {...first, passage: 2, text: 'Second'}];
    },
  });
  assert.deepEqual(result.map(r => r.text), ['First', 'Second']);
});

test('duplicate queries do not execute again and the planner stops at five calls', async () => {
  let plans = 0, runs = 0;
  const result = await research('Test', {
    plan() { plans++; return call('search_articles', 'same'); },
    run() { runs++; return []; },
  });
  assert.equal(plans, 5);
  assert.equal(runs, 1);
  assert.deepEqual(result, []);
});

test('unknown articles, malformed references and arbitrary tools cannot fetch data', async () => {
  assert.deepEqual(await lookup('read_article', 'https://example.org', 6, new Map()), []);
  assert.deepEqual(await lookup('search_scripture_reference', 'invalid', 6), []);
  await assert.rejects(research('Test', { plan: () => call('browse', 'example') }), /Invalid retrieval/);
});

test('cancellation prevents further calls', async () => {
  await assert.rejects(research('Test', { signal: AbortSignal.abort() }), { name: 'AbortError' });
});
