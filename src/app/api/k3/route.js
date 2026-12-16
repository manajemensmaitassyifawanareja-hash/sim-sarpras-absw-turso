export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import {
  getDb,
  ensureDatabaseReady,
  readTable,
  saveMediaFile,
  appendAuditLog,
  escapeHtml,
  uuid,
  wibNowLabel
} from '@/lib/db';
import { getTelegramBotUsername, sendTelegramRaw, sendTelegramPhoto, base64ObjToBuffer } from '@/lib/telegram';

const K3_ZONES = [
  {
    key: 'SEKOLAH_PUTRA',
    label: 'Sekolah Putra & Masjid Annajah',
    csCount: 2,
    topicKey: 'sekolah_putra',
    buildings: ['GEDUNG SEKOLAH PUTRA', 'MASJID ANNAJAH (SMA PUTRA)']
  },
  {
    key: 'SEKOLAH_PUTRI',
    label: 'Sekolah Putri & Masjid Fatimah',
    csCount: 2,
    topicKey: 'sekolah_putri',
    buildings: ['GEDUNG SEKOLAH PUTRI', 'MASJID FATIMAH (SMA PUTRI)']
  },
  {
    key: 'ASRAMA_PUTRA',
    label: 'Asrama Putra',
    csCount: 2,
    topicKey: 'asrama_putra',
    buildings: ['GEDUNG ASRAMA PUTRA']
  },
  {
    key: 'ASRAMA_PUTRI',
    label: 'Asrama Putri',
    csCount: 2,
    topicKey: 'asrama_putri',
    buildings: ['GEDUNG ASRAMA PUTRI']
  }
];

function detectK3ZoneByBuilding(buildingName) {
  const b = String(buildingName || '').toUpperCase();
  if (b.includes('ASRAMA') && b.includes('PUTRI')) return K3_ZONES[3];
  if (b.includes('ASRAMA')) return K3_ZONES[2];
  if (b.includes('PUTRI') || b.includes('FATIMAH')) return K3_ZONES[1];
  return K3_ZONES[0];
}

