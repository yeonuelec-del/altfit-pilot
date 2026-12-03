// AltFit 프로토타입: 수집 → (규칙 + AI) 판정 → 담당자 검토 → KWCAG 리포트
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // AI 판정(3단계): 사람이 어디를 봐야 하는지 알려 주는 신호
  const VERDICTS = ['적절', '부적절', '확인 필요'];
  // 리포트 분류(2단계): 검토자가 적용한 alt로 자동 결정 — 현재 alt 그대로면 적합(유지), 바꾸면 부적합(수정)
  const VCLASS = { '적절': 'ok', '부적절': 'bad', '확인 필요': 'warn', '적합': 'ok', '부적합': 'bad' };
  const AI_TO_FINAL = { '적절': '적합', '부적절': '부적합', '확인 필요': null };
  const SHOW = { '적합': '유지', '부적합': '수정' };
  // 검토자가 적용한 결정의 색: 유지=초록, 수정=파랑 (빨강은 AI의 '부적절' 의견에만 사용)
  const ACLASS = { '적합': 'keep', '부적합': 'fix' };
  const KWCAG = { id: '5.1.1', name: '적절한 대체 텍스트 제공', desc: '텍스트 아닌 콘텐츠는 그 의미나 용도를 인식할 수 있도록 대체 텍스트를 제공해야 한다.' };
  const GENERIC = /^(이미지|사진|그림|배너|로고|아이콘|버튼|그래프|차트|image|img|photo|picture|banner|logo|icon|graphic|chart)$/i;

  // ---------- 규칙 기반 점검 (기존 도구 수준) ----------
  function ruleCheck(it) {
    const c = it.context;
    if (it.altAttr === 'missing') return { level: 'error', msg: 'alt 속성 없음' };
    if (it.altAttr === 'empty') {
      if ((c.inLink && !c.linkText) || (c.inButton && !c.buttonText)) return { level: 'error', msg: '링크·버튼 안의 이미지인데 alt가 비어 있음' };
      return { level: 'info', msg: 'alt="" (장식 이미지로 처리됨)' };
    }
    const alt = it.alt.trim();
    if (/\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(alt)) return { level: 'warn', msg: '파일명 형태의 alt' };
    if (GENERIC.test(alt.replace(/\s/g, ''))) return { level: 'warn', msg: '의미 없는 일반어 alt' };
    const near = (c.linkText || c.buttonText || '').replace(/\s/g, '');
    if (near && near === alt.replace(/\s/g, '')) return { level: 'warn', msg: '주변 텍스트와 alt 중복' };
    return { level: 'pass', msg: '형식상 문제 없음' };
  }
  const RULE_LABEL = { error: '오류', warn: '의심', info: '참고', pass: '통과' };

  // ---------- 이미지 → PNG base64 (AI 전송용) ----------
  async function rasterize(src, max = 1024) {
    const img = new Image();
    img.src = src;
    await img.decode();
    let w = img.naturalWidth || 800, h = img.naturalHeight || 600;
    let scale = Math.min(1, max / Math.max(w, h));
    if (Math.max(w, h) * scale < 256) scale = 256 / Math.max(w, h); // 작은 아이콘은 키워서 보냄
    const cw = Math.round(w * scale), ch = Math.round(h * scale);
    const cv = document.createElement('canvas');
    cv.width = cw; cv.height = ch;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    return cv.toDataURL('image/png').split(',')[1];
  }

  // ---------- 코드 위치 · 수정 전후(diff) 표시 ----------
  const ALT_RE = /(\salt\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))/i;
  // 코드 한 줄을 이스케이프하면서 <img>의 alt 부분만 <mark>로 강조
  function markAlt(raw) {
    const s = String(raw ?? '');
    const at = s.search(/<img\b/i);
    if (at < 0) return esc(s);
    const head = s.slice(0, at), tail = s.slice(at);
    const parts = tail.split(ALT_RE);
    if (parts.length < 3) return esc(head) + esc(tail);
    return esc(head) + esc(parts[0]) + `<mark class="alt">${esc(parts[1])}</mark>` + esc(parts.slice(2).join(''));
  }
  // 원래 태그의 alt만 새 값으로 바꾼 태그 (alt가 없으면 src 뒤에 추가)
  function fixedTag(tag, alt) {
    const a = ` alt="${String(alt ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`;
    if (ALT_RE.test(tag)) return tag.replace(ALT_RE, a);
    const withSrc = tag.replace(/(<img\b[^>]*?\ssrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))/i, `$1${a}`);
    return withSrc !== tag ? withSrc : tag.replace(/^<img\b/i, `<img${a}`);
  }
  function codeHtml(loc) {
    if (!loc) return '';
    const rows = loc.snippet.map((r) => {
      const hit = r.n >= loc.startLine && r.n <= loc.endLine;
      return `<div class="cl ${hit ? 'hit' : ''}"><span class="ln">${r.n}</span><span class="lc">${hit ? markAlt(r.text) : esc(r.text)}</span></div>`;
    }).join('');
    return `<div class="code">${rows}</div>`;
  }
  function diffHtml(loc, newAlt, final) {
    if (!loc) return '';
    const before = loc.tag;
    if (final === '적합') return `<div class="diff"><div class="dl same"><span class="sg"></span><span class="dc">${markAlt(before)}</span></div></div>`;
    return `<div class="diff"><div class="dl del"><span class="sg">−</span><span class="dc">${markAlt(before)}</span></div>
      <div class="dl add"><span class="sg">+</span><span class="dc">${markAlt(fixedTag(before, newAlt))}</span></div></div>`;
  }

  // 텍스트 노드 사이에 공백을 넣어 이어 붙임 (메뉴 글자가 붙어 나오는 것 방지)
  function textOf(el) {
    if (!el) return '';
    const parts = [];
    const w = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const p = n.parentElement && n.parentElement.tagName;
      if (p === 'SCRIPT' || p === 'STYLE' || p === 'OPTION' || p === 'SELECT') continue;
      const t = n.nodeValue.trim();
      if (t) parts.push(t);
    }
    return parts.join(' ').replace(/\s+/g, ' ').trim();
  }

  class AltFitTool {
    constructor(root, opts) {
      this.root = root;
      this.o = Object.assign({ mode: 'main', concurrency: 3, aiMode: 'preset', gateReport: false }, opts);
      this.s = opts.initialState || {
        stage: 'input', urlsText: '', pages: [], items: [], filter: 'all',
        currentId: null, reportUnlocked: !this.o.gateReport, report: null, viewPage: null
      };
      this.drafts = {};
      this.openedAt = null;
      this.render();
      if (this.s.items.some((i) => i.ai.status !== 'done')) this.startJudging();
      if (this.s.currentId) this.openedAt = Date.now();
    }

    emit(type, data = {}) { this.o.onEvent && this.o.onEvent(type, data); }
    persist() { this.o.onState && this.o.onState(this.s); }
    item(id) { return this.s.items.find((i) => i.id === id); }
    // 화면 표시용: 확정했으면 최종 판정, 아니면 AI 판정
    curVerdict(it) { return it.review?.confirmed ? it.review.verdict : (it.ai.status === 'done' ? it.ai.verdict : null); }
    aiVerdict(it) { return it.ai.status === 'done' ? it.ai.verdict : null; }

    // ============ 렌더링 ============
    render() {
      const st = this.s.stage;
      const steps = [
        { k: 'input', n: '1', t: '수집·판정' },
        { k: 'review', n: '2', t: '검토' },
        { k: 'report', n: '3', t: '리포트' }
      ];
      const can = { input: true, review: this.s.items.length > 0, report: this.s.items.length > 0 && this.s.reportUnlocked && this.allConfirmed() };
      this.root.innerHTML = `
        <div class="af">
          <header class="af-top">
            <div class="af-brand"><span class="af-logo">Alt<b>Fit</b></span><span class="af-sub">대체 텍스트 적절성 판정 · 점검 리포트</span></div>
            <nav class="af-steps">${steps.map((s) => `
              <button class="af-step ${st === s.k ? 'on' : ''}" data-act="goto" data-stage="${s.k}" ${can[s.k] ? '' : 'disabled'}><span>${s.n}</span>${s.t}</button>`).join('<i class="af-arrow">›</i>')}
            </nav>
          </header>
          <div class="af-body" data-region="body"></div>
        </div>`;
      this.root.onclick = (e) => this.onClick(e);
      this.root.oninput = (e) => this.onInput(e);
      this.root.onchange = (e) => this.onInput(e);
      const body = this.root.querySelector('[data-region=body]');
      if (st === 'input') this.renderInput(body);
      else if (st === 'review') {
        body.innerHTML = `<div class="af-review">
          <aside class="af-list" data-region="list"></aside>
          <section class="af-page" data-region="page" data-guide="page"></section>
          <section class="af-detail" data-region="detail"></section></div>`;
        this.frameEl = null;
        this.renderList(); this.renderPage(); this.renderDetail();
      } else this.renderReport(body);
      this.o.afterRender && this.o.afterRender(this);
    }

    renderInput(body) {
      const busy = this.s.collecting;
      // 파일럿: 점검 대상이 고정된 경우 주소 입력 대신 대상 목록만 보여 줌
      if (this.o.fixedTarget) {
        const t = this.o.fixedTarget;
        if (!this.s.urlsText) this.s.urlsText = t.pages.map((p) => p.url).join('\n');
        body.innerHTML = `
          <div class="af-input">
            <h3>점검 대상</h3>
            <p class="muted">${esc(t.note)}</p>
            <div class="target-box">
              <div class="target-site">${esc(t.site)} <span class="badge ai ok">고정</span></div>
              <ol class="target-pages">${t.pages.map((p) => `<li><b>${esc(p.name)}</b><code>${esc(p.url.replace(/^.*\/sites\//, '…/sites/'))}</code></li>`).join('')}</ol>
            </div>
            <div class="af-err" data-region="err">${esc(this.s.inputError || '')}</div>
            <div class="af-row-end">
              <button class="btn primary lg" data-guide="collect" data-act="collect" ${busy ? 'disabled' : ''}>${busy ? '<span class="spin"></span> 수집 중…' : '수집·판정 시작'}</button>
            </div>
            ${this.s.items.length ? `<p class="muted small">이미 수집한 결과가 있습니다. 다시 수집하면 기존 검토 내용이 사라집니다.</p>` : ''}
          </div>`;
        return;
      }
      body.innerHTML = `
        <div class="af-input">
          <h3>점검할 페이지 주소</h3>
          <p class="muted">한 줄에 하나씩 입력하세요. 입력한 페이지의 이미지와 현재 대체 텍스트(alt)를 한 번에 모은 뒤, AI 판정을 진행합니다.</p>
          <textarea data-guide="urls" data-field="urls" rows="5" spellcheck="false" placeholder="https://example.com/page1.html&#10;https://example.com/page2.html" ${busy ? 'disabled' : ''}>${esc(this.s.urlsText)}</textarea>
          <div class="af-err" data-region="err">${esc(this.s.inputError || '')}</div>
          <div class="af-row-end">
            <button class="btn primary" data-guide="collect" data-act="collect" ${busy ? 'disabled' : ''}>${busy ? '<span class="spin"></span> 수집 중…' : '수집·판정 시작'}</button>
          </div>
          ${this.s.items.length ? `<p class="muted small">이미 수집한 결과가 있습니다. 다시 수집하면 기존 검토 내용이 사라집니다.</p>` : ''}
        </div>`;
    }

    // 필터 칩은 AI 판정 기준 (어디부터 볼지 고르는 용도)
    counts() {
      const c = { all: 0, '부적절': 0, '확인 필요': 0, '적절': 0, pending: 0, unconfirmed: 0, confirmed: 0 };
      for (const it of this.s.items) {
        c.all++;
        const v = this.aiVerdict(it);
        if (v) c[v]++; else c.pending++;
        if (it.review?.confirmed) c.confirmed++; else c.unconfirmed++;
      }
      return c;
    }
    allConfirmed() { return this.s.items.length > 0 && this.s.items.every((i) => i.review?.confirmed); }

    passFilter(it) {
      const f = this.s.filter;
      if (f === 'all') return true;
      if (f === 'unconfirmed') return !it.review?.confirmed;
      return this.aiVerdict(it) === f;
    }

    renderList() {
      const el = this.root.querySelector('[data-region=list]');
      if (!el) return;
      const prevScroll = el.querySelector('.af-cards')?.scrollTop || 0;
      const c = this.counts();
      // 필터 칩: 위 줄은 진행 상태, 아래 줄은 AI 판정
      const chipRow = (label, list) => `<div class="chip-row"><span class="chip-lbl">${label}</span><div class="chips">${list.map(([k, t]) =>
        `<button class="chip ${this.s.filter === k ? 'on' : ''} ${VCLASS[k] || ''}" data-act="filter" data-f="${k}">${t}</button>`).join('')}</div></div>`;
      const chipsHtml = chipRow('보기', [['all', `전체 ${c.all}`], ['unconfirmed', `미확정 ${c.unconfirmed}`]])
        + chipRow('AI 판정', [['부적절', `부적절 ${c['부적절']}`], ['확인 필요', `확인 필요 ${c['확인 필요']}`], ['적절', `적절 ${c['적절']}`]]);
      const okPending = this.s.items.filter((i) => !i.review?.confirmed && i.ai.status === 'done' && i.ai.verdict === '적절').length;
      const judging = this.s.items.filter((i) => i.ai.status !== 'done').length;
      const groups = this.s.pages.map((p, pi) => {
        const its = this.s.items.filter((i) => i.pageIdx === pi && this.passFilter(i));
        if (!its.length) return '';
        const left = this.s.items.filter((i) => i.pageIdx === pi && !i.review?.confirmed).length;
        return `<div class="af-group"><div class="af-gh" title="${esc(p.url)}"><span class="gh-name">${esc(p.title.split(' - ').pop())}</span><span class="gh-path">${esc(p.path.split('/').pop())}</span><span class="gh-left ${left ? '' : 'done'}">${left ? `${left}개 남음` : '완료 ✓'}</span></div>
          ${its.map((it) => this.cardHtml(it)).join('')}</div>`;
      }).join('');
      el.innerHTML = `
        <div class="af-list-head">
          <div class="af-progress"><b>확정 ${c.confirmed}</b> / ${c.all} ${judging ? `<span class="muted">· AI 판정 중 ${judging}개</span>` : ''}
            <div class="bar"><i style="width:${c.all ? (c.confirmed / c.all) * 100 : 0}%"></i></div></div>
          ${chipsHtml}
          ${okPending ? `<button class="btn small ghost" data-act="bulk" data-guide="bulk">AI ‘적절’ ${okPending}개 현재 alt 그대로 일괄 적용</button>` : ''}
        </div>
        <div class="af-cards">${groups || '<p class="muted pad">조건에 맞는 이미지가 없습니다.</p>'}</div>
        <div class="af-list-foot">
          <button class="btn ghost block" data-act="to-report" ${this.allConfirmed() ? '' : 'disabled'}>
            ${this.allConfirmed() ? '✓ 모두 확정 · 리포트 단계로 →' : `모든 이미지를 확정하면 리포트로 넘어갈 수 있어요 (${c.unconfirmed}개 남음)`}</button>
        </div>`;
      // 스크롤 위치 유지 + 선택한 카드가 보이도록 (목록 안에서만 스크롤)
      const box = el.querySelector('.af-cards');
      box.scrollTop = prevScroll;
      const on = box.querySelector('.af-card.on');
      if (on) {
        const top = on.offsetTop - box.offsetTop, bottom = top + on.offsetHeight;
        if (top < box.scrollTop + 30) box.scrollTop = top - 40;
        else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight + 12;
      }
    }

    cardHtml(it) {
      const ai = it.ai;
      const badge = ai.status !== 'done'
        ? `<span class="badge pending"><span class="spin sm"></span> 판정 중</span>`
        : it.review?.confirmed
          ? `<span class="badge ${ACLASS[it.review.verdict]}">${SHOW[it.review.verdict]} 적용</span>`
          : `<span class="badge ai ${VCLASS[ai.verdict]}">AI ${esc(ai.verdict)}</span>`;
      const altTxt = it.altAttr === 'missing' ? '<em class="none">alt 없음</em>' : it.altAttr === 'empty' ? '<em class="none">alt=""</em>' : esc(it.alt);
      return `<button class="af-card ${this.s.currentId === it.id ? 'on' : ''} ${it.review?.confirmed ? 'done' : ''}" data-act="select" data-id="${it.id}" data-guide="card">
        <span class="num">${this.numOf(it)}</span>
        <span class="thumb"><img src="${esc(it.src)}" alt=""></span>
        <span class="meta"><span class="alt">${altTxt}</span>
          <span class="tags">${badge}</span></span>
        ${it.review?.confirmed ? '<span class="check" aria-label="적용됨">✓</span>' : ''}
      </button>`;
    }

    // ---- 검토: 검토자는 "적용할 alt"만 정한다. 리포트 분류(유지/수정)는 자동 계산 ----
    // AI가 미리 채워 두는 값: AI 적절이면 현재 alt, 그 외에는 AI 제안
    aiPrefill(it) {
      return (it.ai.verdict === '적절' && it.altAttr !== 'missing') ? (it.alt ?? '') : (it.ai.suggested ?? '');
    }
    aiDraft(it, memo = '') { return { fix: this.aiPrefill(it), memo }; }
    draftFor(it) {
      if (!this.drafts[it.id]) {
        const r = it.review;
        this.drafts[it.id] = r?.confirmed ? { fix: r.alt ?? '', memo: r.memo || '' } : this.aiDraft(it);
      }
      return this.drafts[it.id];
    }
    // 적용할 alt가 현재 alt와 같으면 '적합(유지)', 다르면 '부적합(수정)'
    deriveFinal(it, text) {
      return it.altAttr !== 'missing' && (text || '').trim() === (it.alt || '').trim() ? '적합' : '부적합';
    }
    // AI 판정과 비교한 검토 행동
    decision(it, d) {
      const final = this.deriveFinal(it, d.fix);
      const mapped = AI_TO_FINAL[it.ai.verdict] ?? null;
      const altChanged = (d.fix || '').trim() !== this.aiPrefill(it).trim();
      if (mapped === null) return { final, action: 'resolve', agree: null, altChanged };
      if (final !== mapped) return { final, action: 'override', agree: false, altChanged };
      return { final, action: altChanged ? 'edit' : 'approve', agree: true, altChanged };
    }
    isApplied(it, d) { return !!it.review?.confirmed && (it.review.alt ?? '') === (d.fix || '').trim(); }

    renderDetail() {
      const el = this.root.querySelector('[data-region=detail]');
      if (!el) return;
      const it = this.item(this.s.currentId);
      if (!it) { el.innerHTML = `<div class="af-empty">왼쪽 목록에서 이미지를 선택하세요.</div>`; return; }
      const page = this.s.pages[it.pageIdx];
      const c = it.context;
      const ctxRows = [
        c.inLink ? ['감싼 링크', `${c.linkText ? `링크 텍스트 “${esc(c.linkText)}”` : '링크 안에 다른 텍스트 없음'} → ${esc(c.linkHref || '')}`] : null,
        c.inButton ? ['감싼 버튼', c.buttonText ? `버튼 텍스트 “${esc(c.buttonText)}”` : '버튼 안에 다른 텍스트 없음'] : null,
        c.caption ? ['캡션', esc(c.caption)] : null,
        c.heading ? ['소속 제목', esc(c.heading)] : null,
        c.nearbyText ? ['주변 텍스트', esc(c.nearbyText)] : null
      ].filter(Boolean);
      const altHtml = it.altAttr === 'missing' ? '<em class="none">(alt 속성 없음)</em>' : it.altAttr === 'empty' ? '<code>alt=""</code>' : `<code>alt="${esc(it.alt)}"</code>`;

      let aiHtml;
      if (it.ai.status !== 'done') {
        aiHtml = `<div class="af-ai loading"><span class="spin"></span> AI가 이미지와 문맥을 읽고 판정하는 중입니다…</div>`;
      } else {
        const a = it.ai;
        aiHtml = `<div class="af-ai">
          <div class="af-ai-head"><span class="lbl">AI 판정</span><span class="badge lg ${VCLASS[a.verdict]}">${esc(a.verdict)}</span><span class="role">이미지 역할: ${esc(a.role)}</span>
            </div>
          <dl><dt>이미지 내용</dt><dd>${esc(a.summary)}</dd><dt>근거</dt><dd>${esc(a.reason)}</dd>
          <dt>수정 제안</dt><dd>${a.suggested === '' ? '<code>alt=""</code> <span class="muted">(장식 이미지이므로 비워 둠)</span>' : `<code>alt="${esc(a.suggested)}"</code>`}</dd></dl>
        </div>`;
      }

      let formHtml = '';
      if (it.ai.status === 'done') formHtml = this.formHtml(it);

      el.innerHTML = `
        <div class="af-detail-head">
          <span class="num lg">${this.numOf(it)}</span>
          <div><b>${esc(page.title)}</b><div class="muted small">페이지 내 ${it.imgIndex + 1}번째 이미지</div></div>
        </div>
        <div class="af-imgbox"><img src="${esc(it.src)}" alt=""></div>
        <div class="af-facts">
          <div><span class="lbl">현재 alt</span> ${altHtml}</div>
          ${it.loc ? `<details class="code-box" open><summary><span class="lbl">코드 위치</span> <code>${esc(it.loc.file)}</code> <b>${it.loc.startLine}행</b></summary>${codeHtml(it.loc)}</details>` : ''}
          ${ctxRows.length ? `<details class="ctx" open><summary>주변 문맥</summary><dl>${ctxRows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></details>` : ''}
        </div>
        ${aiHtml}
        ${formHtml}`;
    }

    formHtml(it) {
      const d = this.draftFor(it);
      const quick = [
        it.ai.suggested !== undefined ? `<button class="chip" data-act="fill" data-v="ai">AI 제안 넣기</button>` : '',
        it.altAttr !== 'missing' ? `<button class="chip" data-act="fill" data-v="cur">현재 alt 그대로</button>` : '',
        `<button class="chip" data-act="fill" data-v="empty">비우기 (장식 이미지)</button>`
      ].join('');
      return `<div class="af-form" data-guide="edit-fields">
        <div class="af-form-title">적용할 대체 텍스트</div>
        ${it.ai.verdict === '확인 필요' ? '<div class="af-hint">AI가 확신하지 못한 항목이에요. 이미지와 주변 문맥을 보고 직접 정해 주세요.</div>' : ''}
        <textarea id="af-fix" rows="3" data-field="fix" aria-describedby="af-preview">${esc(d.fix)}</textarea>
        <div class="quick">${quick}</div>
        <div class="af-preview" id="af-preview" data-region="preview">${this.previewHtml(it, d)}</div>
        <label class="fl" for="af-memo">메모 <span class="muted">(선택 · 리포트 근거에 함께 표시)</span></label>
        <input id="af-memo" type="text" data-field="memo" value="${esc(d.memo)}">
      </div>
      <div class="af-form-actions" data-region="actions">${this.actionsHtml(it, d)}</div>`;
    }

    previewHtml(it, d) {
      const dec = this.decision(it, d);
      const empty = !(d.fix || '').trim();
      const what = dec.final === '적합'
        ? '<span class="badge keep">유지</span> 현재 alt를 그대로 두는 것으로 리포트에 기록돼요.'
        : `<span class="badge fix">수정</span> ${empty ? '<code>alt=""</code>(장식 이미지)로 고치도록' : '이 문장으로 고치도록'} 리포트에 기록돼요.`;
      const warn = dec.action === 'override' ? '<div class="pv-note">AI 판정과 다른 결정이에요. 이유를 메모에 남기면 리포트 근거로 표시돼요.</div>' : '';
      const loc = it.loc ? `<div class="pv-loc">${esc(it.loc.file)} · ${it.loc.startLine}행 ${dec.final === '적합' ? '(변경 없음)' : '수정 전 → 수정 후'}</div>` : '';
      return `${what}${warn}${loc}${diffHtml(it.loc, d.fix, dec.final)}`;
    }

    actionsHtml(it, d) {
      const applied = this.isApplied(it, d);
      const changedAfter = it.review?.confirmed && !applied;
      const status = applied ? `<span class="applied">✓ 적용됨</span>` : changedAfter ? '<span class="muted small">적용 후 내용이 바뀌었어요</span>' : '<span class="muted small">아직 적용하지 않았어요</span>';
      return `${status}
        <span class="grow"></span>
        <button class="btn ${applied ? 'ghost' : 'primary'}" data-act="apply" data-guide="apply" ${applied ? 'disabled' : ''}>${changedAfter ? '다시 적용하기' : applied ? '적용함' : '적용하기'}</button>
        ${this.allConfirmed() && applied
          // 모두 적용했으면 [다음] 자리를 리포트로 가는 버튼으로 (다른 색으로 구분)
          ? '<button class="btn finish" data-act="to-report" data-guide="to-report">검토 완료 · 리포트 단계로 →</button>'
          : `<button class="btn ${applied ? 'primary' : 'ghost'}" data-act="next" data-guide="next">다음 →</button>`}`;
    }

    refreshFormBits(it) {
      const d = this.draftFor(it);
      const pv = this.root.querySelector('[data-region=preview]'); if (pv) pv.innerHTML = this.previewHtml(it, d);
      const ac = this.root.querySelector('[data-region=actions]'); if (ac) ac.innerHTML = this.actionsHtml(it, d);
      this.o.afterRender && this.o.afterRender(this);
    }

    numOf(it) { return this.s.items.indexOf(it) + 1; }

    // ============ 가운데: 실제 웹페이지 + 판정 오버레이 ============
    renderPage() {
      const el = this.root.querySelector('[data-region=page]');
      if (!el || !this.s.pages.length) return;
      const cur = this.item(this.s.currentId);
      if (this.s.viewPage == null || !this.s.pages[this.s.viewPage]) this.s.viewPage = cur ? cur.pageIdx : 0;
      const pi = this.s.viewPage;
      const p = this.s.pages[pi];
      if (!this.frameEl || !el.contains(this.frameEl)) {
        el.innerHTML = `<div class="bw">
          <div class="bw-bar"><span class="bw-dots"><i></i><i></i><i></i></span><div class="bw-url"></div></div>
          <div class="bw-tabs"></div>
          <div class="bw-view"><iframe title="점검 대상 페이지 화면"></iframe><div class="bw-loading"><span class="spin"></span> 페이지 불러오는 중…</div><div class="bw-toast"></div></div>
          <div class="bw-legend"><span class="muted">AI:</span><span><i class="lg-bad"></i>부적절</span><span><i class="lg-warn"></i>확인 필요</span><span><i class="lg-ok"></i>적절</span><span><i class="lg-pend"></i>판정 중</span>
            <span class="muted">적용:</span><span><i class="lg-ok"></i>유지 ✓</span><span><i class="lg-fix"></i>수정 ✓</span><span class="muted">· 페이지 위 이미지를 눌러도 선택됩니다</span></div>
        </div>`;
        this.frameEl = el.querySelector('iframe');
        this.frameEl.addEventListener('load', () => this.onFrameLoad());
        if (this.ro) this.ro.disconnect();
        this.ro = new ResizeObserver(() => this.fitFrame());
        this.ro.observe(el.querySelector('.bw-view'));
      }
      el.querySelector('.bw-url').textContent = p.url;
      el.querySelector('.bw-tabs').innerHTML = this.s.pages.map((pg, i) => {
        const its = this.s.items.filter((x) => x.pageIdx === i);
        const left = its.filter((x) => !x.review?.confirmed).length;
        return `<button class="bw-tab ${i === pi ? 'on' : ''}" data-act="viewpage" data-p="${i}">${esc(pg.title.split(' - ').pop())}<span class="${left ? '' : 'done'}">${left ? left : '✓'}</span></button>`;
      }).join('');
      if (this.frameEl.dataset.page !== String(pi)) {
        const prev = this.frameEl.dataset.page;
        this.frameEl.dataset.page = String(pi);
        this.frameReady = false;
        this.showPageLoading(el, prev === undefined ? null : Number(prev), pi);
        this.frameEl.src = p.url;
      } else this.decorateFrame(true);
      this.fitFrame();
    }

    // 다른 웹페이지로 넘어가는 느낌의 짧은 로딩. 직전 페이지를 다 적용하고 [다음 →]으로 왔으면 완료 문구도 함께
    showPageLoading(el, prevPi, pi) {
      const name = (i) => esc(this.s.pages[i].title.split(' - ').pop());
      const prevDone = prevPi !== null && this.navVia === 'next' && this.s.pages[prevPi]
        && this.s.items.filter((x) => x.pageIdx === prevPi).every((x) => x.review?.confirmed);
      const first = prevPi === null;
      const load = el.querySelector('.bw-loading');
      if (load) load.innerHTML = `<div class="bw-progress"></div>
        <div class="bw-load-card">${prevDone ? `<div class="bw-done">✓ ${name(prevPi)} 점검 완료</div>` : ''}
          <div><span class="spin"></span> ${name(pi)} 페이지 불러오는 중…</div></div>`;
      el.classList.remove('loaded-bar');
      el.classList.add('loading');
      this.loadMinUntil = Date.now() + (first ? 300 : prevDone ? 1200 : 650);
      el.style.setProperty('--load-ms', `${first ? 300 : prevDone ? 1200 : 650}ms`);
      if (!first) this.emit('page_transition', { from: this.s.pages[prevPi]?.path, to: this.s.pages[pi].path, completed: !!prevDone, via: this.navVia || 'other' });
      this.navVia = null;
    }

    // 1100px 데스크톱 화면을 패널 폭에 맞춰 축소해서 보여 줌
    fitFrame() {
      const f = this.frameEl; if (!f) return;
      const view = f.parentElement;
      const W = 1100;
      const s = Math.min(1, view.clientWidth / W);
      f.style.width = W + 'px';
      f.style.height = Math.ceil(view.clientHeight / s) + 'px';
      f.style.transform = `scale(${s})`;
    }

    onFrameLoad() {
      const el = this.root.querySelector('[data-region=page]');
      // 형식적인 페이지 전환 로딩: 최소 표시 시간을 채운 뒤 걷어냄
      if (el) {
        const wait = Math.max(0, (this.loadMinUntil || 0) - Date.now());
        clearTimeout(this.loadT);
        this.loadT = setTimeout(() => el.classList.remove('loading', 'loaded-bar'), wait);
        if (wait) setTimeout(() => el.classList.add('loaded-bar'), Math.max(0, wait - 180));
      }
      let doc;
      try { doc = this.frameEl.contentDocument; } catch { return; }
      if (!doc || !doc.body) return;
      const st = doc.createElement('style');
      st.textContent = `
        #af-ov { position:absolute; left:0; top:0; width:0; height:0; z-index:2147483000; }
        .af-box { position:absolute; border:3px solid; border-radius:6px; cursor:pointer; transition: box-shadow .2s; }
        .af-box:hover { box-shadow: 0 0 0 4px rgba(255,255,255,.9), 0 0 0 7px currentColor; }
        .af-box.bad { color:#d93d42; border-color:#d93d42; } .af-box.warn { color:#c98a00; border-color:#e0a100; }
        .af-box.ok { color:#1f8f55; border-color:#1f8f55; }
        .af-box.keep { color:#1f8f55; border-color:#1f8f55; } .af-box.fix { color:#2d5bd1; border-color:#2d5bd1; } .af-box.pend { color:#8a9692; border-color:#a9b4b0; border-style:dashed; }
        .af-box.done { border-style:solid; opacity:.75; }
        .af-box.sel { border-width:5px; opacity:1; box-shadow: 0 0 0 4px #fff; }
        .af-box.sel.focus { box-shadow: 0 0 0 4px #fff, 0 0 0 9999px rgba(10,25,20,.45); animation: afpulse 1.4s ease-out 2; }
        @keyframes afpulse { 0% { outline: 0 solid rgba(255,255,255,.9); } 60% { outline: 14px solid rgba(255,255,255,0); } 100% { outline: 0 solid rgba(255,255,255,0); } }
        .af-b { position:absolute; left:-3px; top:-3px; transform:translateY(-100%); background:currentColor; border-radius:6px 6px 6px 0; padding:2px 9px 3px; white-space:nowrap;
          font: 700 13px/1.4 'Malgun Gothic','Apple SD Gothic Neo',sans-serif; }
        .af-b span { color:#fff; }
        .af-box.sel .af-b { font-size:15px; padding:4px 12px 5px; left:-5px; top:-5px; }
        .af-box.tight .af-b { transform:none; top:auto; bottom:-3px; transform:translateY(100%); border-radius:0 6px 6px 6px; }`;
      doc.head.appendChild(st);
      doc.addEventListener('click', (e) => this.onFrameClick(e), true);
      doc.addEventListener('submit', (e) => e.preventDefault(), true);
      doc.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.clearFocus('esc'); });
      this.frameReady = true;
      [...doc.images].forEach((img) => { if (!img.complete) img.addEventListener('load', () => this.decorateFrame(false)); });
      try { new ResizeObserver(() => this.decorateFrame(false)).observe(doc.body); } catch { /* ignore */ }
      this.decorateFrame(true);
      this.o.afterRender && this.o.afterRender(this);
    }

    decorateFrame(scroll) {
      if (!this.frameReady || !this.frameEl) return;
      let doc, win;
      try { doc = this.frameEl.contentDocument; win = this.frameEl.contentWindow; } catch { return; }
      if (!doc || !doc.body) return;
      let ov = doc.getElementById('af-ov');
      if (!ov) { ov = doc.createElement('div'); ov.id = 'af-ov'; doc.body.appendChild(ov); }
      const pi = Number(this.frameEl.dataset.page);
      const its = this.s.items.filter((x) => x.pageIdx === pi);
      const sel = its.find((x) => x.id === this.s.currentId);
      const ordered = its.filter((x) => x !== sel).concat(sel ? [sel] : []);
      ov.innerHTML = '';
      let selRect = null;
      for (const it of ordered) {
        const img = doc.images[it.imgIndex];
        if (!img) continue;
        const r = img.getBoundingClientRect();
        if (!r.width || !r.height) continue;
        const v = this.curVerdict(it);
        const cls = it.ai.status !== 'done' ? 'pend' : it.review?.confirmed ? ACLASS[v] : VCLASS[v];
        const box = doc.createElement('div');
        const top = r.top + win.scrollY, left = r.left + win.scrollX;
        box.className = `af-box ${cls} ${it.review?.confirmed ? 'done' : ''} ${it === sel ? `sel ${this.s.focus ? 'focus' : ''}` : ''} ${top < 30 ? 'tight' : ''}`;
        box.dataset.afId = it.id;
        box.style.cssText = `left:${left - 4}px; top:${top - 4}px; width:${r.width + 8}px; height:${r.height + 8}px;`;
        box.title = `${this.numOf(it)}번 이미지 · 현재 alt: ${it.altAttr === 'missing' ? '없음' : it.altAttr === 'empty' ? '""' : it.alt}`;
        const label = it.ai.status !== 'done' ? '판정 중' : it.review?.confirmed ? `${SHOW[v]} 적용 ✓` : `AI ${esc(v)}`;
        box.innerHTML = `<div class="af-b"><span>${this.numOf(it)} · ${label}</span></div>`;
        ov.appendChild(box);
        if (it === sel) selRect = { top, h: r.height };
      }
      if (scroll && selRect) {
        const s = this.frameEl.getBoundingClientRect().height / this.frameEl.offsetHeight || 1;
        const viewH = this.frameEl.parentElement.clientHeight / s;
        win.scrollTo({ top: Math.max(0, selRect.top - Math.max(60, (viewH - selRect.h) / 2)), behavior: 'smooth' });
      }
    }

    onFrameClick(e) {
      const t = e.target;
      const box = t.closest && t.closest('[data-af-id]');
      if (box) { e.preventDefault(); e.stopPropagation(); this.select(box.dataset.afId, 'page'); return; }
      // 박스 바깥을 누르면 어둡게 한 강조를 풀고 테두리만 남김
      if (this.s.focus) this.clearFocus('outside');
      const a = t.closest && t.closest('a');
      if (a) {
        e.preventDefault(); e.stopPropagation();
        const href = a.getAttribute('href') || '';
        let url = '';
        try { const u = new URL(href, this.frameEl.contentDocument.URL); u.hash = ''; url = u.href; } catch { /* ignore */ }
        const pi = this.s.pages.findIndex((p) => p.url === url);
        if (href && href !== '#' && pi >= 0) { this.viewPage(pi, 'link'); }
        else this.toast('파일럿에서는 점검 대상 페이지 사이에서만 이동할 수 있어요');
      }
    }

    goToReport() {
      this.leaveItem();
      if (this.s.reportUnlocked) this.goto('report');
      else this.emit('request_report', {});
    }

    confirmToReport() {
      const c = this.counts();
      const fix = this.s.items.filter((i) => i.review?.verdict === '부적합').length;
      const m = document.createElement('div');
      m.className = 'af-modal';
      m.innerHTML = `<div class="af-modal-box" role="dialog" aria-modal="true" aria-labelledby="afModalTitle">
        <h3 id="afModalTitle">검토를 마칠까요?</h3>
        <p>${c.all}개 이미지를 모두 확정했어요 <span class="muted">(유지 ${c.all - fix} · 수정 ${fix})</span>.</p>
        <p>리포트 단계로 넘어가면 짧은 설문 뒤 리포트를 만들게 되고, <b>검토 화면으로는 돌아올 수 없어요.</b></p>
        <div class="af-modal-actions">
          <button class="btn ghost" data-act="cancel-report">계속 검토하기</button>
          <button class="btn finish" data-act="confirm-report">리포트 단계로 →</button>
        </div></div>`;
      m.addEventListener('click', (e) => {
        if (e.target === m) return this.closeModal('cancel');
        this.onClick(e);
      });
      m.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.closeModal('cancel'); });
      document.body.appendChild(m);
      this.modal = m;
      m.querySelector('[data-act=confirm-report]').focus();
      this.emit('report_confirm', { action: 'open' });
    }

    closeModal(action) {
      if (!this.modal) return;
      this.modal.remove(); this.modal = null;
      this.emit('report_confirm', { action });
    }

    clearFocus(via) {
      if (!this.s.focus) return;
      this.s.focus = false;
      this.emit('focus_clear', { via });
      this.decorateFrame(false); this.persist();
    }

    toast(msg) {
      const t = this.root.querySelector('.bw-toast'); if (!t) return;
      t.textContent = msg; t.classList.add('on');
      clearTimeout(this.toastT); this.toastT = setTimeout(() => t.classList.remove('on'), 1800);
    }

    viewPage(pi, via) {
      if (pi === this.s.viewPage) return;
      this.s.viewPage = pi;
      this.s.focus = false; // 탭·링크로 둘러볼 때는 어둡게 하지 않고 테두리만
      this.emit('view_page', { page: this.s.pages[pi].path, via });
      this.renderPage(); this.persist();
      this.o.afterRender && this.o.afterRender(this);
    }

    // ============ 이벤트 ============
    onClick(e) {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      const act = b.dataset.act;
      if (act === 'goto') this.goto(b.dataset.stage);
      else if (act === 'collect') this.collect();
      else if (act === 'filter') { this.s.filter = b.dataset.f; this.renderList(); this.emit('filter', { filter: this.s.filter }); this.persist(); }
      else if (act === 'select') this.select(b.dataset.id);
      else if (act === 'apply') this.apply();
      else if (act === 'next') this.goNext();
      else if (act === 'fill') {
        const it = this.item(this.s.currentId); if (!it) return;
        const d = this.draftFor(it);
        d.fix = b.dataset.v === 'ai' ? (it.ai.suggested ?? '') : b.dataset.v === 'cur' ? (it.alt ?? '') : '';
        const ta = this.root.querySelector('#af-fix'); if (ta) { ta.value = d.fix; ta.focus(); }
        this.emit('fill', { id: it.id, key: it.key, v: b.dataset.v });
        this.refreshFormBits(it);
      }
      else if (act === 'viewpage') this.viewPage(Number(b.dataset.p), 'tab');
      else if (act === 'bulk') this.bulkApprove();
      else if (act === 'to-report') {
        if (!this.allConfirmed()) return;
        // 본 과제(리포트로 넘어가면 돌아올 수 없음)에서는 한 번 확인
        if (this.o.gateReport && !this.s.reportUnlocked) return this.confirmToReport();
        this.goToReport();
      }
      else if (act === 'confirm-report') { this.closeModal('ok'); this.goToReport(); }
      else if (act === 'cancel-report') this.closeModal('cancel');
      else if (act === 'generate') this.generateReport();
      else if (act === 'export-html') this.exportHtml();
      else if (act === 'export-csv') this.exportCsv();
      else if (act === 'report-done') this.emit('report_done', {});
    }

    onInput(e) {
      const f = e.target.dataset.field;
      if (!f) return;
      if (f === 'urls') { this.s.urlsText = e.target.value; this.persist(); return; }
      const it = this.item(this.s.currentId);
      if (!it) return;
      const d = this.draftFor(it);
      if (f === 'fix') d.fix = e.target.value;
      if (f === 'memo') d.memo = e.target.value;
      // 입력 중에는 다시 그리지 않고 미리보기·버튼만 갱신 (포커스 유지)
      this.refreshFormBits(it);
    }

    goto(stage) {
      if (stage === this.s.stage) return;
      this.leaveItem();
      this.s.stage = stage;
      if (stage === 'review' && this.s.currentId) this.openedAt = Date.now();
      this.emit('stage', { stage });
      this.render(); this.persist();
    }

    // 선택 중인 항목의 체류 시간 누적
    leaveItem() {
      const it = this.item(this.s.currentId);
      if (it && this.openedAt) {
        it.review = it.review || {};
        it.review.dwellMs = (it.review.dwellMs || 0) + (Date.now() - this.openedAt);
      }
      this.openedAt = null;
    }

    select(id, via = 'list') {
      if (id === this.s.currentId) {
        // 이미 선택된 이미지를 다시 누르면 강조만 다시 켬
        if (!this.s.focus) { this.s.focus = true; this.emit('focus_on', { id, via }); this.decorateFrame(false); this.persist(); }
        return;
      }
      this.leaveItem();
      this.s.currentId = id;
      this.openedAt = Date.now();
      const it = this.item(id);
      it.review = it.review || {};
      it.review.views = (it.review.views || 0) + 1;
      if (via === 'page') it.review.pickedOnPage = (it.review.pickedOnPage || 0) + 1;
      this.s.viewPage = it.pageIdx;
      this.s.focus = true; // 이미지를 고르면 나머지를 어둡게 해서 강조
      this.emit('select', { id, key: it.key, via });
      this.renderList(); this.renderPage(); this.renderDetail();
      this.o.afterRender && this.o.afterRender(this);
      this.persist();
      const det = this.root.querySelector('.af-detail'); if (det) det.scrollTop = 0;
    }

    // [적용하기]: 현재 항목에 적용할 alt를 기록 (다음 항목으로는 넘어가지 않음)
    apply() {
      const it = this.item(this.s.currentId);
      if (!it || it.ai.status !== 'done') return;
      const d = this.draftFor(it);
      const dec = this.decision(it, d);
      const prev = it.review || {};
      it.review = Object.assign(prev, {
        confirmed: true,
        action: dec.action,
        verdict: dec.final,
        alt: (d.fix || '').trim(),
        memo: (d.memo || '').trim(),
        agreeWithAI: dec.agree,
        altChanged: dec.altChanged,
        confirmedAt: new Date().toISOString(),
        confirmCount: (prev.confirmCount || 0) + 1
      });
      this.emit('item_confirmed', { id: it.id, key: it.key, action: dec.action, verdict: dec.final, aiVerdict: it.ai.verdict });
      this.renderList(); this.decorateFrame(false); this.refreshFormBits(it);
      if (this.allConfirmed()) this.emit('all_confirmed', {});
      this.persist();
    }

    // [다음 →]: 아직 적용하지 않은 다음 이미지로 (현재 필터 우선). 모두 적용했으면 순서대로 다음
    goNext() {
      const it = this.item(this.s.currentId);
      const idx = it ? this.s.items.indexOf(it) : -1;
      const rest = this.s.items.slice(idx + 1).concat(this.s.items.slice(0, Math.max(0, idx)));
      const next = rest.find((i) => !i.review?.confirmed && this.passFilter(i)) || rest.find((i) => !i.review?.confirmed) || rest[0];
      this.emit('next', { from: it?.key, applied: !!it?.review?.confirmed });
      this.navVia = 'next';
      if (next) this.select(next.id, 'next');
      this.navVia = null;
    }

    bulkApprove() {
      const targets = this.s.items.filter((i) => !i.review?.confirmed && i.ai.status === 'done' && i.ai.verdict === '적절' && i.altAttr !== 'missing');
      for (const it of targets) {
        it.review = Object.assign(it.review || {}, {
          confirmed: true, action: 'bulk_approve', verdict: '적합', alt: it.alt ?? '', memo: '',
          agreeWithAI: true, altChanged: false, confirmedAt: new Date().toISOString(), confirmCount: 1
        });
      }
      this.emit('bulk_approve', { count: targets.length, keys: targets.map((t) => t.key) });
      const cur = this.item(this.s.currentId);
      if (cur && cur.review?.confirmed) {
        const next = this.s.items.find((i) => !i.review?.confirmed);
        if (next) this.select(next.id);
      }
      this.renderList(); this.renderPage(); this.renderDetail();
      this.o.afterRender && this.o.afterRender(this);
      if (this.allConfirmed()) this.emit('all_confirmed', {});
      this.persist();
    }

    unlockReport() { this.s.reportUnlocked = true; this.s.stage = 'report'; this.render(); this.persist(); }

    // ============ 수집 ============
    async collect() {
      const lines = this.s.urlsText.split(/\s+/).map((x) => x.trim()).filter(Boolean);
      const prefix = new URL(this.o.allowedPrefix, location.href).href;
      const urls = []; const bad = [];
      for (const l of lines) {
        let u;
        try { u = new URL(l, location.href); } catch { bad.push(l); continue; }
        u.hash = ''; u.search = '';
        if (!u.href.startsWith(prefix)) { bad.push(l); continue; }
        if (!urls.includes(u.href)) urls.push(u.href);
      }
      if (!urls.length || bad.length) {
        this.s.inputError = !lines.length ? '주소를 한 줄 이상 입력해 주세요.'
          : bad.length ? `이 파일럿에서는 안내된 사이트의 주소만 점검할 수 있습니다: ${bad.join(', ')}` : '주소를 확인해 주세요.';
        this.emit('collect_error', { error: this.s.inputError, lines });
        this.render(); return;
      }
      this.s.inputError = '';
      this.s.collecting = true; this.render();
      const t0 = Date.now();
      const pages = []; const items = [];
      try {
        for (const url of urls) {
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) throw new Error(`${url} 을(를) 불러오지 못했습니다 (HTTP ${res.status})`);
          const html = await res.text();
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const u = new URL(url);
          const parts = u.pathname.split('/');
          const file = parts.pop() || 'index.html';
          const folder = parts.pop() || '';
          const pageIdx = pages.length;
          pages.push({ url, path: u.pathname.replace(/^.*\/sites\//, '/'), title: doc.title || file });
          // 소스 코드에서 <img> 태그 위치(줄 번호) 찾기: 문서의 이미지 순서와 소스의 <img> 등장 순서가 같음
          const srcLines = html.split(/\r?\n/);
          const tags = [];
          for (const m of html.matchAll(/<img\b[^>]*>/gi)) tags.push({ tag: m[0], index: m.index });
          const lineAt = (i) => html.slice(0, i).split('\n').length;
          const locOf = (idx) => {
            const t = tags[idx];
            if (!t) return null;
            const startLine = lineAt(t.index);
            const endLine = startLine + (t.tag.match(/\n/g) || []).length;
            const from = Math.max(1, startLine - 2), to = Math.min(srcLines.length, endLine + 2);
            const snippet = [];
            for (let n = from; n <= to; n++) snippet.push({ n, text: srcLines[n - 1] });
            return { file, startLine, endLine, tag: t.tag.replace(/\s*\n\s*/g, ' '), snippet };
          };
          [...doc.images].forEach((img, idx) => {
            const altAttr = img.hasAttribute('alt') ? (img.getAttribute('alt').trim() === '' ? 'empty' : 'present') : 'missing';
            const link = img.closest('a'); const btn = img.closest('button');
            const sec = img.closest('section, header, figure, footer') || img.parentElement;
            const it = {
              id: 'i' + items.length, key: `${folder}/${file}#${idx}`, pageIdx, imgIndex: idx,
              src: new URL(img.getAttribute('src'), url).href,
              alt: img.getAttribute('alt'), altAttr,
              context: {
                pageTitle: doc.title, inLink: !!link, linkText: link ? textOf(link) : '', linkHref: link ? link.getAttribute('href') : '',
                inButton: !!btn, buttonText: btn ? textOf(btn) : '',
                caption: textOf(img.closest('figure')?.querySelector('figcaption')) || '',
                heading: textOf(img.closest('section')?.querySelector('h1,h2,h3')) || '',
                nearbyText: textOf(sec).slice(0, 240)
              },
              loc: locOf(idx),
              ai: { status: 'queued' }, review: null
            };
            it.rule = ruleCheck(it);
            items.push(it);
          });
        }
      } catch (err) {
        this.s.collecting = false;
        this.s.inputError = String(err.message || err);
        this.render(); return;
      }
      await sleep(400);
      this.drafts = {};
      Object.assign(this.s, { pages, items, collecting: false, stage: 'review', filter: 'all', currentId: items[0]?.id || null, report: null, viewPage: 0, focus: false });
      this.openedAt = Date.now();
      if (items[0]) items[0].review = { views: 1 };
      this.emit('collected', { pages: pages.map((p) => p.path), count: items.length, ms: Date.now() - t0 });
      this.render(); this.persist();
      this.startJudging();
    }

    // ============ 판정 ============
    startJudging() {
      if (this.judging) return;
      this.judging = true;
      const queue = this.s.items.filter((i) => i.ai.status !== 'done');
      const n = Math.max(1, this.o.concurrency);
      const worker = async () => { while (queue.length) await this.judgeOne(queue.shift()); };
      Promise.all(Array.from({ length: n }, worker)).then(() => {
        this.judging = false;
        this.emit('judging_done', { live: this.s.items.filter((i) => i.ai.source === 'live').length, fallback: this.s.items.filter((i) => i.ai.source === 'fallback').length });
      });
    }

    // AI 모드
    //  - preset : 판정·수정안 모두 미리 써 둔 값 (튜토리얼, 로컬 테스트)
    //  - suggest: 판정(탐지)은 고정, 수정안만 AI가 작성. 오류·지연 시 바로 미리 써 둔 수정안 (파일럿 본 과제)
    //  - judge  : 판정까지 AI가 수행
    // 화면에는 출처를 표시하지 않음 (참여자에게는 모두 AI 결과로 보임). 출처는 기록에만 남김.
    async judgeOne(it) {
      const mode = window.API.hasServer() ? (this.o.aiMode || 'preset') : 'preset';
      if (mode !== 'judge') return this.presetOne(it, mode === 'suggest');
      it.ai = { status: 'pending' };
      const t0 = Date.now();
      const fb = (window.FALLBACK_JUDGMENTS || {})[it.key];
      let result = null, source = 'preset', error = null;
      {
        // 일시 오류(503 과부하 등)에 대비해 최대 4번, 점점 길게 기다리며 재시도
        const waits = [1500, 3000, 6000];
        for (let attempt = 0; attempt < 4 && !result; attempt++) {
          try {
            const b64 = await rasterize(it.src);
            result = await window.API.judge({
              pid: this.o.pid, imageBase64: b64, mediaType: 'image/png',
              context: { ...it.context, alt: it.alt, altAttr: it.altAttr, ruleResult: it.rule.msg }
            });
            source = 'live';
          } catch (e) {
            error = String(e.message || e);
            if (/unauthorized|limit reached|invalid image/.test(error)) break; // 다시 해도 안 되는 오류
            if (attempt < 3) await sleep(waits[attempt] + Math.random() * 500);
          }
        }
        if (result) error = null;
        if (!result && fb) { result = fb; source = 'fallback'; }
      }
      if (result && VERDICTS.includes(result.verdict)) {
        it.ai = { status: 'done', verdict: result.verdict, role: result.role || '-', summary: result.summary || '', reason: result.reason || '', suggested: result.suggested ?? '', source, error, latencyMs: Date.now() - t0 };
      } else {
        it.ai = { status: 'done', verdict: '확인 필요', role: '-', summary: '(AI 판정을 받지 못했습니다)', reason: 'AI 판정 요청이 실패해 직접 확인이 필요합니다.', suggested: it.alt || '', source: 'error', error, latencyMs: Date.now() - t0 };
      }
      this.emit('judged', { key: it.key, verdict: it.ai.verdict, source, latencyMs: it.ai.latencyMs, error });
      this.afterJudged(it);
    }

    // 판정은 미리 써 둔 값으로 고정. withAiSuggest면 수정안만 AI에게 한 번 요청하고, 실패하면 바로 미리 써 둔 수정안 사용
    async presetOne(it, withAiSuggest) {
      it.ai = { status: 'pending' };
      const t0 = Date.now();
      const fb = (window.FALLBACK_JUDGMENTS || {})[it.key];
      const minWait = sleep(900 + Math.random() * 1400); // AI가 판정하는 것처럼 보이도록 최소 대기
      if (!fb) {
        await minWait;
        it.ai = { status: 'done', verdict: '확인 필요', role: '-', summary: '', reason: '이미지와 주변 문맥을 보고 직접 확인해 주세요.', suggested: it.alt || '', source: 'error', suggestSource: 'none', latencyMs: Date.now() - t0 };
        this.emit('judged', { key: it.key, verdict: it.ai.verdict, source: 'error' });
        return this.afterJudged(it);
      }
      let suggested = fb.suggested ?? '', suggestSource = 'preset', error = null;
      if (withAiSuggest && fb.verdict !== '적절') {
        try {
          const b64 = await rasterize(it.src);
          const r = await window.API.suggest({
            pid: this.o.pid, imageBase64: b64, mediaType: 'image/png',
            context: { ...it.context, alt: it.alt, altAttr: it.altAttr },
            finding: { verdict: fb.verdict, role: fb.role, reason: fb.reason }
          });
          const s = typeof r?.suggested === 'string' ? r.suggested.trim() : null;
          // 장식 이미지가 아닌데 빈 문장이 오면 잘못된 응답으로 보고 미리 써 둔 문장 사용
          if (s !== null && (s !== '' || fb.role === '장식')) { suggested = s; suggestSource = 'live'; }
          else { suggestSource = 'fallback'; error = 'empty suggestion'; }
        } catch (e) {
          suggestSource = 'fallback'; error = String(e.message || e);
        }
      }
      await minWait;
      it.ai = { status: 'done', verdict: fb.verdict, role: fb.role, summary: fb.summary, reason: fb.reason, suggested,
        source: 'preset', suggestSource, error, latencyMs: Date.now() - t0 };
      this.emit('judged', { key: it.key, verdict: it.ai.verdict, source: 'preset', suggestSource, latencyMs: it.ai.latencyMs, error });
      this.afterJudged(it);
    }

    afterJudged(it) {
      this.persist();
      // 부분 갱신: 목록은 항상, 상세는 현재 항목일 때만 (입력 중 덮어쓰기 방지: 판정 전엔 폼이 없음)
      this.renderList();
      this.decorateFrame(false);
      if (this.s.currentId === it.id) this.renderDetail();
      this.o.afterRender && this.o.afterRender(this);
    }

    // ============ 리포트 ============
    async generateReport() {
      const btn = this.root.querySelector('[data-act=generate]');
      if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spin"></span> 리포트 생성 중…'; }
      await sleep(900);
      this.s.report = { generatedAt: new Date().toISOString() };
      this.emit('report_generated', {});
      this.render(); this.persist();
    }

    reportData() {
      const rows = this.s.items.map((it, n) => ({
        no: n + 1, page: this.s.pages[it.pageIdx], it,
        verdict: it.review?.verdict || AI_TO_FINAL[it.ai.verdict] || '부적합',
        finalAlt: it.review?.alt ?? it.ai.suggested,
        memo: it.review?.memo || '',
        agree: it.review?.agreeWithAI
      }));
      const sum = { total: rows.length, ok: 0, bad: 0 };
      rows.forEach((r) => { if (r.verdict === '적합') sum.ok++; else sum.bad++; });
      sum.rate = sum.total ? Math.round((sum.ok / sum.total) * 1000) / 10 : 0;
      return { rows, sum };
    }

    // 고칠 사람을 위한 요약: 파일별로 고쳐야 할 줄 번호
    fixListHtml(rows) {
      const byFile = new Map();
      rows.filter((r) => r.verdict === '부적합' && r.it.loc).forEach((r) => {
        const f = r.it.loc.file;
        if (!byFile.has(f)) byFile.set(f, []);
        byFile.get(f).push({ line: r.it.loc.startLine, no: r.no });
      });
      if (!byFile.size) return '<div class="rp-todo"><b>고쳐야 할 곳</b> 없음 — 모든 이미지의 대체 텍스트가 적합합니다.</div>';
      const items = [...byFile].map(([f, ls]) => `<li><code>${esc(f)}</code> ${ls.sort((a, b) => a.line - b.line).map((l) => `<b>${l.line}</b>`).join(' · ')}행 <span class="muted">(${ls.length}건)</span></li>`).join('');
      const total = [...byFile.values()].reduce((n, ls) => n + ls.length, 0);
      return `<div class="rp-todo"><b>고쳐야 할 곳 ${total}건</b> <span class="muted">— 각 파일에서 아래 줄의 &lt;img&gt; alt를 상세 결과의 수정안대로 바꾸면 됩니다.</span><ul>${items}</ul></div>`;
    }

    // 근거: 검토자가 AI와 다르게 판정했다면 AI 근거 대신 검토자 메모를 앞세움
    reasonHtml(r) {
      const memo = r.memo ? `<div class="rp-memo">검토자 의견: ${esc(r.memo)}</div>` : '';
      if (r.agree === false) return `${memo || `<div class="rp-memo">검토자가 AI 판정(${esc(r.it.ai.verdict)})과 다르게 ‘${esc(r.verdict)}’으로 판정했습니다.</div>`}`;
      return `${esc(r.it.ai.reason)}${memo}`;
    }
    reasonText(r) {
      if (r.agree === false) return r.memo || `검토자가 AI 판정(${r.it.ai.verdict})과 다르게 판정`;
      return r.it.ai.reason + (r.memo ? ` / 검토자 의견: ${r.memo}` : '');
    }

    reportHtml(forExport) {
      const { rows, sum } = this.reportData();
      const date = new Date(this.s.report?.generatedAt || Date.now()).toLocaleDateString('ko-KR');
      const site = this.s.pages[0]?.title.split(' - ')[0] || '';
      const altCell = (it) => it.altAttr === 'missing' ? '<em class="none">alt 없음</em>' : it.altAttr === 'empty' ? '<code>alt=""</code>' : `<code>${esc(it.alt)}</code>`;
      const pages = this.s.pages.map((p, pi) => {
        const rs = rows.filter((r) => r.it.pageIdx === pi);
        return `<h4 class="rp-page">${esc(p.title)} <span>${esc(p.url)}</span></h4>
        <table class="rp-table"><colgroup><col class="c-no"><col class="c-loc"><col class="c-alt"><col class="c-v"><col class="c-why"><col class="c-fix"></colgroup><thead><tr><th>No.</th><th>위치</th><th>현재 alt</th><th>판정</th><th>근거</th><th>수정 제안</th></tr></thead><tbody>
        ${rs.map((r) => `<tr>
          <td>${r.no}</td>
          <td class="rp-loc"><img src="${esc(r.it.src)}" alt="">${r.it.loc ? `<div class="rp-line">${esc(r.it.loc.file)} · <b>${r.it.loc.startLine}행</b></div>` : ''}<div>페이지 내 ${r.it.imgIndex + 1}번째 이미지${r.it.context.heading ? `<br><span>‘${esc(r.it.context.heading)}’ 영역</span>` : ''}${r.it.context.inLink ? '<br><span>링크 이미지</span>' : r.it.context.inButton ? '<br><span>버튼 이미지</span>' : ''}</div></td>
          <td>${altCell(r.it)}</td>
          <td><span class="badge ${VCLASS[r.verdict]}">${esc(r.verdict)}</span><div class="rp-rule" style="white-space:nowrap">AI: ${esc(r.it.ai.verdict)}</div></td>
          <td>${this.reasonHtml(r)}</td>
          <td class="rp-fix">${r.verdict === '적합' ? '<span class="muted">현재 alt 유지</span>'
            : r.it.loc ? `<div class="rp-fixline">✎ <b>${esc(r.it.loc.file)} ${r.it.loc.startLine}행</b>을 아래처럼 고치세요</div><div class="rp-diff"><div class="del"><span>−</span><span class="dc">${markAlt(r.it.loc.tag)}</span></div><div class="add"><span>+</span><span class="dc">${markAlt(fixedTag(r.it.loc.tag, r.finalAlt))}</span></div></div>`
            : `<code>alt="${esc(r.finalAlt)}"</code>`}</td>
        </tr>`).join('')}
        </tbody></table>`;
      }).join('');
      return `<div class="rp">
        <div class="rp-head"><div><div class="rp-kicker">웹 접근성 점검 리포트 (초안)</div><h3>${esc(site)} · 대체 텍스트 점검 결과</h3></div>
          <div class="rp-metaq">점검일 ${date}<br>점검 기준 KWCAG 2.2<br>점검 페이지 ${this.s.pages.length}개</div></div>
        <div class="rp-item"><b>검사 항목 ${KWCAG.id} ${KWCAG.name}</b> — ${KWCAG.desc}</div>
        <div class="rp-tiles">
          <div class="tile"><span>전체</span><b>${sum.total}</b></div>
          <div class="tile ok"><span>적합 (준수)</span><b>${sum.ok}</b></div>
          <div class="tile bad"><span>부적합 (수정 필요)</span><b>${sum.bad}</b></div>
          <div class="tile"><span>수정 전 준수율</span><b>${sum.rate}%</b></div>
        </div>
        ${this.fixListHtml(rows)}
        <h4>상세 결과</h4>
        ${pages}
        <p class="rp-foot">이 리포트는 AltFit의 AI 판정을 바탕으로 만들고, 검토자가 최종 판정(적합/부적합)을 확정한 내용입니다.</p>
      </div>`;
    }

    renderReport(body) {
      if (!this.s.report) {
        const { sum } = this.reportData();
        body.innerHTML = `<div class="af-input center">
          <h3>리포트 초안 만들기</h3>
          <p class="muted">확정한 검토 결과 ${sum.total}건으로 KWCAG 2.2 항목명, 페이지, 위치, 현재 alt, 판정·근거, 수정 제안이 담긴 리포트 초안을 만듭니다.</p>
          <button class="btn primary lg" data-act="generate" data-guide="generate">리포트 생성</button>
        </div>`;
        return;
      }
      body.innerHTML = `<div class="af-report">
        <div class="af-report-bar">
          <span class="muted">미리보기</span>
          <div class="grow"></div>
          <button class="btn small ghost" data-act="export-html" data-guide="export">HTML로 내보내기</button>
          <button class="btn small ghost" data-act="export-csv">엑셀(CSV)로 내보내기</button>
          ${this.o.mode === 'main' ? '<button class="btn small finish" data-act="report-done" data-guide="report-done">리포트 확인 완료</button>' : ''}
        </div>
        ${this.reportHtml(false)}
      </div>`;
    }

    download(name, content, type) {
      const blob = new Blob([content], { type });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    }

    exportHtml() {
      const css = document.getElementById('report-css')?.textContent || '';
      const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>대체 텍스트 점검 리포트</title><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Nanum+Gothic+Coding:wght@400;700&display=swap"><style>${css}</style></head><body style="margin:24px">${this.reportHtml(true)}</body></html>`;
      this.download('AltFit_대체텍스트_점검리포트.html', html, 'text/html;charset=utf-8');
      this.emit('export', { format: 'html' });
    }

    exportCsv() {
      const { rows } = this.reportData();
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const head = ['No', '검사 항목', '페이지', '파일', '행', '이미지 URL', '현재 alt', '최종 판정', 'AI 판정', '근거', '수정 제안 alt', '수정 전 코드', '수정 후 코드'];
      const lines = rows.map((r) => [r.no, `${KWCAG.id} ${KWCAG.name}`, r.page.title, r.it.loc?.file || '', r.it.loc?.startLine || '', r.it.src,
        r.it.altAttr === 'missing' ? '(alt 없음)' : r.it.alt, r.verdict, r.it.ai.verdict, this.reasonText(r),
        r.verdict === '적합' ? '(현재 alt 유지)' : r.finalAlt,
        r.it.loc?.tag || '', r.verdict === '적합' ? '' : (r.it.loc ? fixedTag(r.it.loc.tag, r.finalAlt) : '')].map(q).join(','));
      this.download('AltFit_대체텍스트_점검결과.csv', '﻿' + [head.map(q).join(','), ...lines].join('\r\n'), 'text/csv;charset=utf-8');
      this.emit('export', { format: 'csv' });
    }
  }

  window.AltFitTool = AltFitTool;
})();
