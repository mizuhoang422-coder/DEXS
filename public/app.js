'use strict';
/*
 * DEXS — front-end controller
 * file: public/app.js · no framework, no build step.
 * Every destructive action opens a confirmation that repeats the consequence before it runs.
 */

const TOKEN = document.querySelector('meta[name="dexs-token"]').content;
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));
const nf = (v, d = 0) => Number(v || 0).toLocaleString('vi-VN', { minimumFractionDigits: d, maximumFractionDigits: d });

// Registry InstallDate is a bare YYYYMMDD string; show it the way the rest of
// the app writes dates.
const fmtAppDate = (v) => {
  const s = String(v || '').trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(6, 8)}/${s.slice(4, 6)}/${s.slice(0, 4)}`;
  return s || '—';
};

const S = {
  view: 'overview',
  state: null,
  processes: [],
  filter: 'all',
  search: '',
  selected: new Set(),
  startup: [],
  startKind: 'all',
  backups: [],
  rescan: null,
  clean: null,
  admin: false,
  diag: null,
  diagFilter: 'all',
  appSearch: '',
  busy: 0
};

/* ── transport ─────────────────────────────────────────────── */

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    headers: { 'x-dexs-token': TOKEN, 'content-type': 'application/json' }
  });
  const data = await res.json().catch(() => ({ error: 'Phản hồi không hợp lệ từ server.' }));
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

function loading(on) {
  S.busy = Math.max(0, S.busy + (on ? 1 : -1));
  $('#loader').classList.toggle('is-on', S.busy > 0);
}

async function withLoader(fn) {
  loading(true);
  try { return await fn(); }
  finally { loading(false); }
}

function toast(title, text = '', tone = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + (tone ? 'is-' + tone : '');
  el.innerHTML = `<div><strong>${esc(title)}</strong>${text ? `<span>${esc(text)}</span>` : ''}</div>`;
  $('#toasts').appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .2s, transform .2s';
    el.style.opacity = '0';
    el.style.transform = 'translateY(6px)';
    setTimeout(() => el.remove(), 220);
  }, 4600);
}

/* ── confirm dialog ────────────────────────────────────────── */

const dlg = $('#confirmDlg');
let cfResolver = null;

function confirmAction(cfg) {
  return new Promise((resolve) => {
    cfResolver = resolve;
    dlg.returnValue = 'cancel';
    $('#cfEyebrow').textContent = cfg.eyebrow || 'Xác nhận thao tác';
    $('#cfTitle').textContent = cfg.title;
    $('#cfBody').innerHTML = cfg.body;
    $('#cfAck').checked = false;
    $('#cfOk').disabled = true;
    $('#cfOk').textContent = cfg.okLabel || 'Xác nhận';
    $('#cfOk').className = 'btn ' + (cfg.tone === 'gold' ? 'btn-gold' : 'btn-danger');
    $('#cfAckLabel').textContent = cfg.ack || 'Tôi đã đọc phần giải thích ở trên.';
    $('#cfCancel').textContent = cfg.cancelLabel || 'Huỷ';
    dlg.showModal();
  });
}

$('#cfAck').addEventListener('change', (e) => { $('#cfOk').disabled = !e.target.checked; });
$('#cfOk').addEventListener('click', () => { dlg.returnValue = 'ok'; dlg.close(); });
$('#cfCancel').addEventListener('click', () => { dlg.returnValue = 'cancel'; dlg.close(); });
dlg.addEventListener('close', () => {
  const fn = cfResolver;
  cfResolver = null;
  if (fn) fn(dlg.returnValue === 'ok');
});

/* ── info rail ─────────────────────────────────────────────── */

function rail(title, html) {
  $('#railTitle').textContent = title;
  $('#railBody').innerHTML = html;
  $('#railBack').hidden = !S.lastRail;
  if (window.innerWidth <= 1080) document.body.classList.add('rail-open');
}

const RAIL_HOME = () => {
  S.lastRail = null;
  $('#railTitle').textContent = 'Cách DEXS hoạt động';
  $('#railBody').innerHTML = `
    <p class="rail-lead">Cột này giải thích mọi thứ trước khi bạn bấm. Không có thao tác nào chạy mà không nói rõ nó làm gì.</p>
    <div class="rail-block">
      <h3>Bốn nguyên tắc</h3>
      <p><strong>1.</strong> Tiến trình lõi Windows và toàn bộ Riot/Vanguard bị chặn cứng, kể cả khi bạn chọn tất cả.</p>
      <p><strong>2.</strong> Mọi mục khởi động bị tắt hoặc xoá đều được sao lưu lệnh gốc để khôi phục.</p>
      <p><strong>3.</strong> Không đụng tới dữ liệu người dùng. Dọn tệp chỉ chạm Temp, cache và Delivery Optimization.</p>
      <p><strong>4.</strong> Mỗi hành động ghi vào nhật ký kèm thời điểm và kết quả.</p>
    </div>
    <div class="rail-block">
      <h3>Đọc nhãn</h3>
      <div class="rail-box" style="margin-bottom:8px"><span class="tag tag-safe">An toàn</span> &nbsp;Tắt được, chỉ mất chức năng của chính nó.</div>
      <div class="rail-box is-warn" style="margin-bottom:8px"><span class="tag tag-caution">Cẩn thận</span> &nbsp;Tắt được nhưng sẽ mất thứ đang dùng.</div>
      <div class="rail-box" style="margin-bottom:8px"><span class="tag tag-protected">Bảo vệ</span> &nbsp;Lõi hệ thống, DEXS từ chối kết thúc.</div>
      <div class="rail-box is-danger"><span class="tag tag-riot">Riot</span> &nbsp;Vanguard và game. Không bao giờ tắt khi đang chơi.</div>
    </div>
    <div class="rail-block">
      <h3>Thiếu quyền?</h3>
      <p>Nếu chip góc trái ghi “Chỉ đọc”, hãy đóng cửa sổ và chạy <code>Start.bat</code>. Nó xin quyền quản trị đúng một lần.</p>
    </div>`;
  $('#railBack').hidden = true;
};

$('#railBack').addEventListener('click', () => RAIL_HOME());

/* ── navigation ────────────────────────────────────────────── */

const VIEW_META = {
  overview: { eyebrow: 'Trung tâm điều khiển', title: 'Tổng quan' },
  processes: { eyebrow: 'Bộ nhớ & CPU', title: 'Tiến trình' },
  diagnose: { eyebrow: 'Quét toàn máy', title: 'Chẩn đoán' },
  startup: { eyebrow: 'Khởi động cùng máy', title: 'Quản lý khởi động' },
  riot: { eyebrow: 'Tối ưu chuyên biệt', title: 'Riot Mode' },
  rescan: { eyebrow: 'So sánh trạng thái', title: 'Quét lại' },
  clean: { eyebrow: 'Dung lượng', title: 'Dọn tệp tạm' },
  log: { eyebrow: 'Lịch sử', title: 'Nhật ký thao tác' }
};

function go(view) {
  S.view = view;
  $$('.nav-item').forEach((b) => {
    const on = b.dataset.view === view;
    b.classList.toggle('is-active', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.dataset.view === view));
  const meta = VIEW_META[view] || VIEW_META.overview;
  $('#viewEyebrow').textContent = meta.eyebrow;
  $('#viewTitle').textContent = meta.title;
  if (location.hash.slice(1) !== view) history.replaceState(null, '', '#' + view);
  RAIL_HOME();

  if (view === 'processes') renderProcesses();
  if (view === 'diagnose') loadDiagnose(false);
  if (view === 'startup') renderStartup();
  if (view === 'riot') loadRiot();
  if (view === 'rescan') loadRescan();
  if (view === 'clean') loadClean();
  if (view === 'log') loadLog();
}

$$('.nav-item').forEach((b) => b.addEventListener('click', () => go(b.dataset.view)));
document.addEventListener('click', (e) => {
  const jump = e.target.closest('[data-view-jump]');
  if (jump) { go(jump.dataset.viewJump); return; }
  const info = e.target.closest('[data-info]');
  if (info && info.dataset.info === 'trim') showTrimInfo();
  if (info && info.dataset.info === 'background') showBackgroundInfo();
});

/* ── system state ──────────────────────────────────────────── */

async function loadState() {
  const st = await withLoader(() => api('/api/state'));
  S.state = st;
  S.admin = st.admin;
  S.processes = st.processes || [];

  $('#hostName').textContent = st.host || '—';
  $('#osName').textContent = (st.os || '').replace('Microsoft ', '') + ' · ' + st.build;
  $('#uptime').textContent = 'uptime ' + Math.floor(st.uptimeH || 0) + 'h' + Math.round(((st.uptimeH || 0) % 1) * 60) + 'm';

  $('#elevation').classList.toggle('is-admin', !!st.admin);
  $('#elevation').classList.toggle('is-user', !st.admin);
  $('#elevTitle').textContent = st.admin ? 'Quyền quản trị' : 'Chỉ đọc';
  $('#elevSub').textContent = st.admin ? 'toàn bộ chức năng' : 'bấm để xin quyền';
  $('#elevation').title = st.admin
    ? 'Đang chạy với quyền Administrator'
    : 'Bấm để xin quyền quản trị qua UAC';
  $('#diagElevate').textContent = st.admin ? 'Đã có quyền quản trị' : 'Xin quyền quản trị';
  $('#diagElevate').disabled = !!st.admin;

  const usedGB = Math.max(0, (st.ramTotalGB || 0) - (st.ramFreeGB || 0));
  $('#mRamUsed').textContent = nf(usedGB, 1);
  $('#mRamTotal').textContent = nf(st.ramTotalGB, 1);
  $('#mRamBar').style.width = Math.min(100, st.ramUsedPct || 0) + '%';
  $('#mRamBar').className = (st.ramUsedPct || 0) > 85 ? 'is-bad' : (st.ramUsedPct || 0) > 70 ? 'is-warn' : '';
  $('#mRamFoot').textContent = `${nf(st.ramFreeGB, 1)} GB còn trống · ${st.ramUsedPct}% đã dùng`;

  $('#mCpu').textContent = nf(st.cpuPct, 1);
  $('#mCpuBar').style.width = Math.min(100, st.cpuPct || 0) + '%';
  $('#mCpuBar').className = (st.cpuPct || 0) > 80 ? 'is-bad' : (st.cpuPct || 0) > 55 ? 'is-warn' : '';
  $('#mCpuFoot').textContent = `${st.cores} nhân / ${st.threads} luồng · ${st.cpuName}`;

  $('#mProc').textContent = nf(st.processCount);
  const safeCount = (st.processes || []).filter((p) => p.verdict === 'safe').length;
  $('#mProcFoot').textContent = `${safeCount} tiến trình được xếp vào nhóm nên tắt`;
  $('#badgeProc').textContent = nf(st.processCount);

  $('#mStart').textContent = nf(st.startupCount);
  $('#mStartFoot').textContent = `${st.startupTotal} mục ghi nhận · ${nf(st.startupTotal - st.startupCount)} đang tắt`;
  $('#badgeStart').textContent = nf(st.startupCount);

  $('#adviceList').innerHTML = (st.advice || []).map((a) => `
    <li class="advice-item tone-${a.tone === 'bad' ? 'bad' : a.tone === 'warn' ? 'warn' : a.tone === 'ok' ? 'ok' : 'info'}">
      <span class="ai-mark"></span>
      <div><p>${esc(a.text)}</p></div>
    </li>`).join('');

  renderTopMem();
  if (S.view === 'processes') renderProcesses();
}

/* ── processes ─────────────────────────────────────────────── */

const VERDICT_LABEL = { safe: 'An toàn', caution: 'Cẩn thận', protected: 'Bảo vệ', riot: 'Riot', unknown: 'Chưa rõ' };
const verdictTag = (v) => `<span class="tag tag-${v}">${VERDICT_LABEL[v] || v}</span>`;

function procRows(list) {
  return list.map((p) => {
    const initial = (p.name || '?').slice(0, 2);
    const locked = p.verdict === 'protected' || p.verdict === 'riot';
    return `<tr data-pid="${p.pid}" class="${S.selected.has(p.pid) ? 'is-selected' : ''}">
      <td class="col-check"><input type="checkbox" data-check="${p.pid}" ${S.selected.has(p.pid) ? 'checked' : ''} ${locked ? 'disabled' : ''} aria-label="Chọn ${esc(p.name)}"></td>
      <td>
        <div class="proc-id">
          <span class="pglyph">${esc(initial)}</span>
          <div class="proc-name">
            <strong>${esc(p.name)}</strong>
            <small title="${esc(p.path || '')}">${esc(p.kbLabel || '')}${p.company ? ' · ' + esc(p.company) : ''}</small>
          </div>
        </div>
      </td>
      <td class="num mono">${p.pid}</td>
      <td class="num">${nf(p.memMB, 1)} MB</td>
      <td class="num">${nf(p.cpu, 1)}%</td>
      <td>${verdictTag(p.verdict)}</td>
      <td class="col-act">
        <button class="btn-link" data-detail="${p.pid}">Chi tiết</button>
        ${locked ? '' : `<button class="btn-link" data-kill="${p.pid}" title="Kết thúc tiến trình" style="margin-left:10px;color:#D98C96">Dừng</button>`}
      </td>
    </tr>`;
  }).join('');
}

function procRowsCompact(list, opts = {}) {
  return list.map((p) => {
    const locked = p.verdict === 'protected' || p.verdict === 'riot';
    const action = opts.action
      ? `<td class="col-act">${locked ? '' : `<button class="btn-link" data-kill="${p.pid}" style="color:#D98C96">Dừng</button>`}</td>`
      : '';
    return `<tr data-pid="${p.pid}">
      <td>
        <div class="proc-id">
          <span class="pglyph">${esc((p.name || '?').slice(0, 2))}</span>
          <div class="proc-name">
            <strong>${esc(p.name)}</strong>
            <small title="${esc(p.path || '')}">${esc(p.kbLabel || '')}${p.company ? ' · ' + esc(p.company) : ''}</small>
          </div>
        </div>
      </td>
      ${opts.pid ? `<td class="num mono">${p.pid}</td>` : ''}
      <td class="num">${nf(p.memMB, 1)} MB</td>
      <td class="num">${nf(p.cpu, 1)}%</td>
      <td>${verdictTag(p.verdict)}</td>
      ${action}
    </tr>`;
  }).join('');
}

function renderTopMem() {
  const top = [...(S.processes || [])].sort((a, b) => b.memMB - a.memMB).slice(0, 6);
  $('#topMemTable').querySelector('tbody').innerHTML = top.length
    ? procRowsCompact(top)
    : '<tr><td colspan="4" class="muted">Đang đọc tiến trình…</td></tr>';
}

function filteredProcesses() {
  const q = S.search.trim().toLowerCase();
  return S.processes.filter((p) => {
    if (S.filter !== 'all' && p.verdict !== S.filter) return false;
    if (!q) return true;
    return (p.name || '').toLowerCase().includes(q) || (p.path || '').toLowerCase().includes(q);
  }).sort((a, b) => b.memMB - a.memMB);
}

function renderProcesses() {
  const list = filteredProcesses();
  const body = $('#procTable').querySelector('tbody');
  body.innerHTML = list.length
    ? procRows(list)
    : '<tr><td colspan="7" class="muted" style="padding:22px">Không có tiến trình khớp bộ lọc.</td></tr>';
  $('#procCount').textContent = `${list.length} tiến trình hiển thị · ${S.processes.length} tổng · ${S.selected.size} đã chọn`;
  $('#killSelectedBtn').disabled = S.selected.size === 0;
  const all = $('#checkAll');
  all.checked = list.length > 0 && list.every((p) => S.selected.has(p.pid));
}

$('#procSearch').addEventListener('input', (e) => { S.search = e.target.value; renderProcesses(); });

$('#procFilters').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  $$('#procFilters .chip').forEach((c) => c.classList.toggle('is-active', c === b));
  S.filter = b.dataset.filter;
  renderProcesses();
});

$('#checkAll').addEventListener('change', (e) => {
  const list = filteredProcesses();
  if (e.target.checked) list.forEach((p) => { if (p.verdict !== 'protected' && p.verdict !== 'riot') S.selected.add(p.pid); });
  else list.forEach((p) => S.selected.delete(p.pid));
  renderProcesses();
});

$('#selectSafeBtn').addEventListener('click', () => {
  S.selected.clear();
  S.processes.filter((p) => p.verdict === 'safe').forEach((p) => S.selected.add(p.pid));
  renderProcesses();
  const n = S.selected.size;
  toast(n ? `Đã chọn ${n} tiến trình an toàn` : 'Không có tiến trình nào thuộc nhóm an toàn', n ? 'Bấm “Kết thúc đã chọn” để xử lý.' : '');
});

$('#procTable').addEventListener('click', async (e) => {
  const detail = e.target.closest('[data-detail]');
  if (detail) { showProcessInfo(Number(detail.dataset.detail)); return; }
  const kill = e.target.closest('[data-kill]');
  if (kill) { e.stopPropagation(); await killOne(Number(kill.dataset.kill)); return; }
  const row = e.target.closest('tr[data-pid]');
  if (row && !e.target.closest('input')) showProcessInfo(Number(row.dataset.pid));
});

$('#topMemTable').addEventListener('click', (e) => {
  const detail = e.target.closest('[data-detail]');
  if (detail) showProcessInfo(Number(detail.dataset.detail));
  const kill = e.target.closest('[data-kill]');
  if (kill) killOne(Number(kill.dataset.kill));
  const row = e.target.closest('tr[data-pid]');
  if (row && !e.target.closest('button') && !e.target.closest('input')) showProcessInfo(Number(row.dataset.pid));
});

$('#procTable').addEventListener('change', (e) => {
  const cb = e.target.closest('[data-check]');
  if (!cb) return;
  const pid = Number(cb.dataset.check);
  if (cb.checked) S.selected.add(pid); else S.selected.delete(pid);
  renderProcesses();
});

$('#rescanTable').addEventListener('click', async (e) => {
  const detail = e.target.closest('[data-detail]');
  if (detail) { showProcessInfo(Number(detail.dataset.detail)); return; }
  const kill = e.target.closest('[data-kill]');
  if (kill) { e.stopPropagation(); await killOne(Number(kill.dataset.kill)); return; }
  const row = e.target.closest('tr[data-pid]');
  if (row && !e.target.closest('input')) showProcessInfo(Number(row.dataset.pid));
});

function showProcessInfo(pid) {
  const p = S.processes.find((x) => x.pid === pid);
  if (!p) return;
  S.lastRail = { type: 'process', pid };
  const locked = p.verdict === 'protected' || p.verdict === 'riot';
  const boxClass = p.verdict === 'protected' || p.verdict === 'riot' ? 'is-danger'
    : p.verdict === 'caution' ? 'is-warn' : p.verdict === 'safe' ? 'is-ok' : '';

  const ifKilled = p.ifKilled || (p.verdict === 'unknown'
    ? 'DEXS không có mô tả cho tiến trình này. Kết thúc nó có thể làm ứng dụng chủ mất dữ liệu chưa lưu — chỉ làm nếu bạn biết nó là gì.'
    : 'Tiến trình này sẽ dừng; ứng dụng chủ có thể tự khởi động lại nó.');

  const body = `
    <p class="rail-lead">${esc(p.what || 'Tiến trình chưa có trong danh mục của DEXS. Tên và đường dẫn là dữ liệu thật đọc từ hệ thống.')}</p>
    <div class="rail-block">
      <h3>Nhận dạng</h3>
      <dl class="rail-kv">
        <div><dt>Tên</dt><dd>${esc(p.name)}</dd></div>
        <div><dt>PID</dt><dd>${p.pid}</dd></div>
        <div><dt>Nhà phát hành</dt><dd>${esc(p.company || 'không rõ')}</dd></div>
        <div><dt>RAM</dt><dd>${nf(p.memMB, 1)} MB</dd></div>
        <div><dt>CPU</dt><dd>${nf(p.cpu, 1)}%</dd></div>
        <div><dt>Tiến trình</dt><dd>${nfd(p.threads)} / ${nfd(p.handles)} handle</dd></div>
      </dl>
    </div>
    ${p.path ? `<div class="rail-block"><h3>Đường dẫn</h3><div class="rail-title-cmd">${esc(p.path)}</div></div>` : ''}
    <div class="rail-block">
      <h3>Nếu kết thúc tiến trình này</h3>
      <div class="rail-box ${boxClass}">${esc(ifKilled)}</div>
    </div>
    <div class="rail-block">
      <h3>Phân loại</h3>
      <p>${verdictTag(p.verdict)} &nbsp;${esc(p.kbLabel || '')}</p>
    </div>
    ${locked
      ? `<div class="rail-box is-danger"><strong>DEXS chặn thao tác này.</strong> ${p.verdict === 'riot'
        ? 'Vanguard và game Riot phải chạy liên tục; tắt sẽ khiến VALORANT báo lỗi và đóng.'
        : 'Đây là tiến trình lõi của Windows. Tắt nó có thể làm màn hình xanh hoặc mất phiên đăng nhập.'}</div>`
      : `<div class="rail-block"><h3>Đổi ưu tiên</h3>
          <div class="rail-actions">
            <button class="btn btn-quiet" data-rail="prio" data-pid="${p.pid}" data-level="AboveNormal">Above normal</button>
            <button class="btn btn-quiet" data-rail="prio" data-pid="${p.pid}" data-level="Normal">Normal</button>
            <button class="btn btn-quiet" data-rail="prio" data-pid="${p.pid}" data-level="BelowNormal">Below normal</button>
          </div>
          <p style="margin-top:8px;font-size:11.4px;color:var(--muted-2)">Nâng ưu tiên giúp tiến trình được CPU phục vụ trước; hạ ưu tiên giữ nó ở nền. Không đổi mức Realtime.</p>
        </div>
        <div class="rail-block"><h3>Kết thúc</h3>
          <button class="btn btn-danger-ghost" data-rail="kill" data-pid="${p.pid}">Kết thúc tiến trình</button>
        </div>`}
  `;
  rail(p.name, body);

  $$('#railBody [data-rail]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.rail === 'prio') await setPrio(p, btn.dataset.level);
      if (btn.dataset.rail === 'kill') await killOne(p.pid);
    });
  });
}

const nfd = (v) => Number(v || 0).toLocaleString('vi-VN');

async function setPrio(p, level) {
  try {
    const r = await withLoader(() => api('/api/processes/priority', { method: 'POST', body: { pid: p.pid, level } }));
    toast(r.ok ? 'Đã đổi ưu tiên' : 'Không đổi được', r.message || '', r.ok ? 'ok' : 'bad');
    await refreshProcesses();
  } catch (err) {
    toast('Không đổi được ưu tiên', err.message, 'bad');
  }
}

async function refreshProcesses() {
  const r = await withLoader(() => api('/api/processes?force=1'));
  S.processes = r.processes || [];
  S.admin = r.admin;
  renderProcesses();
  renderTopMem();
}

async function killOne(pid) {
  const p = S.processes.find((x) => x.pid === pid);
  if (!p) return;
  if (p.verdict === 'protected' || p.verdict === 'riot') {
    toast('Bị chặn', `${p.name} thuộc nhóm bảo vệ của DEXS.`, 'bad');
    return;
  }
  const ok = await confirmAction({
    eyebrow: 'Kết thúc tiến trình',
    title: `Kết thúc ${p.name}?`,
    body: `
      ${p.desc ? `<p style="color:var(--muted);font-size:11.8px;margin-bottom:6px">${esc(p.desc)}</p>` : ''}
      <p>${esc(p.what || 'DEXS không có mô tả cho tiến trình này.')}</p>
      <div class="cf-impacts">
        <div class="cf-impact"><b>Hậu quả</b>${esc(p.ifKilled || 'Ứng dụng chở nó có thể mất dữ liệu chưa lưu hoặc tự khởi động lại tiến trình.')}</div>
        <div class="cf-impact"><b>Phạm vi</b>Chỉ tiến trình này (PID ${p.pid}, ${nf(p.memMB, 1)} MB). Không ảnh hưởng tiến trình khác.</div>
      </div>
      <p style="margin-top:10px">Nếu ứng dụng đang mở, hãy lưu việc trước khi kết thúc.</p>`,
    ack: 'Tôi hiểu tiến trình này sẽ dừng ngay lập tức.',
    okLabel: 'Kết thúc',
    tone: 'danger'
  });
  if (!ok) return;
  const r = await withLoader(() => api('/api/processes/kill', { method: 'POST', body: { pids: [pid] } }));
  const k = (r.killed || []).length;
  toast(k ? 'Đã kết thúc' : 'Không kết thúc được', k ? `${p.name} đã dừng.` : (r.blocked?.[0]?.reason || 'Tiến trình có thể đã tự thoát.'), k ? 'ok' : 'bad');
  S.selected.delete(pid);
  await refreshProcesses();
  if (S.lastRail && S.lastRail.type === 'process') RAIL_HOME();
}

$('#killSelectedBtn').addEventListener('click', async () => {
  const targets = S.processes.filter((p) => S.selected.has(p.pid) && p.verdict !== 'protected' && p.verdict !== 'riot');
  if (!targets.length) return;
  const names = targets.slice(0, 12).map((p) => p.name).join(', ') + (targets.length > 12 ? `, +${targets.length - 12}` : '');
  const ok = await confirmAction({
    eyebrow: 'Kết thúc hàng loạt',
    title: `Kết thúc ${targets.length} tiến trình?`,
    body: `
      <p>Các tiến trình sau sẽ dừng ngay. Chỉ những mục DEXS xếp vào nhóm <strong>An toàn</strong> mới vào danh sách này.</p>
      <div class="cf-impacts">
        <div class="cf-impact"><b>Danh sách</b>${esc(names)}</div>
        <div class="cf-impact"><b>Tổng RAM thu hồi dự kiến</b>${nf(targets.reduce((s, p) => s + p.memMB, 0), 1)} MB</div>
        <div class="cf-impact"><b>Không bao gồm</b>Tiến trình lõi Windows, Vanguard và game Riot — các mục đó bị chặn cứng.</div>
      </div>`,
    ack: 'Tôi hiểu các ứng dụng này sẽ đóng và có thể cần mở lại bằng tay.',
    okLabel: `Kết thúc ${targets.length}`,
    tone: 'danger'
  });
  if (!ok) return;
  const r = await withLoader(() => api('/api/processes/kill', { method: 'POST', body: { pids: targets.map((p) => p.pid) } }));
  S.selected.clear();
  toast(`Đã kết thúc ${(r.killed || []).length} tiến trình`, (r.blocked || []).length ? `${r.blocked.length} mục bị chặn.` : 'Danh sách đã được làm sạch.', 'ok');
  await refreshProcesses();
});

function showTrimInfo() {
  S.lastRail = { type: 'trim' };
  rail('Nén working set', `
    <p class="rail-lead">Windows giữ một phần RAM vật lý cho mỗi tiến trình dù nó không dùng tới. Lệnh này yêu cầu các tiến trình trả phần đó về hệ thống.</p>
    <div class="rail-block"><h3>Nó làm gì</h3>
      <p>Gọi <code>EmptyWorkingSet</code> trên từng tiến trình bạn chọn. Trang nhớ không còn dùng bị đẩy ra page file hoặc bị giải phóng.</p></div>
    <div class="rail-block"><h3>Ảnh hưởng</h3>
      <div class="rail-box is-warn">Tiến trình bị nén sẽ chậm vài trăm ms ở lần truy cập kế tiếp vì phải nạp lại từ đĩa. Không làm mất dữ liệu, không làm sập ứng dụng. Không nên chạy khi đang trong trận.</div></div>
    <div class="rail-block"><h3>Phù hợp khi</h3><p>Bạn mở nhiều ứng dụng rồi đóng, và muốn lấy lại RAM trước khi mở game. Đây không phải “tăng RAM”, chỉ là thu hồi phần đang lãng phí.</p></div>
    <div class="rail-block"><button class="btn btn-quiet" data-rail="trim-run">Nén các tiến trình đang chọn</button></div>
  `);
  $$('#railBody [data-rail="trim-run"]').forEach((b) => b.addEventListener('click', runTrim));
}

async function runTrim() {
  const pids = [...S.selected];
  if (!pids.length) { toast('Chưa chọn tiến trình', 'Chọn vài dòng trong bảng trước, hoặc dùng “Chọn nhóm an toàn”.'); return; }
  try {
    const r = await withLoader(() => api('/api/processes/trim', { method: 'POST', body: { pids } }));
    toast('Đã nén working set', r.message || '', 'ok');
    await refreshProcesses();
  } catch (err) {
    toast('Không nén được', err.message, 'bad');
  }
}

function showBackgroundInfo() {
  S.lastRail = { type: 'background' };
  rail('Nhóm tiến trình nền an toàn', `
    <p class="rail-lead">DEXS chỉ đưa vào nhóm này những tiến trình mà việc tắt chúng không làm hỏng hệ thống và không cắt kết nối đang dùng.</p>
    <div class="rail-block"><h3>Ví dụ điển hình</h3>
      <p>OneDrive, Phone Link, Xbox Game Bar, Cortana, Teams, Spotify, Steam WebHelper, Adobe Creative Cloud.</p></div>
    <div class="rail-block"><h3>Điều sẽ mất</h3>
      <div class="rail-box is-warn">Đồng bộ file, thông báo chat, overlay quay màn hình — cho tới khi bạn mở lại ứng dụng. Dữ liệu trên đĩa không bị đụng.</div></div>
    <div class="rail-block"><h3>Điều không bao giờ bị đụng</h3>
      <p>Tiến trình lõi Windows, driver, antivirus, âm thanh, mạng, Vanguard và game Riot.</p></div>
    <div class="rail-block"><button class="btn btn-quiet" data-rail="bg-go">Mở danh sách tiến trình</button></div>
  `);
  $$('#railBody [data-rail="bg-go"]').forEach((b) => b.addEventListener('click', () => {
    S.filter = 'safe';
    $$('#procFilters .chip').forEach((c) => c.classList.toggle('is-active', c.dataset.filter === 'safe'));
    go('processes');
    renderProcesses();
  }));
}

/* ── startup ───────────────────────────────────────────────── */

async function loadStartup() {
  const r = await withLoader(() => api('/api/startup'));
  S.startup = r.items || [];
  renderStartup();
}

function renderStartup() {
  const list = S.startup.filter((i) => S.startKind === 'all' || i.kind === S.startKind);
  const body = $('#startTable').querySelector('tbody');
  body.innerHTML = list.length ? list.map((i) => {
    const kindLabel = { registry: 'Registry', folder: 'Startup folder', task: 'Scheduled task', service: 'Service' }[i.kind] || i.kind;
    const enabled = i.state === 'enabled';
    const stateLabel = i.state === 'manual' ? 'Manual' : enabled ? 'Đang bật' : 'Đã tắt';
    let actions;
    if (i.kind === 'service') {
      actions = enabled
        ? `<button class="btn-link" data-start="${i.id}" data-act="manual">Manual</button>
           <button class="btn-link" data-start="${i.id}" data-act="disable" style="margin-left:10px;color:#D98C96">Tắt hẳn</button>`
        : `<button class="btn-link" data-start="${i.id}" data-act="enable">Bật lại</button>
           ${i.state === 'manual' ? `<button class="btn-link" data-start="${i.id}" data-act="disable" style="margin-left:10px;color:#D98C96">Tắt hẳn</button>` : ''}`;
    } else if (enabled) {
      actions = `<button class="btn-link" data-start="${i.id}" data-act="disable">Tắt</button>
                 <button class="btn-link" data-start="${i.id}" data-act="delete" style="margin-left:10px;color:#D98C96">Xoá</button>`;
    } else {
      actions = `<button class="btn-link" data-start="${i.id}" data-act="enable">Bật</button>`;
    }
    return `<tr data-start-row="${esc(i.id)}">
      <td><div class="proc-name"><strong>${esc(i.displayName || i.name)}</strong><small>${esc(i.location || '')}</small></div></td>
      <td><span class="tag tag-unknown">${kindLabel}</span></td>
      <td><span class="mono" style="color:var(--muted-2)" title="${esc(i.command)}">${esc(shortCmd(i.command))}</span></td>
      <td><span class="impact ${i.impact}"><i></i>${i.impact === 'high' ? 'Cao' : i.impact === 'medium' ? 'Vừa' : 'Thấp'}</span></td>
      <td><span class="state ${enabled ? '' : 'off'}">${stateLabel}</span></td>
      <td class="col-act">${actions}</td>
    </tr>`;
  }).join('') : '<tr><td colspan="6" class="muted" style="padding:22px">Không có mục nào trong nhóm này.</td></tr>';

  const on = list.filter((i) => i.state === 'enabled').length;
  const off = list.length - on;
  $('#startCount').textContent = `${list.length} mục · ${on} đang bật · ${off} đã tắt hoặc Manual`;
}

const shortCmd = (cmd) => {
  if (!cmd) return '—';
  const s = String(cmd).replace(/\s+/g, ' ').trim();
  return s.length > 58 ? s.slice(0, 55) + '…' : s;
};

$('#startTabs').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  $$('#startTabs .chip').forEach((c) => c.classList.toggle('is-active', c === b));
  S.startKind = b.dataset.kind;
  renderStartup();
});

$('#startTable').addEventListener('click', (e) => {
  const act = e.target.closest('[data-start]');
  if (act) { e.stopPropagation(); startupAct(act.dataset.start, act.dataset.act); return; }
  const row = e.target.closest('[data-start-row]');
  if (row) {
    const item = S.startup.find((i) => i.id === row.dataset.startRow);
    if (item) showStartupInfo(item);
  }
});

function showStartupInfo(item) {
  S.lastRail = { type: 'startup', id: item.id };
  const kindLabel = { registry: 'Registry Run', folder: 'Thư mục Startup', task: 'Scheduled task', service: 'Windows service' }[item.kind] || item.kind;
  rail(item.displayName || item.name, `
    <p class="rail-lead">${esc(item.what)}</p>
    <div class="rail-block"><h3>Điểm vào</h3>
      <dl class="rail-kv">
        <div><dt>Loại</dt><dd>${kindLabel}</dd></div>
        <div><dt>Vị trí</dt><dd>${esc(item.location)}</dd></div>
        <div><dt>Trạng thái</dt><dd>${item.state === 'manual' ? 'Manual — không tự khởi động' : item.state === 'disabled' ? 'Đã tắt' : 'Đang bật'}</dd></div>
        <div><dt>Ảnh hưởng</dt><dd>${item.impact === 'high' ? 'Cao' : item.impact === 'medium' ? 'Trung bình' : 'Thấp'}</dd></div>
      </dl>
    </div>
    <div class="rail-block"><h3>Lệnh gốc</h3><div class="rail-title-cmd">${esc(item.command || '—')}</div></div>
    <div class="rail-block"><h3>Nếu tắt mục này</h3>
      <div class="rail-box is-warn">${esc(item.breaks)}</div></div>
    <div class="rail-block"><h3>Cách bật lại</h3><p>${esc(item.how)}</p></div>
    <div class="rail-block">
      ${item.state !== 'enabled'
        ? `<button class="btn btn-quiet" data-rail="start" data-id="${esc(item.id)}" data-act="enable">Bật lại mục này</button>`
        : `<div class="rail-actions">
             <button class="btn btn-quiet" data-rail="start" data-id="${esc(item.id)}" data-act="${item.kind === 'service' ? 'manual' : 'disable'}">${item.kind === 'service' ? 'Đặt Manual' : 'Tắt mục này'}</button>
             ${item.kind === 'service' ? '' : `<button class="btn btn-danger-ghost" data-rail="start" data-id="${esc(item.id)}" data-act="delete">Xoá khỏi startup</button>`}
           </div>`}
    </div>
  `);
  $$('#railBody [data-rail="start"]').forEach((b) => b.addEventListener('click', () => startupAct(b.dataset.id, b.dataset.act)));
}

async function startupAct(id, act) {
  const item = S.startup.find((i) => i.id === id);
  if (!item) return;
  const name = item.displayName || item.name;

  if (act !== 'enable') {
    const isDelete = act === 'delete';
    const isManual = act === 'manual';
    const ok = await confirmAction({
      eyebrow: isDelete ? 'Xoá mục khởi động' : isManual ? 'Đổi dịch vụ sang Manual' : 'Tắt mục khởi động',
      title: isDelete ? `Xoá ${name}?` : isManual ? `Đặt ${name} sang Manual?` : `Tắt ${name}?`,
      body: `
        <p>${esc(item.what)}</p>
        <div class="cf-impacts">
          <div class="cf-impact"><b>Ảnh hưởng</b>${esc(item.breaks)}</div>
          <div class="cf-impact"><b>Phạm vi</b>${esc(isDelete
            ? 'Mục này bị gỡ khỏi danh sách khởi động. Ứng dụng vẫn cài trên máy và mở tay được.'
            : isManual
              ? 'Dịch vụ không tự khởi động cùng Windows; chỉ chạy khi có chương trình yêu cầu.'
              : 'Mục này không tự chạy khi đăng nhập. Không xoá file, không gỡ cài đặt.')}</div>
          <div class="cf-impact"><b>Khôi phục</b>${isDelete
            ? 'DEXS giữ bản sao lưu lệnh gốc trong tab “Bản sao lưu” để khôi phục.'
            : 'Bật lại bằng nút “Bật” trong danh sách này.'}</div>
        </div>`,
      ack: `Tôi hiểu ${name} sẽ không tự chạy cùng Windows nữa.`,
      okLabel: isDelete ? 'Xoá' : isManual ? 'Đặt Manual' : 'Tắt',
      tone: 'danger'
    });
    if (!ok) return;
  }

  try {
    const r = await withLoader(() => api('/api/startup/action', { method: 'POST', body: { id, action: act } }));
    toast(r.ok ? 'Hoàn tất' : 'Không thực hiện được', r.message || '', r.ok ? 'ok' : 'bad');
    await loadStartup();
    if (S.view === 'startup') showStartupInfo(S.startup.find((i) => i.id === id) || item);
  } catch (err) {
    toast('Lỗi thao tác', err.message, 'bad');
  }
}

$('#backupBtn').addEventListener('click', async () => {
  const panel = $('#backupPanel');
  if (!panel.hidden) { panel.hidden = true; return; }
  try {
    const r = await withLoader(() => api('/api/startup/backups'));
    S.backups = r.items || [];
    $('#backupTable').querySelector('tbody').innerHTML = S.backups.length ? S.backups.map((b) => `
      <tr>
        <td><strong style="color:var(--ivory)">${esc(b.name)}</strong></td>
        <td>${esc(b.kind)}</td>
        <td><span class="mono" title="${esc(b.command || '')}">${esc(shortCmd(b.command || ''))}</span></td>
        <td class="mono">${new Date(b.at).toLocaleString('vi-VN')}</td>
        <td class="col-act"><button class="btn-link" data-restore="${esc(b.id)}">Khôi phục</button></td>
      </tr>`).join('') : '<tr><td colspan="5" class="muted" style="padding:18px">Chưa có mục nào được sao lưu.</td></tr>';
    panel.hidden = false;
    bindRestore();
  } catch (err) {
    toast('Không đọc được bản sao lưu', err.message, 'bad');
  }
});

function bindRestore() {
  $$('#backupTable [data-restore]').forEach((b) => b.addEventListener('click', async () => {
    try {
      const r = await withLoader(() => api('/api/startup/action', { method: 'POST', body: { id: b.dataset.restore, action: 'enable' } }));
      toast(r.ok ? 'Đã khôi phục' : 'Không khôi phục được', r.message || '', r.ok ? 'ok' : 'bad');
      await loadStartup();
      $('#backupBtn').click();
      $('#backupBtn').click();
    } catch (err) {
      toast('Lỗi khôi phục', err.message, 'bad');
    }
  }));
}

$('#backupClose').addEventListener('click', () => { $('#backupPanel').hidden = true; });

/* ── riot ──────────────────────────────────────────────────── */

const RIOT_GUARD = [
  ['vgc', 'Dịch vụ kernel — bắt buộc Automatic', 'service'],
  ['vgk', 'Driver chống gian lận — nạp lúc boot', 'driver'],
  ['vgtray', 'Trạng thái bảo vệ trong khay', 'tray'],
  ['RiotClientServices', 'Đăng nhập và cập nhật game', 'client'],
  ['VALORANT', 'Tiến trình game', 'game'],
  ['VALORANT-Win64-Shipping', 'Render Unreal', 'game']
];

function renderProtectList() {
  $('#riotProtectList').innerHTML = RIOT_GUARD.map(([n, why, k]) =>
    `<li><code>${n}</code><em>${k}</em><span style="margin-left:8px;color:var(--muted-2);font-size:10.5px">${why}</span></li>`).join('');
}

async function loadRiot() {
  renderProtectList();
  try {
    const st = await withLoader(() => api('/api/riot/status'));
    $('#rsVgc').textContent = st.vgcMode === 'missing' ? 'không có' : `${st.vgcMode} / ${st.vgcState}`;
    $('#rsVgk').textContent = st.vgkState || 'không có';
    const procs = st.processes || [];
    $('#rsProcs').textContent = procs.length ? `${procs.length} đang chạy` : 'không chạy';
  } catch (err) {
    $('#rsVgc').textContent = 'lỗi đọc';
    toast('Không đọc được trạng thái Riot', err.message, 'bad');
  }
}

$('#riotRun').addEventListener('click', async () => {
  const stopBg = $('#riotStopBg').checked;
  const ok = await confirmAction({
    eyebrow: 'Riot Mode',
    title: 'Chạy tối ưu cho VALORANT?',
    body: `
      <p>DEXS chạy tuần tự các bước dưới đây và báo lại kết quả từng bước. Không có bước nào tắt Vanguard.</p>
      <div class="cf-impacts">
        <div class="cf-impact"><b>Sẽ thay đổi</b>Game Mode bật, Game DVR tắt, MMCSS ưu tiên game, power plan hiệu năng cao, ưu tiên GPU cho VALORANT, tắt tối ưu fullscreen cho file game.</div>
        <div class="cf-impact"><b>Sẽ kiểm tra</b>Dịch vụ <code>vgc</code> phải ở Automatic và đang chạy; nếu chưa, DEXS bật lại (cần quyền admin).</div>
        <div class="cf-impact"><b>${stopBg ? 'Sẽ dừng' : 'Không dừng'}</b>${stopBg ? 'OneDrive, Game Bar, Teams, Spotify, Steam WebHelper và các mục nền cùng nhóm. Chúng không tự mở lại cho tới lần đăng nhập sau hoặc khi bạn mở tay.' : 'Không tắt tiến trình nền nào.'}</div>
        <div class="cf-impact"><b>Không bao giờ đụng</b>vgc, vgk, vgtray, RiotClientServices, VALORANT và tiến trình lõi Windows.</div>
      </div>`,
    ack: 'Tôi hiểu các thay đổi này áp dụng cho phiên chơi hiện tại.',
    okLabel: 'Chạy Riot Mode',
    tone: 'gold'
  });
  if (!ok) return;

  try {
    const r = await withLoader(() => api('/api/riot/optimize', { method: 'POST', body: { stopBackground: stopBg } }));
    $('#riotLog').hidden = false;
    $('#riotLog').innerHTML = (r.steps || []).map((s) => `
      <div class="step ${s.status}">
        <span class="step-dot">${s.status === 'ok' ? '✓' : s.status === 'warn' ? '!' : '·'}</span>
        <div class="step-body"><strong>${esc(s.label)}</strong><span>${esc(s.detail || '')}</span></div>
      </div>`).join('');
    const warns = (r.steps || []).filter((s) => s.status === 'warn').length;
    toast('Riot Mode hoàn tất', warns ? `${warns} bước cần chú ý — xem danh sách bên dưới.` : 'Tất cả các bước đều đạt.', warns ? '' : 'ok');
    await loadRiot();
    await loadState();
  } catch (err) {
    toast('Riot Mode lỗi', err.message, 'bad');
  }
});

/* ── rescan ────────────────────────────────────────────────── */

async function loadRescan(baseline = false) {
  try {
    const r = await withLoader(() => api('/api/rescan' + (baseline ? '?baseline=1' : '')));
    S.rescan = r;
    $('#baselineTitle').textContent = r.freshBaseline ? 'Đã đặt mốc mới' : 'Mốc so sánh';
    $('#baselineSub').textContent = r.freshBaseline
      ? 'Từ giờ, mọi tiến trình mới xuất hiện sẽ được liệt kê ở bảng bên dưới.'
      : `Mốc đặt lúc ${new Date(r.baselineAt).toLocaleString('vi-VN')} · ${r.current} tiến trình đang chạy`;
    $('#rescanSummary').textContent = r.summary || '—';
    $('#rescanTable').querySelector('tbody').innerHTML = (r.added || []).length
      ? procRowsCompact(r.added, { pid: true, action: true })
      : '<tr><td colspan="6" class="muted" style="padding:18px">Không có tiến trình mới kể từ mốc.</td></tr>';
    $('#goneList').innerHTML = (r.removed || []).length
      ? r.removed.map((n) => `<span class="gone-chip">${esc(n)}</span>`).join('')
      : '<span class="muted">Chưa ghi nhận tiến trình nào biến mất.</span>';
  } catch (err) {
    toast('Không quét được', err.message, 'bad');
  }
}

$('#rescanBtn').addEventListener('click', () => loadRescan(false));
$('#baselineBtn').addEventListener('click', async () => {
  const ok = await confirmAction({
    eyebrow: 'Đặt mốc so sánh',
    title: 'Đặt mốc mới từ trạng thái hiện tại?',
    body: `<p>DEXS chụp danh sách tiến trình ngay lúc này làm mốc. Mọi thứ đang chạy sẽ được coi là “bình thường”, nên các tiến trình mới xuất hiện sau đó mới nổi lên.</p>
           <p style="color:var(--muted)">Thao tác này không tắt hay thay đổi gì trên máy.</p>`,
    ack: 'Tôi hiểu mốc cũ sẽ bị thay thế.',
    okLabel: 'Đặt mốc',
    tone: 'gold'
  });
  if (!ok) return;
  await loadRescan(true);
  toast('Đã đặt mốc', 'Từ giờ DEXS so sánh với trạng thái này.', 'ok');
});

/* ── clean ─────────────────────────────────────────────────── */

async function loadClean() {
  try {
    const r = await withLoader(() => api('/api/clean/preview'));
    S.clean = r;
    $('#cleanTable').querySelector('tbody').innerHTML = (r.rows || []).map((row) => `
      <tr>
        <td><strong style="color:var(--ivory)">${esc(row.label)}</strong><br><span class="mono" style="color:var(--muted-2);font-size:10.5px">${esc(row.path)}</span></td>
        <td class="num">${nf(row.mb, 1)} MB</td>
        <td class="num">${nf(row.count)}</td>
      </tr>`).join('') || '<tr><td colspan="3" class="muted" style="padding:18px">Không tìm thấy thư mục tạm nào.</td></tr>';
    $('#cleanTotal').textContent = `${nf(r.totalMB, 1)} MB`;
  } catch (err) {
    toast('Không đọc được dung lượng', err.message, 'bad');
  }
}

$('#cleanRun').addEventListener('click', async () => {
  const total = S.clean ? S.clean.totalMB : 0;
  const ok = await confirmAction({
    eyebrow: 'Dọn tệp tạm',
    title: `Xoá ${nf(total, 1)} MB tệp tạm?`,
    body: `
      <p>Chỉ các thư mục sau bị xoá nội dung: Temp người dùng, Windows Temp, thumbnail cache, INetCache, Delivery Optimization, CrashDumps.</p>
      <div class="cf-impacts">
        <div class="cf-impact"><b>Không đụng tới</b>Recycle Bin, Downloads, Documents, ảnh, save game, bản cập nhật đang chờ cài.</div>
        <div class="cf-impact"><b>Hậu quả có thể thấy</b>Lần đầu mở thư mục ảnh sẽ chậm vài giây do Windows dựng lại thumbnail. Ứng dụng đang mở có thể tạo lại file tạm ngay.</div>
      </div>`,
    ack: 'Tôi hiểu thao tác này không thể hoàn tác các tệp đã xoá.',
    okLabel: 'Dọn ngay',
    tone: 'danger'
  });
  if (!ok) return;
  try {
    const r = await withLoader(() => api('/api/clean/run', { method: 'POST', body: {} }));
    toast('Đã dọn xong', r.message, 'ok');
    await loadClean();
    await loadState();
  } catch (err) {
    toast('Dọn tệp lỗi', err.message, 'bad');
  }
});

/* ── log ───────────────────────────────────────────────────── */

async function loadLog() {
  try {
    const r = await withLoader(() => api('/api/log'));
    const rows = r.entries || [];
    $('#logTable').querySelector('tbody').innerHTML = rows.length ? rows.map((e) => `
      <tr>
        <td class="mono" style="color:var(--muted-2)">${e.at ? new Date(e.at).toLocaleString('vi-VN') : '—'}</td>
        <td><strong style="color:var(--ivory)">${esc(e.action || '—')}</strong></td>
        <td class="mono">${esc(Array.isArray(e.targets) ? e.targets.join(', ') : (e.target || '—'))}</td>
        <td>${e.ok === false ? '<span class="tag tag-riot">Lỗi</span>' : '<span class="tag tag-safe">OK</span>'}</td>
      </tr>`).join('') : '<tr><td colspan="4" class="muted" style="padding:18px">Chưa có thao tác nào được ghi.</td></tr>';
  } catch (err) {
    toast('Không đọc được nhật ký', err.message, 'bad');
  }
}

$('#logReload').addEventListener('click', loadLog);

/* ── machine diagnosis ─────────────────────────────────────── */

const SEV_LABEL = { critical: 'Cần xử lý', warn: 'Nên tối ưu', info: 'Ghi nhận', ok: 'Đã ổn' };
const SEV_ORDER = { critical: 0, warn: 1, info: 2, ok: 3 };
let scanTicker = null;
let scanStart = 0;
let adminPoll = null;

const SCAN_STEPS = [
  'Đang đọc hệ điều hành và phần cứng…',
  'Đang xác định loại ổ đĩa và dung lượng trống…',
  'Đang kiểm tra driver, thiết bị lỗi và bản vá…',
  'Đang rà dịch vụ nền và cấu hình game…',
  'Đang liệt kê ứng dụng đã cài…',
  'Đang tính điểm và soạn đề xuất…'
];

function startScanTicker() {
  scanStart = Date.now();
  let i = 0;
  const tick = () => {
    const el = $('#diagState');
    if (!el) return;
    const secs = Math.round((Date.now() - scanStart) / 1000);
    el.textContent = `${SCAN_STEPS[Math.min(i, SCAN_STEPS.length - 1)]}  ·  ${secs}s`;
    i++;
  };
  tick();
  scanTicker = setInterval(tick, 1800);
}

function stopScanTicker() {
  if (scanTicker) clearInterval(scanTicker);
  scanTicker = null;
}

const scanSkeleton = () => `
  <div class="scan-bars" aria-hidden="true"><i></i><i></i><i></i><i></i></div>
  <div class="finding-empty">Đang đọc toàn bộ máy. Lần đầu mất khoảng 10–20 giây, sau đó kết quả được lưu lại.</div>`;

async function loadDiagnose(force = false) {
  if (!S.diag) {
    const list = $('#findingList');
    if (list) list.innerHTML = scanSkeleton();
    startScanTicker();
    $('#diagState').textContent = 'Đang quét máy…';
  }
  try {
    const d = await withLoader(() => api('/api/diagnose' + (force ? '?force=1' : '')));
    if (!d || d.empty) return;
    S.diag = d;
    stopScanTicker();
    renderDiagnose();
  } catch (err) {
    stopScanTicker();
    const list = $('#findingList');
    if (list && !S.diag) list.innerHTML = `<div class="finding-empty">Không quét được máy: ${esc(err.message)}</div>`;
    $('#diagState').textContent = 'Quét thất bại';
    toast('Quét máy thất bại', err.message, 'bad');
  }
}

async function loadDiagnoseBadge() {
  if (S.diag) return;
  try {
    const c = await api('/api/diagnose/cached');
    if (!c || c.empty || !c.counts) return;
    $('#badgeDiag').textContent = nf((c.counts.critical || 0) + (c.counts.warn || 0));
  } catch { /* badge is cosmetic; the view will fill it on scan */ }
}

function renderDiagnose() {
  const d = S.diag;
  if (!d) return;

  const score = Number(d.score) || 0;
  const ring = $('#diagRing');
  const C = 351.86;
  ring.style.strokeDashoffset = String(C - (C * score) / 100);
  ring.dataset.grade = d.grade && d.grade.letter ? d.grade.letter : 'C';
  $('#diagScore').textContent = d.grade && d.grade.letter ? `${score}` : score;
  $('#diagScore').dataset.grade = d.grade ? d.grade.letter : 'C';

  const c = d.counts || {};
  const when = d.at ? new Date(d.at) : null;
  $('#diagState').textContent = `${d.grade ? d.grade.text : 'Đã quét'} · ${score}/100`;
  $('#diagSummaryText').textContent = when
    ? `Quét lúc ${when.toLocaleTimeString('vi-VN')} ngày ${when.toLocaleDateString('vi-VN')} · mất ${((d.tookMs || 0) / 1000).toFixed(1)}s · ${d.apps ? d.apps.length : 0} ứng dụng đã cài. Kết quả tính từ chính máy này.`
    : 'Kết quả tính từ chính máy này.';

  $('#diagPills').innerHTML = `
    <span class="pill sev-critical">${c.critical || 0} cần xử lý</span>
    <span class="pill sev-warn">${c.warn || 0} nên tối ưu</span>
    <span class="pill sev-info">${c.info || 0} ghi nhận</span>
    <span class="pill sev-ok">${c.ok || 0} đã ổn</span>`;

  $('#badgeDiag').textContent = nf((c.critical || 0) + (c.warn || 0));

  const safeCount = (d.findings || []).filter((f) => f.action && f.action.auto).length;
  $('#diagFixSafe').textContent = safeCount ? `Áp dụng ${safeCount} mục an toàn` : 'Không có mục tự động';
  $('#diagFixSafe').disabled = safeCount === 0;

  renderFindings();
  renderProfile();
  renderApps();
}

function renderFindings() {
  const d = S.diag;
  const box = $('#findingList');
  if (!d) return;
  const all = [...(d.findings || [])].sort((a, b) => (SEV_ORDER[a.sev] ?? 9) - (SEV_ORDER[b.sev] ?? 9));
  const list = S.diagFilter === 'all' ? all : all.filter((f) => f.sev === S.diagFilter);

  $('#diagFindCount').textContent = `${all.length} mục · ${(d.counts && d.counts.critical) || 0} cần xử lý · ${(d.counts && d.counts.warn) || 0} nên tối ưu`;

  box.innerHTML = list.length ? list.map((f) => `
    <article class="finding sev-${f.sev}" data-finding="${esc(f.id)}">
      <span class="f-mark" aria-hidden="true"></span>
      <div class="f-body">
        <div class="f-head">
          <h3>${esc(f.title)}</h3>
          <span class="f-sev">${SEV_LABEL[f.sev] || f.sev}</span>
        </div>
        <p class="f-detail">${esc(f.detail)}</p>
        ${f.sev !== 'ok' ? `<dl class="f-meta">
          <div><dt>Ảnh hưởng</dt><dd>${esc(f.affects)}</dd></div>
          <div><dt>Nếu sửa</dt><dd>${esc(f.gain)}</dd></div>
          <div><dt>Đánh đổi</dt><dd>${esc(f.risk)}</dd></div>
        </dl>` : ''}
      </div>
      ${f.action ? `<button class="btn ${f.sev === 'critical' ? 'btn-gold' : 'btn-quiet'} f-act" data-fix="${esc(f.id)}">${esc(f.action.label)}</button>` : ''}
    </article>`).join('')
    : '<div class="finding-empty">Không có mục nào ở nhóm này.</div>';
}

function renderProfile() {
  const p = S.diag && S.diag.profile;
  if (!p) return;
  const os = p.os || {};
  const cpu = p.cpu || {};
  const ram = p.ram || {};
  const tunes = p.tuning || {};
  const priv = p.priv || {};
  const def = p.defender || {};
  const up = Number(os.uptimeH) || 0;
  const usedPct = Number(p.ramUsedPct) || 0;

  const yes = (v) => (v === null || v === undefined ? '<span class="muted">chưa đặt</span>' : v ? 'Bật' : 'Tắt');
  const volRows = (p.volumes || []).map((v) => {
    const media = v.media && v.media !== 'Unknown' ? v.media : '—';
    return `<div class="vol-row ${v.freePct <= 10 ? 'is-tight' : ''}">
      <strong>${esc(v.letter)}</strong>
      <span class="vol-media">${esc(media)}</span>
      <span class="vol-bar"><i style="width:${Math.max(2, 100 - (v.freePct || 0))}%"></i></span>
      <small>${nf(v.freeGB, 1)} / ${nf(v.totalGB, 0)} GB trống</small>
    </div>`;
  }).join('');

  const stickRows = (ram.sticks || []).map((s) =>
    `<li>${nf(s.capGB)} GB · ${s.speed ? nf(s.speed) + ' MHz' : 'bus ?'} · ${esc(s.slot || 'khe ?')}</li>`).join('');

  const gpuRows = (p.gpus || []).map((g) =>
    `<li><strong>${esc(g.name)}</strong><small>driver ${esc(g.driver || '?')} · ${esc(g.driverDate || '?')}${g.currentHz ? ' · ' + g.currentHz + ' Hz' : ''}</small></li>`).join('');

  const avRows = (p.av || []).map((a) => `<li>${esc(a.name)}</li>`).join('') || '<li class="muted">Không có AV bên thứ ba</li>';
  const fwRows = (p.firewall || []).map((f) => `<li>${esc(f.name)}: ${f.enabled ? 'bật' : 'tắt'}</li>`).join('');
  const netRows = (p.adapters || []).map((a) =>
    `<li>${esc(a.name)}${a.speedMbps ? ' · ' + nf(a.speedMbps) + ' Mbps' : ''}</li>`).join('') || '<li class="muted">Không có adapter đang bật</li>';
  const wifi = p.wifi || {};

  const cards = [
    { t: 'Hệ điều hành', rows: [
      ['Máy', os.host || '—'],
      ['Phiên bản', `${(os.caption || '').replace('Microsoft ', '')} · ${os.build || ''}`],
      ['Cài từ', os.installed || '—'],
      ['Đã chạy', `${Math.floor(up / 24)} ngày ${Math.round(up % 24)} giờ`],
      ['Máy ảo', os.vm ? os.vm : 'không']
    ] },
    { t: 'CPU', rows: [
      ['Tên', cpu.name || '—'],
      ['Nhân / luồng', `${cpu.cores || '?'} / ${cpu.threads || '?'}`],
      ['Xung tối đa', cpu.maxClock ? nf(cpu.maxClock) + ' MHz' : '—']
    ] },
    { t: 'Bộ nhớ', rows: [
      ['Tổng', `${nf(ram.totalGB, 1)} GB · đang dùng ${usedPct}%`],
      ['Khe', `${ram.slotsUsed || 0} / ${ram.slotsTotal || '?'} đã dùng`]
    ], html: stickRows ? `<ul class="mini-list">${stickRows}</ul>` : '' },
    { t: 'Đồ hoạ', html: `<ul class="mini-list">${gpuRows || '<li class="muted">Không đọc được</li>'}</ul>` },
    { t: 'Ổ đĩa', html: volRows || '<p class="muted">Không có ổ cố định.</p>' },
    { t: 'Mạng', html: `<ul class="mini-list">${netRows}</ul>${wifi.ssid ? `<p class="mini-note">Wi-Fi <strong>${esc(wifi.ssid)}</strong>${wifi.signal >= 0 ? ' · ' + wifi.signal + '%' : ''}${wifi.rate ? ' · ' + nf(wifi.rate) + ' Mbps' : ''}${wifi.channel ? ' · kênh ' + wifi.channel : ''}${wifi.signal < 0 ? ' · cần quyền quản trị để đọc cường độ sóng' : ''}</p>` : ''}` },
    { t: 'Bảo mật', html: `<ul class="mini-list">${avRows}</ul><p class="mini-note">Defender thời gian thực: ${def.rtp === null || def.rtp === undefined ? '<span class="muted">không đọc được</span>' : def.rtp ? 'bật' : 'tắt'}${fwRows ? ' · Firewall: ' + (p.firewall || []).map((f) => f.enabled ? 'bật' : 'tắt').join('/') : ''}</p>` },
    { t: 'Tinh chỉnh', rows: [
      ['Power plan', tunes.powerPlan || '—'],
      ['Game Mode', yes(tunes.gameMode === null || tunes.gameMode === undefined ? null : Number(tunes.gameMode) === 1)],
      ['Game DVR', tunes.gameDvr === null || tunes.gameDvr === undefined ? '<span class="muted">chưa đặt</span>' : Number(tunes.gameDvr) === 1 ? 'Bật' : 'Tắt'],
      ['MMCSS GPU', tunes.mmcssGpu === null || tunes.mmcssGpu === undefined ? '<span class="muted">chưa đặt</span>' : String(tunes.mmcssGpu)],
      ['HAGS', tunes.hags === null || tunes.hags === undefined ? '<span class="muted">chưa đặt</span>' : String(tunes.hags) === '2' ? 'Bật' : 'Tắt']
    ] },
    { t: 'Quyền & trạng thái', rows: [
      ['Quyền', priv.admin ? 'Administrator' : 'Người dùng'],
      ['Integrity', priv.integrity || '—'],
      ['Tác vụ ngoài MS', `${(p.tasks && p.tasks.enabled) || 0} đang bật`],
      ['Chờ khởi động lại', p.pending && (p.pending.cbs || p.pending.wu || p.pending.rename) ? 'Có' : 'Không']
    ] }
  ];

  $('#profileGrid').innerHTML = cards.map((c) => `
    <article class="profile-card">
      <h3>${esc(c.t)}</h3>
      ${c.rows ? `<dl class="profile-kv">${c.rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''}
      ${c.html || ''}
    </article>`).join('');
}

