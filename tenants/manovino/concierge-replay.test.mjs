// Lessons from replaying 108 real Mano Vino concierge conversations (07–10.12.2026) on 12.12.2026.
import test from 'node:test';
import assert from 'node:assert/strict';
import {namedRows, neutralAddress, shopperGender, shopperTextsOf, tidyManoVinoReply} from './concierge.mjs';

test('with the gender unknown, the shopper is addressed in the plural', () => {
  assert.equal(neutralAddress('אם את אוהבים את הסגנון מוונטו'), 'אם אוהבים את הסגנון מוונטו');
  assert.equal(neutralAddress('אם את אוהב יינות איטלקיים'), 'אם אוהבים יינות איטלקיים');
  assert.equal(neutralAddress('כמו שאת אוהבת, ואתה מעדיף כשר?'), 'כמו שאוהבים, ומעדיפים כשר?');
  assert.equal(neutralAddress('קחי בקבוק מכל אחד ותשווי ביניהם, מה את הכי אוהבת. מעדיפה להישאר בטווח?'),
    'קחו בקבוק מכל אחד ותשוו ביניהם, מה הכי אוהבים. מעדיפים להישאר בטווח?');
  assert.equal(neutralAddress('מה מהם תעדיפי לנסות? מה מדבר אלייך? אני בטוח שתאהבי'), 'מה מהם תעדיפו לנסות? מה מדבר אליכם? אני בטוח שתאהבו');
});

test('"את" before a product name stays: it is not an address', () => {
  const text = 'שווה להכיר את אלגריני פלאצו דלה טורה, או את פסקווא אמרונה.';
  assert.equal(neutralAddress(text), text);
});

test('a shopper who wrote as a woman or a man keeps that address', () => {
  assert.equal(shopperGender(['אני מחפשת יין לבן']), 'f');
  assert.equal(shopperGender(['אני מחפש את היין Gluewein']), 'm');
  assert.equal(shopperGender(['יין לסטייק עד 100']), null);
  assert.equal(tidyManoVinoReply('מה תרצי לנסות?', {shopperTexts: ['אני מחפשת יין']}), 'מה תרצי לנסות?');
  assert.equal(tidyManoVinoReply('מה תרצי לנסות?'), 'מה תרצו לנסות?');
});

test('the shopper texts are read from the wrapped messages only', () => {
  const messages = [
    {role: 'user', parts: [{text: '[הודעת פתיחה אוטומטית] הלקוח מחפשת'}]},
    {role: 'model', parts: [{text: 'שלום'}]},
    {role: 'user', parts: [{text: '<shopper_message>\nאני מחפשת מתנה\n</shopper_message>\n\n[מערכת: ...]'}]},
  ];
  assert.deepEqual(shopperTextsOf(messages), ['אני מחפשת מתנה']);
});

test('single asterisks become the bold the widget renders, and a dangling closing fragment goes', () => {
  assert.equal(tidyManoVinoReply('שווה לנסות את *אקי אנטיגל מלבק* ואת **ונטוס**.'), 'שווה לנסות את **אקי אנטיגל מלבק** ואת **ונטוס**.');
  assert.equal(tidyManoVinoReply('יין אדום ומפנק מפוליה. מה מגישים לידו? פסוק קצר:'), 'יין אדום ומפנק מפוליה. מה מגישים לידו?');
});

test('a search copied from a title with its "| המלצה של מנו" tag names that title', () => {
  const rows = [{id: 48243, name: 'די בי סמיון שרדונה | המלצה של מנו', price: 42, url: 'https://www.manovino.co.il/shop/wines/?ItemID=48243'}];
  assert.equal(namedRows('די בי סמיון שרדונה | המלצה של מנו', rows).length, 1);
});

test('feminine plural is a guess too: "מחכה לכן" becomes "לכם" (13.12.2026)', async () => {
  const {tidyManoVinoReply: tidy} = await import('./concierge.mjs');
  assert.equal(tidy('גאבי באלנה מחכה לכן במלאי, ואפשר להשאיר אתכן עם זה.'), 'גאבי באלנה מחכה לכם במלאי, ואפשר להשאיר אתכם עם זה.');
});

test('a shopper who wrote as a woman or a man is addressed that way, not in the plural', async () => {
  const {genderedAddress, tidyManoVinoReply: tidy} = await import('./concierge.mjs');
  assert.equal(tidy('אם תרצו, מה מתוכנן לכם? אם אתם אוהבים אדום, קחו.', {shopperTexts: ['אני מחפשת משהו לארוחת שישי']}),
    'אם תרצי, מה מתוכנן לך? אם את אוהבת אדום, קחי.');
  assert.equal(genderedAddress('מה תרצו? ואם אתם מחפשים משהו, נסו את זה', 'm'), 'מה תרצה? ואם אתה מחפש משהו, נסה את זה');
  assert.equal(genderedAddress('אתם מכירים את היקב?', 'f'), 'אתם מכירים את היקב?');
});

test('a follow-up about a bottle is read without the chatter around its name', async () => {
  const {bottleWords} = await import('./concierge.mjs');
  assert.equal(bottleWords('ומה עם מקאלן 12?'), 'מקאלן 12');
  assert.equal(bottleWords('משהו לארוחת שישי'), 'משהו לארוחת שישי');
});

test('the sommelier keeps speaking of himself in the masculine', async () => {
  const {tidyManoVinoReply: tidy} = await import('./concierge.mjs');
  assert.equal(tidy('אני ממליצה בחום על טארגה, אם את מגישה בשר.', {shopperTexts: ['אני מחפשת יין']}), 'אני ממליץ בחום על טארגה, אם את מגישה בשר.');
});

test('a markdown link keeps only its text', async () => {
  const {tidyManoVinoReply: tidy} = await import('./concierge.mjs');
  assert.equal(tidy('שווה ללכת על [ברוקרד שאבלי האורגני](https://www.manovino.co.il/shop/?ItemID=1) המצוין.'), 'שווה ללכת על ברוקרד שאבלי האורגני המצוין.');
});

test('"לכן" meaning "therefore" stays; only "לכן" addressing the shopper changes (13.12.2026)', async () => {
  const {genderedAddress, tidyManoVinoReply: tidy} = await import('./concierge.mjs');
  assert.equal(tidy('היין הזה יבש, ולכן הוא מתאים לדגים. לכן, כדאי לנסות.'), 'היין הזה יבש, ולכן הוא מתאים לדגים. לכן, כדאי לנסות.');
  assert.equal(tidy('שמרתי לכן שני בקבוקים.'), 'שמרתי לכם שני בקבוקים.');
  assert.equal(genderedAddress('ולכן הוא מתאים, והוא מחכה לכן במלאי.', 'f'), 'ולכן הוא מתאים, והוא מחכה לך במלאי.');
  assert.equal(genderedAddress('ולכן הוא מתאים.', 'm'), 'ולכן הוא מתאים.');
});
