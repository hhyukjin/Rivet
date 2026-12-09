# 런타임 검증 방법 (서브 에이전트용)
- 개발 서버는 이미 http://localhost:5173 에서 실행 중(Opus가 관리). 새로 띄우지 말 것, 죽이지 말 것.
- Chrome 도구 사용 시: 반드시 `tabs_create_mcp`로 **자기 전용 탭**을 만들어 쓰고, 끝나면 그 탭만 닫는다. 다른 탭은 절대 닫거나 이동시키지 말 것.
- 브라우저 창이 백그라운드라 `document.hidden === true` → requestAnimationFrame 이 돌지 않음. 대신 dev 빌드 전역 훅 사용:
  `window.__rivet.step(frames, dt=1/60)` — 시뮬레이션/렌더를 수동으로 진행. `window.__rivet.viewer` 로 scene/camera 접근.
- 키 입력 테스트: `window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyK'}))` → `__rivet.step(90)` → keyup.
- 스크린샷으로 시각 검증 후, 콘솔 에러 확인(read_console_messages, onlyErrors).
