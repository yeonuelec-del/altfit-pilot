/**
 * AltFit 파일럿 백엔드 (Google Apps Script)
 *  1) 응답 저장: 이 스크립트가 연결된 Google 시트에 기록
 *  2) AI 판정: Gemini API 호출 프록시 (API 키는 브라우저에 노출되지 않음)
 *
 * 설정 (README.md 참고)
 *  - 프로젝트 설정 > 스크립트 속성
 *      GEMINI_API_KEY : Gemini API 키 (Google AI Studio에서 발급)
 *      ACCESS_TOKEN   : js/config.js 의 ACCESS_TOKEN 과 같은 값
 *  - 배포 > 새 배포 > 웹 앱 (실행: 나, 액세스: 모든 사용자)
 */

const MODEL = 'gemini-3.5-flash-lite';
const THINKING_LEVEL = 'low';    // minimal(가장 빠름, 모델 기본값) / low / medium / high
const MAX_JUDGE_PER_PID = 60;    // 참여자 1명당 판정 요청 상한 (API 비용 보호)
const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
const GEMINI_API_REVISION = '2026-05-20';

// ---------------- 진입점 ----------------
function doGet() {
  return json_({ ok: true, msg: 'AltFit pilot endpoint is running.' });
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    const token = PropertiesService.getScriptProperties().getProperty('ACCESS_TOKEN');
    if (!token || req.token !== token) throw new Error('unauthorized');
    if (req.action === 'suggest') out = { ok: true, result: suggest_(req) };
    else if (req.action === 'judge') out = { ok: true, result: judge_(req) };
    else if (req.action === 'save') out = save_(req);
    else if (req.action === 'ping') out = { ok: true };
    else throw new Error('unknown action');
  } catch (err) {
    out = { ok: false, error: String(err && err.message || err) };
  }
  return json_(out);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ---------------- AI 판정 ----------------
const SYSTEM_PROMPT = [
  '당신은 한국형 웹 콘텐츠 접근성 지침(KWCAG 2.2)에 따라 웹사이트를 점검하는 숙련된 웹 접근성 점검 전문가입니다.',
  '검사 항목은 "5.1.1 적절한 대체 텍스트 제공: 텍스트 아닌 콘텐츠는 그 의미나 용도를 인식할 수 있도록 대체 텍스트를 제공해야 한다."입니다.',
  '',
  '이미지 1장과 그 이미지가 놓인 페이지 문맥(현재 alt, 감싼 링크·버튼, 캡션, 주변 텍스트)을 받으면, 현재 alt가 이 자리에서 적절한지 판정하세요.',
  '',
  '판정 기준',
  '- 정보 이미지: 이미지가 전하는 핵심 내용을 담아야 합니다. 글자가 들어간 이미지는 그 글자 정보를, 차트·지도·표는 제목과 핵심 수치·위치를 담아야 합니다.',
  '- 링크·버튼 이미지: 눌렀을 때의 기능이나 이동할 곳을 알려야 합니다. 링크·버튼 안에 다른 텍스트가 없는데 alt가 비어 있으면 부적절입니다.',
  '- 장식 이미지: 전할 정보가 없으면 alt=""가 적절합니다. 장식 이미지에 설명을 넣으면 불필요한 낭독이므로 부적절입니다.',
  '- alt가 이미지 내용과 다르거나(불일치), 파일명·"이미지"·"배너" 같은 의미 없는 말이거나, 핵심 정보를 빠뜨리면 부적절입니다.',
  '- alt가 바로 옆 링크 텍스트·캡션과 그대로 중복되거나, 짧지만 주변 문맥으로 보완되어 허용 여부가 문맥에 달린 경우는 "확인 필요"입니다.',
  '- 현재 alt가 이미지의 의미·용도를 충분히 전달하면 "적절"입니다. 사소한 표현 차이로 부적절 판정을 내리지 마세요.',
  '',
  '작성 규칙 (모두 한국어)',
  '- image_summary: 이미지에 실제로 보이는 것(글자는 그대로 옮김)을 한두 문장으로.',
  '- reason: 현재 alt와 이미지·문맥을 비교한 판정 근거를 1~2문장으로, 점검 리포트에 그대로 실을 수 있게 구체적으로.',
  '- suggested_alt: 이 자리에 넣을 대체 텍스트. "~의 이미지", "~사진입니다" 같은 군더더기 없이 간결하게. 장식 이미지면 빈 문자열. 현재 alt가 적절하면 현재 alt를 그대로.'
].join('\n');

