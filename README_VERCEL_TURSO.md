# SIM SARPRAS DIGITAL — Versi Vercel + Turso (5 GB Gratis, Sepersekian Detik)

Proyek ini adalah salinan mandiri untuk **Vercel + Turso (libSQL)** tanpa mengganggu versi Google Apps Script yang sudah berjalan.

## 1. Siapkan Database Turso (Gratis 5 GB, Tanpa Batas Waktu)
1. Daftar / masuk ke [Turso](https://turso.tech/) (bisa login dengan GitHub).
2. Buat 1 database baru (misalnya `sim-sarpras-absw`, pilih region terdekat seperti **Singapore / Tokyo**).
3. Salin **Database URL** (`libsql://...`) dan buat **Auth Token** (`Read & Write`).

## 2. Deploy ke Vercel
1. Upload folder `vercel_turso_app` ini ke repository **GitHub** baru (atau push via Git).
2. Buka [Vercel](https://vercel.com) → **Add New Project** → pilih repository GitHub tadi.
3. Di bagian **Environment Variables**, tambahkan:
   - `TURSO_DATABASE_URL` = `libsql://...`
   - `TURSO_AUTH_TOKEN` = `token-turso-anda`
   - `TELEGRAM_BOT_TOKEN` = `8851215455:AAEwFny_xkw2O-hKrZ6T8H6Ekebe37YsyXU`
   - `TELEGRAM_GROUP_CHAT_ID` = `-1004428846281`
   - `PASSWORD_SALT` = `SIM_SARPRAS_ABSW_2026`
4. Klik **Deploy** (tunggu ~1 menit hingga dapat URL seperti `https://sim-sarpras-absw.vercel.app`).

## 3. Hubungkan Webhook Telegram (Hanya 1x)
Buka URL berikut di browser Anda (ganti `DOMAIN_VERCEL_ANDA`):
`https://api.telegram.org/bot8851215455:AAEwFny_xkw2O-hKrZ6T8H6Ekebe37YsyXU/setWebhook?url=https://DOMAIN_VERCEL_ANDA/api/telegram&drop_pending_updates=true`

Setelah muncul `{"ok":true,"result":true}`, Bot Telegram dan Web App SIM langsung aktif dalam hitungan milidetik!

## 4. Akun Bawaan (Otomatis Terbuat Saat Pertama Dibuka)
- Master Dev: `bimo9899` / `bimo9899`
- WKS Humsar: `wkssarpras26` / `wkssarpras26`
- Admin: `adminvina26` / `adminvina26`
- Petugas Asrama: `yudir26` / `yudir26`
- Petugas Sekolah: `bimolapangan` / `bimolapangan`
- Cleaning Service: `csabsw26` / `csabsw26`
