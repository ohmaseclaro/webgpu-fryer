# Resilience / Self-Healing — Live UAT

**Date:** 2026-07-20
**Performed by:** orchestrator (in-app Browser pane, which is itself a throttled/occluded rendering environment — a useful worst case)
**Commits under test:** `283c48d`, `7b9e740`, `80a20b4`, `c2fc8ad`
**Requirement:** project owner — *"humans can do whatever they want and we always self-heal, always keep working forever despite anything."*

## Defects fixed (D1–D9)

| ID | Defect | Fix |
|----|--------|-----|
| D1 | Zero-size canvas at init permanently poisoned WebGPU (invalid-texture cascade, unrecoverable even across reloads) | `readViewport()` clamped authority; boots at 640×360 fallback when layout is degenerate; never `init()` at 0×0 |
| D2 | `camera.aspect = w/h` → NaN at h=0, propagating into GPU uniforms | `aspectFor()` with 16/9 fallback |
| D3 | Only `window.resize` listened; no recovery when a pane/element resized | `ResizeObserver` on canvas + body, plus window listener |
| D4 | Kept submitting work to an invalid swapchain | `renderable` flag suspends GPU work, loop stays alive |
| D5 | One frame-body throw killed the loop permanently | `try/catch` + rate-limited logging, escalate after 10 consecutive |
| D6 | Device loss = dead-end "reload the page" overlay | dispose + auto re-boot, exponential backoff 250ms→8s cap, retries forever |
| D7 | No detection of pipeline poisoning | `device.onuncapturederror` → same recovery path |
| D8 | Resize storms reallocated 6 GPU textures per event | coalesced to ≤1 apply/frame via `pendingResize` |
| D9 | **Found during this UAT:** recovery depended on RO/resize delivery, which browsers throttle for hidden/occluded tabs — app could sit stale forever despite a valid layout | `setInterval` watchdog (500ms), lifecycle-independent; guarded last-resort direct apply after ~1.5s of unserviced frames; `clearInterval` in dispose |

## Tests performed

| Test | Result | Evidence |
|---|---|---|
| Baseline load | PASS | canvas 1280×800, console clean, oil rendering |
| Collapse viewport to 1×1 | PASS | canvas 1×1, **zero console errors** — previously flooded `GPUValidationError: texture size ... is empty` and poisoned the pipeline permanently |
| Restore 1×1 → 1280×800, **no synthetic event, no reload** | PASS | canvas back to 1280×800 within 700ms (first sample); held stable across 6 samples over 4.2s |
| Post-restore render integrity | PASS | screenshot shows golden oil surface rendering correctly at full res; console clean |
| Resize storm (12 rapid changes incl. 1px collapse, 40ms apart) | PASS | recovered to 1280×800, zero errors, no thrash artifacts |
| Simulation alive after all abuse | PASS | 1500 pumped frames → `[diag]` shows `comHeight` progressing 0.2340→0.2207 (genuine settling), `nanCount=0`, real `maxV` values |

## Notes

- The D9 gap was discovered *because* this test environment throttles the rendering lifecycle. Before the watchdog, restoring the viewport left the canvas stuck at 1×1 indefinitely (>2s wall clock, and unaffected by manually pumped frames); a synthetic `window.dispatchEvent(new Event('resize'))` fixed it instantly — proving `applyViewport()` was correct and only the *trigger* was missing. The watchdog closes this.
- Not yet exercised live: **device-loss recovery (D6/D7)**. The dispose/re-boot/backoff path is implemented and compiles, but forcing a real `device.lost` (via `device.destroy()` or sleep/wake) was not performed. Recommend covering this before milestone close.
- Not yet exercised live: **frame-error escalation (D5)** after 10 consecutive throws — needs an injectable fault to test properly.

## Verdict

The app now survives viewport collapse, restoration, and rapid resize storms with no reload and no permanent breakage, in a deliberately hostile (throttled, occludable) environment. Two paths (device-loss recovery, frame-error escalation) remain implemented-but-unexercised and are tracked above.