const SCHEMA = {
  type: 'object',
  properties: {
    image_role: { type: 'string', enum: ['정보', '링크', '버튼', '장식', '복합'] },
    image_summary: { type: 'string' },
    verdict: { type: 'string', enum: ['적절', '부적절', '확인 필요'] },
    reason: { type: 'string' },
    suggested_alt: { type: 'string' }
  },
  required: ['image_role', 'image_summary', 'verdict', 'reason', 'suggested_alt']
};

// Gemini Interactions API 한 번 호출. 완료되지 않았거나 텍스트가 없으면 오류로 처리
function callGemini_(body) {
  const key = PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw new Error('GEMINI_API_KEY not set');
  const res = UrlFetchApp.fetch(GEMINI_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': key, 'Api-Revision': GEMINI_API_REVISION },
    payload: JSON.stringify(Object.assign({ model: MODEL, store: false }, body)),
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const raw = res.getContentText() || '{}';
  let data;
  try { data = JSON.parse(raw); } catch (e) { throw new Error('Gemini API ' + code + ': ' + raw.slice(0, 300)); }
  if (code !== 200) throw new Error('Gemini API ' + code + ': ' + ((data.error && data.error.message) || raw.slice(0, 300)));
  if (data.status !== 'completed') throw new Error('Gemini status ' + data.status + (data.errors ? ' ' + JSON.stringify(data.errors).slice(0, 300) : ''));
  const text = (data.steps || [])
    .filter(function (s) { return s.type === 'model_output'; })
    .map(function (s) { return (s.content || []).filter(function (c) { return c.type === 'text'; }).map(function (c) { return c.text; }).join(''); })
    .join('');
  if (!text) throw new Error('Gemini returned no text');
  return { text: text, data: data };
}

function contextText_(c) {
  const altLine = c.altAttr === 'missing' ? '(alt 속성 없음)' : c.altAttr === 'empty' ? 'alt="" (빈 값)' : 'alt="' + c.alt + '"';
  const lines = [
    '페이지 제목: ' + (c.pageTitle || ''),
    '현재 대체 텍스트: ' + altLine,
    c.inLink ? '링크 안의 이미지: 예 (링크 텍스트: ' + (c.linkText ? '"' + c.linkText + '"' : '없음') + ', 이동: ' + (c.linkHref || '') + ')' : '링크 안의 이미지: 아니오',
    c.inButton ? '버튼 안의 이미지: 예 (버튼 텍스트: ' + (c.buttonText ? '"' + c.buttonText + '"' : '없음') + ')' : null,
    c.caption ? '캡션: "' + c.caption + '"' : null,
    c.heading ? '이미지가 속한 영역의 제목: "' + c.heading + '"' : null,
    c.nearbyText ? '주변 텍스트: "' + c.nearbyText + '"' : null,
    c.ruleResult ? '규칙 기반 점검 결과: ' + c.ruleResult : null
  ].filter(Boolean);
  return lines.join('\n') + '\n\n위 이미지의 현재 대체 텍스트가 이 자리에서 적절한지 판정하세요.';
}

function judge_(req) {
  if (!req.imageBase64 || req.imageBase64.length > 5 * 1024 * 1024) throw new Error('invalid image');

  // 참여자별 요청 상한
  const cache = CacheService.getScriptCache();
  const ck = 'judge_' + String(req.pid || 'anon');
  const n = Number(cache.get(ck) || 0);
  if (n >= MAX_JUDGE_PER_PID) throw new Error('judge limit reached');
  cache.put(ck, String(n + 1), 21600);

  const t0 = Date.now();
  const out = callGemini_({
    system_instruction: SYSTEM_PROMPT,
    input: [
      { type: 'image', data: req.imageBase64, mime_type: req.mediaType || 'image/png' },
      { type: 'text', text: contextText_(req.context || {}) }
    ],
    response_format: { type: 'text', mime_type: 'application/json', schema: SCHEMA },
    generation_config: { thinking_level: THINKING_LEVEL, max_output_tokens: 4000 }
  });
  const data = out.data;
  const p = JSON.parse(out.text);
  if (['적절', '부적절', '확인 필요'].indexOf(p.verdict) < 0) throw new Error('invalid verdict: ' + p.verdict);
  const result = {
    verdict: p.verdict, role: p.image_role, summary: p.image_summary, reason: p.reason, suggested: p.suggested_alt,
    model: data.model || MODEL
  };

  try {
    appendObjects_('ai_log', [{
      server_time: new Date(), pid: req.pid, page: req.context && req.context.pageTitle, current_alt: req.context && req.context.alt,
      verdict: result.verdict, role: result.role, suggested: result.suggested, reason: result.reason,
      latency_ms: Date.now() - t0, model: result.model,
      input_tokens: data.usage && data.usage.total_input_tokens, output_tokens: data.usage && data.usage.total_output_tokens,
      thought_tokens: data.usage && data.usage.total_thought_tokens
    }]);
  } catch (e) { /* 로그 실패는 무시 */ }

  return result;
}

// ---------------- 수정 제안 (파일럿용) ----------------
// 파일럿에서는 판정(탐지)을 고정하고, 그 판정에 맞는 alt 수정안만 AI가 작성합니다.
const SUGGEST_PROMPT = [
  '당신은 한국형 웹 콘텐츠 접근성 지침(KWCAG 2.2) "5.1.1 적절한 대체 텍스트 제공"에 따라 대체 텍스트를 고치는 웹 접근성 전문가입니다.',
  '이미지 1장, 페이지 문맥, 그리고 이미 확정된 점검 결과(판정·근거)가 주어집니다. 점검 결과는 바꾸지 말고, 그 결과에 맞게 이 자리에 넣을 대체 텍스트만 작성하세요.',
  '',
  '작성 규칙 (한국어)',
  '- 정보 이미지: 이미지가 전하는 핵심 내용. 글자가 있으면 그 정보를, 차트·지도·표는 제목과 핵심 수치·위치를.',
  '- 링크·버튼 이미지: 눌렀을 때의 기능이나 이동할 곳.',
  '- 장식 이미지(전할 정보가 없음): 빈 문자열.',
  '- "~의 이미지", "~사진입니다" 같은 군더더기 없이 간결하게. 한 문장 또는 쉼표로 이은 짧은 구.'
].join('\n');

const SUGGEST_SCHEMA = {
  type: 'object',
  properties: { suggested_alt: { type: 'string' } },
  required: ['suggested_alt']
};

function suggest_(req) {
  if (!req.imageBase64 || req.imageBase64.length > 5 * 1024 * 1024) throw new Error('invalid image');
  const cache = CacheService.getScriptCache();
  const ck = 'judge_' + String(req.pid || 'anon');
  const n = Number(cache.get(ck) || 0);
  if (n >= MAX_JUDGE_PER_PID) throw new Error('judge limit reached');
  cache.put(ck, String(n + 1), 21600);

  const f = req.finding || {};
  const t0 = Date.now();
  const out = callGemini_({
    system_instruction: SUGGEST_PROMPT,
    input: [
      { type: 'image', data: req.imageBase64, mime_type: req.mediaType || 'image/png' },
      { type: 'text', text: contextText_(req.context || {}).replace(/\n\n위 이미지의[^\n]*$/, '') +
        '\n\n확정된 점검 결과: ' + (f.verdict || '') + (f.role ? ' (이미지 역할: ' + f.role + ')' : '') +
        '\n근거: ' + (f.reason || '') +
        '\n\n이 결과에 맞게 이 자리에 넣을 대체 텍스트를 작성하세요.' }
    ],
    response_format: { type: 'text', mime_type: 'application/json', schema: SUGGEST_SCHEMA },
    generation_config: { thinking_level: THINKING_LEVEL, max_output_tokens: 1500 }
  });
  const p = JSON.parse(out.text);
  if (typeof p.suggested_alt !== 'string') throw new Error('invalid suggestion');
  const result = { suggested: p.suggested_alt.trim(), model: out.data.model || MODEL };
  try {
    appendObjects_('ai_log', [{
      server_time: new Date(), pid: req.pid, kind: 'suggest', page: req.context && req.context.pageTitle,
      current_alt: req.context && req.context.alt, verdict: f.verdict, suggested: result.suggested,
      latency_ms: Date.now() - t0, model: result.model,
      input_tokens: out.data.usage && out.data.usage.total_input_tokens, output_tokens: out.data.usage && out.data.usage.total_output_tokens,
      thought_tokens: out.data.usage && out.data.usage.total_thought_tokens
    }]);
  } catch (e) { /* 로그 실패는 무시 */ }
  return result;
}

// ---------------- 응답 저장 ----------------
function save_(req) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const stage = String(req.stage || '');
    const p = req.payload || {};
    if (stage.indexOf('progress:') === 0) {
      appendObjects_('progress', [Object.assign(
        { server_time: new Date(), pid: req.pid, stage: stage.slice(9), client_time: req.clientTime, version: req.version },
        flatten_({ answers: p.answers || {} }, '')
      )]);
      return { ok: true };
    }
    if (stage === 'final') {
      // 재전송 중복 방지
      const sh = sheet_('responses');
      if (sh.getLastRow() > 1) {
        const header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
        const col = header.indexOf('pid');
        if (col >= 0) {
          const pids = sh.getRange(2, col + 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return r[0]; });
          if (pids.indexOf(req.pid) >= 0) return { ok: true, duplicate: true };
        }
      }
      const row = Object.assign(
        { server_time: new Date(), pid: p.pid, version: p.version, started_at: p.startedAt, finished_at: p.finishedAt },
        flatten_({ score: p.scores, time: p.timings, sum: p.summary, env: p.env }, ''),
        flatten_(p.answers || {}, 'a_')
      );
      appendObjects_('responses', [row]);
      appendObjects_('items', (p.items || []).map(function (it) { return Object.assign({ pid: p.pid }, it); }));
      appendObjects_('events', (p.events || []).map(function (ev) {
        return { pid: p.pid, t: ev.t, step: ev.step, type: ev.type, data: JSON.stringify(ev.data || {}) };
      }));
      return { ok: true };
    }
    throw new Error('unknown stage');
  } finally {
    lock.releaseLock();
  }
}

