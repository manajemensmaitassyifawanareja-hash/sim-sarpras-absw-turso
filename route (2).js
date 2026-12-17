export const dynamic = 'force-dynamic';

import { ensureDatabaseReady, readTable, escapeHtml, wibNowLabel } from '@/lib/db';
import { sendToGroupTopic } from '@/lib/telegram';

export async function GET() {
  try {
    await ensureDatabaseReady();
    const [cfgs, wos] = await Promise.all([
      readTable('ui_configs'),
      readTable('work_orders').catch(() => []),
    ]);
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

    const openWos = (Array.isArray(wos) ? wos : []).filter((w) => {
      const st = String(w.status || '').toLowerCase();
      return st !== 'selesai' && st !== 'ditutup';
    });

    const woSummaryLines = openWos.slice(0, 8).map((w, i) => {
      const pet = w.assigned_to || 'Pak Yudi / Pak Bimo';
      return `${i + 1}. <b>${escapeHtml(w.ticket_code || 'WO')}</b> — ${escapeHtml(w.title || w.location_name || '-')} (${escapeHtml(pet)})`;
    });

    const combinedItems = [...overdueYesterday, ...dueToday];
    for (const item of combinedItems) {
      const isOverdue = String(item.next_date || '') < today;
      const overdueLine = isOverdue ? '⚠️ <i>Carry-over tugas kemarin ke hari ini (belum selesai)</i>\n' : '';
      const woBlock = woSummaryLines.length
        ? '\n🛠️ <b>WO Lapangan Belum Selesai (Pak Yudi / Pak Bimo):</b>\n' + woSummaryLines.join('\n') + '\n'
        : '';
      const text =
        '⏰ <b>PENGINGAT HARIAN (05:00 WIB) — AGENDA &amp; WO HARI INI</b>\n' +
        overdueLine +
        'Gedung: <b>' + escapeHtml(item.building || '-') + '</b>\n' +
        'Zona / Ruang: ' + escapeHtml(item.zone || 'Semua Ruangan') + '\n' +
        'Kategori: <b>' + escapeHtml(item.category || '-') + '</b>\n' +
        'Jadwal: <code>' + escapeHtml(item.next_date || today) + '</code>\n' +
        'PJ / Petugas: <b>' + escapeHtml(item.pic_name || 'Pak Yudi / Pak Bimo') + '</b>' +
        woBlock +
        '\n📋 <b>Checklist CS per Topik (Wajib Foto Bukti):</b> Pastikan seluruh poin kebersihan &amp; kesiapan area hari ini selesai dan sertakan <b>foto bukti</b> pada topik terkait.';
      const kb = [[
        { text: '✅ Selesai (+Foto Bukti)', callback_data: `INSP_DONE:${item.id}` },
        { text: '🔧 Buat / Cek WO', callback_data: `INSP_SRP:${item.id}` }
      ]];
      await sendToGroupTopic('penjadwalan', text, kb);
    }

    return Response.json({
      ok: true,
      date: today,
      dueTodayCount: dueToday.length,
      overdueCarryOverCount: overdueYesterday.length,
      openWorkOrdersCount: openWos.length,
      sent: combinedItems.length,
    });
  } catch (e) {
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
}
