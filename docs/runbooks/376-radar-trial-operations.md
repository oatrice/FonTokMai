# Radar trial operations — FonMaYang

อัปเดตล่าสุด: 2026-12-08 13:30 น. (Asia/Bangkok)

## หลักการ

- ทุกรอบทดลองต้องมีวันหมดอายุในโค้ด (`RADAR_TRIAL_UNTIL`) เป็นเบรกเสมอ
- ห้ามเปิดแบบไม่มีวันหมดอายุ ตราบที่ยังไม่มีเพดานเงินที่พิสูจน์ได้ว่าหยุดจริง
- จบรอบ → บันทึกในตารางด้านล่าง → อ่านบิล → ค่อยเริ่มรอบใหม่

## สถานะปัจจุบัน

| รายการ | ค่า |
|---|---|
| Cloud Run service | `fontokmai-api` (project `fonmayang`, region `asia-southeast1`) |
| Revision ที่รับ traffic | `fontokmai-api-00097-tdm` (commit `44b83bba`, deploy 7 ธ.ค. 2026 19:04 น.) |
| เวอร์ชัน | 0.81.4 |
| เบรก | `RADAR_TRIAL_UNTIL=2026-12-09T23:59` |
| Cadence | `fetch-tmd-radar` นาที :05/:35 · `check-rain` ทุก 30 นาที → 96 รอบ/วัน |
| สถานี online | 11/13 (`cmp`, `kkn120` ข้อมูลเก่าจากต้นทาง TMD) |
| Job อื่น | `disasters-freq`, `disasters-infreq` = PAUSED · `sync-burn-rate` = ปกติ |

## ตารางรอบทดลอง

| รอบ | เริ่ม | จบ (เบรก) | ระยะ | รอบที่คาด | ค่าใช้จ่าย (บาท) | ที่มาของตัวเลข | หมายเหตุ |
|---|---|---|---|---|---|---|---|
| 1 | 2026-12-08 12:10 | 2026-12-09 23:59 | ~35 ชม. 49 น. | ~71 fetch + ~71 check-rain | รออ่านบิล | ยังไม่มี | 11/13 online; `skn240` 503 สามครั้งตอนบังคับรัน |

รอบที่คาดคำนวณจาก cadence 30 นาทีของทั้งสอง job (48 รอบ/วัน/slot × 2) ไม่ใช่ตัวเลขที่วัดจาก log

## เริ่มรอบใหม่ (ไม่ต้อง deploy ใหม่)

Cloud Run อ่าน env ทุกครั้งที่สร้าง revision และโค้ดอ่าน `RADAR_TRIAL_UNTIL` ทุก request จึงเลื่อนวันได้โดยไม่ต้อง build image

```bash
# 1) เลื่อนวันหมดอายุ (ต้องเป็นเวลาในอนาคต ไม่งั้น cron จะ skip ทันที)
gcloud run services update fontokmai-api --region=asia-southeast1 \
  --update-env-vars RADAR_TRIAL_UNTIL=2026-12-16T23:59

# 2) ปลด 2 job
gcloud scheduler jobs resume fonmayang-fetch-radar --location=asia-southeast1
gcloud scheduler jobs resume fonmayang-check-rain  --location=asia-southeast1
```

### กับดัก

- **ห้ามใช้ `--set-env-vars`** — มันแทนที่ env ทั้งก้อนและลบ secret อื่นทั้งหมด ต้องใช้ `--update-env-vars`
- **CI deploy ทับค่าวันที่** — `deploy_cloudrun.sh` อ่าน `backend/deploy/cloudrun.env` ทุกครั้ง ถ้าจะใช้ยาว ต้องแก้ไฟล์นั้นใน repo ด้วย ไม่ใช่แก้ที่ Cloud Run อย่างเดียว
- **เบรกที่หมดอายุแล้วไม่ปลดให้เอง** — เมื่อเลยวัน cron จะตอบ `skipped` ทุกครั้งจนกว่าจะเลื่อนวัน

## หยุดก่อนกำหนด

```bash
gcloud scheduler jobs pause fonmayang-fetch-radar --location=asia-southeast1
gcloud scheduler jobs pause fonmayang-check-rain  --location=asia-southeast1
```

## ตรวจว่าเบรกทำงาน

```bash
curl -s https://fontokmai-api-422715657056.asia-southeast1.run.app/api/v1/radar/stations \
  | jq -r '[.stations[] | select(.status != "offline")] | length'
```

ถ้า `last_frame_timestamp` ใหม่สุดยังก่อนเวลาที่ตั้งไว้ แปลว่าไม่มีงานใหม่เข้ามา — เบรกทำงาน

## ข้อจำกัดที่ต้องรู้

- **budget เป็นเพียงการแจ้งเตือน** ไม่ตัดบริการให้เอง เว้นแต่ผูก webhook ที่สั่ง pause
- **`/api/v1/weather/predict`** เรียก Rainbow ทุกคำขอ ไม่มีแคช — จ่ายตามจำนวนผู้ใช้ และไม่ถูกเบรกด้วย `RADAR_TRIAL_UNTIL`
- **`/api/v1/radar/sync`** เรียกดึงข้อมูล TMD ตรง ข้าม trial gate
- **`skn240`** เคยตอบ 503 (worker ใช้เวลา 50 วินาที, retry 3 ครั้ง) เมื่อ 8 ธ.ค. 2026 12:10 น. — สถานียังมีข้อมูลแต่เสี่ยงหลุดเป็นช่วง

## บันทึกการตัดสินใจ

| วันที่ | เรื่อง | ผล |
|---|---|---|
| 2026-12-07 | เอาเบรกขึ้น production | MR !181 → v0.81.4, scheduler ยัง pause |
| 2026-12-08 | ปลด radar รอบแรก | resume 2 job, 11/13 สถานี online |
| 2026-12-08 | รูปแบบการทดลอง | ทดลองสั้นหลายรอบ + track ค่าใช้จ่ายเป็นระยะ ไม่เปิดยาว |
| 2026-12-08 | หลังรอบ 1 | รออ่านบิลรอบ 1 ให้จบก่อนเริ่มรอบ 2 |
| 2026-12-08 | นโยบายสถานีสำรอง | ใช้สถานีข้างเคียงแทนเมื่อสถานีล่ม (การ์ด #375) |
