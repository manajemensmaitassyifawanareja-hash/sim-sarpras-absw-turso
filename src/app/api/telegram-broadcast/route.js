import { NextResponse } from 'next/server';
import { createClient } from '@libsql/client';

function getDb() {
  return createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
}

async function ensureTelegramTables(db) {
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

  await db.execute(`
    CREATE TABLE IF NOT EXISTS telegram_broadcast_logs (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      message_text TEXT NOT NULL,
      target_count INTEGER DEFAULT 0,
      sent_by TEXT DEFAULT 'Web Developer',
      created_at TEXT NOT NULL
    )
  `);
}

// GET: Ambil daftar akun Telegram tertaut + sinkronisasi otomatis dari getUpdates/teacher_contacts/damage_reports
export async function GET(request) {
  const db = getDb();
  const { searchParams } = new URL(request.url);
  const syncTelegram = searchParams.get('sync') === '1';

  try {
    await ensureTelegramTables(db);

    // 1. Tarik otomatis chat_id yang pernah tercatat di teacher_contacts atau damage_reports
    try {
      const teachers = await db.execute(
        "SELECT full_name, telegram_username, telegram_chat_id, unit FROM teacher_contacts WHERE telegram_chat_id IS NOT NULL AND telegram_chat_id != ''"
      );
      for (const t of teachers.rows) {
        await db.execute({
          sql: `INSERT OR IGNORE INTO telegram_subscribers (chat_id, username, full_name, role_label, is_active, linked_at)
                VALUES (?, ?, ?, ?, 1, ?)`,
          args: [
            String(t.telegram_chat_id),
            t.telegram_username || '',
            t.full_name || 'Guru / Pegawai',
            t.unit || 'Guru / Pegawai',
            new Date().toISOString(),
          ],
        });
      }
    } catch {}

    try {
      const reporters = await db.execute(
        "SELECT DISTINCT reporter_chat_id, reporter_name FROM damage_reports WHERE reporter_chat_id IS NOT NULL AND reporter_chat_id != ''"
      );
      for (const r of reporters.rows) {
        await db.execute({
          sql: `INSERT OR IGNORE INTO telegram_subscribers (chat_id, username, full_name, role_label, is_active, linked_at)
                VALUES (?, '', ?, 'Pelapor Sarpras', 1, ?)`,
          args: [
            String(r.reporter_chat_id),
            r.reporter_name || 'Pengguna SIM',
            new Date().toISOString(),
          ],
        });
      }
    } catch {}

    // 2. Jika diminta sync langsung dari Telegram Bot API (menangkap user yang baru klik /start)
    let botUsername = 'SarprasABSW_Bot';
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (token) {
      try {
        const meRes = await fetch(`https://api.telegram.org/bot${token}/getMe`);
        const meData = await meRes.json();
        if (meData.ok && meData.result?.username) {
          botUsername = meData.result.username;
        }
      } catch {}

      if (syncTelegram) {
        try {
          const updRes = await fetch(`https://api.telegram.org/bot${token}/getUpdates?limit=100`);
          const updData = await updRes.json();
          if (updData.ok && Array.isArray(updData.result)) {
            for (const u of updData.result) {
              const msg = u.message || u.edited_message;
              if (msg && msg.chat && msg.chat.type === 'private') {
                const fullName = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || 'User Telegram';
                await db.execute({
                  sql: `INSERT INTO telegram_subscribers (chat_id, username, full_name, role_label, is_active, linked_at)
                        VALUES (?, ?, ?, 'Tautan Tombol Start', 1, ?)
                        ON CONFLICT(chat_id) DO UPDATE SET
                          username = excluded.username,
                          full_name = excluded.full_name,
                          is_active = 1`,
                  args: [
                    String(msg.chat.id),
                    msg.from?.username || '',
                    fullName,
                    new Date().toISOString(),
                  ],
                });
              }
            }
          }
        } catch {}
      }
    }

    const subsRes = await db.execute(
      'SELECT * FROM telegram_subscribers ORDER BY linked_at DESC'
    );
    const logsRes = await db.execute(
      'SELECT * FROM telegram_broadcast_logs ORDER BY created_at DESC LIMIT 20'
    );

    return NextResponse.json({
      bot_username: botUsername,
      subscribers: subsRes.rows,
      logs: logsRes.rows,
    });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

// POST: Tambah/tautkan akun manual, ubah status, atau kirim Broadcast Pengumuman ke akun Telegram terpilih
export async function POST(request) {
  const db = getDb();

  try {
    await ensureTelegramTables(db);
    const body = await request.json();
    const { action } = body;

    if (action === 'register_subscriber') {
      const { chat_id, username, full_name, role_label } = body;
      if (!chat_id) {
        return NextResponse.json({ error: 'Chat ID Telegram wajib diisi.' }, { status: 400 });
      }
      await db.execute({
        sql: `INSERT INTO telegram_subscribers (chat_id, username, full_name, role_label, is_active, linked_at)
              VALUES (?, ?, ?, ?, 1, ?)
              ON CONFLICT(chat_id) DO UPDATE SET
                username = excluded.username,
                full_name = excluded.full_name,
                role_label = excluded.role_label,
                is_active = 1`,
        args: [
          String(chat_id).trim(),
          (username || '').replace('@', '').trim(),
          full_name || 'Pengguna SIM Sarpras',
          role_label || 'Petugas / Guru',
          new Date().toISOString(),
        ],
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'toggle_subscriber') {
      const { chat_id, is_active } = body;
      await db.execute({
        sql: 'UPDATE telegram_subscribers SET is_active = ? WHERE chat_id = ?',
        args: [is_active ? 1 : 0, String(chat_id)],
      });
      return NextResponse.json({ success: true });
    }

    if (action === 'broadcast') {
      const { title, message_text, target_chat_ids, include_group, sent_by } = body;
      const token = process.env.TELEGRAM_BOT_TOKEN;
      if (!token) {
        return NextResponse.json({ error: 'TELEGRAM_BOT_TOKEN belum diatur di Vercel.' }, { status: 500 });
      }
      if (!message_text || !message_text.trim()) {
        return NextResponse.json({ error: 'Isi pesan pengumuman tidak boleh kosong.' }, { status: 400 });
      }

      const targets = new Set(Array.isArray(target_chat_ids) ? target_chat_ids.map(String) : []);
      if (include_group && process.env.TELEGRAM_GROUP_CHAT_ID) {
        targets.add(String(process.env.TELEGRAM_GROUP_CHAT_ID));
      }

      if (targets.size === 0) {
        return NextResponse.json({ error: 'Pilih minimal 1 akun Telegram penerima.' }, { status: 400 });
      }

      const formattedMessage = `📢 <b>${title || 'PENGUMUMAN SARPRAS ABSW'}</b>\n\n${message_text}\n\n— <i>SIM SARPRAS DIGITAL SMAIT As-Syifa Wanareja</i>`;

      let successCount = 0;
      for (const chatId of targets) {
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              chat_id: chatId,
              text: formattedMessage,
              parse_mode: 'HTML',
            }),
          });
          const data = await res.json();
          if (data.ok) successCount++;
        } catch {}
      }

      await db.execute({
        sql: `INSERT INTO telegram_broadcast_logs (id, title, message_text, target_count, sent_by, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`,
        args: [
          crypto.randomUUID(),
          title || 'Pengumuman Sarpras ABSW',
          message_text,
          successCount,
          sent_by || 'Master Developer',
          new Date().toISOString(),
        ],
      });

      return NextResponse.json({
        success: true,
        sent_count: successCount,
        total_targets: targets.size,
      });
    }

    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
