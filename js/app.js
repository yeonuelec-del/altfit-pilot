// 파일럿 진행 흐름: 연구자가 없어도 참여자가 처음부터 끝까지 혼자 진행
(function () {
  const C = window.PILOT_CONFIG;
  const esc = window.Survey.esc;
  const KEY = 'altfit_pilot_state';
  const $app = document.getElementById('app');
  const $progress = document.getElementById('progress');

  const STEPS = [
    { id: 'welcome', label: '시작' },
    { id: 'part1', label: '배경 설문' },
    { id: 'introAlt', label: '대체 텍스트란?' },
    { id: 'introTool', label: 'AltFit 소개' },
    { id: 'tutorial', label: '사용법 익히기' },
    { id: 'brief', label: '본 과제 안내' },
    { id: 'task1', label: '과제① 검토' },
    { id: 'part2', label: '설문' },
    { id: 'task2', label: '과제② 리포트' },
    { id: 'part3', label: '설문' },
    { id: 'part4', label: '최종 설문' },
    { id: 'done', label: '완료' }
  ];

  const SITE_BASE = new URL('sites/', location.href).href;
  const TUTORIAL_URLS = [SITE_BASE + 'tutorial/index.html'];
  const MAIN_URLS = ['index.html', 'program.html', 'guide.html'].map((f) => SITE_BASE + 'hanbit/' + f);
  // 파일럿에서는 점검 대상을 고정 (주소 입력·복사 과정 없음)
  const TUTORIAL_TARGET = {
    site: '새솔문화센터 (연습용 가상 사이트)',
    note: '연습에서는 아래 사이트를 점검합니다. 대상이 정해져 있으니 [수집·판정 시작]만 누르면 됩니다.',
    pages: [{ name: '홈', url: TUTORIAL_URLS[0] }]
  };
  const MAIN_TARGET = {
    site: '한빛시립도서관 (가상 사이트)',
    note: '이번 과제에서는 아래 3개 페이지를 점검합니다. 대상이 정해져 있으니 주소를 입력할 필요 없이 [수집·판정 시작]만 누르면 됩니다.',
    pages: [{ name: '홈', url: MAIN_URLS[0] }, { name: '프로그램', url: MAIN_URLS[1] }, { name: '이용안내', url: MAIN_URLS[2] }]
  };

  // ---------- 상태 ----------
  const params = new URLSearchParams(location.search);
  if (params.get('reset') === '1') { localStorage.removeItem(KEY); history.replaceState(null, '', location.pathname); }

  function newPid() {
    const d = new Date();
    const ymd = `${d.getFullYear() % 100}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `P${ymd}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  }

  let S;
  try { S = JSON.parse(localStorage.getItem(KEY)); } catch { S = null; }
  if (!S || S.version !== C.VERSION) {
    S = {
      version: C.VERSION, pid: params.get('pid') || newPid(), step: 0, startedAt: new Date().toISOString(),
      answers: {}, timings: {}, events: [], tools: { tutorial: null, main: null }, tutorialDone: {}, submitted: false,
      env: {
        ua: navigator.userAgent, screen: `${screen.width}x${screen.height}`, viewport: `${innerWidth}x${innerHeight}`,
        aiMode: C.APPS_SCRIPT_URL ? C.AI_MODE : 'preset', server: !!C.APPS_SCRIPT_URL
      }
    };
  }
  let saveT = null;
  function persist() { clearTimeout(saveT); saveT = setTimeout(() => localStorage.setItem(KEY, JSON.stringify(S)), 150); }
  function persistNow() { clearTimeout(saveT); localStorage.setItem(KEY, JSON.stringify(S)); }

  function logEvent(type, data) {
    S.events.push({ t: new Date().toISOString(), step: STEPS[S.step].id, type, data });
    if (S.events.length > 3000) S.events.shift();
    persist();
  }

  // ---------- 진행 표시 ----------
  function renderProgress() {
    const cur = S.step;
    $progress.innerHTML = `<ol>${STEPS.map((s, i) => `<li class="${i < cur ? 'past' : i === cur ? 'now' : ''}">${esc(s.label)}</li>`).join('')}</ol>
      <div class="pid">참여 번호 <b>${esc(S.pid)}</b></div>`;
  }

  function enterStep() {
    if (activeCoach) activeCoach.destroy();
    document.querySelectorAll('.af-modal').forEach((m) => m.remove());
    const id = STEPS[S.step].id;
    S.timings[id] = S.timings[id] || {};
    if (!S.timings[id].start) S.timings[id].start = Date.now();
    persistNow();
    renderProgress();
    window.scrollTo(0, 0);
    document.body.dataset.step = id;
    VIEWS[id]();
  }

  async function next() {
    const id = STEPS[S.step].id;
    S.timings[id].end = Date.now();
    logEvent('step_complete', { step: id });
    S.step = Math.min(S.step + 1, STEPS.length - 1);
    persistNow();
    // 단계별 중간 저장 (이탈자 데이터 확보용, 작은 크기)
    if (id !== 'part4') window.API.save(S.pid, 'progress:' + id, { answers: S.answers, timings: S.timings, env: S.env }).catch(() => {});
    enterStep();
  }

  function footerNav(label = '다음', opts = {}) {
    return `<div class="nav-foot">${opts.note ? `<span class="muted">${opts.note}</span>` : '<span></span>'}<button class="btn primary lg" id="nextBtn" ${opts.disabled ? 'disabled' : ''}>${label}</button></div>`;
  }

  // ---------- 순서대로 나타나는 안내 화면 ----------
  // 블록을 하나씩 띄우고, 마지막 블록이 나온 뒤에 [다음] 버튼을 켭니다.
  function revealView(blocks, btnLabel, gap = 1300) {
    const reduce = false; // 움직임 줄이기 설정이어도 순서대로 보여 줌 (CSS에서 이동 없는 페이드로 처리)
    $app.innerHTML = `<div class="page narrow reveal-page">
      ${blocks.map((b) => `<div class="rv-wrap">${b}</div>`).join('')}
      <div class="nav-foot"><a href="#" class="muted small" id="showAll">한 번에 보기</a>
        <button class="btn primary lg" id="nextBtn" disabled>${btnLabel}</button></div>
    </div>`;
    // 순서: 블록 단위, 단 블록 안에 .rv-seq가 있으면 그 항목들을 하나씩
    const seq = [];
    document.querySelectorAll('.rv-wrap').forEach((w) => {
      const inner = w.querySelectorAll('.rv-seq');
      if (inner.length) seq.push(...inner); else seq.push(w);
    });
    seq.forEach((el, i) => { el.classList.add('rv'); el.style.setProperty('--d', `${reduce ? 0 : 200 + i * gap}ms`); });
    const btn = document.getElementById('nextBtn');
    const total = reduce ? 0 : 200 + (seq.length - 1) * gap + 700;
    let t = setTimeout(() => { btn.disabled = false; }, total);
    // 아래쪽 블록이 나타날 때 화면 밖이면 살짝 따라 내려감
    const rvs = seq;
    rvs.forEach((el) => el.addEventListener('animationstart', () => {
      const r = el.getBoundingClientRect();
      if (r.bottom > innerHeight - 20) window.scrollBy({ top: r.bottom - innerHeight + 90, behavior: 'smooth' });
    }));
    document.getElementById('showAll').onclick = (e) => {
      e.preventDefault();
      rvs.forEach((el) => el.classList.add('now'));
      clearTimeout(t); btn.disabled = false;
      logEvent('intro_show_all', { step: STEPS[S.step].id });
    };
    btn.onclick = next;
  }

  // ---------- 설문 화면 공통 ----------
  function surveyView(key, btnLabel = '다음') {
    const def = window.SURVEYS[key];
    $app.innerHTML = `<div class="page narrow"><div id="sv"></div>${footerNav(btnLabel)}<div class="err-msg" id="err"></div></div>`;
    const sv = document.getElementById('sv');
    window.Survey.render(sv, def, S.answers);
    sv.addEventListener('change', persist);
    sv.addEventListener('input', persist);
    document.getElementById('nextBtn').onclick = () => {
      const miss = window.Survey.validate(sv, def, S.answers);
      const err = document.getElementById('err');
      if (miss.length) { err.textContent = `응답하지 않은 필수 문항이 ${miss.length}개 있습니다. 빨간색으로 표시된 곳을 확인해 주세요.`; return; }
      err.textContent = '';
      persistNow();
      if (key === 'part4') finish(); else next();
    };
  }

  // ---------- 도구 생성 ----------
  function makeTool(root, which, extra) {
    const { onEvent: viewHandler, ...rest } = extra;
    return new window.AltFitTool(root, Object.assign({}, rest, {
      pid: S.pid,
      initialState: S.tools[which],
      allowedPrefix: which === 'tutorial' ? SITE_BASE + 'tutorial/' : SITE_BASE + 'hanbit/',
      onState: (st) => { S.tools[which] = st; persist(); },
      onEvent: (type, data) => { logEvent(`${which}:${type}`, data); viewHandler && viewHandler(type, data); }
    }));
  }

  // ---------- 코치마크 (튜토리얼: 화면을 밝혀 짚고 말풍선으로 안내) ----------
  let activeCoach = null;

  // 페이지 화면(iframe) 안의 판정 상자를 바깥 화면 좌표로 변환
  function frameBoxRect(id) {
    const f = document.querySelector('.bw-view iframe');
    if (!f) return null;
    let doc; try { doc = f.contentDocument; } catch { return null; }
    const b = doc && doc.querySelector(`[data-af-id="${id}"]`);
    if (!b) return null;
    const fr = f.getBoundingClientRect();
    const s = fr.width / f.offsetWidth || 1;
    const br = b.getBoundingClientRect();
    const vr = f.parentElement.getBoundingClientRect();
    const left = Math.max(vr.left, fr.left + br.left * s), top = Math.max(vr.top, fr.top + br.top * s);
    const right = Math.min(vr.right, fr.left + br.right * s), bottom = Math.min(vr.bottom, fr.top + br.bottom * s);
    if (right - left < 4 || bottom - top < 4) return null;
    return { left, top, width: right - left, height: bottom - top };
  }

  function createCoach(resolve) {
    if (activeCoach) activeCoach.destroy();
    const spot = document.createElement('div'); spot.className = 'coach-spot';
    const bub = document.createElement('div'); bub.className = 'coach-bubble';
    bub.setAttribute('role', 'status'); bub.setAttribute('aria-live', 'polite');
    document.body.append(spot, bub);
    let hidden = false, raf = 0, lastKey = null;
    const api = {
      onAction: null,
      toggle() { hidden = !hidden; lastKey = null; return hidden; },
      destroy() { cancelAnimationFrame(raf); spot.remove(); bub.remove(); if (activeCoach === api) activeCoach = null; }
    };
    bub.addEventListener('click', (e) => { const b = e.target.closest('[data-coach]'); if (b && api.onAction) api.onAction(b.dataset.coach); });

    const unionRect = (els) => {
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const el of els || []) {
        if (!el) continue;
        const x = el.getBoundingClientRect();
        if (!x.width && !x.height) continue;
        l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom);
      }
      return l === Infinity ? null : { left: l, top: t, width: r - l, height: b - t };
    };
    // 대상이 스크롤 영역(목록·검토 패널) 밖에 있으면 그 영역만 스크롤해서 보이게
    const ensureVisible = (el) => {
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight) {
          const pr = p.getBoundingClientRect(), er = el.getBoundingClientRect();
          if (er.top < pr.top + 8 || er.bottom > pr.bottom - 8) p.scrollTo({ top: p.scrollTop + er.top - pr.top - 16, behavior: 'smooth' });
          break;
        }
      }
      const er = el.getBoundingClientRect();
      if (er.top < 70) window.scrollBy({ top: er.top - 90, behavior: 'smooth' });
      else if (er.bottom > innerHeight - 10) window.scrollBy({ top: Math.min(er.bottom - innerHeight + 30, er.top - 90), behavior: 'smooth' });
    };

    const place = (r, pref) => {
      const bw = bub.offsetWidth, bh = bub.offsetHeight, m = 16, W = innerWidth, H = innerHeight;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const c = {
        bottom: { left: cx - bw / 2, top: r.top + r.height + m },
        top: { left: cx - bw / 2, top: r.top - bh - m },
        right: { left: r.left + r.width + m, top: cy - bh / 2 },
        left: { left: r.left - bw - m, top: cy - bh / 2 }
      };
      const fits = (p) => p.left >= 8 && p.left + bw <= W - 8 && p.top >= 8 && p.top + bh <= H - 8;
      const fitsMain = (side, p) => side === 'bottom' ? p.top + bh <= H - 8 : side === 'top' ? p.top >= 8 : side === 'right' ? p.left + bw <= W - 8 : p.left >= 8;
      const order = [pref, 'bottom', 'top', 'right', 'left'].filter(Boolean);
      let side = order.find((s) => fits(c[s])) || order.find((s) => fitsMain(s, c[s])) || 'bottom';
      const p = { ...c[side] };
      p.left = Math.min(Math.max(8, p.left), W - bw - 8);
      p.top = Math.min(Math.max(8, p.top), H - bh - 8);
      bub.dataset.side = side;
      bub.style.left = p.left + 'px'; bub.style.top = p.top + 'px';
      bub.style.setProperty('--ax', Math.min(Math.max(16, cx - p.left), bw - 16) + 'px');
      bub.style.setProperty('--ay', Math.min(Math.max(16, cy - p.top), bh - 16) + 'px');
    };

    const hide = () => { spot.style.opacity = 0; bub.style.opacity = 0; bub.style.pointerEvents = 'none'; };
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const st = hidden ? null : resolve();
      if (!st) return hide();
      if (st.key !== lastKey) {
        lastKey = st.key;
        bub.innerHTML = `${st.stepNo ? `<div class="cb-step">${st.stepNo}</div>` : ''}<div class="cb-title">${st.title}</div><div class="cb-body">${st.html}</div>`;
        const se = st.scrollTo || (st.els || []).find(Boolean);
        if (se) ensureVisible(se);
      }
      const raw = st.rect || unionRect(st.els);
      if (!raw) return hide();
      // 화면 밖으로 넘치는 부분은 잘라서 계산 (긴 패널일 때 말풍선이 엉뚱한 곳에 붙지 않게)
      const L = Math.max(raw.left, 4), T = Math.max(raw.top, 4);
      const R = Math.min(raw.left + raw.width, innerWidth - 4), B = Math.min(raw.top + raw.height, innerHeight - 4);
      if (R - L < 4 || B - T < 4) return hide();
      const r = { left: L, top: T, width: R - L, height: B - T };
      const pad = 6;
      spot.style.opacity = 1;
      spot.style.left = (r.left - pad) + 'px'; spot.style.top = (r.top - pad) + 'px';
      spot.style.width = (r.width + pad * 2) + 'px'; spot.style.height = (r.height + pad * 2) + 'px';
      bub.style.opacity = 1; bub.style.pointerEvents = 'auto';
      place(r, st.place);
    };
    raf = requestAnimationFrame(frame);
    activeCoach = api;
    return api;
  }

  function copyText(text, btn) {
    const done = () => { const o = btn.textContent; btn.textContent = '복사됨 ✓'; setTimeout(() => (btn.textContent = o), 1500); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch { /* ignore */ }
    ta.remove();
  }

  // ================= 화면들 =================
  const VIEWS = {
    welcome() {
      const small = innerWidth < 1000;
      $app.innerHTML = `<div class="page narrow">
        <div class="hero">
          <div class="kicker">파일럿 테스트</div>
          <h1>AltFit 사용성 파일럿 테스트</h1>
          <p class="lead">AI가 이미지 대체 텍스트의 적절성을 판정하고 점검 리포트 초안을 만들어 주는 도구 <b>AltFit</b>을 직접 써 보고 의견을 들려주세요.</p>
        </div>
        ${small ? `<div class="callout warn">화면이 좁습니다. <b>PC(노트북) 브라우저</b>에서 창을 넓게 열고 진행해 주세요.</div>` : ''}
        <div class="card">
          <h3>진행 순서 (약 10~15분)</h3>
          <ol class="flow">
            <li><b>배경 설문</b> <span class="muted">약 1분</span></li>
            <li><b>개념 안내와 사용법 익히기</b> — 짧은 연습 사이트로 도구 사용법을 익힙니다 <span class="muted">약 3분</span></li>
            <li><b>본 과제</b> — 가상 도서관 사이트 3페이지의 대체 텍스트를 점검하고 리포트를 만듭니다 <span class="muted">약 5~7분</span></li>
            <li><b>사용 후 설문</b> <span class="muted">약 3~4분</span></li>
          </ol>
          <p class="muted small">진행 상황은 이 브라우저에 자동 저장되므로, 새로고침하거나 창을 닫았다가 다시 열어도 이어서 할 수 있습니다.</p>
        </div>
        <div class="card">
          <h3>연구 참여 안내</h3>
          <ul class="plain">
            <li>이 테스트는 <b>도구를 평가</b>하는 것이며, 참여자의 능력을 평가하지 않습니다. 정답은 없습니다.</li>
            <li>설문 응답과 도구 사용 기록(클릭한 항목, 승인·수정 여부, 소요 시간)이 저장됩니다. <b>이름·연락처 등 개인 식별 정보는 수집하지 않습니다.</b></li>
            <li>수집한 정보는 수업 프로젝트의 연구 목적으로만 사용합니다.</li>
            <li>언제든 창을 닫아 참여를 중단할 수 있으며, 불이익은 없습니다.</li>
          </ul>
          <label class="consent"><input type="checkbox" id="agree" ${S.consent ? 'checked' : ''}> 위 내용을 이해했으며 참여에 동의합니다.</label>
        </div>
        ${footerNav('동의하고 시작하기', { disabled: !S.consent, note: `참여 번호: ${esc(S.pid)}` })}
      </div>`;
      const agree = document.getElementById('agree'); const btn = document.getElementById('nextBtn');
      agree.onchange = () => { btn.disabled = !agree.checked; };
      btn.onclick = () => { S.consent = { agreed: true, at: new Date().toISOString() }; next(); };
    },

    part1() { surveyView('part1'); },

    // 개념 안내 ①: 그림으로 보는 대체 텍스트
    introAlt() {
      const IMG = 'sites/hanbit/img/';
      const blocks = [
        `<h2>잠깐, 대체 텍스트란?</h2>
         <p class="lead-sm">시각장애인은 화면을 <b>스크린리더</b>가 읽어 주는 소리로 이용합니다. 이미지는 소리로 읽을 수 없어서, HTML의 <code>alt</code> 속성에 적힌 <b>대체 텍스트</b>를 대신 읽어 줍니다.</p>`,
        `<div class="seeing">
           <div class="who"><span class="who-ic">👀</span><b>눈으로 보는 사람</b><span class="muted small">배너를 보면 무슨 행사인지 바로 압니다.</span></div>
           <img src="${IMG}banner-marathon.svg" alt="" class="demo-banner">
         </div>`,
        `<div class="who hear"><span class="who-ic">🔊</span><b>스크린리더로 듣는 사람</b><span class="muted small">같은 배너가 alt에 따라 이렇게 들립니다.</span></div>`,
        `<div class="hear-row bad">
           <img src="${IMG}banner-marathon.svg" alt="" class="hear-thumb">
           <div class="hear-body"><div class="hear-h">alt가 없으면</div><code>&lt;img src="banner.png"&gt;</code>
             <div class="speech">“banner 점 png, 이미지”</div><p>무슨 내용인지 전혀 알 수 없어요.</p></div></div>`,
        `<div class="hear-row warn">
           <img src="${IMG}banner-marathon.svg" alt="" class="hear-thumb">
           <div class="hear-body"><div class="hear-h">있어도 부족하면</div><code>&lt;img alt="배너"&gt;</code>
             <div class="speech">“배너, 링크”</div><p>행사 이름도 날짜도 알 수 없어요. <b>기존 자동 점검 도구는 alt가 “있기만 하면” 통과시켜서 이런 경우를 걸러내지 못합니다.</b></p></div></div>`,
        `<div class="hear-row ok">
           <img src="${IMG}banner-marathon.svg" alt="" class="hear-thumb">
           <div class="hear-body"><div class="hear-h">적절하면</div><code>&lt;img alt="2026 겨울 독서 마라톤 참가 신청, 12월 1일~31일"&gt;</code>
             <div class="speech">“2026 겨울 독서 마라톤 참가 신청, 12월 1일부터 31일, 링크”</div><p>눈으로 보는 사람과 같은 정보를 얻어요.</p></div></div>`,
        `<div class="card">
           <h3>이미지 종류별로 alt를 쓰는 기준 <span class="muted small">KWCAG 2.2 · 5.1.1 적절한 대체 텍스트 제공</span></h3>
           <div class="kinds">
             <div class="kind"><div class="kind-img"><img src="${IMG}poster-picturebook.svg" alt=""></div><b>정보 이미지</b>
               <p>이미지가 전하는 <b>내용</b>을 씁니다. 글자는 그대로, 그래프·지도는 핵심 수치·위치를.</p><code>alt="그림책 읽기 교실, 매주 토요일 오전 10시…"</code></div>
             <div class="kind"><div class="kind-img"><span class="fake-btn"><img src="${IMG}icon-search.svg" alt=""></span></div><b>링크·버튼 이미지</b>
               <p>눌렀을 때의 <b>기능이나 이동할 곳</b>을 씁니다.</p><code>alt="검색"</code></div>
             <div class="kind"><div class="kind-img"><img src="${IMG}divider.svg" alt=""></div><b>장식 이미지</b>
               <p>전할 정보가 없으면 <b>비워 둬서</b> 스크린리더가 건너뛰게 합니다.</p><code>alt=""</code></div>
           </div>
         </div>`
      ];
      revealView(blocks, 'AltFit 소개로');
    },

    // 개념 안내 ②: AltFit의 흐름과 판정 구분
    introTool() {
      const IMG = 'sites/hanbit/img/';
      const blocks = [
        `<h2>AltFit이 하는 일</h2>
         <p class="lead-sm">자동 점검 도구가 판단하지 못하던 <b>“alt가 이미지에 맞는가”</b>를 AI가 먼저 판정하고, 사람이 확정한 결과를 리포트로 정리합니다.</p>`,
        `<div class="flow4">
           <div class="f4 rv-seq"><div class="f4-n">1</div><b>수집</b><div class="f4-mock"><div class="m-url">…/index.html</div><div class="m-url">…/program.html</div><div class="m-thumbs"><img src="${IMG}logo.svg" alt=""><img src="${IMG}banner-marathon.svg" alt=""><img src="${IMG}chart-loans.svg" alt=""></div></div>
             <span>여러 페이지의 이미지와 현재 alt를 한 번에 모읍니다.</span></div>
           <div class="f4 rv-seq"><div class="f4-n">2</div><b>AI 판정</b><div class="f4-mock"><img src="${IMG}banner-marathon.svg" alt="" class="m-big"><span class="badge ai bad">AI 부적절</span><div class="m-line">근거: 행사명·기간이 alt에 없음</div></div>
             <span>AI가 이미지와 주변 문맥을 읽고 판정·근거·수정안을 제시합니다.</span></div>
           <div class="f4 rv-seq"><div class="f4-n">3</div><b>검토</b><div class="f4-mock"><div class="m-text">2026 겨울 독서 마라톤 참가 신청…✎</div><div class="m-choice"><span class="m-opt on">적용하기</span><span class="m-opt">다음 →</span></div></div>
             <span><b>여러분</b>이 AI 제안을 참고해 넣을 alt를 정하고 적용합니다.</span></div>
           <div class="f4 rv-seq"><div class="f4-n">4</div><b>리포트</b><div class="f4-mock"><div class="m-tiles"><i class="ok">3</i><i class="bad">11</i><i>21%</i></div><div class="m-line">페이지 · 위치 · 근거 · 수정안</div></div>
             <span>적용한 결과로 KWCAG 리포트 초안을 자동으로 만듭니다.</span></div>
         </div>`,
        `<div class="card">
           <h3>AI는 제안하고, 결정은 여러분이 합니다</h3>
           <div class="judge2">
             <div class="j2"><div class="j2-h">AI 판정 <span class="muted small">판정 · 근거 · 수정 제안</span></div>
               <div><span class="badge ai ok">AI 적절</span> <span class="badge ai bad">AI 부적절</span> <span class="badge ai warn">AI 확인 필요</span></div>
               <p><b>AI 확인 필요</b>는 “AI가 확신하지 못하니 사람이 직접 봐 달라”는 뜻이에요.</p></div>
             <div class="j2-arrow">→</div>
             <div class="j2 mine"><div class="j2-h">여러분이 적용한 alt <span class="muted small">이게 최종이에요</span></div>
               <p>칸에는 미리 값이 들어 있어요. AI 적절이면 <b>현재 alt</b>가, 그 외에는 <b>AI 제안</b>이 들어 있어요. 고쳐도 되고 그대로 둬도 돼요.</p>
               <p><span class="badge keep">유지</span> 현재 alt 그대로 적용 &nbsp; <span class="badge fix">수정</span> 바꿔서 적용</p></div>
           </div>
           <p class="muted small">리포트에는 적용한 내용에 따라 ‘유지(적합)’ 또는 ‘수정 필요(부적합)’로 자동 기록됩니다.</p>
         </div>`
      ];
      revealView(blocks, '사용법 익히러 가기');
    },

    tutorial() {
      const BANNER = 'tutorial/index.html#1', LOGO = 'tutorial/index.html#0';
      const done = S.tutorialDone;
      const KEYS = ['collected', 'select', 'edit', 'all', 'report', 'tour'];
      // 리포트 둘러보기 (말풍선의 [다음]으로 넘김)
      const TOUR = [
        { sel: () => [q('.rp-tiles')], place: 'bottom', title: '리포트 ① 요약',
          html: '점검한 이미지 중 <b>적합</b>(현재 alt 유지)과 <b>부적합</b>(수정 필요)의 개수, 그리고 <b>수정 전 준수율</b>이에요. 제안대로 고치면 모두 해결돼요.' },
        { sel: () => [q('.rp-todo')], place: 'bottom', title: '리포트 ② 고쳐야 할 곳',
          html: '사이트를 고칠 사람(개발팀·제작처)이 볼 목록이에요. <b>파일별로 몇 번째 줄</b>을 고치면 되는지 한눈에 보여 줘요.' },
        { sel: () => [q('.rp-table .rp-diff')?.closest('tr')], place: 'top', title: '리포트 ③ 상세 결과',
          html: '이미지마다 위치(파일·줄), 현재 alt, 판정, 근거와 함께 <b>수정 전(−)·수정 후(+) 코드</b>를 보여 줘요. 이대로 고치면 돼요.' },
        { sel: () => [q('[data-act=export-html]'), q('[data-act=export-csv]')], place: 'bottom', title: '리포트 ④ 내보내기',
          html: '리포트는 <b>HTML</b>이나 <b>엑셀(CSV)</b>로 내보내 팀에 공유할 수 있어요.' }
      ];
      if (typeof done.tourIdx !== 'number') done.tourIdx = 0;
      let tool = null;
      const q = (s) => document.querySelector(s);
      const byKey = (k) => tool && tool.s.items.find((x) => x.key === k);
      const cardOf = (it) => it && q(`.af-card[data-id="${it.id}"]`);

      // 단계마다 "지금 밝힐 곳 + 말풍선 내용"을 현재 화면 상태에서 계산
      const STEPS = {
        collected: () => {
          const btn = q('[data-act=collect]');
          if (!btn) return null;
          return { key: 'collect', els: [q('.target-box'), btn], place: 'bottom', title: '수집하기',
            html: '점검할 연습용 사이트가 정해져 있어요. <b>[수집·판정 시작]</b>을 누르면 페이지의 이미지와 현재 alt를 모은 뒤 AI가 판정합니다.' };
        },
        select: () => {
          const it = byKey(BANNER);
          if (!it || it.ai.status !== 'done') return { key: 'wait', els: [q('[data-region=page]')], place: 'right', title: '판정을 기다리는 중',
            html: '<span class="spin"></span> AI가 이미지를 판정하고 있어요. 잠시만 기다려 주세요.' };
          const rect = frameBoxRect(it.id);
          return { key: 'pick', rect, els: rect ? null : [cardOf(it)], place: 'right', title: '페이지 위에서 이미지 고르기',
            html: '가운데는 <b>실제 웹페이지 화면</b>이에요. 이미지마다 AI 판정 색 테두리가 붙어 있어요.<br>이 <b>공연 배너</b>를 직접 눌러 보세요.' };
        },
        edit: () => {
          const it = byKey(BANNER);
          if (tool.s.currentId !== it.id) return { key: 'reselect', els: [cardOf(it)], place: 'right', title: '공연 배너 다시 고르기',
            html: '공연 배너를 다시 선택해 주세요. (목록 카드나 페이지 위 배너를 누르면 됩니다)' };
          return { key: 'edit', els: [q('.af-ai'), q('.af-form'), q('.af-form-actions')], scrollTo: q('.af-ai'), place: 'left', title: '고쳐서 적용하기',
            html: 'AI의 <b>근거</b>를 읽어 보세요. 아래 <b>적용할 대체 텍스트</b> 칸에는 AI 제안이 들어 있어요.<br><br>문장을 원하는 대로 조금 고쳐 보세요. 바로 아래에서 <b>코드의 수정 전(−)·수정 후(+)</b>가 함께 바뀌어요. 다 됐으면 <b>[적용하기]</b>를 누르세요.' };
        },
        all: () => {
          const it = byKey(LOGO);
          if (tool.s.currentId !== it.id) return { key: 'go-next', els: [q('[data-act=next]')], place: 'left', title: '다음 이미지로',
            html: '적용됐어요! <b>[다음 →]</b>을 누르면 아직 적용하지 않은 다음 이미지로 넘어가요.' };
          return { key: 'apply-logo', els: [q('.af-form'), q('.af-form-actions')], scrollTo: q('.af-form'), place: 'left', title: '그대로 적용하기',
            html: '로고는 AI가 ‘적절’로 봐서 <b>현재 alt(“새솔문화센터”)가 그대로</b> 들어가 있어요. 맞다면 <b>[적용하기]</b>를 누르세요.<br><span class="muted small">현재 alt 그대로 적용하면 리포트에 ‘유지’로 기록돼요.</span>' };
        },
        report: () => {
          if (tool.s.stage !== 'report') return { key: 'to-report', els: [q('.af-form-actions [data-act=to-report]') || q('[data-act=to-report]')], place: 'left', title: '리포트 단계로',
            html: '모든 이미지에 적용했어요. <b>[검토 완료 · 리포트 단계로]</b>를 누르세요.' };
          return { key: 'generate', els: [q('[data-act=generate]')], place: 'bottom', title: '리포트 만들기',
            html: '<b>[리포트 생성]</b>을 누르면 적용한 결과로 리포트 초안이 만들어집니다.' };
        },
        tour: () => {
          const i = Math.min(done.tourIdx, TOUR.length - 1);
          const t = TOUR[i];
          const last = i === TOUR.length - 1;
          return { key: 'tour' + i, els: t.sel(), place: t.place, title: t.title,
            html: `${t.html}<div class="cb-foot"><span class="muted small">${i + 1} / ${TOUR.length}</span><button class="btn small primary" data-coach="tour-next">${last ? '다 봤어요' : '다음'}</button></div>` };
        },
        finish: () => ({ key: 'finish', els: [q('#nextBtn')], place: 'bottom', title: '연습 완료!',
          html: '사용법을 모두 익혔어요. <b>[본 과제 안내로 →]</b>를 누르세요.' })
      };
      const curKey = () => KEYS.find((k) => !done[k]) || 'finish';

      $app.innerHTML = `<div class="page wide">
        <div class="tut-bar">
          <b>사용법 익히기</b>
          <span class="muted small">연습용 사이트(새솔문화센터, 이미지 2개) · 연습에서는 미리 준비된 예시 판정이 나와요</span>
          <span class="grow"></span>
          <span class="tut-dots" id="tutDots"></span>
          <button class="btn small ghost" id="coachToggle">안내 숨기기</button>
          <button class="btn primary" id="nextBtn" disabled>본 과제 안내로 →</button>
        </div>
        <div id="toolRoot" class="tool-root"></div>
      </div>`;
      const nextBtn = document.getElementById('nextBtn');
      nextBtn.onclick = next;

      function renderBar() {
        const ck = curKey();
        const idx = ck === 'finish' ? KEYS.length : KEYS.indexOf(ck);
        document.getElementById('tutDots').innerHTML = KEYS.map((k, i) => `<i class="${done[k] ? 'done' : i === idx ? 'now' : ''}"></i>`).join('') + `<span>${Math.min(idx + 1, KEYS.length)}/${KEYS.length}</span>`;
        nextBtn.disabled = ck !== 'finish';
      }
      function mark(k) { if (!done[k]) { done[k] = true; persist(); renderBar(); } }

      const coach = createCoach(() => {
        const ck = curKey();
        const st = STEPS[ck]();
        if (st) st.stepNo = ck === 'finish' ? null : `${KEYS.indexOf(ck) + 1} / ${KEYS.length}`;
        return st;
      });
      coach.onAction = (act) => {
        if (act === 'tour-next') {
          logEvent('tutorial:report_tour', { step: done.tourIdx + 1 });
          if (done.tourIdx < TOUR.length - 1) { done.tourIdx++; persist(); }
          else mark('tour');
          return;
        }
        if (act === 'fill') {
          const ta = q('[data-field=urls]');
          if (ta) { ta.value = TUTORIAL_URLS.join('\n'); ta.dispatchEvent(new Event('input', { bubbles: true })); }
        }
      };
      const toggle = document.getElementById('coachToggle');
      toggle.onclick = () => { const h = coach.toggle(); toggle.textContent = h ? '안내 보기' : '안내 숨기기'; logEvent('tutorial:coach_toggle', { hidden: h }); };

      tool = makeTool(document.getElementById('toolRoot'), 'tutorial', {
        mode: 'tutorial', aiMode: 'preset', gateReport: false, concurrency: 2, fixedTarget: TUTORIAL_TARGET,
        onEvent: (type, data) => {
          if (type === 'collected') mark('collected');
          if (type === 'select' && data.key === BANNER) mark('select');
          if (type === 'item_confirmed' && data.key === BANNER) { mark('select'); mark('edit'); }
          if (type === 'all_confirmed') { mark('select'); mark('edit'); mark('all'); }
          if (type === 'report_generated') { KEYS.filter((k) => k !== 'tour').forEach((k) => (done[k] = true)); done.tourIdx = 0; persist(); renderBar(); }
        }
      });
      renderBar();
    },

    brief() {
      $app.innerHTML = `<div class="page narrow">
        <h2>본 과제 안내</h2>
        <div class="card scenario">
          <div class="kicker">상황</div>
          <p><b>‘한빛시립도서관’</b>(가상) 사이트 3개 페이지의 <b>이미지 대체 텍스트를 점검</b>하게 되었습니다. 점검 결과를 리포트로 정리해 사이트를 고칠 사람(개발팀·제작처)에게 전달해야 합니다. 평소 직무에 맞게 <b>사이트 개발자</b>나 <b>점검 담당자</b>라고 생각하고 진행해 주세요.</p>
        </div>
        <div class="card">
          <h3>할 일</h3>
          <ol class="flow">
            <li><b>과제① 수집·판정·검토</b> — AltFit에서 <b>[수집·판정 시작]</b>을 누른 뒤, <b>모든 이미지</b>마다 AI 판정을 참고해 넣을 alt를 정하고 <b>[적용하기]</b>를 누르세요. 다음 이미지로는 <b>[다음 →]</b>으로 넘어갑니다.</li>
            <li>검토를 마치면 짧은 설문이 나옵니다.</li>
            <li><b>과제② 리포트</b> — 리포트를 생성해 내용을 확인하고 <b>[리포트 확인 완료]</b>를 누르세요.</li>
          </ol>
          <div class="target-box"><div class="target-site">점검 대상 · ${esc(MAIN_TARGET.site)} <span class="badge ai ok">고정</span></div>
            <p class="muted small" style="margin:0">홈 · 프로그램 · 이용안내 3개 페이지가 점검 대상으로 정해져 있어요. 주소를 입력하거나 복사할 필요가 없습니다.</p></div>
          <ul class="plain small">
            <li>수집하면 AI가 이미지를 차례로 판정합니다. 판정이 끝난 이미지부터 검토할 수 있습니다.</li>
            <li>AI의 판정과 제안을 참고해 넣을 alt를 정하세요. 제안 문장은 원하는 대로 다듬어도 됩니다.</li>
            <li>시간 제한은 없습니다. 다만 실제 업무처럼 너무 오래 고민하지 않아도 됩니다.</li>
          </ul>
        </div>
        ${footerNav('과제① 시작하기')}
      </div>`;
      document.getElementById('nextBtn').onclick = next;
    },

    task1() {
      $app.innerHTML = `<div class="page wide">
        <div class="taskbar"><div><b>과제① 수집·판정·검토</b> <span class="muted">이미지마다 alt를 정해 [적용하기] → [다음 →]. 모두 적용하면 [검토 완료 · 리포트 단계로]를 누르세요.</span></div></div>
        <div id="toolRoot" class="tool-root"></div>
      </div>`;
      // 과제①에서는 리포트 단계를 열지 않음 (이전에 리포트까지 간 상태가 저장돼 있어도 검토 단계로)
      const m = S.tools.main;
      if (m) { m.reportUnlocked = false; m.report = null; if (m.stage === 'report') m.stage = m.items?.length ? 'review' : 'input'; }
      makeTool(document.getElementById('toolRoot'), 'main', {
        mode: 'main', aiMode: C.AI_MODE, gateReport: true, concurrency: C.AI_CONCURRENCY, fixedTarget: MAIN_TARGET,
        onEvent: (type) => { if (type === 'request_report') next(); }
      });
    },

    part2() { surveyView('part2', '과제② 리포트로'); },

    task2() {
      $app.innerHTML = `<div class="page wide">
        <div class="taskbar"><div><b>과제② 리포트</b> <span class="muted">[리포트 생성]을 누르고, 내용을 확인한 뒤 [리포트 확인 완료]를 누르세요. 필요하면 내보내기도 눌러 보세요.</span></div></div>
        <div id="toolRoot" class="tool-root"></div>
      </div>`;
      const tool = makeTool(document.getElementById('toolRoot'), 'main', {
        mode: 'main', aiMode: C.AI_MODE, gateReport: true, concurrency: C.AI_CONCURRENCY,
        onEvent: (type) => { if (type === 'report_done') next(); if (type === 'request_report') tool.unlockReport(); }
      });
      if (!tool.s.reportUnlocked || tool.s.stage !== 'report') tool.unlockReport();
    },

    part3() { surveyView('part3'); },
    part4() { surveyView('part4', '제출하기'); },

    done() {
      const pending = window.API.pendingCount();
      const server = window.API.hasServer();
      $app.innerHTML = `<div class="page narrow center-page">
        <div class="done-icon">✓</div>
        <h2>참여해 주셔서 감사합니다!</h2>
        <p class="lead-sm">모든 과정을 마쳤습니다. 참여 번호 <b>${esc(S.pid)}</b></p>
        <div id="saveStatus" class="callout ${server && !pending ? 'ok' : 'warn'}">
          ${!server ? '로컬 테스트 모드입니다 (서버 미설정). 아래 버튼으로 응답 파일을 내려받으세요.'
            : pending ? `응답 전송 대기 중입니다 (${pending}건). 인터넷 연결을 확인한 뒤 [다시 전송]을 눌러 주세요. 창을 닫지 말아 주세요.`
            : '응답이 안전하게 저장되었습니다. 이제 창을 닫으셔도 됩니다.'}
        </div>
        <div class="row-center">
          ${server && pending ? '<button class="btn primary" id="retry">다시 전송</button>' : ''}
          <button class="btn ghost" id="dl">응답 파일 내려받기 (백업)</button>
        </div>
      </div>`;
      const r = document.getElementById('retry');
      if (r) r.onclick = async () => { r.disabled = true; r.textContent = '전송 중…'; await window.API.flush(); VIEWS.done(); };
      // 남은 게 있으면 3초마다 자동으로 다시 보내고, 다 보내지면 화면을 갱신
      if (server && pending) {
        const timer = setInterval(async () => {
          if (STEPS[S.step].id !== 'done') return clearInterval(timer);
          await window.API.flush();
          if (!window.API.pendingCount()) { clearInterval(timer); VIEWS.done(); }
        }, 3000);
      }
      document.getElementById('dl').onclick = () => {
        const blob = new Blob([JSON.stringify(buildFinal(), null, 2)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `altfit_${S.pid}.json`; a.click();
      };
    }
  };

  // ---------- 최종 데이터 ----------
  function buildFinal() {
    const a = S.answers;
    const sus = (() => {
      let sum = 0;
      for (let i = 1; i <= 10; i++) { const v = a['S' + i]; if (typeof v !== 'number') return null; sum += i % 2 ? v - 1 : 5 - v; }
      return sum * 2.5;
    })();
    const tlxVals = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((k) => a[k]);
    const tlx = tlxVals.every((v) => typeof v === 'number') ? Math.round((tlxVals.reduce((x, y) => x + y, 0) / 6) * 10) / 10 : null;
    const dur = (id) => (S.timings[id]?.start && S.timings[id]?.end ? S.timings[id].end - S.timings[id].start : null);

    const main = S.tools.main || { items: [], pages: [] };
    const items = (main.items || []).map((it) => ({
      key: it.key, page: main.pages[it.pageIdx]?.path, imgIndex: it.imgIndex, line: it.loc?.startLine || '', src: it.src.replace(SITE_BASE, ''),
      alt: it.altAttr === 'missing' ? null : it.alt, altAttr: it.altAttr, rule: it.rule.level, ruleMsg: it.rule.msg,
      aiVerdict: it.ai.verdict, aiRole: it.ai.role, aiSuggested: it.ai.suggested, aiReason: it.ai.reason, aiSource: it.ai.source, suggestSource: it.ai.suggestSource || '', aiLatencyMs: it.ai.latencyMs, aiError: it.ai.error || '',
      finalVerdict: it.review?.verdict, finalAlt: it.review?.alt, memo: it.review?.memo || '', action: it.review?.action,
      agreeWithAI: it.review?.agreeWithAI ?? '', altChanged: !!it.review?.altChanged,
      dwellMs: it.review?.dwellMs || 0, views: it.review?.views || 0, pickedOnPage: it.review?.pickedOnPage || 0, confirmCount: it.review?.confirmCount || 0
    }));
    const cnt = (f) => items.filter(f).length;
    const evCount = (type) => S.events.filter((e) => e.type === type).length;

    return {
      pid: S.pid, version: S.version, startedAt: S.startedAt, finishedAt: new Date().toISOString(), env: S.env,
      answers: a,
      scores: {
        SUS: sus, TLX_raw: tlx,
        C1: a.C1, P4_1: a.P4_1, conf1_delta: (a.P4_1 ?? NaN) - (a.C1 ?? NaN),
        C2: a.C2, P4_2: a.P4_2, conf2_delta: (a.P4_2 ?? NaN) - (a.C2 ?? NaN)
      },
      timings: {
        total_ms: Object.values(S.timings).length ? Date.now() - new Date(S.startedAt).getTime() : null,
        part1_ms: dur('part1'), tutorial_ms: dur('tutorial'), task1_ms: dur('task1'), task2_ms: dur('task2'),
        part2_ms: dur('part2'), part3_ms: dur('part3'), part4_ms: dur('part4')
      },
      summary: {
        n_items: items.length,
        n_final_pass: cnt((i) => i.finalVerdict === '적합'), n_final_fail: cnt((i) => i.finalVerdict === '부적합'),
        n_approve: cnt((i) => i.action === 'approve'), n_edit: cnt((i) => i.action === 'edit'), n_bulk: cnt((i) => i.action === 'bulk_approve'),
        n_override: cnt((i) => i.action === 'override'), n_resolve: cnt((i) => i.action === 'resolve'),
        n_alt_changed: cnt((i) => i.altChanged),
        n_ai_live: cnt((i) => i.aiSource === 'live'), n_ai_preset: cnt((i) => i.aiSource === 'preset'),
        n_suggest_live: cnt((i) => i.suggestSource === 'live'), n_suggest_fallback: cnt((i) => i.suggestSource === 'fallback'),
        n_ai_fallback: cnt((i) => i.aiSource === 'fallback' || i.aiSource === 'error'),
        n_picked_on_page: cnt((i) => i.pickedOnPage > 0),
        select_via_page: S.events.filter((e) => e.type === 'main:select' && e.data.via === 'page').length,
        select_via_list: S.events.filter((e) => e.type === 'main:select' && e.data.via === 'list').length,
        page_switches: evCount('main:view_page'),
        export_html: S.events.filter((e) => e.type === 'main:export' && e.data.format === 'html').length,
        export_csv: S.events.filter((e) => e.type === 'main:export' && e.data.format === 'csv').length,
        filter_clicks: evCount('main:filter')
      },
      items,
      events: S.events
    };
  }

  async function finish() {
    const btn = document.getElementById('nextBtn');
    if (btn) { btn.disabled = true; btn.textContent = '제출 중…'; }
    // 제출 대기 안내 (화면 전체를 덮어 중복 클릭 방지)
    const ov = document.createElement('div');
    ov.className = 'submit-overlay';
    ov.setAttribute('role', 'alertdialog'); ov.setAttribute('aria-live', 'assertive');
    ov.innerHTML = `<div class="submit-box"><span class="spin lg"></span>
      <h3>응답을 제출하고 있어요</h3>
      <p>완료 화면이 뜰 때까지 잠시 기다려 주세요!<br><span class="muted small">창을 닫거나 새로고침하지 말아 주세요.</span></p>
      <div class="submit-count muted small" id="submitCount"></div></div>`;
    document.body.appendChild(ov);
    const cnt = ov.querySelector('#submitCount');
    S.timings.part4.end = Date.now();
    const final = buildFinal();
    S.submitted = true;
    persistNow();
    const shownAt = Date.now();
    await window.API.save(S.pid, 'final', final).catch(() => {});
    // 앞선 단계 저장이 아직 전송 중일 수 있으니, 대기열이 빌 때까지 최대 30초 기다림
    if (window.API.hasServer()) {
      const until = Date.now() + 30000;
      while (window.API.pendingCount() && Date.now() < until) {
        cnt.textContent = `남은 전송 ${window.API.pendingCount()}건`;
        await new Promise((r) => setTimeout(r, 800));
        await window.API.flush();
      }
    }
    // 너무 빨리 사라지면 깜빡이는 것처럼 보이므로 최소 0.8초는 보여 줌
    await new Promise((r) => setTimeout(r, Math.max(0, 800 - (Date.now() - shownAt))));
    ov.remove();
    S.step = STEPS.length - 1;
    persistNow();
    enterStep();
  }

  // ---------- 개발용 바로가기 (?dev=1) ----------
  // 원하는 단계로 바로 이동하고 설문을 자동으로 채웁니다. 이 세션의 데이터에는 env.dev=true가 붙습니다.
  if (params.has('dev')) sessionStorage.setItem('altfit_dev', params.get('dev') === '0' ? '' : '1');
  if (sessionStorage.getItem('altfit_dev')) {
    S.env.dev = true; persistNow();
    const panel = document.createElement('div');
    panel.className = 'dev-panel collapsed';
    panel.innerHTML = `<button class="dev-toggle" id="devToggle" title="개발용 패널 열기/접기">DEV</button><b>개발용</b>
      <select id="devStep" aria-label="이동할 단계">${STEPS.map((s, i) => `<option value="${i}">${i + 1}. ${esc(s.label)}</option>`).join('')}</select>
      <button class="btn small" id="devGo">이동</button>
      <button class="btn small" id="devFill">설문 자동 채우기</button>
      <button class="btn small" id="devClear" title="튜토리얼·본 과제의 수집·적용·리포트 상태를 지웁니다">과제 비우기</button>
      <a href="?dev=0" class="muted small">끄기</a>`;
    document.body.appendChild(panel);
    const sel = panel.querySelector('#devStep');
    const sync = () => { sel.value = String(S.step); };
    sync();
    // 평소에는 작은 DEV 버튼으로 접어 두어 화면 버튼을 가리지 않게
    panel.querySelector('#devToggle').onclick = () => panel.classList.toggle('collapsed');
    panel.querySelector('#devGo').onclick = () => {
      if (activeCoach) activeCoach.destroy();
      S.step = Number(sel.value); persistNow(); enterStep(); sync();
      panel.classList.add('collapsed');
    };
    panel.querySelector('#devClear').onclick = () => {
      if (activeCoach) activeCoach.destroy();
      S.tools = { tutorial: null, main: null };
      S.tutorialDone = {};
      persistNow(); enterStep();
    };
    panel.querySelector('#devFill').onclick = () => {
      const key = { part1: 'part1', part2: 'part2', part3: 'part3', part4: 'part4' }[STEPS[S.step].id];
      if (!key) { alert('설문 화면에서만 쓸 수 있어요.'); return; }
      for (const sec of window.SURVEYS[key].sections) for (const it of sec.items) {
        if (it.type === 'single') S.answers[it.id] = it.options[0];
        else if (it.type === 'multi') S.answers[it.id] = [it.options[0]];
        else if (it.type === 'matrix') it.rows.forEach((r) => { S.answers[r.id] = Math.ceil(it.scale / 2); });
        else if (it.type === 'tlx') it.rows.forEach((r) => { S.answers[r.id] = 50; });
        else if ((it.type === 'longtext' || it.type === 'text') && it.required && !S.answers[it.id]) S.answers[it.id] = '(개발용 자동 입력)';
      }
      persistNow(); enterStep();
    };
    const origEnter = enterStep;
    enterStep = function () { origEnter(); sync(); };
  }

  // 연구자용: 하단 "처음부터 다시"
  // 참여자에게는 숨기고(중복 참여 방지), 개발용 모드에서만 보여 줌
  const resetLink = document.getElementById('resetLink');
  if (resetLink && sessionStorage.getItem('altfit_dev')) {
    resetLink.hidden = false;
    resetLink.onclick = (e) => {
      e.preventDefault();
      if (confirm('진행 중인 내용을 모두 지우고 처음부터 시작할까요? (새 참여 번호가 발급됩니다)')) {
        localStorage.removeItem(KEY); location.href = location.pathname + '?dev=1';
      }
    };
  }

  window.API.flush();
  enterStep();
})();
