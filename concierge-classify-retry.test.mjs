import test from 'node:test';
import assert from 'node:assert/strict';
import {classifySearch} from './concierge.mjs';

const spec = {
  tenant: 'retry-test', prompt: 'p',
  schema: {type: 'object', properties: {kind: {type: 'string'}}, required: ['kind']},
  read: (answer) => answer.kind || 'browse',
};
// No redis: the quota falls back to memory. Each test uses its own query (the answer cache is per query).
const deps = (generate) => ({getRedis: () => null, classifyGenerate: generate, classifyRetryDelayMs: 0});

test('a classification that fails once is asked again and the answer is kept', async () => {
  let calls = 0;
  const d = deps(async () => { calls++; if (calls === 1) throw new Error('503 overloaded'); return {text: '{"kind":"advice"}'}; });
  assert.equal(await classifySearch('יין לסטייק ניסיון 1', 'vis_t1', d, spec), 'advice');
  assert.equal(calls, 2);
  // Cached: no third call.
  assert.equal(await classifySearch('יין לסטייק ניסיון 1', 'vis_t1', d, spec), 'advice');
  assert.equal(calls, 2);
});

test('two misses give null, and null is not remembered', async () => {
  let calls = 0;
  const failing = deps(async () => { calls++; throw new Error('500'); });
  assert.equal(await classifySearch('יין לסטייק ניסיון 2', 'vis_t2', failing, spec), null);
  assert.equal(calls, 2);
  const working = deps(async () => ({text: '{"kind":"advice"}'}));
  assert.equal(await classifySearch('יין לסטייק ניסיון 2', 'vis_t2', working, spec), 'advice');
});

test('an answer that comes first time is asked once', async () => {
  let calls = 0;
  const d = deps(async () => { calls++; return {text: '{"kind":"browse"}'}; });
  assert.equal(await classifySearch('יין לבן ניסיון 3', 'vis_t3', d, spec), 'browse');
  assert.equal(calls, 1);
});

test('a call that hangs past its timeout is aborted and retried', async () => {
  let calls = 0;
  const d = deps((request) => { calls++; if (calls === 1) return new Promise((_, reject) => request.config.abortSignal.addEventListener('abort', () => reject(new Error('aborted')))); return Promise.resolve({text: '{"kind":"name"}'}); });
  const started = Date.now();
  assert.equal(await classifySearch('מקאלן ניסיון 4', 'vis_t4', d, spec), 'name');
  assert.equal(calls, 2);
  assert.ok(Date.now() - started >= 3900, 'the first attempt waited for its 4 s timeout');
});
