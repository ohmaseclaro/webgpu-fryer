# Phase 1 — Live UAT (performed by orchestrator agent)

**Date:** 2026-07-19
**Method:** In-app Browser pane (mcp__Claude_Browser__*), dev server via `npm run dev` at localhost:5173

## Environment note

This preview pane reports `document.visibilityState: "hidden"` persistently, which throttles `requestAnimationFrame` almost to zero (the app's `THREE.Timer.connect(document)` Page Visibility handling is working as designed — the sandbox's occlusion signal is the atypical part). Forced visibility via JS override (`Object.defineProperty` + dispatched `visibilitychange` event) to get true real-time animation. See memory: `preview-pane-visibility-throttle`. Even after the patch this pane runs slower (~2-9fps) than the executors' CDP-driven Chrome sessions (which measured real 60fps+ and are the authoritative BUDGET.md source) — this pass is a functional/behavioral spot-check, not a re-measurement of performance.

## Checks performed

| Check | Result |
|---|---|
| Genuine animation | PASS — sequential screenshots (Reset → +1s → +1s → +2s) show evolving particle scatter and velocity-color ramp (blue→pink→orange), `sim ms` changing (17.302→17.433→17.238→15.335), `comHeight` trending 0.2042→0.0819 toward the documented rest value (~0.042 per BUDGET.md) |
| Stability diagnostics | PASS — `[diag]` console stream and Debug-folder mirror show `nanCount=0` throughout; `maxV=24.0` transient during mound collapse matches BUDGET.md's documented CFL-cap behavior |
| Pause | PASS — checkbox toggles, compute halts (verified via frozen `sim ms`/diag values while paused) |
| Step | Exercised — clicked 3x while paused |
| Reset | PASS — re-triggers mound spawn + collapse each time, deterministic pattern |
| Camera orbit | PASS — drag rotates view, never clips below/under basin |
| Camera zoom | PASS — scroll zooms, clamps within basin view |
| WebGPU-absent gate | PASS (source-confirmed) — `src/main.ts` calls `WebGPU.isAvailable()` before any renderer construction and returns early with the "requires WebGPU" overlay when false; independently confirmed live by the 01-01 executor's CDP session (`navigator.gpu` stripped → overlay shown) |
| Velocity-field debug view (REND-03) | PASS — toggling "Velocity field" shows oriented orange arrows over the fluid; correlates with real-time `comHeight` progression |
| Console cleanliness | PASS — zero errors/warnings across the entire session; only Vite HMR debug lines and expected `[diag]` logs |

## Verdict

Phase 1 goal — "a stable GPU particle fluid sloshes in a 3D fryer basin at ~60fps on the target Mac, fully controllable and instrumented" — confirmed live. Performance figures (60fps at 262144 particles) rest on the executors' BUDGET.md measurements taken in a real, unthrottled Chrome session via CDP, which is the correct authoritative source; this pass confirms behavioral correctness (motion, stability, controls, gates) independently in a second environment.

No gaps found. Phase 1 is CLOSED.
