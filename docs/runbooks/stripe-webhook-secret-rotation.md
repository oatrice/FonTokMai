# Runbook — Stripe webhook signing secret rotation (owner-only)

สถานะ: **rotated + deployed** — owner rotate แล้ว, deploy และ test webhook ผ่าน; เหลือตรวจ event ย้อนหลัง
วันที่ตรวจ: 7 ธ.ค. 2026 · ผู้ตรวจ: OpenBot (Advisor) · PR: https://github.com/oatrice/FonTokMai/pull/14

## 0) ข้อเท็จจริงที่ยืนยันแล้ว

- Stripe Dashboard (**Live mode**) มี webhook endpoint 1 รายการ
- **Test mode / Oatrice sandbox ยังไม่มี webhook endpoint** (ตรวจเมื่อ 7 ธ.ค. 2026)
- ค่า `whsec_...` ที่พบใน `tests/e2e/test_suite_4_stripe_auto_refresh.py` และ
  `tests/integration/newman/collections/fonmayang-api-tests.json` เป็นค่าเดียวกับที่
  อยู่ใน public GitHub history ตั้งแต่ 23 ก.ย. 2026 → **ถือว่าหลุด**
- PR #14 ลบค่าที่ hardcode ออกและอ่าน `STRIPE_WEBHOOK_SECRET` จาก env แทน;
  history เก่ายังมีค่าเดิม จึงต้อง rotate — **rotate แล้วเมื่อ 7 ธ.ค. 2026**

## 1) ก่อน rotate (owner ทำ)

- [ ] เปิด **Live mode** → Developers → Webhooks → endpoint production
- [ ] จด endpoint ID ไว้ในฟอร์มด้านล่าง (ไม่ต้องจด secret)
- [ ] ยืนยันว่า Test/Sandbox ยังไม่มี endpoint (ถ้าเพิ่มภายหลัง ให้ rotate แยก)
- [ ] แจ้ง on-call/owner และเตรียมขั้นตอนยืนยันหลัง rotate
- [ ] ตรวจว่า Cloud Run ใช้ env `STRIPE_WEBHOOK_SECRET` หรือ Secret Manager
      (ถ้าใช้ Secret Manager ให้เตรียม version ใหม่)

## 2) Rotate (ทำใน Dashboard เท่านั้น)

1. Developers → Webhooks → endpoint → **Signing secret** → **Roll secret**
2. Copy `whsec_...` ใหม่ (แสดงครั้งเดียว) — **ห้ามวางในแชท/ไฟล์/issue**
3. เก็บใน Secret Manager (แนะนำ) หรืออัปเดต env ของ Cloud Run
4. Deploy/สร้าง revision ใหม่ แล้วตรวจว่า env ไม่ว่าง
5. อัปเดต GitHub Actions secret `STRIPE_WEBHOOK_SECRET`
6. อัปเดต `.env`/`.env.local` ในเครื่องสำหรับ e2e/Newman
7. ส่ง test webhook จาก Dashboard (หรือ `stripe trigger` ถ้ามี test endpoint)
   → ต้องได้ 200
8. ตรวจ log ว่าไม่มี `signature` error; เฝ้า event 24 ชม.

> CLI ที่ติดตั้งอยู่ต้อง `stripe login` ก่อน (default profile key หมดอายุ) และ
> `stripe listen` ใช้ secret ชั่วคราวของ CLI ไม่ใช่ secret production

### Rollback

Roll secret ไม่มี undo: secret เก่าจะใช้ไม่ได้ทันที/หลังช่วงสั้น ๆ ถ้า deploy ผิด
ให้แก้ env ให้ตรงกับ secret ใหม่แล้ว deploy ใหม่ — อย่า roll ซ้ำโดยไม่จำเป็น

## 3) ฟอร์มบันทึก (fill in)

| Field | Value |
|---|---|
| วันที่/เวลา (ICT) | 2026-12-07 17:08 |
| ผู้ rotate | owner |
| ผู้อนุมัติ | owner |
| Stripe mode | Live |
| Endpoint ID | Live endpoint (ดูใน Dashboard) |
| เหตุผล | secret หลุดใน public git history (23 ก.ย. 2026 – 7 ธ.ค. 2026) |
| Cloud Run service / revision | fontokmai-api / ...-00094-fb2 |
| Secret Manager version (ถ้าใช้) | — (ใช้ Cloud Run env) |
| GitHub Actions secret updated | ☑ |
| Local `.env` updated | ☑ |
| Test webhook result | 200 `{"status":"success"}` (customer.created) |
| Log check (no signature errors) | ผ่านจาก response 200; ยังไม่ได้ดู Cloud Run log |
| ตรวจ event ผิดปกติย้อนหลัง | ยังไม่ได้ตรวจ |
| หมายเหตุ | GitLab CI var updated; deploy job 18709783062 success; health 200 v0.81.3 commit 3acf5d75 |

## 4) หลัง rotate

- [x] ยืนยันว่า secret ใหม่ใช้งานได้ (test webhook 200) — ยังไม่ได้ทดสอบว่า secret เก่าถูกปฏิเสธ
- [ ] ยืนยันว่า PR #14 ถูกรวม/ค่า hardcode ไม่กลับมา
- [ ] บันทึกฟอร์มนี้ในที่เก็บ داخล (ไม่ใส่ secret)
- [ ] ตรวจ Stripe webhook events/logs ย้อนหลังช่วงที่ secret หลุด
