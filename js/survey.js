// 설문 렌더러. answers 객체(평면 key→value)에 바로 기록합니다.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function itemHtml(it, a) {
    const req = it.required ? '<span class="req" aria-hidden="true">*</span>' : '';
    const qid = 'q_' + it.id;
    switch (it.type) {
      case 'note':
        return `<div class="note">${it.html}</div>`;
      case 'single':
      case 'multi': {
        const isMulti = it.type === 'multi';
        const cur = a[it.id];
        const opts = it.options.map((o, i) => {
          const checked = isMulti ? (Array.isArray(cur) && cur.includes(o)) : cur === o;
          const otherField = it.other === o
            ? ` <input type="text" class="other-input" data-other="${it.id}" value="${esc(a[it.id + '_other'] || '')}" placeholder="직접 입력" aria-label="${esc(o)} 직접 입력">`
            : '';
          return `<label class="opt"><input type="${isMulti ? 'checkbox' : 'radio'}" name="${qid}" value="${esc(o)}" data-id="${it.id}" data-kind="${it.type}" ${checked ? 'checked' : ''}> <span>${esc(o)}</span>${otherField}</label>`;
        }).join('');
        return `<fieldset class="q" id="${qid}"><legend>${esc(it.q)}${req}${isMulti ? ' <span class="hint">(복수 선택)</span>' : ''}</legend><div class="opts">${opts}</div></fieldset>`;
      }
      case 'text':
        return `<div class="q" id="${qid}"><label class="qlabel" for="${qid}_i">${esc(it.q)}${req}</label><input id="${qid}_i" type="text" data-id="${it.id}" data-kind="text" value="${esc(a[it.id] || '')}" placeholder="${esc(it.placeholder || '')}"></div>`;
      case 'longtext':
        return `<div class="q" id="${qid}"><label class="qlabel" for="${qid}_i">${esc(it.q)}${req}</label><textarea id="${qid}_i" rows="3" data-id="${it.id}" data-kind="text">${esc(a[it.id] || '')}</textarea></div>`;
      case 'matrix': {
        const n = it.scale;
        const head = Array.from({ length: n }, (_, i) => `<th scope="col">${i + 1}</th>`).join('');
        const rows = it.rows.map((r) => {
          const cells = Array.from({ length: n }, (_, i) => {
            const v = i + 1;
            return `<td><label class="cell"><input type="radio" name="m_${r.id}" value="${v}" data-id="${r.id}" data-kind="scale" ${a[r.id] === v ? 'checked' : ''} aria-label="${esc(r.label)}: ${v}점"></label></td>`;
          }).join('');
          return `<tr id="row_${r.id}"><th scope="row">${esc(r.label)}</th>${cells}</tr>`;
        }).join('');
        return `<div class="q" id="${qid}">${it.q ? `<div class="qlabel">${esc(it.q)}${req}</div>` : ''}
          <div class="scale-legend"><span>1 = ${esc(it.left)}</span><span>${n} = ${esc(it.right)}</span></div>
          <div class="matrix-wrap"><table class="matrix s${n}"><thead><tr><th></th>${head}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
      }
      case 'tlx': {
        const rows = it.rows.map((r) => {
          const v = a[r.id];
          const touched = typeof v === 'number';
          return `<div class="tlx ${touched ? 'touched' : ''}" id="row_${r.id}">
            <div class="tlx-head"><b>${esc(r.label)}</b> <span class="tlx-q">${esc(r.q)}</span></div>
            <div class="tlx-ticks" aria-hidden="true">${Array.from({ length: 21 }, (_, i) => `<i class="${i % 2 === 0 ? 'major' : ''}"></i>`).join('')}</div>
            <input type="range" min="0" max="100" step="1" value="${touched ? v : 50}" data-id="${r.id}" data-kind="tlx" aria-label="${esc(r.label)}: 0 ${esc(r.left)} ~ 100 ${esc(r.right)}">
            <div class="tlx-ends"><span>${esc(r.left)}</span><span class="tlx-val">${touched ? v : '아직 선택 안 함'}</span><span>${esc(r.right)}</span></div>
          </div>`;
        }).join('');
        return `<div class="q" id="${qid}">${rows}</div>`;
      }
    }
    return '';
  }

  function render(container, def, answers) {
    const secs = def.sections.map((s) => `
      <section class="survey-sec">
        ${s.title ? `<h3>${esc(s.title)}</h3>` : ''}
        ${s.desc ? `<p class="desc">${esc(s.desc)}</p>` : ''}
        ${s.items.map((it) => itemHtml(it, answers)).join('')}
      </section>`).join('');
    container.innerHTML = `
      <h2>${esc(def.title)}</h2>
      ${def.intro ? `<p class="intro">${def.intro}</p>` : ''}
      <p class="hint">별도 표기가 없으면 척도는 1 = 전혀 그렇지 않다 ~ 7 = 매우 그렇다 입니다. <span class="req">*</span> 표시는 필수 문항입니다.</p>
      ${secs}`;

    container.addEventListener('change', (e) => onInput(e, def, answers, container));
    container.addEventListener('input', (e) => {
      const el = e.target;
      if (el.dataset.kind === 'tlx' || el.dataset.kind === 'text' || el.dataset.other) onInput(e, def, answers, container);
    });
  }

  function findItem(def, id) {
    for (const s of def.sections) for (const it of s.items) if (it.id === id) return it;
    return null;
  }

  function onInput(e, def, a, container) {
    const el = e.target;
    if (el.dataset.other) { a[el.dataset.other + '_other'] = el.value; return; }
    const id = el.dataset.id; const kind = el.dataset.kind;
    if (!id) return;
    if (kind === 'single') a[id] = el.value;
    else if (kind === 'multi') {
      const it = findItem(def, id);
      let cur = Array.isArray(a[id]) ? a[id].slice() : [];
      if (el.checked) cur.push(el.value); else cur = cur.filter((x) => x !== el.value);
      // "없음/해당 없음"은 다른 선택과 함께 쓸 수 없음
      if (it && it.exclusive) {
        if (el.checked && el.value === it.exclusive) cur = [it.exclusive];
        else if (el.checked) cur = cur.filter((x) => x !== it.exclusive);
        container.querySelectorAll(`input[data-id="${id}"]`).forEach((cb) => { cb.checked = cur.includes(cb.value); });
      }
      a[id] = cur;
    } else if (kind === 'scale') a[id] = Number(el.value);
    else if (kind === 'tlx') {
      a[id] = Number(el.value);
      const row = el.closest('.tlx');
      row.classList.add('touched');
      row.querySelector('.tlx-val').textContent = el.value;
    } else if (kind === 'text') a[id] = el.value;
    const row = el.closest('.q, tr, .tlx');
    if (row) row.classList.remove('missing');
    const tr = el.closest('tr'); if (tr) tr.classList.remove('missing');
  }

  // 필수 문항 검사. 빠진 요소 id 목록을 반환하고 화면에 표시합니다.
  function validate(container, def, a) {
    const missing = [];
    for (const s of def.sections) for (const it of s.items) {
      if (!it.required) continue;
      if (it.type === 'matrix' || it.type === 'tlx') {
        for (const r of it.rows) if (typeof a[r.id] !== 'number') missing.push('row_' + r.id);
      } else if (it.type === 'multi') {
        if (!Array.isArray(a[it.id]) || !a[it.id].length) missing.push('q_' + it.id);
      } else if (!a[it.id] || (typeof a[it.id] === 'string' && !a[it.id].trim())) missing.push('q_' + it.id);
    }
    container.querySelectorAll('.missing').forEach((n) => n.classList.remove('missing'));
    missing.forEach((id) => { const n = container.querySelector('#' + id); if (n) n.classList.add('missing'); });
    if (missing.length) {
      const first = container.querySelector('#' + missing[0]);
      if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    return missing;
  }

  window.Survey = { render, validate, esc };
})();
