'use strict';
/*
 * DEXS 1.1 feature UI — tweaks, network, Chrome, footprint, updater.
 * file: public/features-ui.js | loads after app.js, reuses its globals:
 * TOKEN, $, $$, esc, nf, api, toast, withLoader, confirmAction, requestAdmin,
 * rail, VIEW_META, S, go.
 */
(function () {
  try {
  const VIEWS = {
    tweaks: { eyebrow: 'Tinh chỉnh hệ thống', title: 'Tinh chỉnh' },
    network: { eyebrow: 'Độ trễ & Wi-Fi', title: 'Tối ưu mạng' },
    chrome: { eyebrow: 'RAM & GPU', title: 'Tối ưu Chrome' },
    footprint: { eyebrow: 'Tìm & dọn', title: 'Dấu vết ứng dụng' }
  };
  Object.assign(VIEW_META, VIEWS);

  const F = {
    tweaks: null,
    tweakGroup: 'all',
    tweakBusy: false,
    net: null,
    netBusy: false,
    chrome: null,
    chromeBusy: false,
    fp: { query: '', items: [], active: null, trace: null, busy: false },
    upd: null,
    updFile: null
  };

  const hostName = () => ($('#hostName') && $('#hostName').textContent) || 'máy này';
  const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function countUp(el, target, dur) {
    if (!el) return;
    const to = Number(target) || 0;
    if (reducedMotion()) { el.textContent = String(to); return; }
    const from = Number(el.dataset.v || 0);
    const t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, (t - t0) / (dur || 700));
      const eased = 1 - Math.pow(1 - k, 3);
      el.textContent = String(Math.round(from + (to - from) * eased));
      if (k < 1) requestAnimationFrame(step);
      else el.dataset.v = String(to);
    };
    requestAnimationFrame(step);
  }

  async function adminCall(path, body) {
    try {
      return await api(path, { method: 'POST', body });
    } catch (err) {
      if (/quyền quản trị/i.test(err.message)) {
        toast('Cần quyền quản trị', 'Nhận hộp UAC để DEXS chạy với quyền admin, rồi bấm lại.', 'warn');
        try { requestAdmin(); } catch { }
        return null;
      }
      throw err;
    }
  }

  const fixBody = (title, lines, ack) => `
    <p class="cf-lead"><strong>${esc(title)}</strong></p>
    <ul class="cf-list">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
    ${ack ? `<p class="cf-warn">${ack}</p>` : ''}`;

  /* ── tweaks ───────────────────────────────────────────────── */

  const TAGS = { safe: 'tag-safe', caution: 'tag-caution', risky: 'tag-protected' };
  const TAG_LABEL = { safe: 'An toàn', caution: 'Cẩn thận', risky: 'Rủi ro' };

  async function loadTweaks(force) {
    if (F.tweakBusy) return;
    if (F.tweaks && !force) { renderTweaks(); return; }
    F.tweakBusy = true;
    $('#tweakGrid').innerHTML = '<div class="empty-hint">Đang đọc danh mục tweak…</div>';
    try {
      F.tweaks = await api('/api/tweaks');
      renderTweaks();
    } catch (err) {
      $('#tweakGrid').innerHTML = `<div class="empty-hint">Không đọc được danh mục: ${esc(err.message)}</div>`;
    } finally {
      F.tweakBusy = false;
    }
  }

  function renderTweaks() {
    const d = F.tweaks;
    if (!d) return;
    const groups = ['all', ...new Set(d.items.map((t) => t.group))];
    $('#tweakGroups').innerHTML = groups.map((g) =>
      `<button class="chip ${F.tweakGroup === g ? 'is-active' : ''}" data-tgroup="${esc(g)}">${g === 'all' ? 'Tất cả' : esc(g)}</button>`
    ).join('');

    const list = F.tweakGroup === 'all' ? d.items : d.items.filter((t) => t.group === F.tweakGroup);
    $('#tweakGrid').innerHTML = list.map((t) => `
      <article class="tweak-card ${t.applied ? 'is-applied' : ''}" data-tweak="${esc(t.id)}">
        <div class="tweak-head">
          <h3>${esc(t.name)}</h3>
          <div class="tweak-tags"><span class="tw-group">${esc(t.group)}</span><span class="tag ${TAGS[t.risk] || 'tag-safe'}">${TAG_LABEL[t.risk] || t.risk}</span></div>
        </div>
        <p class="tweak-sum">${esc(t.summary)}</p>
        <details class="tweak-more">
          <summary>Làm gì · mất gì</summary>
          <dl>
            <div><dt>Thao tác</dt><dd>${esc(t.what)}</dd></div>
            <div><dt>Ảnh hưởng</dt><dd>${esc(t.impact)}</dd></div>
            ${t.restart ? '<div><dt>Khởi động lại</dt><dd>Cần khởi động lại Windows để có hiệu lực đầy đủ.</dd></div>' : ''}
          </dl>
        </details>
        <div class="tweak-foot">
          <span class="tweak-state ${t.applied ? 'is-on' : ''}">${t.applied ? 'Đang bật · có bản lưu' : 'Chưa áp dụng'}</span>
          <button class="btn ${t.applied ? 'btn-quiet' : 'btn-gold'}" data-tweak-act="${esc(t.id)}" data-on="${t.applied ? '1' : '0'}">${t.applied ? 'Hoàn tác' : 'Áp dụng'}</button>
        </div>
      </article>`).join('') || '<div class="empty-hint">Nhóm này chưa có mục nào.</div>';

    const applied = d.items.filter((t) => t.applied).length;
    const badge = $('#badgeTweak');
    badge.hidden = applied === 0;
    badge.textContent = String(applied);

    $('#tweakUndoAll').disabled = applied === 0;
  }

  $('#tweakGroups').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-tgroup]');
    if (!chip) return;
    F.tweakGroup = chip.dataset.tgroup;
    renderTweaks();
  });

  $('#tweakGrid').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-tweak-act]');
    if (!btn) return;
    const id = btn.dataset.tweakAct;
    const on = btn.dataset.on === '1';
    const t = F.tweaks && F.tweaks.items.find((x) => x.id === id);
    if (!t) return;

    const ok = await confirmAction({
      eyebrow: on ? 'Hoàn tác tweak' : 'Áp dụng tweak',
      title: t.name,
      tone: on ? 'gold' : 'gold',
      body: fixBody(
        on ? 'Đưa mục này về đúng giá trị trước khi bật.' : t.summary,
        on ? [
          `Hoàn tác bằng bản lưu registry/dịch vụ đã chụp lúc bật.`,
          `Máy bị đổi: <strong>${esc(hostName())}</strong> (máy này).`,
          `Nếu giá trị gốc không tồn tại, DEXS xoá giá trị do nó thêm vào.`
        ] : [
          `<strong>Thao tác:</strong> ${esc(t.what)}`,
          `<strong>Mất gì:</strong> ${esc(t.impact)}`,
          `Máy bị đổi: <strong>${esc(hostName())}</strong>. Bản lưu tự tạo trước khi ghi.`
        ],
        t.restart ? 'Sẽ cần khởi động lại Windows để nhận đủ thay đổi.' : ''
      ),
      okLabel: on ? 'Hoàn tác' : 'Áp dụng'
    });
    if (!ok) return;

    btn.disabled = true;
    btn.textContent = on ? 'Đang hoàn tác…' : 'Đang áp dụng…';
    try {
      const res = await adminCall(on ? '/api/tweaks/undo' : '/api/tweaks/apply', { id });
      if (!res) return; // UAC flow; keep state for a retry
      toast(on ? 'Đã hoàn tác' : 'Đã áp dụng', res.message || t.name, res.ok ? '' : 'warn');
      if (res.restart) toast('Cần khởi động lại', 'Windows chỉ nhận đủ thay đổi sau khi restart.', 'warn');
      await loadTweaks(true);
    } catch (err) {
      toast('Thao tác lỗi', err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  $('#tweakUndoAll').addEventListener('click', async () => {
    const applied = F.tweaks ? F.tweaks.items.filter((t) => t.applied) : [];
    if (!applied.length) { toast('Không có gì để hoàn tác', '', ''); return; }
    const ok = await confirmAction({
      eyebrow: 'Hoàn tác toàn bộ',
      title: `${applied.length} tweak đang bật`,
      tone: 'gold',
      body: fixBody('Trả mọi mục về giá trị gốc đã lưu.', [
        applied.map((t) => esc(t.name)).join(', ') + '.',
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`,
        'Tweak đã hoàn tác sẽ không còn trong danh sách đang bật.'
      ]),
      okLabel: 'Hoàn tác tất cả'
    });
    if (!ok) return;
    try {
      const res = await adminCall('/api/tweaks/undo-all', {});
      if (!res) return;
      toast('Đã hoàn tác', res.message, '');
      await loadTweaks(true);
    } catch (err) { toast('Lỗi', err.message, 'bad'); }
  });

  /* ── network ──────────────────────────────────────────────── */

  const SEV_LABEL = { bad: 'Cần xử lý', warn: 'Nên tối ưu', info: 'Ghi nhận' };
  const SEV_CLASS = { bad: 'critical', warn: 'warn', info: 'info' };

  const NET_FIX = {
    'flush-dns': {
      title: 'Xả cache DNS',
      lines: ['Xoá bản ghi DNS đã lưu trong Windows.', 'Không đổi cấu hình mạng, không cần hoàn tác.', 'Trang web lần đầu mở sẽ chậm hơn ~50 ms rồi bình thường.']
    },
    'dns-cloudflare': {
      title: 'Đổi DNS adapter sang Cloudflare 1.1.1.1',
      lines: ['Ghi DNS server cho adapter đang giữ default route.', 'DNS cũ được lưu lại; bấm “Đổi DNS về DHCP” để trả lại.', 'Nếu mạng công ty chặn DNS ngoài, tên miền nội bộ có thể không phân giải.']
    },
    'dns-auto': {
      title: 'Trả DNS về DHCP của router',
      lines: ['Adapter dùng lại DNS do router cấp.', 'Không mất dữ liệu; áp dụng ngay.']
    },
    'autotuning': {
      title: 'Đặt TCP autotuning = normal',
      lines: ['Bỏ giới hạn cửa sổ nhận TCP do phần mềm cũ đặt.', 'Có lợi cho tải lớn; không ảnh hưởng độ trễ game.']
    },
    'nagle-off': {
      title: 'Tắt Nagle trên toàn bộ interface',
      lines: ['Ghi TcpAckFrequency=1, TCPNoDelay=1 cho từng interface.', 'Giảm ping vài ms nhưng tăng số gói nhỏ.', 'Bản lưu tạo tự động; hoàn tác bằng lệnh bật lại.', 'Cần khởi động lại Windows để áp dụng đủ.']
    },
    'adapter-power': {
      title: 'Tắt tiết kiệm điện cho card mạng',
      lines: ['Windows không còn tắt card khi rảnh — hết spike ping.', 'Tốn thêm ~1 W khi máy chạy pin.', 'Bật lại trong Device Manager → adapter → Power Management.']
    },
    'reset-winsock': {
      title: 'Reset Winsock',
      lines: ['Đặt lại ngăn xếp TCP/IP của Windows về mặc định.', 'Mọi cấu hình proxy/LSP cũ bị xoá.', '<strong>Cần khởi động lại Windows</strong>, mạng sẽ mất cho đến lúc đó.']
    }
  };

  function netWifiRows(n) {
    const w = (n && n.wifi) || {};
    const a = (n && n.adapters && n.adapters[0]) || {};
    const rows = [];
    if (w.ssid) rows.push(['SSID', w.ssid, '']);
    if (w.state) rows.push(['Trạng thái', w.state, /connected/i.test(w.state) ? 'is-good' : 'is-bad']);
    if (w.signal) rows.push(['Sóng', w.signal + '%', Number(w.signal) >= 65 ? 'is-good' : Number(w.signal) >= 45 ? 'is-warn' : 'is-bad']);
    if (w.channel) rows.push(['Kênh', w.channel + (w.radio ? ' · ' + w.radio : ''), Number(w.channel) > 14 ? 'is-good' : 'is-warn']);
    if (w.receiveRate || w.transmitRate) rows.push(['Tốc độ', (w.receiveRate || '?') + ' / ' + (w.transmitRate || '?') + ' Mbps', '']);
    if (a.Name) rows.push(['Adapter', a.Name, '']);
    if (a.LinkSpeed) rows.push(['Link', a.LinkSpeed, '']);
    if (n && n.defaultIf && n.defaultIf.index) rows.push(['Default route', 'if ' + n.defaultIf.index, '']);
    if (!rows.length) return '<div class="empty-hint">Không đọc được adapter đang hoạt động.</div>';
    const hint = w.ssid ? '' : '<div class="empty-hint">SSID/sóng/kênh cần DEXS chạy quyền admin và bật Location trong Windows.</div>';
    return rows.map(([k, v, cls]) => `<div class="kv"><span class="k">${esc(k)}</span><span class="v ${cls}">${esc(v)}</span></div>`).join('') + hint;
  }

  function netLabelFor(score) {
    if (score >= 85) return 'Mạng sạch — không có gì chặn độ trễ.';
    if (score >= 65) return 'Mạng ổn nhưng còn điểm nghẽn nhỏ.';
    return 'Có lỗi đang làm tăng ping hoặc mất gói.';
  }

  async function loadNetwork(force) {
    if (F.netBusy) return;
    if (F.net && !force) { renderNetwork(); return; }
    F.netBusy = true;
    $('#netFindings').innerHTML = '<div class="empty-hint">Đang ping router, internet và đo DNS… (~15 giây)</div>';
    $('#netWifi').innerHTML = '<div class="empty-hint">Đang đọc adapter…</div>';
    try {
      F.net = await api('/api/network/scan');
      renderNetwork();
    } catch (err) {
      $('#netFindings').innerHTML = `<div class="empty-hint">Quét lỗi: ${esc(err.message)}</div>`;
    } finally {
      F.netBusy = false;
    }
  }

  function renderNetwork() {
    const n = F.net;
    if (!n) return;
    const score = Number(n.score) || 0;
    $('#netDial').style.setProperty('--score', score);
    $('#netScore').dataset.v = $('#netScore').dataset.v || '0';
    countUp($('#netScore'), score, 800);

    const bad = (n.findings || []).filter((f) => f.level === 'bad').length;
    const warn = (n.findings || []).filter((f) => f.level === 'warn').length;
    $('#netHeadline').textContent = netLabelFor(score);
    const cf = (n.pings || []).find((p) => p.target === '1.1.1.1') || {};
    const gw = (n.pings || []).find((p) => p.target === n.gateway) || {};
    $('#netSummaryText').textContent =
      `Router ${gw.avg != null ? gw.avg + ' ms' : '—'} · Internet ${cf.avg != null ? cf.avg + ' ms' : '—'} · ` +
      `mất gói ${cf.loss != null ? cf.loss + '%' : '—'} · ${bad} lỗi, ${warn} mục nên sửa.`;

    $('#netWifi').innerHTML = netWifiRows(n);
    $('#netFindCount').textContent = (n.findings || []).length
      ? `${n.findings.length} mục — ${bad} cần xử lý, ${warn} nên tối ưu`
      : 'Không phát hiện vấn đề.';

    $('#netFindings').innerHTML = (n.findings || []).map((f) => `
      <article class="finding sev-${SEV_CLASS[f.level] || 'info'}">
        <span class="f-mark" aria-hidden="true"></span>
        <div class="f-body">
          <div class="f-head"><h3>${esc(f.title)}</h3><span class="f-sev">${SEV_LABEL[f.level] || f.level}</span></div>
          <p class="f-detail">${esc(f.detail)}</p>
        </div>
        ${f.fix ? `<button class="btn ${f.level === 'bad' ? 'btn-gold' : 'btn-quiet'} f-act" data-netfix="${esc(f.fix)}">${esc(f.fixLabel || 'Sửa')}</button>` : ''}
      </article>`).join('') || '<div class="finding-empty">Mạng không có mục nào cần xử lý.</div>';

    const t = n.wifiTool;
    const card = $('#netToolCard');
    if (t) {
      card.hidden = false;
      card.innerHTML = `
        <div class="net-tool-head">
          <div>
            <h2>${esc(t.name)}</h2>
            <p>${esc(t.why)}</p>
            <p>${esc(t.note)}</p>
            <div class="tool-meta">
              <span class="tag tag-safe">${esc(t.license)}</span>
              <span class="tag tag-safe">${esc(t.language)}</span>
              <span class="tag tag-safe">★ ${esc(String(t.stars))}</span>
            </div>
          </div>
          <a class="btn btn-quiet" href="${esc(t.repo)}" target="_blank" rel="noopener">Mở GitHub</a>
        </div>`;
    } else {
      card.hidden = true;
    }
  }

  $('#netScanBtn').addEventListener('click', () => loadNetwork(true));

  $('#netFindings').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-netfix]');
    if (!btn || !F.net) return;
    const fix = btn.dataset.netfix;
    const info = NET_FIX[fix] || { title: fix, lines: ['Áp dụng thay đổi mạng.'] };
    const ok = await confirmAction({
      eyebrow: 'Sửa mạng',
      title: info.title,
      tone: 'gold',
      body: fixBody('Thay đổi này chạy ngay trên máy này.', [
        ...info.lines,
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`
      ]),
      okLabel: 'Chạy'
    });
    if (!ok) return;

    const body = { fix };
    if (fix === 'dns-cloudflare' || fix === 'dns-auto') {
      body.interfaceIndex = (F.net.defaultIf && F.net.defaultIf.index) || 0;
    }
    if (fix === 'adapter-power') {
      body.adapterName = (F.net.defaultIf && F.net.defaultIf.name) || ((F.net.adapters && F.net.adapters[0] && F.net.adapters[0].Name) || '');
    }

    btn.disabled = true;
    try {
      const res = await adminCall('/api/network/fix', body);
      if (!res) return;
      toast('Đã sửa mạng', res.message, res.ok ? '' : 'warn');
      if (res.restart) toast('Cần khởi động lại', 'Mạng chỉ ổn định lại sau restart.', 'warn');
      await loadNetwork(true);
    } catch (err) {
      toast('Sửa mạng lỗi', err.message, 'bad');
    } finally {
      btn.disabled = false;
    }
  });

  $('#netWinsockBtn').addEventListener('click', async () => {
    const info = NET_FIX['reset-winsock'];
    const ok = await confirmAction({
      eyebrow: 'Sửa mạng',
      title: info.title,
      body: fixBody('Chỉ dùng khi mạng lỗi kéo dài và các bước khác không ăn.', [
        ...info.lines,
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`
      ]),
      okLabel: 'Reset Winsock'
    });
    if (!ok) return;
    try {
      const res = await adminCall('/api/network/fix', { fix: 'reset-winsock' });
      if (!res) return;
      toast('Đã reset Winsock', res.message, 'warn');
    } catch (err) { toast('Lỗi', err.message, 'bad'); }
  });

  /* ── chrome ───────────────────────────────────────────────── */

  const CHROME_INFO = {
    'background-off': {
      title: 'Tắt Chrome chạy nền',
      lines: ['Chrome không còn giữ process sau khi đóng cửa sổ cuối.', 'Mất thông báo web và đồng bộ tức thời khi Chrome đóng.', 'Mở lại Chrome chậm hơn khoảng 1 giây.',
        'Hoàn tác: xoá BackgroundModeEnabled trong HKCU\\Software\\Policies\\Google\\Chrome.']
    },
    'boost-off': {
      title: 'Tắt startup boost',
      lines: ['Chrome không nạp sẵn process khi Windows khởi động.', 'Giải phóng ~150–300 MB RAM lúc mở máy.', 'Lần mở Chrome đầu tiên chậm hơn.']
    },
    'clear-cache': {
      title: 'Xoá cache Chrome',
      lines: ['Chỉ xoá Cache, Code Cache, GPUCache, ShaderCache, Service Worker cache.', 'Không đụng cookie, mật khẩu, lịch sử, dấu trang.', 'Trang sẽ tải lại chậm hơn lần đầu.', '<strong>Phải đóng hẳn Chrome</strong> — nếu không DEXS từ chối thay vì kill process.']
    },
    'trim': {
      title: 'Giải phóng working set',
      lines: ['Đẩy bộ nhớ ít dùng của process Chrome ra pagefile.', 'Tab vẫn còn nguyên, không tắt gì.', 'Chuyển lại tab vừa trim có thể khựng nhẹ khi nạp lại.']
    }
  };

  async function loadChrome(force) {
    if (F.chromeBusy) return;
    if (F.chrome && !force) { renderChrome(); return; }
    F.chromeBusy = true;
    $('#chromeStats').innerHTML = '';
    $('#chromeSplit').innerHTML = '<div class="empty-hint">Đang đọc process Chrome…</div>';
    $('#chromeFindings').innerHTML = '<div class="empty-hint">Đang đọc process, extension, cache… (~5 giây)</div>';
    try {
      F.chrome = await api('/api/chrome/scan');
      renderChrome();
    } catch (err) {
      $('#chromeFindings').innerHTML = `<div class="empty-hint">Quét lỗi: ${esc(err.message)}</div>`;
    } finally {
      F.chromeBusy = false;
    }
  }

  function renderChrome() {
    const c = F.chrome;
    if (!c) return;
    if (!c.installed) {
      $('#chromeStats').innerHTML = '';
      $('#chromeSplit').innerHTML = '<div class="empty-hint">Không thấy Chrome trên máy này.</div>';
      $('#chromeExt').innerHTML = '';
      $('#chromeFindings').innerHTML = '<div class="finding-empty">Không có gì để tối ưu.</div>';
      $('#chromeActions').hidden = true;
      return;
    }

    const m = c.memory || {};
    $('#chromeStats').innerHTML = `
      <div class="stat-tile"><span class="st-k">Tổng RAM Chrome</span><span class="st-v"><span data-cu="ram">0</span><small>MB</small></span><div class="st-f">${c.running ? 'đang chạy' : 'không chạy'}</div></div>
      <div class="stat-tile"><span class="st-k">Process</span><span class="st-v"><span data-cu="proc">0</span><small>tiến trình</small></span><div class="st-f">${c.groups.renderer} renderer · ${c.groups.gpu} GPU</div></div>
      <div class="stat-tile"><span class="st-k">Cache trên đĩa</span><span class="st-v"><span data-cu="cache">0</span><small>MB</small></span><div class="st-f">xoá an toàn khi Chrome đóng</div></div>
      <div class="stat-tile"><span class="st-k">Extension bật</span><span class="st-v"><span data-cu="ext">0</span><small>cái</small></span><div class="st-f">${c.extensionSummary.background} chạy nền</div></div>`;
    countUp($('[data-cu="ram"]'), m.total, 650);
    countUp($('[data-cu="proc"]'), c.processCount, 550);
    countUp($('[data-cu="cache"]'), c.cacheMB, 750);
    countUp($('[data-cu="ext"]'), c.extensionSummary.enabled, 500);

    const parts = [
      ['Browser (UI)', m.browser], ['Renderer (tab)', m.renderer], ['GPU', m.gpu],
      ['Utility', m.utility], ['Crashpad', m.crashpad], ['Khác', m.other]
    ].filter((p) => p[1] > 0).sort((a, b) => b[1] - a[1]);
    const max = Math.max(1, ...parts.map((p) => p[1]));
    $('#chromeSplit').innerHTML = parts.map(([k, v]) => `
      <div class="split-row">
        <div class="sr-top"><span>${esc(k)}</span><strong>${nf(v)} MB</strong></div>
        <div class="split-bar"><i style="width:${Math.max(2, Math.round((v / max) * 100))}%"></i></div>
      </div>`).join('');

    $('#chromeExtSummary').textContent = `${c.extensionSummary.enabled} đang bật · ${c.extensionSummary.disabled} đã tắt · ${c.extensionSummary.background} có quyền chạy nền`;
    $('#chromeExt').innerHTML = c.extensions.length ? c.extensions.map((x) => `
      <div class="ext-row">
        <span class="ext-dot ${x.background ? 'is-bg' : ''}" aria-hidden="true"></span>
        <div class="ext-name"><strong>${esc(x.name)}</strong><small>${esc(x.profile)} · ${esc(x.id.slice(0, 12))}${x.version ? ' · v' + esc(x.version) : ''}</small></div>
        ${x.background ? '<span class="ext-badge">chạy nền</span>' : ''}
      </div>`).join('') : '<div class="empty-hint">Không có extension đang bật.</div>';

    $('#chromeFindCount').textContent = `${c.findings.length} mục`;
    $('#chromeFindings').innerHTML = c.findings.map((f) => `
      <article class="finding sev-${SEV_CLASS[f.level] || 'info'}">
        <span class="f-mark" aria-hidden="true"></span>
        <div class="f-body">
          <div class="f-head"><h3>${esc(f.title)}</h3><span class="f-sev">${SEV_LABEL[f.level] || f.level}</span></div>
          <p class="f-detail">${esc(f.detail)}</p>
        </div>
        ${f.fix ? `<button class="btn ${f.level === 'bad' ? 'btn-gold' : 'btn-quiet'} f-act" data-chromefix="${esc(f.fix)}">${esc(f.fixLabel || 'Sửa')}</button>` : ''}
      </article>`).join('') || '<div class="finding-empty">Không có mục nào cần xử lý.</div>';

    const actions = $('#chromeActions');
    actions.hidden = false;
    actions.innerHTML = `
      <div class="panel-head"><h2>Hành động thủ công</h2><p>Mỗi nút mở hộp xác nhận kèm giải thích đổi gì trên máy này.</p></div>
      <div class="diag-actions">
        <button class="btn btn-quiet" data-chromefix="trim">Giải phóng working set</button>
        <button class="btn btn-quiet" data-chromefix="clear-cache">Xoá cache (đóng Chrome trước)</button>
        <button class="btn btn-quiet" data-chromefix="background-off">Tắt chạy nền</button>
        <button class="btn btn-quiet" data-chromefix="boost-off">Tắt startup boost</button>
        <button class="btn btn-gold" id="chromeRescan">Quét lại</button>
      </div>`;
  }

  async function chromeFix(action) {
    const info = CHROME_INFO[action] || { title: action, lines: ['Áp dụng thay đổi Chrome.'] };
    const ok = await confirmAction({
      eyebrow: 'Tối ưu Chrome',
      title: info.title,
      tone: 'gold',
      body: fixBody('Chỉ đổi phần được mô tả, không kill process Chrome.', [
        ...info.lines,
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`
      ]),
      okLabel: 'Chạy'
    });
    if (!ok) return;
    try {
      const res = await api('/api/chrome/fix', { method: 'POST', body: { action } });
      toast('Chrome', res.message, '');
      await loadChrome(true);
    } catch (err) {
      toast('Không sửa được', err.message, 'bad');
    }
  }

  $('#chromeFindings').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-chromefix]');
    if (btn) chromeFix(btn.dataset.chromefix);
  });
  $('#chromeActions').addEventListener('click', (e) => {
    if (e.target.closest('#chromeRescan')) { loadChrome(true); return; }
    const btn = e.target.closest('[data-chromefix]');
    if (btn) chromeFix(btn.dataset.chromefix);
  });

  /* ── footprint ────────────────────────────────────────────── */

  async function fpSearch() {
    const q = $('#fpQuery').value.trim();
    if (q.length < 2) { toast('Cần ít nhất 2 ký tự', '', 'warn'); return; }
    if (F.fp.busy) return;
    F.fp.busy = true;
    F.fp.query = q;
    $('#fpResults').innerHTML = '<div class="empty-hint">Đang đọc registry gỡ cài đặt và app Store… (~1–2 giây)</div>';
    $('#fpTracePanel').hidden = true;
    try {
      const r = await api('/api/footprint/search?q=' + encodeURIComponent(q));
      F.fp.items = r.items || [];
      renderFpHits();
    } catch (err) {
      $('#fpResults').innerHTML = `<div class="empty-hint">Tìm lỗi: ${esc(err.message)}</div>`;
    } finally {
      F.fp.busy = false;
    }
  }

  function renderFpHits() {
    const list = F.fp.items;
    if (!list.length) {
      $('#fpResults').innerHTML = `<div class="empty-hint">Không thấy ứng dụng nào khớp “${esc(F.fp.query)}”. Thử tên khác hoặc tên publisher.</div>`;
      return;
    }
    $('#fpResults').innerHTML = list.map((a, i) => `
      <button class="fp-hit" data-fp="${i}">
        <span class="h-name"><strong>${esc(a.name)}</strong><small>${esc(a.publisher || 'không rõ publisher')}</small></span>
        <span class="h-pub">${esc(a.location || 'không có InstallLocation')}</span>
        <span class="h-ver">${esc(a.version || '—')}</span>
        <span class="h-size">${a.sizeMB ? nf(a.sizeMB, 1) + ' MB' : '—'}</span>
        <span class="h-scope"><span class="tag ${a.scope === 'user' ? 'tag-caution' : 'tag-safe'}">${a.scope === 'appx' ? 'Store' : a.scope === 'user' ? 'Người dùng' : 'Máy'}</span></span>
      </button>`).join('');
  }

  async function fpTrace(app) {
    if (F.fp.busy) return;
    F.fp.busy = true;
    F.fp.active = app;
    F.fp.trace = null;
    F.fpFile = null;
    $('#fpTracePanel').hidden = false;
    $('#fpTraceTitle').textContent = app.name;
    $('#fpTraceSub').textContent = 'Đang dò file, registry, dịch vụ, task…';
    $('#fpStats').innerHTML = '';
    $('#fpLists').innerHTML = '<div class="empty-hint">Đang quét thư mục cài đặt…</div>';
    $('#fpRestore').hidden = true;
    $$('.fp-hit').forEach((b) => b.classList.remove('is-open'));
    const hit = $$('.fp-hit')[F.fp.items.indexOf(app)];
    if (hit) hit.classList.add('is-open');
    try {
      const t = await api('/api/footprint/trace', {
        method: 'POST',
        body: { name: app.name, path: app.location || '' }
      });
      F.fp.trace = t;
      renderFpTrace(app, t);
    } catch (err) {
      $('#fpLists').innerHTML = `<div class="empty-hint">Dò lỗi: ${esc(err.message)}</div>`;
      $('#fpTraceSub').textContent = 'Không hoàn tất.';
    } finally {
      F.fp.busy = false;
    }
  }

  function fpBlock(title, rowsHTML) {
    return `<div class="fp-block"><h3>${esc(title)}</h3>${rowsHTML || '<span class="none">không có</span>'}</div>`;
  }

  function renderFpTrace(app, t) {
    const services = t.services || [];
    const tasks = t.tasks || [];
    const runs = t.runs || [];
    const procs = t.processes || [];
    const appPaths = t.appPaths || [];
    const leftovers = t.leftovers || [];

    $('#fpTraceSub').textContent = t.folder
      ? `${t.folder} · ${t.exists ? 'thư mục còn tồn tại' : 'thư mục đã biến mất'}`
      : 'Không có InstallLocation — chỉ dò theo tên.';

    $('#fpStats').innerHTML = `
      <div class="stat-tile"><span class="st-k">Dung lượng</span><span class="st-v">${nf(t.sizeMB || 0, 1)}<small>MB</small></span><div class="st-f">${nf(t.fileCount || 0)} tệp</div></div>
      <div class="stat-tile"><span class="st-k">Dịch vụ</span><span class="st-v">${services.length}<small>cái</small></span><div class="st-f">${services.length ? 'sẽ bị tắt khi dọn' : 'không có'}</div></div>
      <div class="stat-tile"><span class="st-k">Scheduled task</span><span class="st-v">${tasks.length}<small>cái</small></span><div class="st-f">${tasks.length ? 'sẽ bị disable' : 'không có'}</div></div>
      <div class="stat-tile"><span class="st-k">Registry · Run</span><span class="st-v">${runs.length + appPaths.length}<small>mục</small></span><div class="st-f">${procs.length} process đang chạy</div></div>`;

    $('#fpLists').innerHTML = [
      fpBlock('Thư mục còn sót', leftovers.map((p) => `<span class="mono">${esc(p)}</span>`).join('')),
      fpBlock('Dịch vụ', services.map((s) => `<span class="mono">${esc(s.Name)} — ${esc(s.State || '')} (${esc(s.StartMode || '')})</span>`).join('')),
      fpBlock('Scheduled tasks', tasks.map((x) => `<span class="mono">${esc((x.path || '\\') + x.name)}</span>`).join('')),
      fpBlock('Run keys', runs.map((r) => `<span class="mono">${esc(r.key.split('\\').slice(-1)[0])} · ${esc(r.name)} = ${esc(r.value)}</span>`).join('')),
      fpBlock('Tiến trình', procs.map((p) => `<span class="mono">${esc(p.ProcessName)} (PID ${esc(String(p.Id))})</span>`).join('')),
      fpBlock('App Paths · đường dẫn', appPaths.map((x) => `<span class="mono">${esc(x.path)}</span>`).join(''))
    ].join('');

    const hasSomething = t.folder || services.length || tasks.length || runs.length || appPaths.length;
    $('#fpQuarantine').disabled = !hasSomething;
    $('#fpUninstall').disabled = !app.uninstall;

    if (!hasSomething) {
      $('#fpLists').innerHTML = '<div class="empty-hint">Không tìm thấy tàn dư nào để dọn. Ứng dụng đã sạch hoặc chỉ dò được theo tên.</div>';
    }
  }

  $('#fpResults').addEventListener('click', (e) => {
    const hit = e.target.closest('[data-fp]');
    if (!hit) return;
    const app = F.fp.items[Number(hit.dataset.fp)];
    if (app) fpTrace(app);
  });

  $('#fpSearchBtn').addEventListener('click', fpSearch);
  $('#fpQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') fpSearch(); });

  $('#fpQuarantine').addEventListener('click', async () => {
    const app = F.fp.active;
    const t = F.fp.trace;
    if (!app || !t) return;
    const services = (t.services || []).map((s) => s.Name);
    const tasks = (t.tasks || []).map((x) => ({ name: x.name, path: x.path }));
    const runs = (t.runs || []).map((r) => ({ key: r.key, name: r.name, value: r.value }));
    const regKeys = (t.appPaths || []).map((x) => x.key);

    const ok = await confirmAction({
      eyebrow: 'Dọn tàn dư',
      title: app.name,
      body: fixBody('Chuyển vào vùng cách ly, không xoá vĩnh viễn.', [
        t.folder ? `Kill process đang chạy từ thư mục, rồi <strong>move</strong> thư mục vào <code>data\\quarantine</code>.` : 'Không có thư mục cài đặt để move.',
        services.length ? `Tắt và disable dịch vụ: ${services.map(esc).join(', ')}.` : 'Không có dịch vụ.',
        tasks.length ? `Disable ${tasks.length} scheduled task.` : 'Không có scheduled task.',
        runs.length ? `Xoá ${runs.length} giá trị Run (đã export .reg trước).` : 'Không có Run key.',
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`,
        'Hoàn nguyên bằng <code>restore.ps1</code> trong thư mục cách ly — chạy với quyền admin.'
      ]),
      okLabel: 'Dọn vào cách ly'
    });
    if (!ok) return;

    try {
      const res = await adminCall('/api/footprint/quarantine', {
        name: app.name,
        path: t.folder || '',
        services,
        tasks,
        runs,
        regKeys
      });
      if (!res) return;
      toast('Đã cách ly', res.message, '');
      const box = $('#fpRestore');
      box.hidden = false;
      box.innerHTML = `Đã chuyển vào <code>${esc(res.quarantine)}</code>.<br>Hoàn nguyên: mở PowerShell admin và chạy <code>powershell -ExecutionPolicy Bypass -File "${esc(res.restore)}"</code>.<br>Dịch vụ/task chỉ bị tắt, không bị xoá.`;
      await fpTrace(app);
    } catch (err) {
      toast('Cách ly lỗi', err.message, 'bad');
    }
  });

  $('#fpUninstall').addEventListener('click', async () => {
    const app = F.fp.active;
    if (!app) return;
    const ok = await confirmAction({
      eyebrow: 'Gỡ ứng dụng',
      title: app.name,
      body: fixBody('Mở trình gỡ cài đặt gốc của hãng.', [
        `Lệnh: <code>${esc(app.uninstall)}</code>`,
        'DEXS không xoá file trực tiếp ở bước này; bạn xác nhận trong cửa sổ của hãng.',
        'Sau khi gỡ xong, bấm “Dò lại” trên ứng dụng để tìm phần còn sót.'
      ]),
      okLabel: 'Mở trình gỡ'
    });
    if (!ok) return;
    try {
      const res = await api('/api/footprint/uninstall', { method: 'POST', body: { uninstall: app.uninstall } });
      toast('Đã mở trình gỡ', res.message, '');
    } catch (err) {
      toast('Không mở được', err.message, 'bad');
    }
  });

  /* ── updater ──────────────────────────────────────────────── */

  function renderUpdatePill(u) {
    const pill = $('#updatePill');
    if (u && u.current) $('#verNum').textContent = u.current;
    if (u && u.available) {
      pill.hidden = false;
      $('#updatePillText').textContent = 'Bản ' + u.latest;
    } else {
      pill.hidden = true;
    }
  }

  function renderUpdateDialog(u) {
    const dlgU = $('#updateDlg');
    $('#updTitle').textContent = u.available ? `Bản ${u.latest} đã sẵn sàng` : `DEXS ${u.current}`;
    $('#updMeta').textContent = u.available
      ? `Đang chạy ${u.current} · mới nhất ${u.latest}${u.published ? ' · phát hành ' + u.published : ''}`
      : `Bạn đang ở bản mới nhất (${u.current}). Nguồn: ${u.source || 'nội bộ'}.`;
    $('#updNotes').innerHTML = (u.notes || []).map((n) => `<li>${esc(n)}</li>`).join('')
      || '<li>Không có ghi chú cho bản này.</li>';

    const feed = $('#updFeed');
    if (document.activeElement !== feed) feed.value = (u.source && /^https?:/i.test(u.source) ? u.source : '');
    $('#updState').textContent = u.feedError ? 'Feed lỗi: ' + u.feedError : '';

    const dl = $('#updDownload');
    const ap = $('#updApply');
    dl.hidden = !u.available;
    ap.hidden = true;
    dl.disabled = !u.available || !u.url;
    if (u.available && !u.url) {
      dl.textContent = 'Chưa có URL gói tải';
      dl.title = 'Manifest chưa kèm url gói cập nhật.';
    } else {
      dl.textContent = 'Tải bản mới';
      dl.title = '';
    }
    if (u.available) $('#updState').textContent = [
      u.feedError ? 'Feed lỗi: ' + u.feedError : '',
      u.sha256 ? 'Có SHA-256 để xác minh.' : 'Manifest không kèm SHA-256 — không xác minh được toàn vẹn.',
      u.url ? '' : 'Chưa có URL gói tải trong manifest.'
    ].filter(Boolean).join(' ');
  }

  async function checkUpdate(showToast) {
    try {
      const u = await api('/api/update');
      F.upd = u;
      renderUpdatePill(u);
      if (showToast) renderUpdateDialog(u);
      return u;
    } catch (err) {
      if (showToast) toast('Không kiểm tra được cập nhật', err.message, 'bad');
      return null;
    }
  }

  $('#updatePill').addEventListener('click', async () => {
    const u = await checkUpdate(true);
    if (u) $('#updateDlg').showModal();
  });

  $('#updClose').addEventListener('click', () => $('#updateDlg').close());

  $('#updFeedSave').addEventListener('click', async () => {
    const url = $('#updFeed').value.trim();
    try {
      const r = await api('/api/update/config', { method: 'POST', body: { url } });
      toast('Feed', r.message, '');
      const u = await checkUpdate(false);
      if (u) renderUpdateDialog(u);
    } catch (err) { toast('Lưu feed lỗi', err.message, 'bad'); }
  });

  $('#updDownload').addEventListener('click', async () => {
    const u = F.upd;
    if (!u || !u.url) return;
    const btn = $('#updDownload');
    btn.disabled = true;
    btn.textContent = 'Đang tải…';
    try {
      const r = await api('/api/update/download', { method: 'POST', body: { url: u.url, sha256: u.sha256 || '', version: u.latest } });
      F.updFile = r;
      toast('Đã tải', r.message, '');
      $('#updState').textContent = `Gói: ${r.file} · ${nf(r.bytes / 1048576, 1)} MB` + (r.verified ? ' · SHA-256 khớp' : ' · chưa xác minh');
      const ap = $('#updApply');
      ap.hidden = false;
      ap.dataset.file = r.file;
      btn.hidden = true;
    } catch (err) {
      toast('Tải lỗi', err.message, 'bad');
      btn.textContent = 'Tải lại';
      btn.disabled = false;
    }
  });

  $('#updApply').addEventListener('click', async () => {
    const file = $('#updApply').dataset.file;
    const u = F.upd;
    if (!file) return;
    const ok = await confirmAction({
      eyebrow: 'Cài cập nhật',
      title: (u && u.latest) ? 'Lên bản ' + u.latest : 'Cập nhật DEXS',
      body: fixBody('DEXS sẽ tự đóng, thay file, rồi mở lại.', [
        'File hiện tại được sao lưu vào <code>data\\backup-&lt;thời gian&gt;</code>.',
        '<code>data\\</code> và <code>runtime\\</code> không bị thay.',
        'Đừng tắt máy trong ~20 giây. Nếu lỗi, xem <code>data\\update.log</code>.',
        `Máy bị đổi: <strong>${esc(hostName())}</strong>.`
      ]),
      okLabel: 'Cập nhật ngay'
    });
    if (!ok) return;
    try {
      const r = await api('/api/update/apply', { method: 'POST', body: { file, version: (u && u.latest) || '' } });
      toast('Đang cập nhật', r.message, '');
      $('#updateDlg').close();
    } catch (err) { toast('Cập nhật lỗi', err.message, 'bad'); }
  });

  /* ── embers canvas ────────────────────────────────────────── */

  (function embers() {
    const cv = $('#embers');
    if (!cv || reducedMotion()) return;
    const ctx = cv.getContext('2d');
    let W = 0, H = 0, raf = 0, running = true;
    const parts = [];
    const make = () => ({
      x: Math.random() * W,
      y: H + Math.random() * 60,
      r: 0.6 + Math.random() * 1.6,
      vy: 0.15 + Math.random() * 0.45,
      drift: (Math.random() - 0.5) * 0.18,
      a: 0.08 + Math.random() * 0.22,
      blood: Math.random() < 0.28,
      tw: Math.random() * Math.PI * 2
    });
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      W = cv.clientWidth; H = cv.clientHeight;
      cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const seed = () => {
      parts.length = 0;
      const n = Math.max(18, Math.min(46, Math.round(W / 34)));
      for (let i = 0; i < n; i++) {
        const p = make();
        p.y = Math.random() * H;
        parts.push(p);
      }
    };
    const frame = (t) => {
      if (!running) return;
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.y -= p.vy;
        p.x += p.drift + Math.sin(t / 2600 + p.tw) * 0.12;
        if (p.y < -12 || p.x < -12 || p.x > W + 12) Object.assign(p, make());
        const flick = 0.6 + 0.4 * Math.sin(t / 900 + p.tw);
        const alpha = p.a * flick;
        const color = p.blood ? '140,18,38' : '222,192,132';
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 5);
        g.addColorStop(0, `rgba(${color},${alpha})`);
        g.addColorStop(1, `rgba(${color},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * 5, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(frame);
    };
    const start = () => { if (!raf) { running = true; raf = requestAnimationFrame(frame); } };
    const stop = () => { running = false; if (raf) { cancelAnimationFrame(raf); raf = 0; } };

    resize(); seed(); start();
    window.addEventListener('resize', () => { resize(); seed(); });
    document.addEventListener('visibilitychange', () => { document.hidden ? stop() : start(); });
  })();

  /* ── wiring ───────────────────────────────────────────────── */

  const LOADERS = {
    tweaks: () => loadTweaks(false),
    network: () => loadNetwork(false),
    chrome: () => loadChrome(false),
    footprint: () => { if (!F.fp.items.length) $('#fpQuery').focus(); }
  };

  $$('.nav-item').forEach((b) => {
    const v = b.dataset.view;
    // The rail collapses to icons below 1340px; give every tab a native tooltip.
    if (!b.title && b.getAttribute('aria-label')) b.title = b.getAttribute('aria-label');
    if (LOADERS[v]) b.addEventListener('click', () => LOADERS[v]());
  });
  window.addEventListener('hashchange', () => {
    const v = location.hash.slice(1);
    if (LOADERS[v]) LOADERS[v]();
  });
  $('#refreshBtn').addEventListener('click', () => {
    if (LOADERS[S.view]) LOADERS[S.view]();
  });

  // If the window opened straight onto a feature hash, app.js painted it before
  // this file patched VIEW_META. Repaint with the right heading, then load.
  const bootView = (window.__dexsBootHash || location.hash).slice(1);
  document.documentElement.setAttribute('data-fui-hash', window.__dexsBootHash || location.hash || '(none)');
  if (VIEWS[bootView]) {
    go(bootView);
    LOADERS[bootView]();
  }

  checkUpdate(false);
  document.documentElement.setAttribute('data-fui', 'ok');
  } catch (err) {
    // Surface a boot failure instead of dying silently: visible in the DOM and
    // in the shell's WebView console. The rest of the app keeps running.
    document.documentElement.setAttribute('data-fui-error', String((err && err.stack) || err));
    if (window.console) console.error('[features-ui]', err);
  }
})();