// ---------------- 시트 유틸 ----------------
function sheet_(name) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function flatten_(obj, prefix) {
  const out = {};
  Object.keys(obj || {}).forEach(function (k) {
    const v = obj[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = flatten_(v, '');
      Object.keys(inner).forEach(function (ik) { out[prefix + k + '_' + ik] = inner[ik]; });
    } else out[prefix + k] = v;
  });
  return out;
}

function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number' && isNaN(v)) return '';
  if (Array.isArray(v)) v = v.join('; ');
  else if (typeof v === 'object' && !(v instanceof Date)) v = JSON.stringify(v);
  if (typeof v === 'string' && v.length > 49000) v = v.slice(0, 49000) + '…';
  return v;
}

// 객체 배열을 시트에 추가. 처음 보는 키는 헤더에 열로 추가합니다.
function appendObjects_(name, objs) {
  if (!objs || !objs.length) return;
  const sh = sheet_(name);
  let header = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].filter(String) : [];
  const keys = [];
  objs.forEach(function (o) { Object.keys(o).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); }); });
  const missing = keys.filter(function (k) { return header.indexOf(k) < 0; });
  if (missing.length) {
    header = header.concat(missing);
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  const rows = objs.map(function (o) { return header.map(function (h) { return cell_(o[h]); }); });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, header.length).setValues(rows);
}

