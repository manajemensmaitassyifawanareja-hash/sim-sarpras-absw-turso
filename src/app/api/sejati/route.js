export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import crypto from 'crypto';
import { getDb } from '@/lib/db';
import { buildSejatiPjListPdf, DEFAULT_SIGNATORIES } from '@/lib/pdfGenerator';
import { sendTelegramRaw, sendTelegramDocument, sendToGroupTopic, sendMediaFileToGroupTopic } from '@/lib/telegram';

const DEFAULT_SEJATI_10_SLOTS = [
  'Sapu & pel lantai ruangan serta bersihkan debu meja/kursi',
  'Rapikan susunan meja, kursi, lemari & perabot ruangan',
  'Kosongkan tempat sampah & bawa kantong sampah ke TPS',
  'Matikan & cabut steker elektronik (TV, kipas, dispenser, terminal)',
  'Matikan unit AC & pastikan remote AC tersimpan aman',
  'Matikan seluruh saklar lampu ruangan & area terkait',
  'Tutup & kunci rapat seluruh pintu serta jendela ruangan',
  'Bersihkan area koridor, teras & selasar depan ruangan',
  'Pastikan keran air / tempat wudu / sanitasi tertutup rapat & kering',
  'Cek keamanan inventaris & catat temuan kerusakan sebelum liburan'
];



async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: 'HTML',
      }),
    });
  } catch (e) {
    console.error('Telegram send error:', e);
  }
}

function normalizeTenBoolArray(raw, fallbackVal = 1) {
  let arr = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {}
  }
  const out = [];
  for (let i = 0; i < 10; i++) {
    if (i < arr.length) out.push(arr[i] ? 1 : 0);
    else out.push(fallbackVal ? 1 : 0);
  }
  return out;
}

function normalizeTenSlots(raw) {
  let arr = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {}
  }
  const out = [];
  for (let i = 0; i < 10; i++) {
    const val = String(arr[i] ?? '').trim();
    out.push(val || DEFAULT_SEJATI_10_SLOTS[i]);
  }
  return out;
}