function renderApps() {
  const d = S.diag;
  if (!d) return;
  const q = S.appSearch.trim().toLowerCase();
  const all = d.apps || [];
  const list = (q ? all.filter((a) => (a.name || '').toLowerCase().includes(q) || (a.publisher || '').toLowerCase().includes(q)) : all).slice(0, 150);

  $('#appCount').textContent = `${all.length} ứng dụng · hiển thị ${list.length}${q ? ' (đang lọc)' : ''} · sắp theo dung lượng`;
  $('#appTable').querySelector('tbody').innerHTML = list.length ? list.map((a) => `
    <tr>
      <td><div class="proc-name"><strong>${esc(a.name)}</strong><small>${esc(a.version || '')}</small></div></td>
      <td><span class="muted">${esc(a.publisher || '—')}</span></td>
      <td class="num">${a.sizeMB ? nf(a.sizeMB, 1) + ' MB' : '—'}</td>
      <td class="mono muted">${esc(fmtAppDate(a.date))}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="muted" style="padding:18px">Không có ứng dụng nào khớp.</td></tr>';
}

function showFindingInfo(f) {
  const steps = (f.action && f.action.steps) || [];
  S.lastRail = RAIL_HOME;
  rail('Cách xử lý', `
    <p class="rail-lead">${esc(f.title)}</p>
    <div class="rail-block"><h3>Vì sao</h3><p>${esc(f.detail)}</p></div>
    <div class="rail-block"><h3>Ảnh hưởng</h3><p>${esc(f.affects)}</p></div>
    <div class="rail-block"><h3>Làm theo thứ tự</h3>
      <ol class="rail-steps">${steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
    </div>
    <div class="rail-block"><h3>Đánh đổi</h3><p>${esc(f.risk)}</p></div>`);
}

async function runFinding(f) {
  const a = f.action;
  if (!a) return;
  if (a.kind === 'view') { go(a.view); return; }
  if (a.kind === 'manual') { showFindingInfo(f); return; }
  if (a.kind === 'elevate') { await requestAdmin(); return; }
  if (a.kind !== 'api') return;

  if (a.path === '/api/clean/run') {
    const ok = await confirmAction({
      eyebrow: 'Dọn tệp tạm',
      title: 'Xoá tệp tạm ngay?',
      body: `<p>DEXS xoá tệp trong Temp người dùng, Windows\\Temp, thumbnail cache, INetCache, Delivery Optimization và CrashDumps.</p>
        <p><strong>Không</strong> chạm vào Tài liệu, Downloads, Recycle Bin hay thư mục game. Tệp đang bị khoá sẽ bị bỏ qua.</p>`,
      okLabel: 'Xoá tệp tạm',
      ack: 'Tôi hiểu các thư mục trên sẽ bị xoá và ứng dụng đang mở có thể tải lại cache.'
    });
    if (!ok) return;
  }

  try {
    const r = await withLoader(() => api(a.path, { method: a.method || 'POST', body: a.body || {} }));
    if (r && r.ok === false) toast('Chưa làm được', r.message || r.error || '', 'bad');
    else toast('Đã áp dụng', f.title, 'ok');
  } catch (err) {
    toast('Thao tác lỗi', err.message, 'bad');
  }
  await loadDiagnose(true);
  await loadState().catch(() => {});
}

$('#findingList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-fix]');
  if (!btn) return;
  const f = (S.diag && S.diag.findings || []).find((x) => x.id === btn.dataset.fix);
  if (f) await runFinding(f);
});

$('#diagFilter').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-sev]');
  if (!chip) return;
  S.diagFilter = chip.dataset.sev;
  $$('#diagFilter .chip').forEach((c) => c.classList.toggle('is-active', c === chip));
  renderFindings();
});

$('#diagScan').addEventListener('click', () => loadDiagnose(true));

$('#diagFixSafe').addEventListener('click', async () => {
  const d = S.diag;
  if (!d) return;
  const auto = (d.findings || []).filter((f) => f.action && f.action.auto && f.action.kind === 'api');
  if (!auto.length) return;
  const clean = auto.find((f) => f.action.path === '/api/clean/run');
  const ok = await confirmAction({
    eyebrow: 'Áp dụng đề xuất',
    title: `Chạy ${auto.length} mục an toàn?`,
    body: `<p>Các bước sẽ chạy theo thứ tự:</p><ol class="cf-steps">${auto.map((f) => `<li>${esc(f.action.label)} — ${esc(f.title)}</li>`).join('')}</ol>
      <p>Không bước nào xoá dữ liệu người dùng${clean ? '; bước dọn tệp chỉ xoá Temp và cache như đã mô tả' : ''}. Mục nào cần quyền admin sẽ tự báo nếu chưa có.</p>`,
    okLabel: 'Chạy các mục này',
    tone: 'gold',
    ack: 'Tôi đã đọc danh sách trên và muốn áp dụng.'
  });
  if (!ok) return;

  let done = 0;
  for (const f of auto) {
    try {
      const r = await api(f.action.path, { method: f.action.method || 'POST', body: f.action.body || {} });
      if (!r || r.ok !== false) done++;
    } catch { /* admin-gated step reports itself in the result list */ }
  }
  toast(`Đã chạy ${done}/${auto.length} bước`, 'Bảng đề xuất được quét lại ngay sau đó.', done ? 'ok' : 'bad');
  await loadDiagnose(true);
  await loadState().catch(() => {});
});

$('#appSearch').addEventListener('input', (e) => { S.appSearch = e.target.value; renderApps(); });

$('#diagCopy').addEventListener('click', async () => {
  if (!S.diag) return;
  const payload = {
    at: S.diag.at,
    score: S.diag.score,
    grade: S.diag.grade,
    counts: S.diag.counts,
    profile: S.diag.profile,
    findings: (S.diag.findings || []).map((f) => ({ id: f.id, sev: f.sev, title: f.title, detail: f.detail, gain: f.gain, risk: f.risk }))
  };
  try {
    await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
    toast('Đã sao chép hồ sơ', 'Dán vào chat hoặc lưu thành tệp để đối chiếu.', 'ok');
  } catch (err) {
    toast('Không sao chép được', err.message, 'bad');
  }
});

/* ── elevation ─────────────────────────────────────────────── */

async function requestAdmin() {
  if (S.admin) { toast('Đã có quyền quản trị', 'Toàn bộ bước tối ưu đang mở.', 'ok'); return; }
  if (adminPoll) { toast('Đang chờ UAC', 'Hộp thoại của Windows đang mở.', ''); return; }

  const ok = await confirmAction({
    eyebrow: 'Quyền hệ thống',
    title: 'Chuyển DEXS sang quyền quản trị?',
    body: `<p>Windows sẽ hiện <strong>một</strong> hộp thoại UAC. Đồng ý thì phần nền của DEXS khởi động lại với quyền Administrator, giữ nguyên phiên và cửa sổ đang mở — bạn không phải mở lại.</p>
      <p>Không đồng ý thì mọi thứ giữ nguyên: không đổi cấu hình, không mất dữ liệu, DEXS tiếp tục chạy ở chế độ chỉ đọc.</p>
      <p>Ở chế độ quản trị, DEXS mới làm được: đưa <code>vgc</code> về Automatic, đặt power plan, ghi MMCSS, bật Game Mode/tắt DVR, dọn <code>Windows\\Temp</code>, đổi dịch vụ khởi động.</p>`,
    okLabel: 'Gửi yêu cầu UAC',
    tone: 'gold',
    ack: 'Tôi hiểu phần nền sẽ khởi động lại và thao tác đang chạy dở sẽ dừng.'
  });
  if (!ok) return;

  toast('Đang chờ hộp thoại UAC', 'Chấp nhận để chuyển sang quyền quản trị.', '');
  document.body.classList.add('is-elevating');

  try { await api('/api/elevate', { method: 'POST', body: {} }); } catch { /* backend may restart mid-response */ }

  const started = Date.now();
  adminPoll = setInterval(async () => {
    try {
      const h = await (await fetch('/api/health', { cache: 'no-store' })).json();
      if (h && h.admin) {
        clearInterval(adminPoll); adminPoll = null;
        document.body.classList.remove('is-elevating');
        S.admin = true;
        toast('Đã có quyền quản trị', 'Toàn bộ bước tối ưu đã mở.', 'ok');
        await loadState().catch(() => {});
        await loadDiagnose(true);
        return;
      }
    } catch { /* backend swapping */ }
    if (Date.now() - started > 70000) {
      clearInterval(adminPoll); adminPoll = null;
      document.body.classList.remove('is-elevating');
      toast('Chưa nhận được quyền', 'Hộp thoại UAC có thể đã bị huỷ. Bấm lại, hoặc chạy Start.bat bằng tay.', 'bad');
    }
  }, 1000);
}

$('#elevation').addEventListener('click', () => { if (!S.admin) requestAdmin(); });
$('#diagElevate').addEventListener('click', requestAdmin);

/* ── refresh ───────────────────────────────────────────────── */

async function refreshAll() {
  try {
    await loadState();
    await loadStartup();
    if (S.view === 'processes') await refreshProcesses();
    if (S.view === 'diagnose') await loadDiagnose(true);
    if (S.view === 'rescan') await loadRescan(false);
    if (S.view === 'clean') await loadClean();
    if (S.view === 'log') await loadLog();
  } catch (err) {
    toast('Không đọc được trạng thái', err.message, 'bad');
  }
}

$('#refreshBtn').addEventListener('click', refreshAll);
$('#railBack').addEventListener('click', RAIL_HOME);

/* ── boot ──────────────────────────────────────────────────── */

// Bind navigation before the first await: /api/state can take ~10 s on a cold
// cache, and a hash change arriving during that window used to land with no
// listener attached, so the view never switched.
window.addEventListener('hashchange', () => {
  const v = location.hash.slice(1);
  if (VIEW_META[v] && v !== S.view) go(v);
});

(async function boot() {
  RAIL_HOME();
  renderProtectList();

  // Paint the requested view first: the diagnosis view has its own scan ticker,
  // so the operator sees work happening instead of ~10 s of dashes while
  // /api/state walks every process and startup key.
  const hash = location.hash.slice(1);
  const first = (hash && VIEW_META[hash]) ? hash : 'diagnose';
  go(first);
  loadDiagnoseBadge();

  try {
    await loadState();
    await loadStartup();
  } catch (err) {
    toast('Không kết nối được backend', err.message, 'bad');
  }
  setInterval(() => {
    if (document.hidden) return;
    if (S.view === 'overview') loadState().catch(() => {});
  }, 12000);
})();

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.body.classList.contains('rail-open')) document.body.classList.remove('rail-open');
});
