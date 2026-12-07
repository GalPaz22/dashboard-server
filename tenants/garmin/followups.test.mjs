import test from 'node:test';
import assert from 'node:assert/strict';
import {bandGaps, cleanFollowups, followupInput, garminFollowups} from './followups.mjs';

test('a bare band search leaves the watch model open', () => {
  const gaps = bandGaps(['רצועה לשעון']);
  assert.ok(gaps.open.some((o) => /which watch/.test(o)));
});

test('a Venu 4 band search asks the case size: 18 or 22 mm', () => {
  const gaps = bandGaps(['רצועה ל-Venu 4']);
  assert.deepEqual(gaps.widths.sort(), [18, 22]);
  assert.ok(gaps.open.some((o) => /case size/.test(o)));
  assert.ok(!gaps.open.some((o) => /which watch/.test(o)));
});

test('what the shopper said in an earlier message counts', () => {
  const gaps = bandGaps(['רצועה לפניקס 8', 'סיליקון']);
  assert.ok(!gaps.open.some((o) => /^material/.test(o)));
});

test('not a band request → no band facts', () => {
  assert.equal(bandGaps(['שעון לריצה']), null);
  assert.doesNotMatch(followupInput({ shopperTexts: ['שעון לריצה'], reply: 'הנה כמה שעונים' }), /Watch band request/);
});

test('buttons: no echoes, no duplicates, no long or foreign text, four at most', () => {
  const items = cleanFollowups(['סיליקון', 'סיליקון!', 'רצועה לשעון', 'Forerunner 265', 'a'.repeat(40), 'привет', 'עור', 'ניילון', 'מתכת'], { shopperTexts: ['רצועה לשעון'] });
  assert.deepEqual(items, ['סיליקון', 'Forerunner 265', 'עור', 'ניילון']);
});

test('a failed or slow model gives no buttons', async () => {
  assert.deepEqual(await garminFollowups({ reply: 'x' }, { generate: async () => { throw new Error('boom'); } }), []);
  assert.deepEqual(await garminFollowups({ reply: 'x' }, { generate: (_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')))), timeoutMs: 20 }), []);
  assert.deepEqual(await garminFollowups({ reply: 'x' }, { generate: async () => '{"suggestions":["רק אחד"]}' }), []);
  assert.deepEqual(await garminFollowups({ reply: 'x' }, { generate: async () => '{"suggestions":["22 מ״מ","עור"]}' }), ['22 מ״מ', 'עור']);
});

test('one product shown: no "difference between them"', () => {
  assert.deepEqual(cleanFollowups(['מה ההבדל ביניהם?', 'מה חיי הסוללה?'], { shownCount: 1 }), ['מה חיי הסוללה?']);
});
