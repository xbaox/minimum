process.env.TZ = 'America/Toronto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PICTURES, pictureOf, captionOf } from '../pictures.js';
import { addDays, weekday, weekStart } from '../domain.js';

// Недели с понедельника from, подряд n штук: [понедельник, картина]
const weeks = (from, n) => Array.from({ length: n }, (_, i) => { const w = addDays(from, 7 * i); return [w, pictureOf(w)]; });
const sp = s => s.replace(/\u00a0/g, ' ');

test('картин 56, у каждой своё имя и целые контуры', () => {
  const all = Object.entries(PICTURES);
  assert.equal(all.length, 56);
  assert.equal(new Set(all.map(([, [name]]) => name)).size, 56, 'имена не повторяются');
  for (const [id, [name, , draw]] of all) {
    assert.match(name, /^[А-ЯЁ]/, id);
    const layers = draw();
    assert.ok(layers.length >= 8, `${id}: слоёв ${layers.length}`);
    for (const [paint, d, o = 1, w = 0] of layers) {
      assert.match(d, /^M ?-?[\d.]/, `${id}, ${paint}: контур начинается с точки`);
      assert.doesNotMatch(d, /[^MmLlHhVvCcSsQqTtAaZz\d\s.,-]/, `${id}, ${paint}: в контуре только команды и числа`);
      assert.doesNotMatch(d, /\d\.\d+\.|--|-\s/, `${id}, ${paint}: слипшиеся числа`);
      assert.ok(o > 0 && o <= 1 && w >= 0 && w <= 60, `${id}, ${paint}: прозрачность ${o}, линия ${w}`);
    }
    assert.deepEqual(draw(), layers, `${id}: у всех одна и та же, без случайностей`);
  }
});

test('у каждой недели года своя картина, за год — ни одного повтора', () => {
  const list = weeks('2026-12-07', 52 * 18);
  for (const [w, id] of list) assert.ok(PICTURES[id], `${w}: ${id}`);
  for (let y = 2027; y <= 2043; y++) {
    const year = list.filter(([w]) => addDays(w, 3).startsWith(`${y}-`)).map(([, id]) => id);
    assert.ok(year.length >= 52, `${y}: недель ${year.length}`);
    // салют — на неделе 1 января: за календарный год она бывает и первой, и последней
    assert.deepEqual(year.filter((id, i) => id !== 'newyear' && year.indexOf(id) !== i), [], `${y}`);
  }
  for (const [i, [w, id]] of list.entries()) assert.ok(!list.slice(i + 1, i + 40).some(([, x]) => x === id), `${w}: ${id} повторится раньше чем через сорок недель`);
  const seen = new Set(list.slice(0, 52 * 2).map(([, id]) => id));
  assert.deepEqual(Object.keys(PICTURES).filter(id => !seen.has(id)), [], 'за два года показаны все');
});

test('праздники — в свою неделю', () => {
  for (let y = 2026; y <= 2045; y++) {
    const on = d => pictureOf(weekStart(`${y}-${d}`));
    assert.equal(on('12-25'), 'tree', y);
    if (y > 2026) assert.equal(on('01-01'), 'newyear', y);
    if (y > 2026) assert.equal(on('03-08'), 'tulips', y);
    assert.equal(on('04-12'), 'rocket', y);
    assert.equal(on('07-01'), 'toronto', y);
    assert.equal(on('10-31'), 'pumpkins', y);
  }
});

test('китайский Новый год — четыре недели подряд: до праздника, сам праздник, гулянья и Праздник фонарей', () => {
  // Сверка с китайским календарём самой системы: первый день первого месяца — в той же неделе, что в списке, или на день в стороне.
  const zh = new Intl.DateTimeFormat('en-u-ca-chinese', { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  const isNew = d => zh.format(new Date(`${d}T12:00:00Z`)) === '1/1';
  for (let y = 2027; y <= 2045; y++) {
    const from = `${y}-01-18`;
    const near = Array.from({ length: 40 }, (_, i) => addDays(from, i)).find(isNew);
    assert.ok(near, `${y}: новый год по луне найден`);
    const red = weeks(weekStart(`${y}-01-11`), 9).filter(([, id]) => id === 'lanterns').map(([w]) => w);
    assert.equal(red.length, 1, y);
    assert.ok([-1, 0, 1].some(k => weekStart(addDays(near, k)) === red[0]), `${y}: ${near} и неделя ${red[0]}`);
    assert.deepEqual(weeks(addDays(red[0], -7), 4).map(([, id]) => id), ['luck', 'lanterns', 'dragon', 'skylanterns'], y);
  }
  assert.equal(pictureOf('2027-02-01'), 'lanterns', '6 февраля 2027 — суббота этой недели');
  assert.equal(pictureOf('2028-01-24'), 'lanterns', '26 января 2028');
});

test('время года — по четвергу недели, картина — от понедельника до воскресенья одна', () => {
  const winter = new Set(['cabin', 'snowman', 'bullfinches', 'aurora', 'deer', 'ski', 'penguins', 'igloo', 'tree', 'newyear', 'luck', 'lanterns', 'dragon', 'skylanterns']);
  for (const [w, id] of weeks('2026-12-07', 52 * 6)) {
    assert.equal(weekday(w), 0);
    const m = +addDays(w, 3).slice(5, 7);
    if (m === 12 || m < 3) assert.ok(winter.has(id), `${w}: ${id}`);
    else if (m > 3) assert.ok(!winter.has(id), `${w}: ${id}`);
  }
});

test('подпись: имя картины и повод', () => {
  assert.equal(captionOf('fox'), '«Лиса в осеннем лесу»');
  assert.equal(captionOf('dragon'), '«Танец дракона» — к китайскому Новому году');
  assert.equal(sp(captionOf('tulips')), '«Тюльпаны» — к 8 Марта');
  assert.equal(captionOf('toronto'), '«Торонто в огнях» — ко Дню Канады');
});
