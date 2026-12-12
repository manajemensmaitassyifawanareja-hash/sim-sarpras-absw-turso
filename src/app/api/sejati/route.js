import { NextResponse } from 'next/server';
import { createClient } from '@libsql/client';
import crypto from 'crypto';

function getDb() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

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

async function ensureTables(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS sejati_agendas (
      id TEXT PRIMARY KEY,
      agenda_code TEXT UNIQUE NOT NULL,
      agenda_title TEXT NOT NULL,
      execution_date TEXT NOT NULL,
      pic_coordinator TEXT,
      selected_buildings_json TEXT,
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

  // Tambahkan kolom baru secara aman jika tabel versi lama sudah terlanjur dibuat
  const alterCols = [
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_pj_name TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_pj_chat_id TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN assigned_task_note TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN evidence_file_name TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN evidence_data_url TEXT DEFAULT ''",
    "ALTER TABLE sejati_room_checklists ADD COLUMN status_ruangan TEXT DEFAULT 'Belum Dicek'"
  ];
  for (const sql of alterCols) {
    try { await db.execute(sql); } catch {}
  }

  // Tabel penampung akun Telegram yang tertaut via tombol Start Bot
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
      const itemsRes = await db.execute({
        sql: 'SELECT * FROM sejati_room_checklists WHERE agenda_id = ? ORDER BY building ASC, room_name ASC',
        args: [agendaId],
      });

      if (exportCsv === 'csv') {
        const rows = itemsRes.rows;
        const headers = [
          'Kode Agenda',
          'Gedung',
          'Ruangan',
          'PJ / Petugas Ditunjuk',
          'Tugas Khusus',
          'Status Pengecekan',
          '1. Kunci Pintu & Jendela',
          '2. Cabut Colokan (Kecuali CCTV/Net IPB Putra)',
          '3. Kelas Bersih & Kursi Tengah',
          '4. Asrama Elektronik OFF',
          'Sisa Santri Tidak Pulang',
          'Lokasi Transit',
          '5. Koridor Bersih',
          '6. Lampu Mati',
          '7. Temuan Kerusakan',
          'Diupdate Oleh',
          'Waktu Update',
        ];

        const escapeCsv = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
        const csvLines = [headers.join(',')];
        for (const r of rows) {
          csvLines.push(
            [
              agendaRes.rows[0].agenda_code,
              r.building,
              r.room_name,
              r.assigned_pj_name,
              r.assigned_task_note,
              r.status_ruangan,
              r.chk_1_kunci_pintu_jendela ? 'YA' : 'BELUM',
              r.chk_2_colokan_elektronik ? 'YA' : 'BELUM',
              r.room_category === 'ASRAMA' ? 'N/A' : r.chk_3_kelas_bersih_kursi_tengah ? 'YA' : 'BELUM',
              r.room_category === 'ASRAMA' ? (r.chk_4_asrama_nonaktif_santri_stay ? 'YA' : 'BELUM') : 'N/A',
              r.room_category === 'ASRAMA' ? r.santri_tidak_pulang_count : 0,
              r.ruang_transit_penempatan,
              r.chk_5_koridor_bersih ? 'YA' : 'BELUM',
              r.chk_6_lampu_mati ? 'YA' : 'BELUM',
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
            'Content-Disposition': `attachment; filename="Rekap_SEJATI_${agendaRes.rows[0].agenda_code}.csv"`,
          },
        });
      }

      return NextResponse.json({
        agenda: agendaRes.rows[0],
        checklists: itemsRes.rows,
      });
    }

    let rooms = [];
    try {
      const roomsRes = await db.execute(
        'SELECT id, name, building, floor, pic_room FROM rooms ORDER BY building ASC, name ASC'
      );
      rooms = roomsRes.rows;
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

    const buildings = [...new Set(selected_rooms.map((r) => r.building))];

    await db.execute({
      sql: `INSERT INTO sejati_agendas 
            (id, agenda_code, agenda_title, execution_date, pic_coordinator, selected_buildings_json, status, created_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 'Berjalan', ?, ?)`,
      args: [
        agendaId,
        agendaCode,
        agenda_title || 'Kerja Bakti Agenda SEJATI',
        execution_date || new Date().toISOString().slice(0, 10),
        pic_coordinator || 'Tim Sarpras ABSW',
        JSON.stringify(buildings),
        created_by || 'Admin Sarpras',
        now,
      ],
    });

    const pjNotifications = [];

    for (const room of selected_rooms) {
      const upperBuilding = (room.building || '').toUpperCase();
      const isAsrama = upperBuilding.includes('ASRAMA');
      const isPutra = upperBuilding.includes('PUTRA');
      const category = isAsrama ? 'ASRAMA' : 'KELAS_SEKOLAH';
      const transitLocation = isAsrama
        ? isPutra
          ? 'Kantor Musyrif'
          : 'Ruang UKS'
        : '-';

      const defaultPj = room.pic_room || room.assigned_pj_name || '';
      await db.execute({
        sql: `INSERT INTO sejati_room_checklists 
              (id, agenda_id, room_id, building, room_name, room_category, assigned_pj_name, assigned_pj_chat_id, assigned_task_note, ruang_transit_penempatan)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          crypto.randomUUID(),
          agendaId,
          room.id || '',
          room.building,
          room.name,
          category,
          defaultPj,
          room.assigned_pj_chat_id || '',
          room.assigned_task_note || '',
          transitLocation,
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
          `📋 <b>AGENDA KERJA BAKTI SEJATI DIBUKA</b>\nKode: <code>${agendaCode}</code>\nAgenda: <b>${agenda_title}</b>\nTanggal: ${execution_date}\nTotal Ruangan: ${selected_rooms.length} ruangan\n\nSilakan PJ masing-masing ruangan melakukan pengecekan & upload hasil pada portal SEJATI.`
        );
      }
      for (const n of pjNotifications) {
        await sendTelegramMessage(
          n.chatId,
          `🔔 <b>PENUGASAN AGENDA SEJATI (${agendaCode})</b>\nHalo <b>${n.pjName || 'Petugas'}</b>, Anda ditunjuk sebagai PJ ruangan:\n🏢 Gedung: <b>${n.building}</b>\n🚪 Ruangan: <b>${n.roomName}</b>\n📝 Tugas Khusus: ${n.taskNote || 'Cek 7 prioritas standar SEJATI'}\n\nSilakan update hasil pengecekan setelah selesai di lapangan.`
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


    // Reset seluruh hasil pengecekan, status ruangan, bukti & (opsional) PJ pada agenda tertentu
    if (action === 'reset_agenda' && body.agenda_id) {
      const clearPj = Boolean(body.clear_pj);
      if (clearPj) {
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  assigned_pj_name = '',
                  assigned_pj_chat_id = '',
                  assigned_task_note = '',
                  chk_1_kunci_pintu_jendela = 0,
                  chk_2_colokan_elektronik = 0,
                  chk_3_kelas_bersih_kursi_tengah = 0,
                  chk_4_asrama_nonaktif_santri_stay = 0,
                  chk_5_koridor_bersih = 0,
                  chk_6_lampu_mati = 0,
                  chk_7_temuan_kerusakan = '',
                  santri_tidak_pulang_count = 0,
                  evidence_file_name = '',
                  evidence_data_url = '',
                  status_ruangan = 'Belum Dicek',
                  checked_by = '',
                  checked_at = NULL
                WHERE agenda_id = ?`,
          args: [body.agenda_id],
        });
      } else {
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  chk_1_kunci_pintu_jendela = 0,
                  chk_2_colokan_elektronik = 0,
                  chk_3_kelas_bersih_kursi_tengah = 0,
                  chk_4_asrama_nonaktif_santri_stay = 0,
                  chk_5_koridor_bersih = 0,
                  chk_6_lampu_mati = 0,
                  chk_7_temuan_kerusakan = '',
                  santri_tidak_pulang_count = 0,
                  evidence_file_name = '',
                  evidence_data_url = '',
                  status_ruangan = 'Belum Dicek',
                  checked_by = '',
                  checked_at = NULL
                WHERE agenda_id = ?`,
          args: [body.agenda_id],
        });
      }
      await db.execute({
        sql: "UPDATE sejati_agendas SET status = 'Berjalan' WHERE id = ?",
        args: [body.agenda_id],
      });
      return NextResponse.json({ success: true });
    }

    // Import batch hasil pengecekan dari CSV (Internal)
    if (action === 'import_batch' && Array.isArray(rows)) {
      let updated = 0;
      for (const r of rows) {
        if (!r.id) continue;
        await db.execute({
          sql: `UPDATE sejati_room_checklists SET
                  chk_1_kunci_pintu_jendela = ?,
                  chk_2_colokan_elektronik = ?,
                  chk_3_kelas_bersih_kursi_tengah = ?,
                  chk_4_asrama_nonaktif_santri_stay = ?,
                  chk_5_koridor_bersih = ?,
                  chk_6_lampu_mati = ?,
                  chk_7_temuan_kerusakan = ?,
                  santri_tidak_pulang_count = ?,
                  status_ruangan = 'Selesai Dicek',
                  checked_by = ?,
                  checked_at = ?
                WHERE id = ?`,
          args: [
            r.chk_1_kunci_pintu_jendela ? 1 : 0,
            r.chk_2_colokan_elektronik ? 1 : 0,
            r.chk_3_kelas_bersih_kursi_tengah ? 1 : 0,
            r.chk_4_asrama_nonaktif_santri_stay ? 1 : 0,
            r.chk_5_koridor_bersih ? 1 : 0,
            r.chk_6_lampu_mati ? 1 : 0,
            r.chk_7_temuan_kerusakan || '',
            Number(r.santri_tidak_pulang_count || 0),
            r.checked_by || 'Upload CSV Internal',
            new Date().toISOString(),
            r.id,
          ],
        });
        updated++;
      }
      return NextResponse.json({ success: true, updated });
    }

    // Update pembagian PJ Gedung (berlaku untuk seluruh ruangan pada gedung tersebut)
    if (action === 'assign_building_pj' && body.agenda_id && body.building) {
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                assigned_pj_name = ?,
                assigned_pj_chat_id = ?,
                assigned_task_note = ?
              WHERE agenda_id = ? AND building = ?`,
        args: [
          body.assigned_pj_name || '',
          body.assigned_pj_chat_id || '',
          body.assigned_task_note || '',
          body.agenda_id,
          body.building,
        ],
      });
      return NextResponse.json({ success: true });
    }

    // Update pembagian PJ & tugas per ruangan dari Internal
    if (action === 'assign_pj' && item && item.id) {
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                assigned_pj_name = ?,
                assigned_pj_chat_id = ?,
                assigned_task_note = ?
              WHERE id = ?`,
        args: [
          item.assigned_pj_name || '',
          item.assigned_pj_chat_id || '',
          item.assigned_task_note || '',
          item.id,
        ],
      });
      return NextResponse.json({ success: true });
    }

    // Kirim temuan kerusakan (Poin 7) ke tabel damage_reports SIM SARPRAS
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

    // Update hasil pengecekan lapangan per ruangan (dari Portal Publik maupun Internal)
    if (item && item.id) {
      await db.execute({
        sql: `UPDATE sejati_room_checklists SET
                chk_1_kunci_pintu_jendela = ?,
                chk_2_colokan_elektronik = ?,
                chk_3_kelas_bersih_kursi_tengah = ?,
                chk_4_asrama_nonaktif_santri_stay = ?,
                chk_5_koridor_bersih = ?,
                chk_6_lampu_mati = ?,
                chk_7_temuan_kerusakan = ?,
                santri_tidak_pulang_count = ?,
                evidence_file_name = COALESCE(NULLIF(?, ''), evidence_file_name),
                evidence_data_url = COALESCE(NULLIF(?, ''), evidence_data_url),
                status_ruangan = 'Selesai Dicek',
                checked_by = ?,
                checked_at = ?
              WHERE id = ?`,
        args: [
          item.chk_1_kunci_pintu_jendela ? 1 : 0,
          item.chk_2_colokan_elektronik ? 1 : 0,
          item.chk_3_kelas_bersih_kursi_tengah ? 1 : 0,
          item.chk_4_asrama_nonaktif_santri_stay ? 1 : 0,
          item.chk_5_koridor_bersih ? 1 : 0,
          item.chk_6_lampu_mati ? 1 : 0,
          item.chk_7_temuan_kerusakan || '',
          Number(item.santri_tidak_pulang_count || 0),
          item.evidence_file_name || '',
          item.evidence_data_url || '',
          item.checked_by || item.assigned_pj_name || 'Petugas Ruangan',
          new Date().toISOString(),
          item.id,
        ],
      });

      const groupId = process.env.TELEGRAM_GROUP_CHAT_ID;
      if (groupId && item.notify_group) {
        await sendTelegramMessage(
          groupId,
          `✅ <b>UPDATE SEJATI RUANGAN SELESAI</b>\n🏢 Gedung: <b>${item.building}</b>\n🚪 Ruangan: <b>${item.room_name}</b>\n👤 PJ / Pelapor: ${item.checked_by || item.assigned_pj_name || '-'}${
            item.chk_7_temuan_kerusakan
              ? `\n⚠️ Temuan Kerusakan: <i>${item.chk_7_temuan_kerusakan}</i>`
              : '\n✨ Kondisi aman tanpa temuan kerusakan.'
          }`
        );
      }

      return NextResponse.json({ success: true });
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
