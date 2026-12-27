(function () {
  'use strict';

  const L = window.FoodLogic;
  const $ = (id) => document.getElementById(id);
  const MAX_FILE_BYTES = 20 * 1024 * 1024;
  const RING_LENGTH = 2 * Math.PI * 52;

  let state;               // ตั้งค่าโดย reload() ตอนเริ่มหน้า
  let photo = null;        // { full, thumb } ของรูปที่เลือกอยู่
  let editorThumb = '';
  let stream = null;       // สตรีมเว็บแคม
  let cameraRequest = 0;
  let requestId = 0;       // ใช้ทิ้งคำตอบเก่าเมื่อเปลี่ยนรูป/ยกเลิก
  let controller = null;
  let selectedDay = null;  // null = วันนี้
  let lastDeleted = null;
  let toastTimer = null;

  const number = (n) => n.toLocaleString('th-TH');
  const longDate = (d) => d.toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' });
  const shortDate = (d) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });

  // สร้าง element ด้วย textContent เสมอ ข้อความจาก AI/ผู้ใช้จึงไม่ถูกตีความเป็น HTML
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showNotice(message) {
    $('notice').textContent = message;
    $('notice').hidden = !message;
  }

  function reload() {
    const result = L.loadState(window.localStorage);
    state = result.state;
    if (result.unavailable) showNotice('เบราว์เซอร์ไม่อนุญาตให้ใช้ localStorage ข้อมูลจะหายเมื่อปิดหน้านี้');
    else if (result.corrupt) showNotice('ข้อมูลเดิมบางส่วนอ่านไม่ได้ สำรองไว้ที่คีย์ foodlog.v1.corrupt แล้ว');
  }

  function persist() {
    const ok = L.saveState(window.localStorage, state);
    if (!ok) showNotice('บันทึกไม่สำเร็จ พื้นที่เบราว์เซอร์อาจเต็ม ลองลบรายการเก่า');
    return ok;
  }

  // ---------- แสดงผล ----------
  function render() {
    const today = new Date();
    const todayKey = L.dateKey(today);
    const total = L.totalForDay(state.entries, todayKey);
    const remain = state.goal - total;

    $('todayLabel').textContent = longDate(today);
    $('totalKcal').textContent = number(total);
    $('remainText').textContent = remain >= 0
      ? `เหลืออีก ${number(remain)} kcal`
      : `⚠️ เกินเป้า ${number(-remain)} kcal`;
    $('remainText').classList.toggle('over', remain < 0);

    const ring = $('ringValue');
    ring.style.strokeDasharray = String(RING_LENGTH);
    ring.style.strokeDashoffset = String(RING_LENGTH * (1 - Math.min(total / state.goal, 1)));
    ring.style.visibility = total > 0 ? 'visible' : 'hidden';
    ring.classList.toggle('over', remain < 0);

    if (document.activeElement !== $('goalInput')) $('goalInput').value = state.goal;
    renderWeek(today);
    renderMeals(todayKey);
  }

  function renderMeals(todayKey) {
    const key = selectedDay ?? todayKey;
    const [y, m, d] = key.split('-').map(Number);
    $('listTitle').textContent = key === todayKey
      ? 'วันนี้กินอะไรบ้าง'
      : `รายการวันที่ ${shortDate(new Date(y, m - 1, d))}`;

    const list = $('mealList');
    list.replaceChildren();
    const entries = L.entriesForDay(state.entries, key);
    if (!entries.length) {
      list.append(el('li', 'empty', 'ยังไม่มีรายการ'));
      return;
    }
    for (const entry of entries) {
      const item = el('li');
      let thumb;
      if (entry.thumb) {
        thumb = el('img', 'thumb');
        thumb.src = entry.thumb;
        thumb.alt = '';
      } else {
        thumb = el('span', 'thumb', '🍽️');
      }
      const info = el('div', 'meal-info');
      info.append(el('small', '', new Date(entry.time).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.'));
      for (const dish of entry.dishes) {
        const portion = dish.portion ? ` · ${dish.portion}` : '';
        info.append(el('div', '', `${dish.name}${portion} — ${number(dish.calories)} kcal`));
      }
      const remove = el('button', 'delete', '🗑️');
      remove.type = 'button';
      remove.setAttribute('aria-label', `ลบ ${entry.dishes.map((x) => x.name).join(', ')}`);
      remove.addEventListener('click', () => deleteEntry(entry.id));
      item.append(thumb, info, el('span', 'meal-kcal', number(L.mealTotal(entry))), remove);
      list.append(item);
    }
  }

  function renderWeek(today) {
    const days = L.lastDays(state.entries, today, 7);
    const todayKey = L.dateKey(today);
    const max = Math.max(state.goal, ...days.map((d) => d.total));
    const chart = $('chart');
    const goalLine = $('goalLine');
    const focusedKey = document.activeElement?.dataset?.day;
    chart.replaceChildren(goalLine);
    $('weekTable').replaceChildren();

    for (const day of days) {
      const pct = (day.total / max) * 100;
      const column = el('button', 'bar-col');
      column.type = 'button';
      column.dataset.day = day.key;
      column.setAttribute('aria-pressed', String((selectedDay ?? todayKey) === day.key));
      column.setAttribute('aria-label', `${longDate(day.date)} ${number(day.total)} กิโลแคลอรี่`);

      const area = el('span', 'bar-area');
      const bar = el('span', 'bar');
      bar.style.height = `${pct}%`;
      const tip = el('span', 'tooltip', `${shortDate(day.date)}: ${number(day.total)} kcal`);
      tip.style.bottom = `calc(${pct}% + 20px)`;
      area.append(bar, tip);
      if (day.key === todayKey && day.total > 0) {
        const value = el('span', 'bar-value', number(day.total));
        value.style.bottom = `calc(${pct}% + 2px)`;
        area.append(value);
      }
      column.append(area, el('span', '', day.date.toLocaleDateString('th-TH', { weekday: 'short' })));
      column.addEventListener('click', () => {
        selectedDay = day.key === todayKey ? null : day.key;
        render();
      });
      chart.append(column);
      if (day.key === focusedKey) column.focus();

      const row = el('tr');
      row.append(el('td', '', shortDate(day.date)), el('td', '', number(day.total)));
      $('weekTable').append(row);
    }
    goalLine.style.top = `calc(22px + var(--plot) * ${1 - state.goal / max})`;
  }

  // ---------- ลบ / เลิกลบ ----------
  function deleteEntry(id) {
    reloadQuietly();
    const entry = state.entries.find((e) => e.id === id);
    if (!entry) return;
    state.entries = state.entries.filter((e) => e.id !== id);
    persist();
    lastDeleted = entry;
    $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; lastDeleted = null; }, 6000);
    render();
  }

  function undoDelete() {
    if (!lastDeleted) return;
    reloadQuietly();
    if (!state.entries.some((e) => e.id === lastDeleted.id)) state.entries.push(lastDeleted);
    lastDeleted = null;
    $('toast').hidden = true;
    persist();
    render();
  }

  // ---------- รูปภาพ ----------
  function drawScaled(source, width, height, maxSide, quality) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // กันพื้นโปร่งใสกลายเป็นดำใน JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', quality);
  }

  function setPhoto(source, width, height) {
    resetFlow();
    photo = {
      full: drawScaled(source, width, height, 1280, 0.85),
      thumb: drawScaled(source, width, height, 160, 0.7),
    };
    $('preview').src = photo.full;
    $('previewBox').hidden = false;
  }

  async function onFile(event) {
    const file = event.target.files[0];
    event.target.value = ''; // ให้เลือกไฟล์เดิมซ้ำได้
    if (!file) return;
    resetFlow();
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > MAX_FILE_BYTES) {
      setStatus('รองรับ JPEG, PNG, WEBP ขนาดไม่เกิน 20 MB');
      return;
    }
    try {
      const bitmap = await createImageBitmap(file);
      setPhoto(bitmap, bitmap.width, bitmap.height);
      bitmap.close();
    } catch {
      setStatus('เปิดรูปนี้ไม่ได้ ไฟล์อาจเสียหาย');
    }
  }

  function stopCamera() {
    cameraRequest++;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    $('video').srcObject = null;
    $('cameraBox').hidden = true;
  }

  async function openCamera() {
    resetFlow();
    const mine = ++cameraRequest;
    try {
      const media = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      if (mine !== cameraRequest) { media.getTracks().forEach((t) => t.stop()); return; }
      stream = media;
      $('video').srcObject = media;
      $('cameraBox').hidden = false;
    } catch {
      setStatus('เปิดกล้องไม่ได้ ตรวจสิทธิ์กล้อง หรือใช้ปุ่ม "เลือกรูป" แทน');
    }
  }

  function shoot() {
    const video = $('video');
    if (!video.videoWidth) return; // กล้องยังไม่พร้อม
    setPhoto(video, video.videoWidth, video.videoHeight);
  }

  // ---------- วิเคราะห์ ----------
  function setStatus(message) {
    $('status').textContent = message;
    $('status').hidden = !message;
  }

  function resetFlow() {
    requestId++;
    controller?.abort();
    controller = null;
    stopCamera();
    photo = null;
    editorThumb = '';
    $('preview').removeAttribute('src');
    $('previewBox').hidden = true;
    $('analyzeBtn').disabled = false;
    $('editor').hidden = true;
    $('rows').replaceChildren();
    $('editorError').hidden = true;
    setStatus('');
  }

  async function analyze() {
    if (!photo) return;
    const mine = ++requestId;
    controller = new AbortController();
    const timer = setTimeout(() => controller?.abort(), 75000);
    $('analyzeBtn').disabled = true;
    $('editor').hidden = true;
    setStatus('⏳ กำลังวิเคราะห์รูป...');
    try {
      const response = await fetch('/api/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: photo.full }),
        signal: controller.signal,
      });
      const data = await response.json();
      if (mine !== requestId) return;
      if (!response.ok) throw new Error(data.error || 'วิเคราะห์ไม่สำเร็จ');
      if (!data.isFood) {
        setStatus('ไม่พบอาหารในรูปนี้ ลองถ่ายใหม่ หรือกด "เพิ่มเอง"');
        return;
      }
      openEditor(data.dishes, data.note, photo.thumb);
      setStatus('');
    } catch (error) {
      if (mine !== requestId) return;
      const offline = error.name === 'AbortError' || error instanceof TypeError || error instanceof SyntaxError;
      setStatus(offline ? 'ติดต่อเซิร์ฟเวอร์ไม่ได้หรือใช้เวลานานเกินไป' : error.message);
    } finally {
      clearTimeout(timer);
      if (mine === requestId) $('analyzeBtn').disabled = false;
    }
  }

  // ---------- แก้ไขก่อนบันทึก ----------
  function addRow(dish = {}) {
    const row = el('div', 'row');
    const field = (cls, label, type, value) => {
      const input = el('input', cls);
      input.type = type;
      input.value = value ?? '';
      input.placeholder = label;
      input.setAttribute('aria-label', label);
      if (type === 'number') { input.min = '0'; input.max = String(L.MAX_CALORIES); input.inputMode = 'numeric'; }
      else input.maxLength = 100;
      return input;
    };
    const remove = el('button', '', '✕');
    remove.type = 'button';
    remove.setAttribute('aria-label', 'ลบเมนูนี้');
    remove.addEventListener('click', () => { row.remove(); updateEditorTotal(); });
    row.append(
      field('f-name', 'ชื่อเมนู', 'text', dish.name),
      field('f-portion', 'ปริมาณ', 'text', dish.portion),
      field('f-kcal', 'kcal', 'number', dish.calories),
      remove,
    );
    $('rows').append(row);
  }

  const readRows = () => [...$('rows').children].map((row) => ({
    name: row.querySelector('.f-name').value,
    portion: row.querySelector('.f-portion').value,
    calories: row.querySelector('.f-kcal').value,
  }));

  function updateEditorTotal() {
    $('editorTotal').textContent = number(readRows().reduce((sum, r) => sum + (L.toCalories(r.calories) ?? 0), 0));
  }

  function openEditor(dishes, note, thumb) {
    $('rows').replaceChildren();
    dishes.forEach(addRow);
    editorThumb = thumb;
    $('aiNote').textContent = note ? `ตรวจและแก้ค่าก่อนบันทึก · ${note}` : 'ตรวจและแก้ค่าก่อนบันทึก';
    $('editorError').hidden = true;
    $('editor').hidden = false;
    updateEditorTotal();
  }

  function saveMeal(event) {
    event.preventDefault();
    const rows = readRows();
    const dishes = rows.map(L.sanitizeDish);
    if (!rows.length || dishes.includes(null)) {
      $('editorError').textContent = `ทุกเมนูต้องมีชื่อ และแคลอรี่ 0–${number(L.MAX_CALORIES)}`;
      $('editorError').hidden = false;
      return;
    }
    const now = new Date();
    reloadQuietly();
    state.entries.push({
      id: `${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
      date: L.dateKey(now),
      time: now.getTime(),
      thumb: editorThumb,
      dishes,
    });
    if (!persist()) { state.entries.pop(); return; } // คงฟอร์มไว้ให้ลองใหม่
    selectedDay = null;
    showNotice('');
    resetFlow();
    render();
  }

  // อ่านข้อมูลล่าสุดก่อนเขียน กันเขียนทับรายการจากแท็บอื่น
  function reloadQuietly() {
    const result = L.loadState(window.localStorage);
    if (!result.unavailable) state = result.state;
  }

  function onGoalChange(event) {
    const goal = L.toGoal(event.target.value);
    if (goal === null) {
      showNotice(`เป้าต่อวันต้องอยู่ระหว่าง ${number(L.MIN_GOAL)}–${number(L.MAX_GOAL)} kcal`);
      event.target.value = state.goal;
      return;
    }
    reloadQuietly();
    state.goal = goal;
    showNotice('');
    persist();
    render();
  }

  async function showMode() {
    try {
      const status = await (await fetch('/api/status')).json();
      if (status.mock) {
        $('modeBadge').textContent = 'โหมดจำลอง';
        $('modeBadge').hidden = false;
      }
    } catch { /* ไม่มีเซิร์ฟเวอร์: ยังเพิ่มเมนูเองได้ */ }
  }

  $('cameraBtn').addEventListener('click', openCamera);
  $('cameraCancelBtn').addEventListener('click', stopCamera);
  $('shootBtn').addEventListener('click', shoot);
  $('fileInput').addEventListener('change', onFile);
  $('analyzeBtn').addEventListener('click', analyze);
  $('discardBtn').addEventListener('click', resetFlow);
  $('editorCancelBtn').addEventListener('click', resetFlow);
  $('manualBtn').addEventListener('click', () => { resetFlow(); openEditor([{}], '', ''); });
  $('addRowBtn').addEventListener('click', () => addRow());
  $('rows').addEventListener('input', updateEditorTotal);
  $('editor').addEventListener('submit', saveMeal);
  $('goalInput').addEventListener('change', onGoalChange);
  $('undoBtn').addEventListener('click', undoDelete);
  window.addEventListener('storage', () => { reload(); render(); });
  window.addEventListener('pagehide', stopCamera);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
  // เปลี่ยนวันระหว่างเปิดหน้าค้างไว้
  let shownDay = L.dateKey(new Date());
  setInterval(() => {
    const now = L.dateKey(new Date());
    if (now !== shownDay) { shownDay = now; selectedDay = null; render(); }
  }, 30000);

  reload();
  render();
  showMode();
})();
