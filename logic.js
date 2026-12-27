// ตรรกะล้วน ๆ ไม่ยุ่งกับ DOM เพื่อให้ทดสอบได้
(function () {
  'use strict';

  const STORAGE_KEY = 'foodlog.v1';
  const DEFAULT_GOAL = 2000; // ค่าสมมติเริ่มต้น ผู้ใช้แก้ได้
  const MIN_GOAL = 500;
  const MAX_GOAL = 10000;
  const MAX_CALORIES = 5000;
  const MAX_THUMB_CHARS = 60000;

  // วันที่ตามเวลาเครื่อง (ไม่ใช้ toISOString เพราะเป็น UTC ทำให้ช่วงเช้าในไทยกลายเป็นเมื่อวาน)
  function dateKey(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function toCalories(value) {
    if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0 || n > MAX_CALORIES) return null;
    return Math.round(n);
  }

  function toGoal(value) {
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= MIN_GOAL && n <= MAX_GOAL ? n : null;
  }

  function cleanText(value) {
    return typeof value === 'string' ? value.trim().slice(0, 100) : '';
  }

  function sanitizeDish(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanText(raw.name);
    const calories = toCalories(raw.calories);
    if (!name || calories === null) return null;
    return { name, portion: cleanText(raw.portion), calories };
  }

  function sanitizeEntry(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.dishes)) return null;
    const dishes = raw.dishes.map(sanitizeDish).filter(Boolean);
    if (!dishes.length || typeof raw.id !== 'string' || !raw.id) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.date) || !Number.isFinite(raw.time)) return null;
    const thumbOk = typeof raw.thumb === 'string' &&
      raw.thumb.startsWith('data:image/jpeg;base64,') && raw.thumb.length <= MAX_THUMB_CHARS;
    return { id: raw.id, date: raw.date, time: raw.time, thumb: thumbOk ? raw.thumb : '', dishes };
  }

  const emptyState = () => ({ goal: DEFAULT_GOAL, entries: [] });

  // คืน { state, corrupt } โดย corrupt = true เมื่อมีข้อมูลที่อ่านไม่ได้
  function parseState(text) {
    if (text === null || text === undefined || text === '') return { state: emptyState(), corrupt: false };
    let data;
    try { data = JSON.parse(text); } catch { return { state: emptyState(), corrupt: true }; }
    if (!data || typeof data !== 'object' || !Array.isArray(data.entries)) {
      return { state: emptyState(), corrupt: true };
    }
    const entries = data.entries.map(sanitizeEntry).filter(Boolean);
    return {
      state: { goal: toGoal(data.goal) ?? DEFAULT_GOAL, entries },
      corrupt: entries.length !== data.entries.length,
    };
  }

  function loadState(storage) {
    let text;
    try { text = storage.getItem(STORAGE_KEY); }
    catch { return { state: emptyState(), corrupt: false, unavailable: true }; }
    const result = parseState(text);
    if (result.corrupt) {
      // สำรองของเดิมไว้ก่อน จะได้ไม่หายเมื่อบันทึกทับ
      try { storage.setItem(`${STORAGE_KEY}.corrupt`, text); } catch { /* พื้นที่เต็ม */ }
    }
    return { ...result, unavailable: false };
  }

  function saveState(storage, state) {
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch {
      return false;
    }
  }

  const mealTotal = (entry) => entry.dishes.reduce((sum, d) => sum + d.calories, 0);

  function entriesForDay(entries, key) {
    return entries.filter((e) => e.date === key).sort((a, b) => b.time - a.time);
  }

  const totalForDay = (entries, key) =>
    entriesForDay(entries, key).reduce((sum, e) => sum + mealTotal(e), 0);

  // n วันล่าสุด เรียงจากเก่าไปใหม่
  function lastDays(entries, today, n) {
    return Array.from({ length: n }, (_, i) => {
      const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (n - 1 - i));
      const key = dateKey(date);
      return { key, date, total: totalForDay(entries, key) };
    });
  }

  window.FoodLogic = {
    STORAGE_KEY, DEFAULT_GOAL, MIN_GOAL, MAX_GOAL, MAX_CALORIES,
    dateKey, toCalories, toGoal, sanitizeDish, sanitizeEntry,
    parseState, loadState, saveState, mealTotal, entriesForDay, totalForDay, lastDays,
  };
})();
