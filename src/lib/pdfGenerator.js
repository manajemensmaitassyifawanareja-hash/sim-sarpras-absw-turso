function pdfEscape(str) {
  return String(str ?? '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapText(text, maxChars) {
  const s = String(text ?? '').trim();
  if (!s) return ['-'];
  const words = s.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (w.length > maxChars) {
      if (cur) { lines.push(cur); cur = ''; }
      for (let i = 0; i < w.length; i += maxChars) {
        lines.push(w.slice(i, i + maxChars));
      }
      continue;
    }
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : ['-'];
}

function formatRp(num) {
  const n = Math.round(Number(num || 0));
  return 'Rp ' + n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export const DEFAULT_SIGNATORIES = [
  {
    id: 'sig-1',
    headerLabel: 'Diajukan oleh,',
    roleTitle: 'Petugas / Admin SARPRAS ABSW',
    fullNameWithTitle: '{PENGAJU}',
    showLocationDate: false
  },
  {
    id: 'sig-2',
    headerLabel: 'Mengetahui & Menyetujui,',
    roleTitle: 'WKS HUMSAR',
    fullNameWithTitle: 'ANIS FAHRUROZI, S.Pd.I., Gr',
    showLocationDate: true
  }
];

function resolveSignatoryTokens(rawText, ctx = {}) {
  let s = String(rawText ?? '').trim();
  if (!s) return '........................................';
  s = s.replace(/\{PENGAJU\}/gi, ctx.requesterName || '........................................');
  s = s.replace(/\{PJ_RUANGAN\}/gi, ctx.roomPic || ctx.requesterName || '........................................');
  s = s.replace(/\{KOORDINATOR\}/gi, ctx.coordinator || ctx.requesterName || '........................................');
  return s;
}

function buildMultiPageLandscapePdf(pagesOps) {
  // A4 Landscape: 842 x 595 pt
  const objects = [];
  const addObj = (content) => {
    objects.push(content);
    return objects.length;
  };

  const catalogId = addObj('');
  const pagesId = addObj('');
  const fontRegId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  const pageIds = [];
  for (const opsStr of pagesOps) {
    const streamBuf = Buffer.from(opsStr, 'latin1');
    const contentId = addObj(`<< /Length ${streamBuf.length} >>\nstream\n${opsStr}\nendstream`);
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 842 595] ` +
      `/Resources << /Font << /F1 ${fontRegId} 0 R /F2 ${fontBoldId} 0 R >> >> ` +
      `/Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefPos = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

export function buildPurchaseRequisitionPdf({
  reqCode,
  moduleType,
  dateStr,
  requesterName,
  notes,
  items,
  statusLabel,
  signatories
}) {
  const isChem = String(moduleType || '').toLowerCase() === 'chemical';
  const docTitle = isChem
    ? 'FORMULIR PENGAJUAN PENGADAAN BAHAN & ALAT KEBERSIHAN'
    : 'FORMULIR PENGAJUAN PENGADAAN SUKU CADANG (SPAREPART)';

  const marginX = 36;
  const tableW = 842 - marginX * 2; // 770 pt
  const colWidths = [30, 225, 42, 55, 95, 103, 220];
  const colHeaders = ['No', 'Nama Barang / Uraian', 'Qty', 'Satuan', 'Harga Satuan', 'Jumlah Harga', 'Metode & Link Online / Nama Toko'];

  const pages = [];
  let ops = [];

  const drawText = (x, y, text, size = 9, bold = false, rgb = [0.06, 0.09, 0.16]) => {
    ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ` +
      `1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawRect = (x, y, w, h, fillRgb = null, strokeRgb = [0.2, 0.25, 0.33], lineW = 0.7) => {
    ops.push(`${lineW} w`);
    if (fillRgb) {
      ops.push(`${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg`);
    }
    if (strokeRgb) {
      ops.push(`${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG`);
    }
    const op = fillRgb && strokeRgb ? 'B' : (fillRgb ? 'f' : 'S');
    ops.push(`${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re ${op}`);
  };

  const drawHeaderAndMeta = (isFirstPage) => {
    drawRect(marginX, 515, tableW, 46, [0.078, 0.325, 0.176], null);
    drawText(marginX + 14, 543, 'YAYASAN AS-SYIFA AL-KHOERIYYAH - SMAIT AS-SYIFA BOARDING SCHOOL WANAREJA', 11, true, [1, 1, 1]);
    drawText(marginX + 14, 527, 'UNIT SARANA & PRASARANA (SARPRAS ABSW) - SUBANG, JAWA BARAT', 8.5, false, [0.85, 0.96, 0.88]);

    drawText(marginX, 496, docTitle, 12, true, [0.06, 0.09, 0.16]);

    if (isFirstPage) {
      drawRect(marginX, 444, tableW, 44, [0.97, 0.98, 0.99], [0.75, 0.8, 0.85], 0.6);
      drawText(marginX + 10, 473, `No. Pengajuan : ${reqCode}`, 9, true);
      drawText(marginX + 10, 459, `Diajukan Oleh : ${requesterName || '-'}`, 9, false);
      drawText(marginX + 10, 447, `Keperluan     : ${notes || '-'}`, 8.5, false, [0.28, 0.33, 0.41]);

      drawText(marginX + 430, 473, `Tanggal Ajuan : ${dateStr}`, 9, false);
      drawText(marginX + 430, 459, `Status        : ${statusLabel || 'Menunggu Persetujuan WKS'}`, 9, true, [0.7, 0.32, 0.03]);
      return 434;
    }
    return 482;
  };

  const drawTableHeader = (topY) => {
    const h = 24;
    const bottomY = topY - h;
    let cx = marginX;
    for (let c = 0; c < colWidths.length; c++) {
      drawRect(cx, bottomY, colWidths[c], h, [0.88, 0.92, 0.96], [0.25, 0.32, 0.4], 0.7);
      drawText(cx + 5, bottomY + 8, colHeaders[c], 8.5, true, [0.06, 0.09, 0.16]);
      cx += colWidths[c];
    }
    return bottomY;
  };

  let curY = drawHeaderAndMeta(true);
  curY = drawTableHeader(curY);

  let grandTotal = 0;
  const list = Array.isArray(items) ? items : [];

  for (let i = 0; i < list.length; i++) {
    const it = list[i] || {};
    const qty = Number(it.qty || 0);
    const harga = Number(it.harga || 0);
    const subtotal = qty * harga;
    grandTotal += subtotal;

    const method = String(it.buy_method || (it.link_url ? 'Online' : 'Offline')).trim();
    const targetInfo = method === 'Online'
      ? `[ONLINE] ${it.link_url || '-'}`
      : `[OFFLINE] Toko: ${it.store_name || '-'}`;

    const nameLines = wrapText(it.ket || '-', 40);
    const infoLines = wrapText(targetInfo, 40);
    const maxLines = Math.max(nameLines.length, infoLines.length, 1);
    const rowH = Math.max(22, maxLines * 11 + 8);

    if (curY - rowH < 110) {
      pages.push(ops.join('\n'));
      ops = [];
      curY = drawHeaderAndMeta(false);
      curY = drawTableHeader(curY);
    }

    const rowBottom = curY - rowH;
    const rowFill = i % 2 === 1 ? [0.985, 0.99, 0.995] : [1, 1, 1];
    let cx = marginX;
    for (let c = 0; c < colWidths.length; c++) {
      drawRect(cx, rowBottom, colWidths[c], rowH, rowFill, [0.35, 0.42, 0.5], 0.6);
      cx += colWidths[c];
    }

    let colX = marginX;
    drawText(colX + 8, curY - 14, String(i + 1), 8.5, false);
    colX += colWidths[0];

    nameLines.forEach((ln, li) => {
      drawText(colX + 5, curY - 13 - li * 11, ln, 8.5, true);
    });
    colX += colWidths[1];

    drawText(colX + 8, curY - 14, String(qty), 8.5, false);
    colX += colWidths[2];

    drawText(colX + 5, curY - 14, String(it.unit || 'Pcs'), 8.5, false);
    colX += colWidths[3];

    drawText(colX + 5, curY - 14, formatRp(harga), 8.5, false);
    colX += colWidths[4];

    drawText(colX + 5, curY - 14, formatRp(subtotal), 8.5, true);
    colX += colWidths[5];

    infoLines.forEach((ln, li) => {
      drawText(colX + 5, curY - 13 - li * 11, ln, 8, false, method === 'Online' ? [0.05, 0.32, 0.65] : [0.08, 0.45, 0.22]);
    });

    curY = rowBottom;
  }

  // Total Row
  const totH = 26;
  const sigList = (Array.isArray(signatories) && signatories.length > 0) ? signatories : DEFAULT_SIGNATORIES;
  const colsPerRow = sigList.length <= 4 ? sigList.length : 4;
  const numSigRows = Math.ceil(sigList.length / colsPerRow);
  const sigBlockHeight = numSigRows * 88;

  if (curY - totH - sigBlockHeight < 24) {
    pages.push(ops.join('\n'));
    ops = [];
    curY = drawHeaderAndMeta(false);
  }
  const totBottom = curY - totH;
  const leftSpanW = colWidths[0] + colWidths[1] + colWidths[2] + colWidths[3] + colWidths[4];
  drawRect(marginX, totBottom, leftSpanW, totH, [0.996, 0.976, 0.76], [0.25, 0.32, 0.4], 0.8);
  drawText(marginX + 12, totBottom + 9, 'TOTAL ANGGARAN PENGAJUAN PEMBELIAN', 9.5, true);

  drawRect(marginX + leftSpanW, totBottom, colWidths[5] + colWidths[6], totH, [0.996, 0.976, 0.76], [0.25, 0.32, 0.4], 0.8);
  drawText(marginX + leftSpanW + 8, totBottom + 9, formatRp(grandTotal), 10, true, [0.078, 0.325, 0.176]);

  // Dynamic Indonesian Administrative Signature Block (blank wet signature space + Jabatan + Nama & Gelar)
  const colW = tableW / colsPerRow;
  for (let idx = 0; idx < sigList.length; idx++) {
    const sig = sigList[idx] || {};
    const rIdx = Math.floor(idx / colsPerRow);
    const cIdx = idx % colsPerRow;
    const baseX = marginX + cIdx * colW + 14;
    const baseY = totBottom - 16 - rIdx * 88;

    const topNote = sig.showLocationDate
      ? `Subang, ${dateStr}`
      : String(sig.headerLabel || 'Mengetahui,').trim();
    const subNote = sig.showLocationDate
      ? `${String(sig.headerLabel || 'Mengetahui,').trim()} ${String(sig.roleTitle || '').trim()}`.trim()
      : String(sig.roleTitle || '').trim();
    const resolvedName = resolveSignatoryTokens(sig.fullNameWithTitle, { requesterName });

    drawText(baseX, baseY, topNote, 8.5, false);
    if (subNote) {
      drawText(baseX, baseY - 11, subNote, 8.5, false);
    }
    // 46pt vertical blank space for wet signature & stamp
    drawText(baseX, baseY - 58, `( ${resolvedName} )`, 8.8, true);
  }

  pages.push(ops.join('\n'));
  const buffer = buildMultiPageLandscapePdf(pages);
  return {
    buffer,
    base64: buffer.toString('base64'),
    filename: `${reqCode}.pdf`,
    grandTotal
  };
}

export function buildPickupListPdf({
  reqCode,
  moduleType,
  dateStr,
  requesterName,
  area,
  notes,
  items,
  statusLabel,
  signatories
}) {
  const mappedItems = (Array.isArray(items) ? items : []).map((x) => ({
    ket: x.name || x.ket || '-',
    qty: Number(x.qty || 0),
    unit: x.unit || 'Unit',
    harga: Number(x.price || x.harga || 0),
    buy_method: 'Offline',
    store_name: `Gudang Stok Sarpras (${area || '-'})`
  }));
  return buildPurchaseRequisitionPdf({
    reqCode,
    moduleType,
    dateStr,
    requesterName,
    notes: `Pengambilan Stok Gudang - Area: ${area || '-'}${notes ? ' (' + notes + ')' : ''}`,
    items: mappedItems,
    statusLabel,
    signatories
  });
}


export function buildDirRoomPdf({
  roomName,
  building,
  floor,
  picName,
  dateStr,
  scanUrl,
  items,
  signatories
}) {
  const marginX = 36;
  const tableW = 842 - marginX * 2; // 770 pt
  // Columns: No(32), Kode Aset(138), Nama Barang(255), Merk / Tipe(135), Jumlah(80), Kondisi(130)
  const colWidths = [32, 138, 255, 135, 80, 130];
  const colHeaders = ['No', 'Kode Inventaris', 'Nama Barang / Sarana', 'Merk / Spesifikasi', 'Jumlah', 'Kondisi'];

  const pages = [];
  let ops = [];

  const drawText = (x, y, text, size = 9, bold = false, rgb = [0.06, 0.09, 0.16]) => {
    ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ` +
      `1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawRect = (x, y, w, h, fillRgb = null, strokeRgb = [0.2, 0.25, 0.33], lineW = 0.7) => {
    ops.push(`${lineW} w`);
    if (fillRgb) ops.push(`${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg`);
    if (strokeRgb) ops.push(`${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG`);
    const op = fillRgb && strokeRgb ? 'B' : (fillRgb ? 'f' : 'S');
    ops.push(`${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re ${op}`);
  };

  const list = Array.isArray(items) ? items : [];
  const totalUnits = list.reduce((s, x) => s + Number(x.quantity || 0), 0);

  const drawHeaderAndMeta = (isFirstPage) => {
    drawRect(marginX, 515, tableW, 46, [0.078, 0.325, 0.176], null);
    drawText(marginX + 14, 543, 'YAYASAN AS-SYIFA AL-KHOERIYYAH - SMAIT AS-SYIFA BOARDING SCHOOL WANAREJA', 11, true, [1, 1, 1]);
    drawText(marginX + 14, 527, 'KARTU INVENTARIS RUANGAN (DIR) - UNIT SARANA & PRASARANA (SARPRAS ABSW)', 8.5, false, [0.85, 0.96, 0.88]);

    drawText(marginX, 496, `DAFTAR INVENTARIS RUANGAN: ${String(roomName || '-').toUpperCase()}`, 12, true, [0.06, 0.09, 0.16]);

    if (isFirstPage) {
      drawRect(marginX, 438, tableW, 50, [0.97, 0.98, 0.99], [0.75, 0.8, 0.85], 0.6);
      drawText(marginX + 10, 473, `Gedung / Area   : ${building || '-'}`, 9, true);
      drawText(marginX + 10, 459, `Nama Ruangan    : ${roomName || '-'}${floor ? ' (Lantai ' + floor + ')' : ''}`, 9, false);
      drawText(marginX + 10, 445, `Link Digital QR : ${scanUrl || '-'}`, 8, false, [0.05, 0.32, 0.65]);

      drawText(marginX + 430, 473, `PJ Ruangan      : ${picName || '-'}`, 9, true, [0.078, 0.325, 0.176]);
      drawText(marginX + 430, 459, `Rekap Aset      : ${list.length} Jenis Barang (${totalUnits} Unit)`, 9, false);
      drawText(marginX + 430, 445, `Tanggal Cetak   : ${dateStr}`, 8.5, false);
      return 428;
    }
    return 482;
  };

  const drawTableHeader = (topY) => {
    const h = 24;
    const bottomY = topY - h;
    let cx = marginX;
    for (let c = 0; c < colWidths.length; c++) {
      drawRect(cx, bottomY, colWidths[c], h, [0.88, 0.92, 0.96], [0.25, 0.32, 0.4], 0.7);
      drawText(cx + 5, bottomY + 8, colHeaders[c], 8.5, true, [0.06, 0.09, 0.16]);
      cx += colWidths[c];
    }
    return bottomY;
  };

  let curY = drawHeaderAndMeta(true);
  curY = drawTableHeader(curY);

  if (!list.length) {
    const emptyBottom = curY - 26;
    drawRect(marginX, emptyBottom, tableW, 26, [1, 1, 1], [0.35, 0.42, 0.5], 0.6);
    drawText(marginX + 14, emptyBottom + 9, 'Belum ada data barang inventaris yang tercatat pada ruangan ini.', 9, false, [0.4, 0.45, 0.52]);
    curY = emptyBottom;
  } else {
    for (let i = 0; i < list.length; i++) {
      const it = list[i] || {};
      const codeLines = wrapText(it.code || '-', 22);
      const nameLines = wrapText(it.name || '-', 44);
      const brandLines = wrapText(it.brand || '-', 22);
      const maxLines = Math.max(codeLines.length, nameLines.length, brandLines.length, 1);
      const rowH = Math.max(22, maxLines * 11 + 8);

      if (curY - rowH < 110) {
        pages.push(ops.join('\n'));
        ops = [];
        curY = drawHeaderAndMeta(false);
        curY = drawTableHeader(curY);
      }

      const rowBottom = curY - rowH;
      const rowFill = i % 2 === 1 ? [0.985, 0.99, 0.995] : [1, 1, 1];
      let cx = marginX;
      for (let c = 0; c < colWidths.length; c++) {
        drawRect(cx, rowBottom, colWidths[c], rowH, rowFill, [0.35, 0.42, 0.5], 0.6);
        cx += colWidths[c];
      }

      let colX = marginX;
      drawText(colX + 8, curY - 14, String(i + 1), 8.5, false);
      colX += colWidths[0];

      codeLines.forEach((ln, li) => {
        drawText(colX + 5, curY - 13 - li * 11, ln, 8, false);
      });
      colX += colWidths[1];

      nameLines.forEach((ln, li) => {
        drawText(colX + 5, curY - 13 - li * 11, ln, 8.5, true);
      });
      colX += colWidths[2];

      brandLines.forEach((ln, li) => {
        drawText(colX + 5, curY - 13 - li * 11, ln, 8.5, false);
      });
      colX += colWidths[3];

      drawText(colX + 6, curY - 14, `${Number(it.quantity || 0)} ${it.unit || 'Unit'}`, 8.5, true);
      colX += colWidths[4];

      const condStr = String(it.condition || 'Baik');
      const condColor = condStr.toLowerCase().includes('rusak') ? [0.75, 0.12, 0.12] : [0.08, 0.45, 0.22];
      drawText(colX + 6, curY - 14, condStr, 8.5, true, condColor);

      curY = rowBottom;
    }
  }

  const sigList = (Array.isArray(signatories) && signatories.length > 0) ? signatories : DEFAULT_SIGNATORIES;
  const colsPerRow = sigList.length <= 4 ? sigList.length : 4;
  const numSigRows = Math.ceil(sigList.length / colsPerRow);
  const sigBlockHeight = numSigRows * 88;

  if (curY - sigBlockHeight < 24) {
    pages.push(ops.join('\n'));
    ops = [];
    curY = drawHeaderAndMeta(false);
  }

  const colW = tableW / colsPerRow;
  for (let idx = 0; idx < sigList.length; idx++) {
    const sig = sigList[idx] || {};
    const rIdx = Math.floor(idx / colsPerRow);
    const cIdx = idx % colsPerRow;
    const baseX = marginX + cIdx * colW + 14;
    const baseY = curY - 18 - rIdx * 88;

    const topNote = sig.showLocationDate ? `Subang, ${dateStr}` : String(sig.headerLabel || 'Mengetahui,').trim();
    const subNote = sig.showLocationDate
      ? `${String(sig.headerLabel || 'Mengetahui,').trim()} ${String(sig.roleTitle || '').trim()}`.trim()
      : String(sig.roleTitle || '').trim();
    const resolvedName = resolveSignatoryTokens(sig.fullNameWithTitle, {
      requesterName: picName || '........................................',
      roomPic: picName || '........................................'
    });

    drawText(baseX, baseY, topNote, 8.5, false);
    if (subNote) drawText(baseX, baseY - 11, subNote, 8.5, false);
    drawText(baseX, baseY - 58, `( ${resolvedName} )`, 8.8, true);
  }

  pages.push(ops.join('\n'));
  const buffer = buildMultiPageLandscapePdf(pages);
  const safeRoomSlug = String(roomName || 'Ruangan').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 40);
  return {
    buffer,
    base64: buffer.toString('base64'),
    filename: `DIR_${safeRoomSlug}.pdf`
  };
}


function wrapWordsClean(text, maxChars) {
  const clean = String(text ?? '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\.Gr\s*,\s*\./gi, ', Gr.')
    .replace(/,\s*\./g, '.')
    .trim();
  if (!clean) return ['-'];
  const words = clean.split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    if (!cur) {
      cur = w;
    } else if (cur.length + 1 + w.length <= maxChars) {
      cur += ' ' + w;
    } else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : ['-'];
}

export function buildSejatiPjListPdf({
  agendaCode,
  agendaTitle,
  executionDate,
  coordinatorName,
  activitySlots,
  buildingPjs,
  rows,
  signatories
}) {
  const marginX = 32;
  const tableW = 842 - marginX * 2; // 778 pt
  // Columns: No(28), Gedung / Area(124), Nama Ruangan(168), PJ Gedung(128), PJ Ruangan / Wali(156), Petugas Tambahan(108), Tugas(66)
  const colWidths = [28, 124, 168, 128, 156, 108, 66];
  const colHeaders = ['No', 'Gedung / Area', 'Nama Ruangan', 'PJ Gedung', 'PJ Ruangan (Wali)', 'Petugas Tambahan', 'Tugas'];

  const pages = [];
  let ops = [];

  const drawText = (x, y, text, size = 8.5, bold = false, rgb = [0.06, 0.09, 0.16]) => {
    ops.push(
      `BT /${bold ? 'F2' : 'F1'} ${size} Tf ${rgb[0].toFixed(3)} ${rgb[1].toFixed(3)} ${rgb[2].toFixed(3)} rg ` +
      `1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${pdfEscape(text)}) Tj ET`
    );
  };

  const drawRect = (x, y, w, h, fillRgb = null, strokeRgb = [0.2, 0.25, 0.33], lineW = 0.65) => {
    ops.push(`${lineW} w`);
    if (fillRgb) ops.push(`${fillRgb[0].toFixed(3)} ${fillRgb[1].toFixed(3)} ${fillRgb[2].toFixed(3)} rg`);
    if (strokeRgb) ops.push(`${strokeRgb[0].toFixed(3)} ${strokeRgb[1].toFixed(3)} ${strokeRgb[2].toFixed(3)} RG`);
    const op = fillRgb && strokeRgb ? 'B' : (fillRgb ? 'f' : 'S');
    ops.push(`${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re ${op}`);
  };

  const slotsList = Array.isArray(activitySlots) && activitySlots.length ? activitySlots : [];
  const rowList = Array.isArray(rows) ? rows : [];

  const drawHeaderAndLegend = (isFirstPage) => {
    // Official Top Banner (Kop)
    drawRect(marginX, 514, tableW, 48, [0.078, 0.325, 0.176], null);
    drawText(marginX + 14, 544, 'YAYASAN AS-SYIFA AL-KHOERIYYAH - SMAIT AS-SYIFA BOARDING SCHOOL WANAREJA', 10.5, true, [1, 1, 1]);
    drawText(marginX + 14, 528, 'UNIT SARANA & PRASARANA (SARPRAS ABSW) - DAFTAR PEMBAGIAN TUGAS & PJ AGENDA SEJATI', 8.5, false, [0.85, 0.96, 0.88]);

    // Title & Metadata Row (cleanly separated so text never overlaps)
    drawText(marginX, 497, `AGENDA: ${String(agendaTitle || 'KERJA BAKTI AGENDA SEJATI').toUpperCase()} (${agendaCode || '-'})`, 10.5, true);
    drawText(marginX + 520, 497, `Tanggal: ${executionDate || '-'} | Koordinator: ${coordinatorName || '-'}`, 8.5, false, [0.22, 0.3, 0.4]);

    if (isFirstPage && slotsList.length) {
      const boxH = 82;
      const boxBottom = 489 - boxH;
      drawRect(marginX, boxBottom, tableW, boxH, [0.97, 0.985, 0.975], [0.55, 0.72, 0.62], 0.65);
      drawText(marginX + 10, boxBottom + boxH - 13, 'DAFTAR 10 KEGIATAN BEBERSIH & PERSIAPAN SEBELUM LIBURAN:', 8, true, [0.04, 0.37, 0.25]);
      for (let i = 0; i < Math.min(10, slotsList.length); i++) {
        const colIdx = i < 5 ? 0 : 1;
        const rowIdx = i % 5;
        const lx = marginX + 10 + colIdx * (tableW / 2 - 4);
        const ly = boxBottom + boxH - 26 - rowIdx * 11.5;
        const lbl = `(${i + 1}) ${String(slotsList[i] || '').slice(0, 62)}`;
        drawText(lx, ly, lbl, 7.6, false, [0.1, 0.16, 0.24]);
      }
      return boxBottom - 10;
    }
    return 486;
  };

  const drawTableHeader = (topY) => {
    const h = 24;
    const bottomY = topY - h;
    let cx = marginX;
    for (let c = 0; c < colWidths.length; c++) {
      drawRect(cx, bottomY, colWidths[c], h, [0.88, 0.92, 0.96], [0.25, 0.32, 0.4], 0.7);
      drawText(cx + 5, bottomY + 8, colHeaders[c], 8, true);
      cx += colWidths[c];
    }
    return bottomY;
  };

  let curY = drawHeaderAndLegend(true);
  curY = drawTableHeader(curY);

  for (let i = 0; i < rowList.length; i++) {
    const r = rowList[i] || {};
    const bldLines = wrapWordsClean(r.building || '-', 22);
    const rmLines = wrapWordsClean(r.room_name || '-', 28);
    const pjGdgLines = wrapWordsClean(r.pj_gedung || '-', 23);
    const pjRmLines = wrapWordsClean(r.pj_ruangan || '-', 27);
    const extLines = wrapWordsClean(r.petugas_tambahan || '-', 19);
    const taskLines = wrapWordsClean(r.nomor_tugas || '-', 14);

    const maxL = Math.max(bldLines.length, rmLines.length, pjGdgLines.length, pjRmLines.length, extLines.length, taskLines.length, 1);
    const rowH = Math.max(22, maxL * 10.5 + 8);

    if (curY - rowH < 95) {
      pages.push(ops.join('\n'));
      ops = [];
      curY = drawHeaderAndLegend(false);
      curY = drawTableHeader(curY);
    }

    const rowBottom = curY - rowH;
    const fill = i % 2 === 1 ? [0.985, 0.99, 0.995] : [1, 1, 1];
    let cx = marginX;
    for (let c = 0; c < colWidths.length; c++) {
      drawRect(cx, rowBottom, colWidths[c], rowH, fill, [0.35, 0.42, 0.5], 0.55);
      cx += colWidths[c];
    }

    let colX = marginX;
    drawText(colX + 8, curY - 14, String(i + 1), 8, false);
    colX += colWidths[0];

    bldLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 7.6, false));
    colX += colWidths[1];

    rmLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 8, true));
    colX += colWidths[2];

    pjGdgLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 7.8, false));
    colX += colWidths[3];

    pjRmLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 8, true, [0.04, 0.37, 0.25]));
    colX += colWidths[4];

    extLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 7.6, false));
    colX += colWidths[5];

    taskLines.forEach((ln, li) => drawText(colX + 5, curY - 13 - li * 10.5, ln, 7.6, true));

    curY = rowBottom;
  }

  const sigList = (Array.isArray(signatories) && signatories.length > 0) ? signatories : DEFAULT_SIGNATORIES;
  const colsPerRow = sigList.length <= 4 ? sigList.length : 4;
  const sigBlockH = Math.ceil(sigList.length / colsPerRow) * 82;

  if (curY - sigBlockH < 20) {
    pages.push(ops.join('\n'));
    ops = [];
    curY = drawHeaderAndLegend(false);
  }

  const colW = tableW / colsPerRow;
  for (let idx = 0; idx < sigList.length; idx++) {
    const sig = sigList[idx] || {};
    const rIdx = Math.floor(idx / colsPerRow);
    const cIdx = idx % colsPerRow;
    const baseX = marginX + cIdx * colW + 16;
    const baseY = curY - 18 - rIdx * 82;

    const topNote = sig.showLocationDate ? `Subang, ${executionDate || '-'}` : String(sig.headerLabel || 'Mengetahui,').trim();
    const subNote = sig.showLocationDate
      ? `${String(sig.headerLabel || 'Mengetahui,').trim()} ${String(sig.roleTitle || '').trim()}`.trim()
      : String(sig.roleTitle || '').trim();
    const resolvedName = resolveSignatoryTokens(sig.fullNameWithTitle, {
      requesterName: coordinatorName || '........................................',
      coordinator: coordinatorName || '........................................',
      roomPic: coordinatorName || '........................................'
    });

    drawText(baseX, baseY, topNote, 8.2, false);
    if (subNote) drawText(baseX, baseY - 11, subNote, 8.2, false);
    drawText(baseX, baseY - 52, `( ${resolvedName} )`, 8.6, true);
  }

  pages.push(ops.join('\n'));
  const buffer = buildMultiPageLandscapePdf(pages);
  return {
    buffer,
    base64: buffer.toString('base64'),
    filename: `Pembagian_PJ_SEJATI_${String(agendaCode || 'AGENDA').replace(/[^a-zA-Z0-9_-]+/g, '_')}.pdf`
  };
}