// ---------------- 데이터 비우기 ----------------
const DATA_TABS = ['responses', 'items', 'events', 'progress', 'ai_log'];

// 시트를 열면 위쪽 메뉴에 "AltFit"이 생깁니다
function onOpen() {
  SpreadsheetApp.getUi().createMenu('AltFit')
    .addItem('응답 데이터 모두 비우기', 'clearAllPilotData')
    .addToUi();
}

// 파일럿이 만든 탭만 지웁니다 (다른 탭은 건드리지 않음). 지운 탭은 다음 응답이 들어오면 자동으로 다시 생깁니다.
function clearAllPilotData() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const targets = DATA_TABS.map(function (n) { return ss.getSheetByName(n); }).filter(Boolean);
  if (!targets.length) { notify_('지울 데이터 탭이 없습니다.'); return; }
  const rows = targets.map(function (s) { return s.getName() + ' ' + Math.max(0, s.getLastRow() - 1) + '줄'; }).join(', ');
  try {
    const ui = SpreadsheetApp.getUi();
    const ok = ui.alert('응답 데이터 모두 비우기', '다음 탭을 삭제합니다. 되돌릴 수 없어요.\n\n' + rows + '\n\n계속할까요?', ui.ButtonSet.OK_CANCEL);
    if (ok !== ui.Button.OK) return;
  } catch (e) { /* 편집기에서 실행하면 확인 창 없이 진행 */ }
  // 시트에는 탭이 최소 1개 있어야 하므로, 다 지워질 상황이면 빈 탭을 먼저 하나 만들어 둠
  if (ss.getSheets().length === targets.length) ss.insertSheet('시트1');
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { targets.forEach(function (s) { ss.deleteSheet(s); }); } finally { lock.releaseLock(); }
  notify_('삭제 완료: ' + rows);
}

