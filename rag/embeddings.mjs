import { setTimeout as sleep } from 'node:timers/promises';

export const model = 'text-embedding-3-small';
export const dimensions = 1536;

export async function embed(texts, signal) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Set OPENAI_API_KEY to generate embeddings.');

  for (let attempt = 0; attempt < 4; attempt++) {
    let response;
    try {
      response = await fetch('https://api.openai.com/v1/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, dimensions, input: texts, encoding_format: 'float' }),
        signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt === 3) throw new Error('OpenAI embeddings request failed.', { cause: error });
      await sleep(1000 * 2 ** attempt, undefined, { signal });
      continue;
    }
    const result = await response.json().catch(() => null);
    if (response.ok) {
      if (!Array.isArray(result?.data)) throw new Error('Invalid OpenAI embeddings response.');
      const vectors = new Map(result.data.map(({ index, embedding }) => [index, embedding]));
      return texts.map((_, index) => {
        const vector = vectors.get(index);
        if (vector?.length !== dimensions || !vector.every(Number.isFinite)
            || !vector.some(value => value !== 0)) {
          throw new Error(`Invalid embedding at response index ${index}.`);
        }
        return JSON.stringify(vector);
      });
    }

    const errorCode = result?.error?.code;
    const permanent = errorCode === 'insufficient_quota'
      || (response.status !== 429 && response.status < 500);
    if (permanent || attempt === 3) {
      throw new Error(`OpenAI embeddings returned HTTP ${response.status} (${errorCode ?? 'unknown error'}).`);
    }
    const retryAfter = response.headers.get('retry-after');
    const delay = retryAfter === null ? NaN
      : /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now();
    if (delay > 60_000) throw new Error('OpenAI requested a retry after more than 60 seconds. Retry ingestion later.');
    await sleep(Math.max(1000 * 2 ** attempt, Number.isFinite(delay) ? delay : 0), undefined, { signal });
  }
}

