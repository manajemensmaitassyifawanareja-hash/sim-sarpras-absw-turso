export const dynamic = 'force-dynamic';

import { ensureDatabaseReady, readTable, escapeHtml, wibNowLabel } from '@/lib/db';
import { sendToGroupTopic } from '@/lib/telegram';

export async function GET() {
  try {
    await ensureDatabaseReady();
    const cfgs = await readTable('ui_configs');
    const row = cfgs.find((c) => c.key === 'scheduled_inspections_v1');
    const list = row?.config_json ? JSON.parse(row.config_json) : [];
    const today = wibNowLabel('ymd-full');

    const dueToday = (Array.isArray(list) ? list : []).filter((x) => {
      const d = String(x.next_date || '');
      const status = String(x.status || '').toLowerCase();
      return d === today && status !== 'selesai';
    });

    const overdueYesterday = (Array.isArray(list) ? list : []).filter((x) => {
      const d = String(x.next_date || '');
      const status = String(x.status || '').toLowerCase();
      return d && d < today && status !== 'selesai';
    });

    const combinedItems = [...overdueYesterday, ...dueToday];
    for (const item of combinedItems) {
      const isOverdue = String(item.next_date || '') < today;
      const overdueLine = isOverdue ? '⚠️ <i>Carry-over dari jadwal sebelumnya yang belum selesai</i>\n' : '';
      const text =
        '⏰ <b>PENGINGAT HARIAN (05:00 WIB) — TUGAS &amp; WO HARI INI</b>\n' +
        overdueLine +
        'Gedung: <b>' + escapeHtml(item.building || '-') + '</b>\n' +
        'Zona / Ruang: ' + escapeHtml(item.zone || 'Semua Ruangan') + '\n' +
        'Kategori / WO: <b>' + escapeHtml(item.category || '-') + '</b>\n' +
        'Jadwal: <code>' + escapeHtml(item.next_date || today) + '</code>\n' +
        'PJ / Petugas Lapangan: <b>' + escapeHtml(item.pic_name || 'Pak Yudi / Pak Bimo') + '</b>\n\n' +
        '📋 <i>Checklist CS: Apakah seluruh kegiatan hari ini sudah selesai? Mohon pastikan setiap penyelesaian disertai unggahan foto bukti di topik yang sesuai.</i>';
      const kb = [[
        { text: '✅ Sudah Selesai (+Foto)', callback_data: `INSP_DONE:${item.id}` },
        { text: '🔧 Ada Temuan / WO', callback_data: `INSP_SRP:${item.id}` }
      ]];
      await sendToGroupTopic('penjadwalan', text, kb);
    }

    return Response.json({
      ok: true,
      date: today,
      dueTodayCount: dueToday.length,
      overdueCarryOverCount: overdueYesterday.length,
      sent: combinedItems.length,
    });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
