// ===== 파일럿 설정 =====
// 배포 전에 이 파일만 수정하면 됩니다. (README.md 참고)
window.PILOT_CONFIG = {
  // Google Apps Script 웹앱 URL (배포 후 받은 .../exec 주소)
  // 비워 두면 "로컬 테스트 모드": 응답은 브라우저에만 저장되고, AI 판정은 미리 준비한 데이터로 대체됩니다.
  APPS_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbzxiV913UFfJX1pz0Jd96QbHmv1XrKnknFcgVTcLtRI6KqKBd9ZJUvWxfAZxOa5L8b_Ug/exec',

  // Code.gs의 ACCESS_TOKEN과 같은 값 (아무 문자열이나 길게)
  ACCESS_TOKEN: 'altfit-yqe2HmelC8t4Q8FxAvkA9mnC',

  // 본 과제의 AI 동작 방식
  //  'suggest': 판정(탐지)은 미리 써 둔 고정 값, 수정안만 Gemini가 작성. 오류·지연 시 바로 미리 써 둔 수정안 (파일럿 기본)
  //  'preset' : 판정·수정안 모두 고정 값 (AI 호출 없음)
  //  'judge'  : 판정까지 Gemini가 수행
  // 어떤 모드든 화면에는 모두 AI 결과로 보이고, 실제 출처는 items 탭(aiSource, suggestSource)에만 기록됩니다.
  AI_MODE: 'suggest',

  // 동시에 보낼 판정 요청 수
  AI_CONCURRENCY: 3,

  VERSION: 'altfit-pilot-1.5'
};
