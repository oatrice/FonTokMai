# Runbook — #365 Rainbow Weather API key rotation (owner-only)

สถานะ: **blocked รอ owner** — agent ไม่ rotate/revoke/deploy เอง
วันที่เตรียม: 4 ธ.ค. 2026 · ผู้เตรียม: FonTokMai DevOps & SRE · Issue: https://gitlab.com/oatricedev/FonMaYang/-/work_items/365
Production ที่ตรวจล่าสุด: `v0.81.3` / commit `3acf5d75`

## 0) สรุปสิ่งที่รอ owner (block)

1. **ยืนยันคำแจ้ง** — ล็อกอิน Developer Portal ของ Rainbow โดยตรง (พิมพ์ URL เอง ไม่คลิกลิงก์ในอีเมล) และ/หรือเมลถาม `support@rainbow.ai` ว่า key ของเราอยู่ในขอบเขต APIM Classic ที่ต้อง rotate
2. **ตรวจว่า Rainbow มี secondary key / grace period** ก่อน regenerate (ถ้าไม่มี key เดิมจะตายทันที)
3. **สร้าง key ใหม่ + revoke key เก่า** — เฉพาะ owner

ทุกขั้นที่เหลือผมรันแทนได้ทันทีที่ owner ให้ key ใหม่ผ่านช่องทางที่ปลอดภัย (ไม่ผ่านแชต/issue) หรืออนุญาตให้ owner อัปเดต variable เองแล้วเรียกผมมาตรวจ

## 1) ข้อเท็จจริงจากโค้ด (ตรวจแล้ว)

| จุดถือ key | ไฟล์/ที่เก็บ | สถานะหลักฐาน |
|---|---|---|
| อ่านค่า | `backend/app/services/rainbow.py:20` → header `Ocp-Apim-Subscription-Key` | **ยืนยันจากโค้ด** |
| ส่งเข้า Cloud Run | `backend/deploy/deploy_cloudrun.sh:107` (`--set-env-vars` ครบชุด) | **ยืนยันจากโค้ด**; ค่ามาจาก env ตอน deploy ไม่ได้อ่าน Secret Manager |
| CI/CD หลัก | GitLab CI/CD Variable `RAINBOW_API_KEY` | **ยืนยันได้แค่ว่า script อ่าน env ชื่อนี้**; ตัวแปรมีจริง/เป็น masked+protected หรือไม่ **ยืนยันไม่ได้จาก repo** (ต้องดู Settings > CI/CD และไม่ควรอ่านค่า) |
| Secret Manager | ไม่มีการใช้ (`--set-secrets`/`secretmanager` ไม่มีใน deploy script หรือ CI) | **ยืนยันจาก repo: ไม่ได้ใช้** — จึงไม่อัปเดตที่ Secret Manager |
| CI สำรอง | `.github/workflows/main.yml:384` ยังมี `secrets.RAINBOW_API_KEY` | **ยืนยันจากไฟล์**; deploy job ไม่รันตั้งแต่ 27 ก.ย. 2026 แต่ secret ยังอยู่ |
| เครื่อง dev | `backend/.env` | **ยืนยันจากเอกสาร repo**; ค่าจริงไม่ได้ตรวจ |

ผลข้างเคียงที่ต้องระวัง (ยืนยันจากโค้ด): `--set-env-vars` ส่ง **ทุกตัว** ที่ระบุใน script ถ้า CI variable ว่าง/ไม่มีค่าตอน deploy ค่า `RAINBOW_API_KEY` จะถูกเซ็ตเป็นค่าว่างทับของเดิม → `/predict` 500 ทันที

พฤติกรรมเมื่อ key ผิด: `rainbow.py` โยน `httpx.HTTPError` ต่อ → `/api/v1/weather/predict` ตอบ **500** (ไม่ใช่ fallback เงียบ) จึงใช้เป็นสัญญาณตรวจได้ตรง

## 2) Baseline ก่อน rotate (เก็บไว้เทียบ)

- `GET /health` → 200, `version 0.81.3`, `commit_sha 3acf5d75`
- `GET /api/v1/weather/predict?lat=17.1664&lng=104.1486` → 200, `predictions` **238 จุด** (รายนาที ~4 ชม.), `rain` 0.0 ทั้งหมด, เวลา 4 ธ.ค. 2026 ~17:00Z — response มีแค่ key `predictions` (ไม่มี `max_rain`/`endpoint` เพราะ response_model ตัดออก) จึงอย่า assert ฟิลด์นั้น
- **ข้อควรรู้:** `GET /api/v1/weather/compare` ค้างเกิน 60 วิ (timeout) บน production — **ห้ามใช้ `compare` เป็น smoke test** ของงานนี้ ใช้ `/predict` อย่างเดียว

