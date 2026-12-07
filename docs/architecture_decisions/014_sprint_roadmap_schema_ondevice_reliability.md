# ADR-014: Sprint Roadmap — Schema Hardening, On-Device Intelligence, Backend Reliability

**Status:** Proposed  
**Date:** 2026-11-19  
**Author:** Antigravity Agent  
**Repos:** `FonMaYang` · `FonTokMai-Android`  
**ADLC Plans:** [Plan A](../adlc/plan-a-schema-hardening/) · [Plan B](../adlc/plan-b-ondevice-intelligence/) · [Plan C](../adlc/plan-c-backend-reliability/)

---

## Context

After merging MR !124 (Radar WebP Proxy + OCR timestamp persistence), three distinct work streams have been identified that require structured planning before implementation:

1. **Data contract instability** between backend and Android client (duplicate fields, null values, interval mismatch)
2. **On-device rain detection pipeline** partially implemented — disk cache fallback bug, missing 6-frame optical flow, no persistent history
3. **Production reliability risks** — Cloud Tasks retry storms burning GCP budget, no rain alert audit trail for operators

---

## Decision

Execute three sequential sprints with adversarial doc review gates:

```
Plan A (1–2 days)         Plan C (2–3 days)
Schema Hardening     ───  Backend Reliability     
      │                         │
      ▼ (Plan A merged)         ▼ (parallel)
Plan B (3–5 days)
On-Device Intelligence
```

### Architectural Adjustments from ADLC Doc Review (2026-11-19)
1. **Plan A (Schema Hardening):**
   - Corrected interval unit: `900L` seconds (NOT `900_000` ms), avoiding 10.4-day timeline distortion.
   - Dual-read migration: Android reads `timestamp_iso ?: timestamp_utc` before backend deprecates `timestamp_utc`.
   - Global circuit breaker: rate limits on OCR.space apply per-key globally, not per-station.
   - Cache `file_size_bytes` at WebP conversion time to protect the <5ms latency budget.
2. **Plan B (On-Device Intelligence):**
   - Optical flow logic belongs strictly in `:shared` (KMP) alongside `RadarProximityEvaluator`.
   - Scope focused strictly on Issue #52 (since #55, #56, #59, #60, #61, #62 are already merged on `dev`).
   - SQLite migration via `ALTER TABLE evaluation_records` (DB v2 -> v3) avoiding table fragmentation.
   - Bound computation latency via 50 km ROI bounding box cropping around target GPS.
3. **Plan C (Backend Reliability):**
   - Aligned worker routes in `backend/app/routers/worker.py` and tasks in `scheduler_tasks.py`.
   - Dropped hallucinated Alembic migrations; rely on existing `Base.metadata.create_all`.
   - Stored GCS storage paths with on-demand dynamic signed URLs to prevent 7-day link expiration.
   - Isolated GCS upload errors with try/except to prevent crashing user-facing rain alert notifications.

**Plan A must complete first** — it stabilizes the `timestamp_iso` / `file_size_bytes` schema that Plan B's Android client depends on.  
**Plan C is independent** and can run in parallel with Plan A or start immediately.

---

## Consequences

### Positive
- Eliminates schema ambiguity that would propagate to future features
- Reduces GCP billing risk from retry storms (Plan C)
- Unlocks full on-device rain alert pipeline that works offline (Plan B)
- All 3 plans are 100% deterministic — no LLM calls in hot paths

### Negative / Trade-offs
- Removing `timestamp_utc` is a **breaking change for any consumer still using that field** (iOS app must be verified first)
- 6-frame optical flow requires 90 min of frame history (6 × 15 min) — ETA accuracy is reduced for first use after app install
- GCS snapshot storage costs ~\$0.02/GB/month (negligible at current scale)

---

## Roadmap

```mermaid
flowchart LR
    A["Plan A\nSchema Hardening\n1–2 days\n#361 #362 #63"] --> B["Plan B\nOn-Device Intelligence\n3–5 days\n#52"]
    C["Plan C\nBackend Reliability\n2–3 days\n#351 #348 #349"]
    A -.->|parallel| C
```

| Sprint | Issues | Est | Status |
|---|---|---|---|
| Plan A — Schema Hardening | FonMaYang #361, #362 · Android #63 | 1–2 days | 🟡 Ready |
| Plan C — Backend Reliability | FonMaYang #351, #348, #349 | 2–3 days | 🟡 Ready (parallel w/ A) |
| Plan B — On-Device Intelligence | Android #52 (+ verify #55,#56,#60,#61,#62) | 3–5 days | 🔴 Blocked on Plan A |

---

## Auto-Close Fix (Applied 2026-11-19)

**Problem:** GitLab `Closes #xxx` keyword in commit messages did not auto-close issues because both repos had `default_branch = main` while work merges target `dev`.  
**Fix:** Changed `default_branch` to `dev` for both repos via `glab repo update --defaultBranch dev`.  
**Effect:** From this point forward, `Closes #xxx` in any commit that lands on `dev` via MR will auto-close the referenced issue.  
**Side effect:** GitLab UI "default" branch now shows `dev`. Production releases still target `main` → `staging` per existing release workflow.

---

## References
- [ADLC Plan A intent.md](../adlc/plan-a-schema-hardening/intent.md)
- [ADLC Plan B intent.md](../adlc/plan-b-ondevice-intelligence/intent.md)  
- [ADLC Plan C intent.md](../adlc/plan-c-backend-reliability/intent.md)
- GitLab Issues: FonMaYang #351, #361, #362 · Android #52, #63