async function ensureTables(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sejati_agendas (
      id TEXT PRIMARY KEY,
      agenda_code TEXT UNIQUE NOT NULL,
      agenda_title TEXT NOT NULL,
      execution_date TEXT NOT NULL,
      pic_coordinator TEXT,
      selected_buildings_json TEXT,
      activity_slots_json TEXT DEFAULT '',
      status TEXT DEFAULT 'Berjalan',
      created_by TEXT,
      created_at TEXT NOT NULL
    )
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS sejati_room_checklists (
      id TEXT PRIMARY KEY,
      agenda_id TEXT NOT NULL,
      room_id TEXT,
      building TEXT NOT NULL,
      room_name TEXT NOT NULL,
      room_category TEXT NOT NULL,
      assigned_pj_name TEXT DEFAULT '',
      assigned_pj_chat_id TEXT DEFAULT '',
      assigned_task_note TEXT DEFAULT '',
      assigned_tasks_json TEXT DEFAULT '',
      checked_tasks_json TEXT DEFAULT '',
      chk_1_kunci_pintu_jendela INTEGER DEFAULT 0,
      chk_2_colokan_elektronik INTEGER DEFAULT 0,
      chk_3_kelas_bersih_kursi_tengah INTEGER DEFAULT 0,
      chk_4_asrama_nonaktif_santri_stay INTEGER DEFAULT 0,
      chk_5_koridor_bersih INTEGER DEFAULT 0,
      chk_6_lampu_mati INTEGER DEFAULT 0,
      chk_7_temuan_kerusakan TEXT DEFAULT '',
      santri_tidak_pulang_count INTEGER DEFAULT 0,
      ruang_transit_penempatan TEXT DEFAULT '-',
      evidence_file_name TEXT DEFAULT '',
      evidence_data_url TEXT DEFAULT '',
      status_ruangan TEXT DEFAULT 'Belum Dicek',
      checked_by TEXT DEFAULT '',
      checked_at TEXT,
      FOREIGN KEY (agenda_id) REFERENCES sejati_agendas(id)
    )
  `);

  const alterCols = [
    "ALTER TABLE sejati_agendas ADD COLUMN activity_slots_json TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_pj_name TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_pj_chat_id TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_task_note TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_tasks_json TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN checked_tasks_json TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN evidence_file_name TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN evidence_data_url TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN status_ruangan TEXT DEFAULT 'Belum Dicek'"
  ];
  for (const sql of alterCols) {
    try { await db.execute(sql); } catch {}
  }

  await db.execute(`
    CREATE TABLE IF NOT EXISTS telegram_subscribers (
      chat_id TEXT PRIMARY KEY,
      username TEXT DEFAULT '',
      full_name TEXT DEFAULT '',
      role_label TEXT DEFAULT 'Petugas / Guru',
      is_active INTEGER DEFAULT 1,
      linked_at TEXT NOT NULL
    )
  `);
}

export async function GET(request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const agendaId = searchParams.get('id');
  const exportCsv = searchParams.get('export');

  try {
    await ensureTables(db);

    if (agendaId) {
      const agendaRes = await db.execute({
        sql: 'SELECT * FROM sejati_agendas WHERE id = ?',
        args: [agendaId],
      });
      if (!agendaRes.rows.length) {
        return NextResponse.json({ error: 'Agenda tidak ditemukan' }, { status: 404 });
      }
      const rawAgenda = agendaRes.rows[0];
      const activitySlots = normalizeTenSlots(rawAgenda.activity_slots_json);

      const [itemsRes, dirRoomsRes] = await Promise.all([
        db.execute({
          sql: 'SELECT * FROM sejati_room_checklists WHERE agenda_id = ? ORDER BY building ASC, room_name ASC',
          args: [agendaId],
        }),
        db.execute('SELECT id, name, building, pic_room FROM rooms').catch(() => ({ rows: [] }))
      ]);

      const dirPicById = new Map();
      const dirPicByKey = new Map();
      for (const dr of (dirRoomsRes.rows || [])) {
        const pic = String(dr.pic_room || '').trim();
        if (!pic) continue;
        if (dr.id) dirPicById.set(String(dr.id), pic);
        const k = `${String(dr.building || '').trim().toUpperCase()}||${String(dr.name || '').trim().toUpperCase()}`;
        if (!dirPicByKey.has(k)) dirPicByKey.set(k, pic);
      }

      const checklists = itemsRes.rows.map((r) => {
        const k = `${String(r.building || '').trim().toUpperCase()}||${String(r.room_name || '').trim().toUpperCase()}`;
        const dirPic = (r.room_id && dirPicById.get(String(r.room_id))) || dirPicByKey.get(k) || '';
        return {
          ...r,
          dir_pic_room: dirPic,
          assigned_tasks: normalizeTenBoolArray(r.assigned_tasks_json, 1),
          checked_tasks: normalizeTenBoolArray(r.checked_tasks_json, 0),
        };
      });

      if (exportCsv === 'csv') {
        const headers = [
          'Kode Agenda',
          'Gedung',
          'Ruangan',
          'PJ / Petugas Ditunjuk',
          'Tugas Khusus',
          'Status Pengecekan',
          ...activitySlots.map((lbl, idx) => `${idx + 1}. ${lbl}`),
          'Catatan / Temuan Kerusakan',
          'Diupdate Oleh',
          'Waktu Update',
        ];

        const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
        const csvLines = [headers.join(',')];
        for (const r of checklists) {
          const slotCols = [];
          for (let i = 0; i < 10; i++) {
            if (!r.assigned_tasks[i]) slotCols.push('-');
            else slotCols.push(r.checked_tasks[i] ? 'YA' : 'BELUM');
          }
          csvLines.push(
            [
              rawAgenda.agenda_code,
              r.building,
              r.room_name,
              r.assigned_pj_name,
              r.assigned_task_note,
              r.status_ruangan,
              ...slotCols,
              r.chk_7_temuan_kerusakan,
              r.checked_by,
              r.checked_at || '',
            ]
              .map(escapeCsv)
              .join(',')
          );
        }

        return new NextResponse(csvLines.join('\n'), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="Rekap_SEJATI_${rawAgenda.agenda_code}.csv"`,
          },
        });
      }

      return NextResponse.json({
        agenda: {
          ...rawAgenda,
          activity_slots: activitySlots,
        },
        checklists,
      });
    }

    let rooms = [];
    try {
      const [roomsRes, itemsRes] = await Promise.all([
        db.execute('SELECT id, name, building, floor, pic_room FROM rooms ORDER BY building ASC, name ASC'),
        db.execute('SELECT room_id, building, pic_name FROM items')
      ]);

      const normStr = (v) => String(v ?? '').trim().replace(/\s+/g, ' ');
      const unifiedMap = new Map();

      for (const rm of (roomsRes.rows || [])) {
        const bld = normStr(rm.building || 'UMUM').toUpperCase();
        const nm = normStr(rm.name);
        if (!nm) continue;
        const key = `${bld}||${nm.toUpperCase()}`;
        if (!unifiedMap.has(key)) {
          unifiedMap.set(key, {
            id: String(rm.id || `dir-${unifiedMap.size + 1}`),
            name: nm,
            building: bld,
            floor: normStr(rm.floor || ''),
            pic_room: normStr(rm.pic_room || ''),
            item_count: 0
          });
        } else {
          const cur = unifiedMap.get(key);
          if (!cur.pic_room && rm.pic_room) cur.pic_room = normStr(rm.pic_room);
          if (!cur.floor && rm.floor) cur.floor = normStr(rm.floor);
        }
      }

      const nameOnlyLookup = new Map();
      for (const [k, v] of unifiedMap.entries()) {
        const upName = v.name.toUpperCase();
        if (!nameOnlyLookup.has(upName)) nameOnlyLookup.set(upName, k);
      }

      for (const it of (itemsRes.rows || [])) {
        const nm = normStr(it.room_id);
        if (!nm) continue;
        const bld = normStr(it.building || 'UMUM').toUpperCase();
        let key = `${bld}||${nm.toUpperCase()}`;
        if (!unifiedMap.has(key) && bld === 'UMUM' && nameOnlyLookup.has(nm.toUpperCase())) {
          key = nameOnlyLookup.get(nm.toUpperCase());
        }
        if (!unifiedMap.has(key)) {
          const entry = {
            id: `dir-inv-${unifiedMap.size + 1}`,
            name: nm,
            building: bld,
            floor: '',
            pic_room: normStr(it.pic_name || ''),
            item_count: 1
          };
          unifiedMap.set(key, entry);
          if (!nameOnlyLookup.has(nm.toUpperCase())) nameOnlyLookup.set(nm.toUpperCase(), key);
        } else {
          const cur = unifiedMap.get(key);
          cur.item_count = (cur.item_count || 0) + 1;
          if (!cur.pic_room && it.pic_name) cur.pic_room = normStr(it.pic_name);
        }
      }

      rooms = Array.from(unifiedMap.values()).sort((a, b) => {
        const cmpB = a.building.localeCompare(b.building);
        return cmpB !== 0 ? cmpB : a.name.localeCompare(b.name);
      });
    } catch {
      rooms = [];
    }

    const agendasRes = await db.execute(
      'SELECT * FROM sejati_agendas ORDER BY created_at DESC LIMIT 30'
    );

    const subsRes = await db.execute(
      'SELECT chat_id, username, full_name, role_label FROM telegram_subscribers WHERE is_active = 1 ORDER BY full_name ASC'
    );
    let teachers = [];
    try {
      const tRes = await db.execute(
        'SELECT id, full_name, telegram_username, telegram_chat_id, unit FROM teacher_contacts ORDER BY full_name ASC'
      );
      teachers = tRes.rows;
    } catch {
      teachers = [];
    }

    let publishedSignatories = null;
    try {
      const sigRes = await db.execute({
        sql: "SELECT config_json FROM ui_configs WHERE key = 'published_signatories_v1' LIMIT 1",
        args: [],
      });
      if (sigRes.rows.length && sigRes.rows[0].config_json) {
        publishedSignatories = JSON.parse(sigRes.rows[0].config_json);
      }
    } catch {}

    return NextResponse.json({
      rooms,
      agendas: agendasRes.rows,
      subscribers: subsRes.rows,
      teachers,
      default_slots: DEFAULT_SEJATI_10_SLOTS,
      signatories: Array.isArray(publishedSignatories) && publishedSignatories.length ? publishedSignatories : null,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function POST(request) {
  const db = getDb();

  try {
    await ensureTables(db);
    const body = await request.json();
    const {
      agenda_title,
      execution_date,
      pic_coordinator,
      selected_rooms,
      building_pjs,
      activity_slots,
      created_by,
      notify_telegram,
    } = body;

    if (!selected_rooms || !Array.isArray(selected_rooms) || selected_rooms.length === 0) {
      return NextResponse.json(
        { error: 'Pilih minimal 1 ruangan untuk agenda SEJATI.' },
        { status: 400 }
      );
    }

    const agendaId = crypto.randomUUID();
    const cleanDate = (execution_date || new Date().toISOString().slice(0, 10)).replace(/-/g, '');
    const datePart = cleanDate.slice(2, 8);
    const randPart = Math.floor(100 + Math.random() * 900);
    const agendaCode = `SJT-${datePart}-${randPart}`;
    const now = new Date().toISOString();
    const slotsArr = normalizeTenSlots(activity_slots);

    const buildings = [...new Set(selected_rooms.map((r) => r.building))];

    await db.execute({
      sql: `INSERT INTO sejati_agendas 
            (id, agenda_code, agenda_title, execution_date, pic_coordinator, selected_buildings_json, activity_slots_json, status, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'Berjalan', ?, ?)`,
      args: [
        agendaId,
        agendaCode,
        agenda_title || 'Kerja Bakti Agenda SEJATI (Persiapan Liburan)',
        execution_date || new Date().toISOString().slice(0, 10),
        pic_coordinator || 'Tim Sarpras ABSW',
        JSON.stringify(buildings),
        JSON.stringify(slotsArr),
        created_by || 'Admin Sarpras',
        now,
      ],
    });

    const pjNotifications = [];

    for (const room of selected_rooms) {
      const upperBuilding = (room.building || '').toUpperCase();
      const isAsrama = upperBuilding.includes('ASRAMA');
      const category = isAsrama ? 'ASRAMA' : 'KELAS_SEKOLAH';
      const assignedTasks = normalizeTenBoolArray(room.assigned_tasks, 1);
      const checkedTasks = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

      const bInfo = (building_pjs && typeof building_pjs === 'object') ? (building_pjs[room.building] || {}) : {};
      const bPjName = String(bInfo.pjName || '').trim();
      const roomWaliPj = String(room.pic_room || room.assigned_pj_name || '').trim();
      const combinedInitialPj = bPjName
        ? (roomWaliPj ? `[PJ Gedung: ${bPjName}] ${roomWaliPj}` : `[PJ Gedung: ${bPjName}]`)
        : roomWaliPj;
      const combinedNote = String(room.assigned_task_note || bInfo.taskNote || '').trim();

      await db.execute({
        sql: `INSERT INTO sejati_room_checklists 
              (id, agenda_id, room_id, building, room_name, room_category, assigned_pj_name, assigned_pj_chat_id, assigned_task_note, assigned_tasks_json, checked_tasks_json, ruang_transit_penempatan)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '-')`,
        args: [
          crypto.randomUUID(),
          agendaId,
          room.id || '',
          room.building,
          room.name,
          category,
          combinedInitialPj,
          room.assigned_pj_chat_id || '',
          combinedNote,
          JSON.stringify(assignedTasks),
          JSON.stringify(checkedTasks),
        ],
      });

      if (room.assigned_pj_chat_id) {
        pjNotifications.push({
          chatId: room.assigned_pj_chat_id,
          pjName: room.assigned_pj_name,
          building: room.building,
          roomName: room.name,
          taskNote: room.assigned_task_note,
        });
      }
    }

    if (notify_telegram) {
      const groupId = process.env.TELEGRAM_GROUP_CHAT_ID;
      if (groupId) {
        await sendTelegramMessage(
          groupId,
          `📋 <b>AGENDA KERJA BAKTI SEJATI DIBUKA</b>\nKode: <code>${agendaCode}</code>\nAgenda: <b>${agenda_title}</b>\nTanggal: ${execution_date}\nTotal Ruangan: ${selected_rooms.length} ruangan\n\nSilakan PJ masing-masing ruangan melakukan bebersih & persiapan sebelum meninggalkan area sebelum liburan pada portal SEJATI.`
        );
      }
      for (const n of pjNotifications) {
        await sendTelegramMessage(
          n.chatId,
          `🔔 <b>PENUGASAN AGENDA SEJATI (${agendaCode})</b>\nHalo <b>${n.pjName || 'Petugas'}</b>, Anda ditunjuk sebagai PJ ruangan:\n🏢 Gedung: <b>${n.building}</b>\n🚪 Ruangan: <b>${n.roomName}</b>\n📝 Tugas Khusus: ${n.taskNote || 'Kerjakan slot kegiatan persiapan sebelum liburan'}\n\nSilakan update hasil pengecekan setelah selesai di lapangan.`
        );
      }
    }

    return NextResponse.json({
      success: true,
      id: agendaId,
      agenda_code: agendaCode,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function PUT(request) {
  const db = getDb();

  try {
    await ensureTables(db);
    const body = await request.json();
    const { action, item, rows } = body;

    if (action === 'update_slots' && body.agenda_id && Array.isArray(body.activity_slots)) {
      const slotsArr = normalizeTenSlots(body.activity_slots);
      await db.execute({
        sql: 'UPDATE sejati_agendas SET activity_slots_json = ? WHERE id = ?',
        args: [JSON.stringify(slotsArr), body.agenda_id],
      });
      return NextResponse.json({ success: true, activity_slots: slotsArr });
    }

    if (action === 'reset_agenda' && body.agenda_id) {
      const clearPj = Boolean(body.clear_pj);
      const zeroChecked = JSON.stringify([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      if (clearPj) {
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  assigned_pj_name = '',
                  assigned_pj_chat_id = '',
                  assigned_task_note = '',
                  checked_tasks_json = ?,
                  chk_7_temuan_kerusakan = '',
                  evidence_file_name = '',
                  evidence_data_url = '',
                  status_ruangan = 'Belum Dicek',
                  checked_by = '',
                  checked_at = NULL
                WHERE agenda_id = ?`,
          args: [zeroChecked, body.agenda_id],
        });
      } else {
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  checked_tasks_json = ?,
                  chk_7_temuan_kerusakan = '',
                  evidence_file_name = '',
                  evidence_data_url = '',
                  status_ruangan = 'Belum Dicek',
                  checked_by = '',
                  checked_at = NULL
                WHERE agenda_id = ?`,
          args: [zeroChecked, body.agenda_id],
        });
      }
      await db.execute({
        sql: "UPDATE sejati_agendas SET status = 'Berjalan' WHERE id = ?",
        args: [body.agenda_id],
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'import_batch' && Array.isArray(rows)) {
      let updated = 0;
      for (const r of rows) {
        if (!r.id) continue;
        const checkedArr = normalizeTenBoolArray(r.checked_tasks, 0);
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  checked_tasks_json = ?,
                  chk_7_temuan_kerusakan = ?,
                  status_ruangan = 'Selesai Dicek',
                  checked_by = ?,
                  checked_at = ?
                WHERE id = ?`,
          args: [
            JSON.stringify(checkedArr),
            r.chk_7_temuan_kerusakan || '',
            r.checked_by || 'Upload CSV Internal',
            new Date().toISOString(),
            r.id,
          ],
        });
        updated++;
      }
      return NextResponse.json({ success: true, updated });
    }

    if (action === 'revert_room' && (body.room_checklist_id || (item && item.id))) {
      const targetId = body.room_checklist_id || item.id;
      const curRes = await db.execute({
        sql: 'SELECT * FROM sejati_room_checklists WHERE id = ? LIMIT 1',
        args: [targetId],
      });
      if (!curRes.rows.length) {
        return NextResponse.json({ error: 'Data ruangan tidak ditemukan.' }, { status: 404 });
      }
      const curRoom = curRes.rows[0];
      const reason = String(body.reason || 'Dikembalikan ke Belum Dicek karena belum selesai / tanpa foto bukti').trim();

      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                checked_tasks_json = ?,
                chk_7_temuan_kerusakan = '',
                evidence_file_name = '',
                evidence_data_url = '',
                status_ruangan = 'Belum Dicek',
                checked_by = '',
                checked_at = NULL
              WHERE id = ?`,
        args: [JSON.stringify([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), targetId],
      });

      let telegramRes = null;
      if (body.notify_group !== false) {
        telegramRes = await sendToGroupTopic(
          'sejati',
          `↩️ <b>STATUS SEJATI DIKEMBALIKAN (BELUM SELESAI)</b>\n` +
          `🏢 Gedung: <b>${curRoom.building || '-'}</b>\n` +
          `🚪 Ruangan: <b>${curRoom.room_name || '-'}</b>\n` +
          `👤 PJ Ruangan: ${curRoom.assigned_pj_name || '-'}\n` +
          `📝 Alasan: <i>${reason}</i>\n\n` +
          `Silakan kerjakan ulang dan unggah foto bukti penyelesaian pada portal SEJATI.`
        );
      }

      return NextResponse.json({
        success: true,
        reverted_id: targetId,
        telegram_ok: Boolean(telegramRes?.ok),
      });
    }

    if (action === 'assign_pj' && item && item.id) {
      const assignedArr = normalizeTenBoolArray(item.assigned_tasks, 1);
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                assigned_pj_name = ?,
                assigned_pj_chat_id = ?,
                assigned_task_note = ?,
                assigned_tasks_json = ?
              WHERE id = ?`,
        args: [
          item.assigned_pj_name || '',
          item.assigned_pj_chat_id || '',
          item.assigned_task_note || '',
          JSON.stringify(assignedArr),
          item.id,
        ],
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'prune_rooms' && body.agenda_id && Array.isArray(body.remove_ids)) {
      let deletedCount = 0;
      for (const remId of body.remove_ids) {
        if (!remId) continue;
        await db.execute({
          sql: 'DELETE FROM sejati_room_checklists WHERE agenda_id = ? AND id = ?',
          args: [body.agenda_id, remId],
        });
        deletedCount++;
      }
      return NextResponse.json({ success: true, deletedCount });
    }

    if (action === 'sync_agenda_rooms' && body.agenda_id && Array.isArray(body.selected_rooms)) {
      const slotsArr = normalizeTenSlots(body.activity_slots);
      await db.execute({
        sql: `UPDATE sejati_agendas SET
                agenda_title = COALESCE(NULLIF(?, ''), agenda_title),
                execution_date = COALESCE(NULLIF(?, ''), execution_date),
                pic_coordinator = COALESCE(NULLIF(?, ''), pic_coordinator),
                activity_slots_json = ?
              WHERE id = ?`,
        args: [
          body.agenda_title || '',
          body.execution_date || '',
          body.pic_coordinator || '',
          JSON.stringify(slotsArr),
          body.agenda_id,
        ],
      });

      const curRes = await db.execute({
        sql: 'SELECT * FROM sejati_room_checklists WHERE agenda_id = ?',
        args: [body.agenda_id],
      });
      const existingByKey = new Map();
      for (const r of (curRes.rows || [])) {
        const k = `${String(r.building || '').trim().toUpperCase()}||${String(r.room_name || '').trim().toUpperCase()}`;
        existingByKey.set(k, r);
      }

      const keepChecklistIds = new Set();
      for (const rm of body.selected_rooms) {
        const bld = String(rm.building || '').trim().toUpperCase();
        const nm = String(rm.name || '').trim();
        if (!nm) continue;
        const k = `${bld}||${nm.toUpperCase()}`;
        const assignedTasks = normalizeTenBoolArray(rm.assigned_tasks, 1);

        if (existingByKey.has(k)) {
          const ex = existingByKey.get(k);
          keepChecklistIds.add(String(ex.id));
          await db.execute({
            sql: 'UPDATE sejati_room_checklists SET assigned_tasks_json = ? WHERE id = ?',
            args: [JSON.stringify(assignedTasks), ex.id],
          });
        } else {
          const newId = crypto.randomUUID();
          keepChecklistIds.add(newId);
          const isAsrama = bld.includes('ASRAMA');
          const bInfo = (body.building_pjs && typeof body.building_pjs === 'object') ? (body.building_pjs[bld] || {}) : {};
          const bPjName = String(bInfo.pjName || '').trim();
          const waliPj = String(rm.pic_room || '').trim();
          const initAssigned = bPjName ? (waliPj ? `[PJ Gedung: ${bPjName}] ${waliPj}` : `[PJ Gedung: ${bPjName}]`) : waliPj;
          await db.execute({
            sql: `INSERT INTO sejati_room_checklists
                  (id, agenda_id, room_id, building, room_name, room_category, assigned_pj_name, assigned_pj_chat_id, assigned_task_note, assigned_tasks_json, checked_tasks_json, ruang_transit_penempatan)
                  VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, '-')`,
            args: [
              newId,
              body.agenda_id,
              rm.id || '',
              bld,
              nm,
              isAsrama ? 'ASRAMA' : 'KELAS_SEKOLAH',
              initAssigned,
              String(bInfo.taskNote || '').trim(),
              JSON.stringify(assignedTasks),
              JSON.stringify([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
            ],
          });
        }
      }

      for (const r of (curRes.rows || [])) {
        if (!keepChecklistIds.has(String(r.id))) {
          await db.execute({
            sql: 'DELETE FROM sejati_room_checklists WHERE id = ?',
            args: [r.id],
          });
        }
      }

      return NextResponse.json({ success: true, totalRooms: keepChecklistIds.size });
    }

    if (action === 'broadcast_pj_pdf' && body.agenda_id) {
      const agRes = await db.execute({
        sql: 'SELECT * FROM sejati_agendas WHERE id = ? LIMIT 1',
        args: [body.agenda_id],
      });
      if (!agRes.rows.length) {
        return NextResponse.json({ error: 'Agenda SEJATI tidak ditemukan.' }, { status: 404 });
      }
      const ag = agRes.rows[0];
      const slotsArr = normalizeTenSlots(ag.activity_slots_json);

      const chkRes = await db.execute({
        sql: 'SELECT * FROM sejati_room_checklists WHERE agenda_id = ? ORDER BY building ASC, room_name ASC',
        args: [body.agenda_id],
      });
      const rows = chkRes.rows || [];
      if (!rows.length) {
        return NextResponse.json({ error: 'Belum ada ruangan terpilih pada agenda ini.' }, { status: 400 });
      }

      let activeSigs = Array.isArray(body.signatories) && body.signatories.length ? body.signatories : DEFAULT_SIGNATORIES;
      if (!Array.isArray(body.signatories) || !body.signatories.length) {
        try {
          const sigCfgRes = await db.execute({
            sql: "SELECT config_json FROM ui_configs WHERE key = 'published_signatories_v1' LIMIT 1",
            args: [],
          });
          if (sigCfgRes.rows.length && sigCfgRes.rows[0].config_json) {
            const parsed = JSON.parse(sigCfgRes.rows[0].config_json);
            if (Array.isArray(parsed) && parsed.length) activeSigs = parsed;
          }
        } catch {}
      }

      const formattedRows = rows.map((r) => {
        const assignedArr = normalizeTenBoolArray(r.assigned_tasks_json, 1);
        const taskNums = [];
        for (let i = 0; i < 10; i++) {
          if (assignedArr[i]) taskNums.push(i + 1);
        }
        const raw = String(r.assigned_pj_name || '').trim();
        let pjGedung = '-';
        let workerStr = raw;
        const mPj = raw.match(/^\[PJ Gedung:\s*([^\]]+)\]\s*(.*)$/i);
        if (mPj) {
          pjGedung = mPj[1].trim() || '-';
          workerStr = mPj[2].trim();
        }
        const workers = !workerStr
          ? []
          : workerStr.includes('||')
            ? workerStr.split(/\s*\|\|\s*/).map((s) => s.trim()).filter(Boolean)
            : workerStr.includes(';')
              ? workerStr.split(/\s*;\s*/).map((s) => s.trim()).filter(Boolean)
              : workerStr.split(/,\s*(?=[A-Z][a-z]{2,}\s+[A-Z])/).map((s) => s.trim()).filter(Boolean);
        const pjRuangan = workers[0] || '-';
        const extras = workers.slice(1).join(', ') || '-';
        return {
          building: r.building || '-',
          room_name: r.room_name || '-',
          pj_gedung: pjGedung,
          pj_ruangan: pjRuangan,
          petugas_tambahan: extras,
          nomor_tugas: taskNums.join(', ') || '-',
          chat_ids: String(r.assigned_pj_chat_id || '').split(',').map((x) => x.trim()).filter(Boolean),
        };
      });

      const pdfData = buildSejatiPjListPdf({
        agendaCode: ag.agenda_code,
        agendaTitle: ag.agenda_title,
        executionDate: ag.execution_date,
        coordinatorName: ag.pic_coordinator,
        activitySlots: slotsArr,
        rows: formattedRows,
        signatories: activeSigs,
      });

      const groupId = process.env.TELEGRAM_GROUP_CHAT_ID || '-1004428846281';
      const portalLink = 'https://verceltursoapp.vercel.app/sejati.html?mode=public';

      const captionText =
        `Assalamu'alaikum Wr. Wb.\n` +
        `Ustadz/Ustadzah yang kami hormati,\n\n` +
        `📋 <b>PEMBAGIAN TUGAS &amp; PJ KERJA BAKTI SEJATI</b>\n` +
        `Kode Agenda: <code>${ag.agenda_code}</code>\n` +
        `Agenda: <b>${ag.agenda_title}</b>\n` +
        `Tanggal: <b>${ag.execution_date}</b>\n` +
        `Koordinator: ${ag.pic_coordinator || '-'}\n` +
        `Total Ruangan: <b>${formattedRows.length} ruangan</b>\n\n` +
        `File PDF resmi daftar pembagian PJ &amp; 10 kegiatan persiapan sebelum liburan terlampir di atas. Mohon berkenan masing-masing PJ ruangan mengisi checklist selesai melalui portal:\n` +
        `👉 ${portalLink}\n\n` +
        `Jazakumullahu khairan katsiran atas perhatian dan kerja samanya.\n` +
        `Wassalamu'alaikum Wr. Wb.`;

      const docSendRes = await sendTelegramDocument(groupId, pdfData.buffer, pdfData.filename, captionText, null);

      let personalSent = 0;
      if (body.notify_personal !== false) {
        const jobs = [];
        const notifiedSet = new Set();
        for (const fr of formattedRows) {
          for (const cid of fr.chat_ids) {
            const dedupKey = `${cid}||${fr.building}||${fr.room_name}`;
            if (notifiedSet.has(dedupKey)) continue;
            notifiedSet.add(dedupKey);
            jobs.push(
              sendTelegramRaw(
                cid,
                `Assalamu'alaikum Wr. Wb.\n` +
                `Ustadz/Ustadzah <b>${fr.pj_ruangan}</b> yang kami hormati, mohon berkenan menerima penugasan berikut:\n\n` +
                `🔔 <b>PENUGASAN AGENDA SEJATI (${ag.agenda_code})</b>\n` +
                `Agenda: <b>${ag.agenda_title}</b> (${ag.execution_date})\n` +
                `🏢 Gedung: <b>${fr.building}</b>\n` +
                `🚪 Ruangan: <b>${fr.room_name}</b>\n` +
                `📝 Nomor Tugas Wajib: <b>[${fr.nomor_tugas}]</b>\n\n` +
                `Mohon berkenan mengisi checklist selesai melalui portal:\n` +
                `👉 ${portalLink}\n\n` +
                `Jazakumullahu khairan katsiran.\n` +
                `Wassalamu'alaikum Wr. Wb.`,
                null
              )
            );
          }
        }
        if (jobs.length) {
          const results = await Promise.all(jobs);
          personalSent = results.filter((r) => r && r.ok).length;
        }
      }

      return NextResponse.json({
        success: true,
        group_ok: Boolean(docSendRes?.ok),
        group_error: docSendRes?.description || docSendRes?.error || '',
        personal_sent: personalSent,
        pdf_base64: pdfData.base64,
        pdf_filename: pdfData.filename,
      });
    }

    if (action === 'sync_damage' && item) {
      const trackingCode = `SRP-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${crypto
        .randomUUID()
        .slice(0, 5)
        .toUpperCase()}`;

      await db.execute({
        sql: `INSERT INTO damage_reports 
              (id, tracking_code, reporter_name, building, room, report_title, description, status, photos_json, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'Diterima', '[]', ?)`,
        args: [
          crypto.randomUUID(),
          trackingCode,
          item.checked_by || item.assigned_pj_name || 'Tim Agenda SEJATI',
          item.building,
          item.room_name,
          `[SEJATI] Temuan Kerusakan - ${item.room_name}`,
          item.chk_7_temuan_kerusakan,
          new Date().toISOString(),
        ],
      });

      return NextResponse.json({ success: true, tracking_code: trackingCode });
    }

    if (item && item.id) {
      const checkedArr = normalizeTenBoolArray(item.checked_tasks, 0);
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                checked_tasks_json = ?,
                chk_7_temuan_kerusakan = ?,
                evidence_file_name = COALESCE(NULLIF(?, ''), evidence_file_name),
                evidence_data_url = COALESCE(NULLIF(?, ''), evidence_data_url),
                status_ruangan = 'Selesai Dicek',
                checked_by = ?,
                checked_at = ?
              WHERE id = ?`,
        args: [
          JSON.stringify(checkedArr),
          item.chk_7_temuan_kerusakan || '',
          item.evidence_file_name || '',
          item.evidence_data_url || '',
          item.checked_by || item.assigned_pj_name || 'Petugas Ruangan',
          new Date().toISOString(),
          item.id,
        ],
      });

      let telegramRes = null;
      let telegramSentPhoto = false;
      if (item.notify_group !== false) {
        const assignedArr = normalizeTenBoolArray(item.assigned_tasks, 1);
        const totalAssigned = assignedArr.filter(Boolean).length;
        const totalDone = assignedArr.reduce((acc, on, idx) => acc + (on && checkedArr[idx] ? 1 : 0), 0);
        const evidenceUrl = String(item.evidence_data_url || '').trim();
        const evidenceName = String(item.evidence_file_name || `bukti_sejati_${String(item.room_name || 'ruangan').replace(/[^a-zA-Z0-9_-]/g, '_')}.jpg`).trim();
        const hasPhoto = evidenceUrl.startsWith('data:');

        const captionText =
          `✅ <b>UPDATE SEJATI RUANGAN SELESAI</b>\n` +
          `🏢 Gedung: <b>${item.building}</b>\n` +
          `🚪 Ruangan: <b>${item.room_name}</b>\n` +
          `📋 Kegiatan Selesai: <b>${totalDone}/${totalAssigned} tugas</b>\n` +
          `👤 PJ / Pelapor: ${item.checked_by || item.assigned_pj_name || '-'}` +
          (hasPhoto ? `\n📸 Bukti Foto: <b>Terlampir langsung</b>` : `\n📸 Bukti Foto: <i>Belum dilampirkan</i>`) +
          (item.chk_7_temuan_kerusakan
            ? `\n⚠️ Temuan Kerusakan: <i>${item.chk_7_temuan_kerusakan}</i>`
            : `\n✨ Kondisi aman tanpa temuan kerusakan.`);

        if (hasPhoto) {
          telegramRes = await sendMediaFileToGroupTopic(
            'sejati',
            { base64: evidenceUrl, fileName: evidenceName },
            captionText
          );
          telegramSentPhoto = Boolean(telegramRes?.ok);
        } else {
          telegramRes = await sendToGroupTopic('sejati', captionText);
        }
      }

      return NextResponse.json({
        success: true,
        telegram_ok: Boolean(telegramRes?.ok),
        telegram_sent_photo: telegramSentPhoto,
        telegram_topic: 'sejati'
      });
    }

    return NextResponse.json({ error: 'Payload tidak valid' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

export async function DELETE(request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const agendaId = searchParams.get('id');

  try {
    await ensureTables(db);
    if (!agendaId) {
      return NextResponse.json({ error: 'ID agenda wajib disertakan.' }, { status: 400 });
    }

    const agRes = await db.execute({
      sql: 'SELECT agenda_code, agenda_title FROM sejati_agendas WHERE id = ?',
      args: [agendaId],
    });

    await db.execute({
      sql: 'DELETE FROM sejati_room_checklists WHERE agenda_id = ?',
      args: [agendaId],
    });
    await db.execute({
      sql: 'DELETE FROM sejati_agendas WHERE id = ?',
      args: [agendaId],
    });

    if (agRes.rows.length && searchParams.get('notify') === '1') {
      const groupId = process.env.TELEGRAM_GROUP_CHAT_ID;
      if (groupId) {
        const ag = agRes.rows[0];
        await sendTelegramMessage(
          groupId,
          `🚫 <b>AGENDA KERJA BAKTI SEJATI DIBATALKAN</b>\nKode: <code>${ag.agenda_code}</code>\nAgenda: <b>${ag.agenda_title}</b>\n\nAgenda ini telah dibatalkan oleh Admin Sarpras.`
        );
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
