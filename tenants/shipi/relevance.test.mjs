import test from 'node:test';
import assert from 'node:assert/strict';
import { orderResults, orderByRelevance, coverage, queryWords, familyOf } from './relevance.mjs';

const P = (id, title, extra = {}) => ({ id: String(id), title, stockStatus: 'instock', ...extra });

test('boosted partial matches no longer jump over full matches ("מטען נייד", 19.12)', () => {
  const engine = [
    P(471727, 'מטען נייד 10000mAh עם טעינה מהירה 22.5W | ACEFAST M48'),
    P(1, 'מטען נייד מגנטי 10000mAh עם כבל USB-C מובנה | ACEFAST M24'),
    P(472317, "מסך מגע חכם נייד 32 אינץ' Tabee"),
    P(432102, 'כבל נתונים בזווית 90° עם טעינה מהירה 60W | Yesido CA207'),
  ];
  // The merchant ranking put the boosted products first.
  const merchandised = [engine[2], engine[3], engine[0], engine[1]];
  const out = orderResults(merchandised, engine, 'מטען נייד');
  assert.deepEqual(out.map((p) => p.id), ['471727', '1', '472317', '432102']);
});

test('inside a level the boost order stays', () => {
  const a = P(1, 'כיסוי לאייפון 17 שחור | Brand A'), b = P(2, 'כיסוי לאייפון 17 | Brand B'), c = P(3, 'כיסוי לאייפון 17 | Brand C');
  assert.deepEqual(orderResults([c, a, b], [a, b, c], 'כיסוי לאייפון 17').map((p) => p.id), ['3', '1', '2']);
});

test('words: prefixes and numbers', () => {
  assert.deepEqual(queryWords('כיסוי לאייפון 17 פרו מקס!'), ['כיסוי', 'לאייפון', '17', 'פרו', 'מקס']);
  assert.equal(coverage(P(1, 'כיסוי ספר לאייפון 17 פרו מקס'), queryWords('אייפון 17 פרו מקס')), 4);
  assert.equal(coverage(P(1, 'כיסוי לאייפון 170'), ['17']), 0);
  assert.equal(coverage(P(1, 'מחזיק מגנטי'), ['מגנט']), 1);
});

test('no title holds a search word: the engine order (corrected spelling, barcode)', () => {
  const engine = [P(1, 'AirTag 4 Pack'), P(2, 'AirTag single')], merchandised = [engine[1], engine[0]];
  assert.deepEqual(orderByRelevance(merchandised, engine, '6974316285885').map((p) => p.id), ['1', '2']);
  // The engine's correction is used when the typed words match nothing.
  const e2 = [P(1, 'איירטאג AirTag 2 – 4 יחידות'), P(2, 'מחזיק מפתחות')];
  assert.deepEqual(orderByRelevance([e2[1], e2[0]], e2, 'איר טאג', 'איירטאג').map((p) => p.id), ['1', '2']);
});

test('colour variants are spread inside the first page-worth, within a level', () => {
  const list = [
    P(1, 'כיסוי מגנטי לאייפון אייר ירוק | Miracase'), P(2, 'כיסוי מגנטי לאייפון אייר ורוד | Miracase'), P(3, 'כיסוי מגנטי לאייפון אייר כחול | Miracase'),
    P(4, 'כיסוי ספר לגלקסי A37 | Pouchino'), P(5, 'כיסוי סיליקון לאייפון 16 | Grip'),
  ];
  assert.equal(familyOf(list[0]), familyOf(list[1]));
  assert.deepEqual(orderResults(list, list, 'כיסוי').map((p) => p.id), ['1', '4', '5', '2', '3']);
});

test('sold-out products (staff) stay after buyable ones', () => {
  const a = P(1, 'מטען נייד', { stockStatus: 'outofstock' }), b = P(2, 'מטען נייד קטן');
  assert.deepEqual(orderResults([a, b], [a, b], 'מטען נייד').map((p) => p.id), ['2', '1']);
});

test('a product that only has the wanted item as a feature follows the products that are one', () => {
  const list = [
    { id: 1, title: 'מטען נייד 10000mAh עם טעינה מהירה ומסך צבעוני חכם' },
    { id: 2, title: 'מסך נייד 14" FHD ללפטופ עם חיבורי USB-C' },
    { id: 3, title: 'מסך מגע חכם נייד 32 אינץ\'' },
  ];
  assert.deepEqual(orderResults(list, list, 'מסך נייד').map((p) => p.id), [2, 3, 1]);
  assert.deepEqual(orderResults(list, list, 'מטען נייד').map((p) => p.id)[0], 1);
});

test('a search for a feature keeps the order ("סינון רעשים")', () => {
  const list = [
    { id: 1, title: 'אוזניות גלקסי באדס 4 פרו עם סינון רעשים' },
    { id: 2, title: 'אוזניות אלחוטיות סינון רעשים JBL' },
  ];
  assert.deepEqual(orderResults(list, list, 'סינון רעשים').map((p) => p.id), [1, 2]);
});