## 3) ขั้นตอนหลัง owner ส่ง key ใหม่ (ทำได้ทันที)

ทำ dev → staging → production ตามลำดับ และ **เก็บ key เก่าไว้จนกว่าจะครบทั้ง 3 env**

```bash
# วิธีหลัก (แนะนำ): ตั้ง GitLab CI/CD variable RAINBOW_API_KEY (masked+protected)
# แล้วให้ owner/Delivery Lead รัน deploy pipeline — script ส่ง env ครบชุดด้วย --set-env-vars

# วิธีสำรอง ถ้าต้องแก้ Cloud Run ตรง ๆ (merge เฉพาะตัว):
read -rs NEW_KEY   # ไม่ echo และไม่เก็บใน shell history
gcloud run services update fontokmai-api-dev --region=asia-southeast1 \
  --update-env-vars "RAINBOW_API_KEY=$NEW_KEY"
unset NEW_KEY
# ทำซ้ำกับ fontokmai-api-staging แล้ว fontokmai-api (production)
```

ทางเลือกที่ปลอดภัยกว่า (แนะนำ): อัปเดต GitLab CI/CD Variable `RAINBOW_API_KEY` (masked, protected) แล้วให้ owner/Delivery Lead รัน deploy pipeline ตามปกติ — pipeline ใช้ `--set-env-vars` ที่ส่ง env ครบชุดอยู่แล้ว

**ข้อควรระวัง:** `--env-vars-file` **แทนที่ env ทั้งชุด** ไม่ใช่ merge (จะลบ secret อื่นทั้งหมด) — ถ้าจำเป็นต้องแก้มือจริง ๆ ให้ใช้ `--update-env-vars "RAINBOW_API_KEY=$NEW_KEY"` ซึ่ง merge เฉพาะตัว แต่ key จะปรากฏใน process args ชั่วครู่ จึงควรทำในช่วงที่มีคนเฝ้าและไม่บันทึกประวัติคำสั่ง

### 3.1 ลำดับงานแบบหน้าต่างเดียว (owner)

1. Rainbow Portal: สร้าง key ใหม่ (ยังไม่ revoke key เก่า) + จดว่า key เก่ายัง active
2. เก็บ key เก่าไว้ใน password manager/vault ชั่วคราว (rollback ใช้ได้จนถึงขั้น 7)
3. อัปเดต `RAINBOW_API_KEY` (GitLab variable) หรือ `--update-env-vars` ที่ dev → deploy/restart → verify
4. staging → deploy/restart → verify
5. production → deploy/restart → verify
6. **ตรวจว่า key เก่ายังใช้ได้** (พิสูจน์ว่ายังไม่ถูก revoke และ rollback ยังทำได้) — owner เท่านั้น:
   ```bash
   read -rs OLD_KEY
   curl -s -o /dev/null -w '%{http_code}\n' -m 15 \
     -H "Ocp-Apim-Subscription-Key: $OLD_KEY" \
     "https://api.rainbow.ai/nowcast/v1/precip-global/104.1486/17.1664"
   unset OLD_KEY
   ```
   คาด **200** = ยังใช้ได้; ถ้า 401/403 แปลว่า revoke ไปแล้วหรือระงับไว้ — หยุดและตรวจก่อน
7. Revoke key เก่าที่ Rainbow Portal
8. ตรวจซ้ำว่า revoke แล้ว key เก่าใช้ไม่ได้ (คาด 401/403) และ `/predict` ยัง 200 ด้วย key ใหม่

### 3.2 ทีมทำต่อได้ทันทีโดยไม่ใช้ secret

- เพิ่ม alert เมื่อ `/api/v1/weather/predict` ตอบ 5xx ติดกัน 3 ครั้ง (ยังไม่มีในชุด alert)
- ทำ `/health?deep=1` ให้รายงานสถานะ provider (ตอนนี้ `/health` เขียวเสมอ)
- ปิด/ลบ GitHub workflow ที่ไม่รัน deploy แล้ว เพื่อลดจุดถือ secret (ต้องให้ Delivery Lead เคาะ)
- ตรวจว่า `RAINBOW_API_KEY` ถูกส่งเข้า Cloud Run จริงหลัง deploy โดยดู log 401/403 (ไม่ต้องเห็นค่า key)