function notify_(msg) {
  Logger.log(msg);
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'AltFit', 6); } catch (e) { /* 무시 */ }
}

// 편집기에서 한 번 실행해 권한 승인 + 키 동작 확인용
function testSetup() {
  const props = PropertiesService.getScriptProperties();
  Logger.log('ACCESS_TOKEN set: ' + !!props.getProperty('ACCESS_TOKEN'));
  Logger.log('GEMINI_API_KEY set: ' + !!props.getProperty('GEMINI_API_KEY'));
  appendObjects_('progress', [{ server_time: new Date(), pid: 'TEST', stage: 'setup-test' }]);
  Logger.log('시트 기록: progress 탭에 TEST 줄이 생겼는지 확인하세요.');
  const out = callGemini_({ input: '한 단어로 답하세요: 안녕', generation_config: { max_output_tokens: 200 } });
  Logger.log('Gemini 연결 성공 (' + (out.data.model || MODEL) + '): ' + out.text);
}

// 파일럿용 수정 제안 요청을 한 번 보내 보는 테스트
function testSuggest() {
  const onePxPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = suggest_({
    pid: 'TEST', mediaType: 'image/png', imageBase64: onePxPng,
    context: { pageTitle: '테스트 페이지', alt: '배너', altAttr: 'present', inLink: true, linkText: '', linkHref: 'event.html' },
    finding: { verdict: '부적절', role: '링크', reason: '대체 텍스트가 "배너"뿐이라 이동할 곳을 알 수 없습니다.' }
  });
  Logger.log(JSON.stringify(r, null, 2));
}

// 실제 판정 요청(이미지 + JSON 스키마 + fallback)을 그대로 한 번 보내 보는 테스트
function testJudge() {
  const onePxPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const r = judge_({
    pid: 'TEST', mediaType: 'image/png', imageBase64: onePxPng,
    context: { pageTitle: '테스트 페이지', alt: '배너', altAttr: 'present', inLink: true, linkText: '', linkHref: 'event.html', ruleResult: '의미 없는 일반어 alt' }
  });
  Logger.log(JSON.stringify(r, null, 2));
}