async function ensureK3Tables(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS k3_monthly_schedules (
      id TEXT PRIMARY KEY,
      ym TEXT NOT NULL,
      zone_key TEXT NOT NULL,
      cs_names TEXT DEFAULT '',
      jam_datang TEXT DEFAULT '06:30',
      jam_istirahat TEXT DEFAULT '12:00 - 13:00',
      jam_pulang TEXT DEFAULT '16:00',
      reguler_tasks_json TEXT DEFAULT '[]',
      pekanan_tasks_json TEXT DEFAULT '{}',
      bulanan_tasks_json TEXT DEFAULT '[]',
      daily_overrides_json TEXT DEFAULT '{}',
      updated_by TEXT DEFAULT '',
      updated_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS k3_tickets (
      id TEXT PRIMARY KEY,
      k3_code TEXT UNIQUE NOT NULL,
      k3_category TEXT DEFAULT 'Kebersihan',
      zone_key TEXT NOT NULL,
      building TEXT NOT NULL,
      room TEXT NOT NULL,
      reporter_name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT DEFAULT '',
      target_date TEXT DEFAULT '',
      photos_json TEXT DEFAULT '[]',
      completion_photo_url TEXT DEFAULT '',
      assigned_cs TEXT DEFAULT '',
      status TEXT DEFAULT 'Diterima',
      source_type TEXT DEFAULT 'public',
      created_at TEXT NOT NULL,
      completed_at TEXT DEFAULT ''
    )
  `);
}

async function getK3TelegramConfig() {
  try {
    const cfgs = await readTable('ui_configs');
    const row = cfgs.find((c) => c.key === 'k3_telegram_config_v1');
    if (row?.config_json) {
      return JSON.parse(row.config_json);
    }
  } catch (e) {}
  return {
    group_chat_id: '',
    topic_general: '',
    topic_sekolah_putra: '',
    topic_asrama_putra: '',
    topic_sekolah_putri: '',
    topic_asrama_putri: '',
    cs_chat_ids: []
  };
}

async function notifyK3Telegram(zoneObj, htmlText, inlineKeyboard = null, photoObj = null) {
  const cfg = await getK3TelegramConfig();
  const groupId = String(cfg.group_chat_id || '').trim();
  const topicMap = {
    sekolah_putra: cfg.topic_sekolah_putra,
    asrama_putra: cfg.topic_asrama_putra,
    sekolah_putri: cfg.topic_sekolah_putri,
    asrama_putri: cfg.topic_asrama_putri
  };
  const threadId = topicMap[zoneObj?.topicKey] || cfg.topic_general || null;
  const parsedPhoto = base64ObjToBuffer(photoObj);

  if (groupId) {
    if (parsedPhoto && String(parsedPhoto.mimeType).toLowerCase().startsWith('image/')) {
      await sendTelegramPhoto(groupId, parsedPhoto.buffer, parsedPhoto.fileName, parsedPhoto.mimeType, htmlText, threadId ? Number(threadId) : null, inlineKeyboard);
    } else {
      await sendTelegramRaw(groupId, htmlText, threadId ? Number(threadId) : null, inlineKeyboard);
    }
  }
  const extraChats = Array.isArray(cfg.cs_chat_ids) ? cfg.cs_chat_ids : [];
  for (const cid of extraChats) {
    if (cid) {
      if (parsedPhoto && String(parsedPhoto.mimeType).toLowerCase().startsWith('image/')) {
        await sendTelegramPhoto(String(cid).trim(), parsedPhoto.buffer, parsedPhoto.fileName, parsedPhoto.mimeType, htmlText, null, inlineKeyboard);
      } else {
        await sendTelegramRaw(String(cid).trim(), htmlText, null, inlineKeyboard);
      }
    }
  }
}

export async function GET(request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const ym = searchParams.get('ym') || wibNowLabel('ym');
  const zoneKey = searchParams.get('zone') || 'SEKOLAH_PUTRA';

  try {
    await ensureDatabaseReady();
    await ensureK3Tables(db);

    const schedRes = await db.execute({
      sql: 'SELECT * FROM k3_monthly_schedules WHERE ym = ? AND zone_key = ? LIMIT 1',
      args: [ym, zoneKey]
    });

    const ticketsRes = await db.execute(
      'SELECT * FROM k3_tickets ORDER BY created_at DESC LIMIT 300'
    );

    const tgConfig = await getK3TelegramConfig();
    const botUsername = await getTelegramBotUsername();

    let scheduleRow = schedRes.rows[0] || null;
    if (scheduleRow) {
      scheduleRow = {
        ...scheduleRow,
        reguler_tasks: JSON.parse(scheduleRow.reguler_tasks_json || '[]'),
        pekanan_tasks: JSON.parse(scheduleRow.pekanan_tasks_json || '{}'),
        bulanan_tasks: JSON.parse(scheduleRow.bulanan_tasks_json || '[]'),
        daily_overrides: JSON.parse(scheduleRow.daily_overrides_json || '{}')
      };
    } else {
      scheduleRow = {
        id: '',
        ym,
        zone_key: zoneKey,
        cs_names: '',
        jam_datang: '06:30',
        jam_istirahat: '12:00 - 13:00',
        jam_pulang: '16:00',
        reguler_tasks: ['', '', '', '', '', '', ''],
        pekanan_tasks: {
          1: ['', '', ''],
          2: ['', '', ''],
          3: ['', '', ''],
          4: ['', '', ''],
          5: ['', '', '']
        },
        bulanan_tasks: [
          { date: '', task: '' },
          { date: '', task: '' },
          { date: '', task: '' }
        ],
        daily_overrides: {}
      };
    }

    return NextResponse.json({
      zones: K3_ZONES,
      schedule: scheduleRow,
      tickets: ticketsRes.rows,
      tgConfig,
      botUsername
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  const db = getDb();
  const originUrl = new URL(request.url).origin;

  try {
    await ensureDatabaseReady();
    await ensureK3Tables(db);
    const body = await request.json();
    const action = body.action || 'create_ticket';

    if (action === 'save_schedule') {
      const {
        ym,
        zone_key,
        cs_names,
        jam_datang,
        jam_istirahat,
        jam_pulang,
        reguler_tasks,
        pekanan_tasks,
        bulanan_tasks,
        daily_overrides,
        updated_by,
        notify_telegram
      } = body;

      if (!ym || !zone_key) {
        return NextResponse.json({ error: 'Bulan dan zona wajib diisi.' }, { status: 400 });
      }

      const existing = await db.execute({
        sql: 'SELECT id FROM k3_monthly_schedules WHERE ym = ? AND zone_key = ? LIMIT 1',
        args: [ym, zone_key]
      });

      const id = existing.rows[0]?.id || uuid();
      const now = new Date().toISOString();

      await db.execute({
        sql: `INSERT OR REPLACE INTO k3_monthly_schedules
              (id, ym, zone_key, cs_names, jam_datang, jam_istirahat, jam_pulang, reguler_tasks_json, pekanan_tasks_json, bulanan_tasks_json, daily_overrides_json, updated_by, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          id,
          ym,
          zone_key,
          String(cs_names || '').trim(),
          String(jam_datang || '06:30').trim(),
          String(jam_istirahat || '12:00 - 13:00').trim(),
          String(jam_pulang || '16:00').trim(),
          JSON.stringify(Array.isArray(reguler_tasks) ? reguler_tasks : []),
          JSON.stringify(pekanan_tasks || {}),
          JSON.stringify(Array.isArray(bulanan_tasks) ? bulanan_tasks : []),
          JSON.stringify(daily_overrides || {}),
          String(updated_by || 'Admin / Koordinator K3'),
          now
        ]
      });

      if (notify_telegram) {
        const zObj = K3_ZONES.find((z) => z.key === zone_key) || K3_ZONES[0];
        const regList = (Array.isArray(reguler_tasks) ? reguler_tasks : [])
          .filter(Boolean)
          .map((t, idx) => `${idx + 1}. ${escapeHtml(t)}`)
          .join('\n');
        await notifyK3Telegram(
          zObj,
          `📅 <b>UPDATE JADWAL BULANAN K3 &amp; CS (${escapeHtml(ym)})</b>\n` +
            `🏢 Zona: <b>${escapeHtml(zObj.label)}</b>\n` +
            `👷 Petugas CS: <b>${escapeHtml(cs_names || 'Tim CS Zona')}</b>\n` +
            `⏰ Jam Kerja: Datang <b>${escapeHtml(jam_datang || '06:30')}</b> · Istirahat <b>${escapeHtml(jam_istirahat || '12:00 - 13:00')}</b> · Pulang <b>${escapeHtml(jam_pulang || '16:00')}</b>\n\n` +
            `<b>7 Tugas Reguler Harian:</b>\n${regList || '-'}\n\n` +
            `Silakan cek kalender lengkap &amp; tugas fakultatif pekanan/bulanan di menu <b>Operasional K3</b>.`
        );
      }

      return NextResponse.json({ success: true, id });
    }

    if (action === 'save_tg_config') {
      const cfg = {
        group_chat_id: String(body.group_chat_id || '').trim(),
        topic_general: String(body.topic_general || '').trim(),
        topic_sekolah_putra: String(body.topic_sekolah_putra || '').trim(),
        topic_asrama_putra: String(body.topic_asrama_putra || '').trim(),
        topic_sekolah_putri: String(body.topic_sekolah_putri || '').trim(),
        topic_asrama_putri: String(body.topic_asrama_putri || '').trim(),
        cs_chat_ids: Array.isArray(body.cs_chat_ids)
          ? body.cs_chat_ids.map((x) => String(x).trim()).filter(Boolean)
          : String(body.cs_chat_ids || '')
              .split(/[,\n]+/)
              .map((x) => x.trim())
              .filter(Boolean)
      };

      await db.execute({
        sql: 'INSERT OR REPLACE INTO ui_configs (key, config_json, updated_at, updated_by) VALUES (?, ?, ?, ?)',
        args: ['k3_telegram_config_v1', JSON.stringify(cfg), new Date().toISOString(), body.updated_by || 'Developer / Admin']
      });
      return NextResponse.json({ success: true, tgConfig: cfg });
    }

    // Create K3 incidental ticket (from Public Portal or Internal)
    const reporterName = String(body.reporter_name || '').trim();
    const building = String(body.building || '').trim();
    const room = String(body.room || '').trim();
    const category = String(body.k3_category || 'Kebersihan').trim();
    const desc = String(body.description || body.title || '').trim();
    const title = String(body.title || (desc.length > 60 ? desc.slice(0, 57) + '...' : desc)).trim();

    if (!reporterName || !building || !room || !desc) {
      return NextResponse.json({ error: 'Nama pelapor, gedung, ruangan, dan uraian K3 wajib diisi.' }, { status: 400 });
    }

    const uploadedLinks = [];
    for (const f of Array.isArray(body.photos) ? body.photos.slice(0, 3) : []) {
      const url = await saveMediaFile(f, 'K3_LAPORAN');
      if (url) uploadedLinks.push(`${originUrl}${url}`);
    }

    const id = uuid();
    const k3Code = `K3-${wibNowLabel('ymd')}-${id.slice(0, 5).toUpperCase()}`;
    const zoneObj = detectK3ZoneByBuilding(building);
    const targetDate = String(body.target_date || wibNowLabel('ymd-full')).slice(0, 10);
    const now = new Date().toISOString();

    await db.execute({
      sql: `INSERT INTO k3_tickets
            (id, k3_code, k3_category, zone_key, building, room, reporter_name, title, description, target_date, photos_json, completion_photo_url, assigned_cs, status, source_type, created_at, completed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 'Diterima', ?, ?, '')`,
      args: [
        id,
        k3Code,
        category,
        zoneObj.key,
        building,
        room,
        reporterName,
        title,
        desc,
        targetDate,
        JSON.stringify(uploadedLinks),
        `Tim CS ${zoneObj.label}`,
        body.source_type || 'public',
        now
      ]
    });

    await appendAuditLog('', 'create_k3_ticket', 'k3_tickets', id, { k3_code: k3Code, category, building, room });

    const firstK3Photo = Array.isArray(body.photos) && body.photos[0]?.base64 ? body.photos[0] : null;
    await notifyK3Telegram(
      zoneObj,
      `🧹 <b>LAPORAN / TUGAS INSIDENTAL K3 BARU</b>\n` +
        `Kode: <code>${escapeHtml(k3Code)}</code>\n` +
        `Kategori: <b>${escapeHtml(category)}</b>\n` +
        `Gedung: <b>${escapeHtml(building)}</b> (${escapeHtml(room)})\n` +
        `Uraian: ${escapeHtml(desc)}\n` +
        `Pelapor: ${escapeHtml(reporterName)}\n` +
        `Zona CS: <b>${escapeHtml(zoneObj.label)}</b>`,
      null,
      firstK3Photo
    );

    return NextResponse.json({
      success: true,
      k3_code: k3Code,
      zone_label: zoneObj.label,
      bot_username: await getTelegramBotUsername()
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function PUT(request) {
  const db = getDb();
  const originUrl = new URL(request.url).origin;

  try {
    await ensureDatabaseReady();
    await ensureK3Tables(db);
    const body = await request.json();
    const { id, status, assigned_cs, actor_name, photo } = body;

    if (!id) {
      return NextResponse.json({ error: 'ID tiket K3 wajib disertakan.' }, { status: 400 });
    }

    const res = await db.execute({
      sql: 'SELECT * FROM k3_tickets WHERE id = ? LIMIT 1',
      args: [String(id)]
    });
    if (!res.rows.length) {
      return NextResponse.json({ error: 'Tiket K3 tidak ditemukan.' }, { status: 404 });
    }
    const ticket = res.rows[0];

    let completionPhotoUrl = ticket.completion_photo_url || '';
    if (photo?.base64) {
      const saved = await saveMediaFile(photo, 'K3_SELESAI');
      if (saved) completionPhotoUrl = `${originUrl}${saved}`;
    }

    const nextStatus = status || ticket.status;
    const nextCs = assigned_cs !== undefined ? String(assigned_cs).trim() : ticket.assigned_cs;
    const completedAt = nextStatus === 'Selesai' ? new Date().toISOString() : ticket.completed_at;

    await db.execute({
      sql: `UPDATE k3_tickets SET status = ?, assigned_cs = ?, completion_photo_url = ?, completed_at = ? WHERE id = ?`,
      args: [nextStatus, nextCs, completionPhotoUrl, completedAt, String(id)]
    });

    const zoneObj = K3_ZONES.find((z) => z.key === ticket.zone_key) || detectK3ZoneByBuilding(ticket.building);
    await notifyK3Telegram(
      zoneObj,
      `${nextStatus === 'Selesai' ? '✅' : '🔨'} <b>UPDATE TUGAS K3 (${escapeHtml(ticket.k3_code)})</b>\n` +
        `Gedung: <b>${escapeHtml(ticket.building)}</b> (${escapeHtml(ticket.room)})\n` +
        `Tugas: ${escapeHtml(ticket.title)}\n` +
        `Status: <b>${escapeHtml(nextStatus)}</b>\n` +
        `Petugas CS: <b>${escapeHtml(actor_name || nextCs || '-')}</b>`,
      null,
      photo?.base64 ? photo : null
    );

    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
