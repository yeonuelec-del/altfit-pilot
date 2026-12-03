// 서버(Google Apps Script) 통신 + 전송 실패 시 재시도 큐
(function () {
  const C = window.PILOT_CONFIG;
  const OUTBOX_KEY = 'altfit_outbox';

  async function post(body, timeoutMs = 90000) {
    if (!C.APPS_SCRIPT_URL) throw new Error('NO_ENDPOINT');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      // text/plain 으로 보내면 CORS preflight 없이 Apps Script에 전달됩니다.
      const res = await fetch(C.APPS_SCRIPT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, token: C.ACCESS_TOKEN }),
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || 'server error');
      return j;
    } finally {
      clearTimeout(t);
    }
  }

  function readOutbox() {
    try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); } catch { return []; }
  }
  function writeOutbox(list) { localStorage.setItem(OUTBOX_KEY, JSON.stringify(list)); }

  // 대기열을 앞에서부터 하나씩 전송. 전송 중에 새로 쌓인 것도 같은 루프에서 이어서 보냄.
  // (이전 버전은 대기열이 비어 있을 때 '전송 중' 표시가 풀리지 않아 이후 저장이 전부 막히는 버그가 있었음)
  let flushing = false;
  async function flush() {
    if (!C.APPS_SCRIPT_URL) return { pending: readOutbox().length };
    if (flushing) return { pending: readOutbox().length, busy: true };
    flushing = true;
    try {
      let list;
      while ((list = readOutbox()).length) {
        try {
          await post({ action: 'save', ...list[0] }, 30000);
          writeOutbox(readOutbox().slice(1));
        } catch (e) {
          console.warn('save failed, will retry', e);
          break;
        }
      }
    } finally {
      flushing = false;
    }
    return { pending: readOutbox().length };
  }

  window.API = {
    hasServer: () => !!C.APPS_SCRIPT_URL,

    // 단계별 저장. 실패해도 큐에 남겨 다음 저장 때 다시 보냅니다.
    async save(pid, stage, payload) {
      const list = readOutbox();
      list.push({ pid, stage, clientTime: new Date().toISOString(), version: C.VERSION, payload });
      writeOutbox(list);
      return flush();
    },
    flush,
    pendingCount: () => readOutbox().length,

    // 파일럿: 고정 판정(finding)에 맞는 수정 제안만 AI에게 요청. 늦으면 바로 실패로 처리
    async suggest({ pid, imageBase64, mediaType, context, finding }, timeoutMs = 15000) {
      const j = await post({ action: 'suggest', pid, imageBase64, mediaType, context, finding }, timeoutMs);
      return j.result;
    },

    // 이미지 1장 판정 요청 (판정까지 AI가 하는 모드용)
    async judge({ pid, imageBase64, mediaType, context }) {
      const j = await post({ action: 'judge', pid, imageBase64, mediaType, context }, 120000);
      return j.result;
    }
  };

  window.addEventListener('online', () => flush());
})();
