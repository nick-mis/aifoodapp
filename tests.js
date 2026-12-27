// ใช้ storage จำลองในหน่วยความจำ จึงไม่แตะข้อมูลจริงของแอป
(function () {
  'use strict';
  const L = window.FoodLogic;
  let passed = 0;
  let failed = 0;

  function test(name, fn) {
    const li = document.createElement('li');
    try {
      fn();
      passed++;
      li.textContent = `PASS ${name}`;
    } catch (error) {
      failed++;
      li.textContent = `FAIL ${name}: ${error.message}`;
    }
    document.getElementById('results').append(li);
  }

  function equal(actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) throw new Error(`ได้ ${a} ต้องการ ${e}`);
  }

  function fakeStorage(initial = {}, { full = false } = {}) {
    const data = { ...initial };
    return {
      data,
      getItem: (k) => (k in data ? data[k] : null),
      setItem: (k, v) => {
        if (full) throw new Error('QuotaExceededError');
        data[k] = String(v);
      },
    };
  }

  const entry = (id, date, calories, time = 1) =>
    ({ id, date, time, thumb: '', dishes: [{ name: 'ก', portion: '', calories }] });

  test('dateKey ใช้เวลาเครื่อง แม้เพิ่งข้ามเที่ยงคืน', () => {
    equal(L.dateKey(new Date(2026, 0, 5, 0, 1)), '2026-01-05');
    equal(L.dateKey(new Date(2026, 11, 31, 23, 59)), '2026-12-31');
  });

  test('toCalories ปฏิเสธค่าว่าง ติดลบ เกินช่วง และไม่ใช่ตัวเลข', () => {
    for (const bad of ['', null, undefined, -1, 5001, 'abc', NaN, Infinity, true]) equal(L.toCalories(bad), null);
    equal(L.toCalories('250.6'), 251);
    equal(L.toCalories(0), 0);
  });

  test('sanitizeDish ต้องมีชื่อ', () => {
    equal(L.sanitizeDish({ name: '  ', calories: 1 }), null);
    equal(L.sanitizeDish({ name: ' ข้าว ', calories: '200' }), { name: 'ข้าว', portion: '', calories: 200 });
  });

  test('sanitizeEntry ทิ้ง thumb ที่ไม่ใช่ JPEG data URL', () => {
    equal(L.sanitizeEntry({ ...entry('a', '2026-01-01', 1), thumb: 'https://example.invalid/x.jpg' }).thumb, '');
  });

  test('toGoal จำกัดช่วง', () => {
    equal([L.toGoal(499), L.toGoal(500), L.toGoal(10000), L.toGoal(10001)], [null, 500, 10000, null]);
  });

  test('รวมแคลอรี่เฉพาะวันที่เลือก', () => {
    const entries = [entry('a', '2026-03-01', 100), entry('b', '2026-03-01', 250), entry('c', '2026-02-28', 999)];
    equal(L.totalForDay(entries, '2026-03-01'), 350);
    equal(L.totalForDay(entries, '2026-03-02'), 0);
  });

  test('lastDays ข้ามเดือนได้และเรียงเก่าไปใหม่', () => {
    const days = L.lastDays([entry('a', '2026-02-28', 500)], new Date(2026, 2, 2), 3);
    equal(days.map((d) => d.key), ['2026-02-28', '2026-03-01', '2026-03-02']);
    equal(days.map((d) => d.total), [500, 0, 0]);
  });

  test('บันทึกแล้วอ่านกลับได้เหมือนเดิม', () => {
    const storage = fakeStorage();
    const state = { goal: 1800, entries: [entry('a', '2026-01-01', 300)] };
    equal(L.saveState(storage, state), true);
    equal(L.loadState(storage).state, state);
  });

  test('ข้อมูลเสียถูกสำรองก่อน และเริ่มค่าว่าง', () => {
    const storage = fakeStorage({ [L.STORAGE_KEY]: '{เสีย' });
    const result = L.loadState(storage);
    equal(result.corrupt, true);
    equal(result.state.entries, []);
    equal(storage.data[`${L.STORAGE_KEY}.corrupt`], '{เสีย');
  });

  test('พื้นที่เต็ม saveState คืน false ไม่โยน error', () => {
    equal(L.saveState(fakeStorage({}, { full: true }), { goal: 2000, entries: [] }), false);
  });

  test('storage ใช้ไม่ได้ ถูกรายงานว่า unavailable', () => {
    equal(L.loadState({ getItem: () => { throw new Error('denied'); } }).unavailable, true);
  });

  const summary = document.getElementById('summary');
  summary.textContent = `ผ่าน ${passed} / ไม่ผ่าน ${failed}`;
})();