## 4) สคริปต์ verify (รันซ้ำได้ทุก env)

```bash
BASE=https://fontokmai-api-422715657056.asia-southeast1.run.app
code=$(curl -s -o /tmp/pred.json -w '%{http_code}' -m 30 \
  "$BASE/api/v1/weather/predict?lat=17.1664&lng=104.1486")
echo "HTTP $code"
python3 - <<'PY'
import json
d=json.load(open('/tmp/pred.json'))
p=d.get('predictions') or []
print('predictions', len(p), 'first', (p[0] if p else None))
assert p, 'no predictions — key/service likely failing'
assert all('rain' in x and 'time' in x for x in p[:5]), 'unexpected prediction shape'
PY
```

ผ่านเมื่อ: HTTP 200, `predictions` ≥ 1 และมี `time`/`rain` ครบ (baseline 4 ธ.ค.: 238 จุด) ไม่มี 401/403 ใน log

```bash
# log ฝั่ง Cloud Run: ต้องไม่มี 401/403 และไม่มี key หลุดใน log
gcloud logging read 'resource.type="cloud_run_revision"
  AND resource.labels.service_name="fontokmai-api"
  AND (textPayload:"Rainbow.ai API error" OR textPayload:"Response status: 401" OR textPayload:"Response status: 403")' \
  --limit=20 --freshness=30m
gcloud logging read 'resource.type="cloud_run_revision" AND textPayload:"Ocp-Apim-Subscription-Key"' \
  --limit=5 --freshness=24h   # ต้องว่าง
```

## 5) Rollback

- ถ้า env ใดได้ 401/403 หรือ 500 จาก `/predict`: `gcloud run services update <service> --region=asia-southeast1 --update-env-vars "RAINBOW_API_KEY=$OLD_KEY"` (ห้ามใช้ `--env-vars-file` เพราะจะลบ env อื่น) แล้ว verify ซ้ำ
- ทางเลือกที่สะอาดกว่า: revert GitLab variable แล้วรัน deploy pipeline ของ revision เดิม (`--set-env-vars` ครบชุด)
- ถ้า owner regenerate แบบ key เดิมตายทันทีและยังไม่มี key ใหม่ที่ใช้ได้: ติดต่อ `support@rainbow.ai` ขอ key ฉุกเฉิน — ระหว่างนั้น `/predict` จะ 500 (ผู้ใช้เห็น "พยากรณ์ฝนไม่พร้อม"), provider อื่นไม่ถูกเรียกเพราะ `/predict` ผูกกับ Rainbow ตัวเดียว
- ห้าม revoke key เก่าจนกว่าจะ verify ครบ 3 env

## 6) หลักฐานที่ต้องแนบก่อนปิด issue (owner/Delivery Lead)

- [ ] ภาพ/ข้อความยืนยันจาก Rainbow Portal ว่า key ใหม่ถูกสร้าง (ไม่ใช่ตัว key)
- [ ] GitLab variable `RAINBOW_API_KEY` อัปเดตแล้ว (วันที่/ผู้ทำ)
- [ ] ผล verify 3 env: HTTP 200 + จำนวน predictions + เวลา
- [ ] ผล log query: ไม่มี 401/403, ไม่มี key ใน log
- [ ] หลักฐาน revoke key เก่าที่ Rainbow
- [ ] GitHub Actions secret: rotate แล้ว หรือลบ workflow ที่ไม่ใช้ (`.github/workflows/main.yml` ไม่รัน deploy ตั้งแต่ 27 ก.ย.)

## 7) สิ่งที่ผมทำได้เองโดยไม่ต้องรอ owner (ถ้าต้องการ)

- เตรียม MR ลบ/ปิด unused deploy workflow ฝั่ง GitHub (ลดจุดถือ secret) — ต้องให้ Delivery Lead เคาะก่อน
- เพิ่ม health check ที่รายงานสถานะ provider (ตอนนี้ `/health` ไม่บอกว่า Rainbow ใช้ได้หรือไม่)
- ตั้ง alert เมื่อ `/predict` ตอบ 5xx ติดกัน (ยังไม่มีในชุด alert ปัจจุบัน)
