import { getDb, readTable } from './db';

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '8851215455:AAEwFny_xkw2O-hKrZ6T8H6Ekebe37YsyXU';
const GROUP_CHAT_ID = process.env.TELEGRAM_GROUP_CHAT_ID || '-1004428846281';

export const DEFAULT_TOPIC_IDS = {
  peminjaman: 1524,
  peminjaman_barang: 1524,
  peminjaman_ruangan: 3098,
  wo: 2,
  penjadwalan: 3,
  pengambilan_kebersihan: 3118,
  sejati: 3241
};

let _cachedBotUsername = '';

export async function getTelegramBotUsername() {
  if (_cachedBotUsername) return _cachedBotUsername;
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getMe`);
    const json = await res.json();
    if (json?.ok && json?.result?.username) {
      _cachedBotUsername = json.result.username;
      return _cachedBotUsername;
    }
  } catch (e) {}
  return '';
}

export async function getTopicId(topicKey) {
  try {
    const configs = await readTable('ui_configs');
    const tgCfg = configs.find((c) => c.key === 'telegram_topics');
    if (tgCfg?.config_json) {
      const p = JSON.parse(tgCfg.config_json);
      if (p[topicKey]) return Number(p[topicKey]);
    }
  } catch (e) {}
  return DEFAULT_TOPIC_IDS[topicKey] || null;
}

export async function sendTelegramRaw(chatId, htmlText, threadId = null, inlineKeyboard = null) {
  if (!BOT_TOKEN || !chatId) return { ok: false };
  const payload = {
    chat_id: String(chatId),
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (threadId) payload.message_thread_id = Number(threadId);
  if (inlineKeyboard) payload.reply_markup = { inline_keyboard: inlineKeyboard };

  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function editTelegramMessage(chatId, messageId, htmlText, inlineKeyboard = null) {
  if (!BOT_TOKEN || !chatId || !messageId) return;
  const payload = {
    chat_id: String(chatId),
    message_id: Number(messageId),
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true
  };
  if (inlineKeyboard) payload.reply_markup = { inline_keyboard: inlineKeyboard };
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageText`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {}
}

export async function editTelegramCaption(chatId, messageId, htmlCaption, inlineKeyboard = null) {
  if (!BOT_TOKEN || !chatId || !messageId) return;
  const payload = {
    chat_id: String(chatId),
    message_id: Number(messageId),
    caption: htmlCaption,
    parse_mode: 'HTML'
  };
  if (inlineKeyboard) payload.reply_markup = { inline_keyboard: inlineKeyboard };
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/editMessageCaption`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {}
}

export async function sendTelegramDocument(chatId, pdfBuffer, filename, htmlCaption = '', threadId = null, inlineKeyboard = null) {
  if (!BOT_TOKEN || !chatId || !pdfBuffer) return { ok: false };
  try {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (threadId) form.append('message_thread_id', String(Number(threadId)));
    if (htmlCaption) {
      form.append('caption', String(htmlCaption).slice(0, 1020));
      form.append('parse_mode', 'HTML');
    }
    if (inlineKeyboard) {
      form.append('reply_markup', JSON.stringify({ inline_keyboard: inlineKeyboard }));
    }
    const blob = new Blob([pdfBuffer], { type: 'application/pdf' });
    form.append('document', blob, filename || 'Pengajuan_Sarpras.pdf');

    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
      method: 'POST',
      body: form
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export function base64ObjToBuffer(fileObj) {
  if (!fileObj || !fileObj.base64) return null;
  let raw = String(fileObj.base64).trim();
  let mime = String(fileObj.mimeType || '').trim();
  const dataUriMatch = raw.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUriMatch) {
    if (!mime) mime = dataUriMatch[1];
    raw = dataUriMatch[2];
  }
  const buffer = Buffer.from(raw, 'base64');
  if (!buffer.length) return null;
  return {
    buffer,
    mimeType: mime || 'application/octet-stream',
    fileName: String(fileObj.fileName || fileObj.name || 'lampiran').trim()
  };
}

export async function sendTelegramPhoto(chatId, photoBuffer, filename, mimeType = 'image/jpeg', htmlCaption = '', threadId = null, inlineKeyboard = null) {
  if (!BOT_TOKEN || !chatId || !photoBuffer) return { ok: false, skipped: true };
  try {
    const form = new FormData();
    form.append('chat_id', String(chatId));
    if (threadId) form.append('message_thread_id', String(Number(threadId)));
    if (htmlCaption) {
      form.append('caption', String(htmlCaption).slice(0, 1020));
      form.append('parse_mode', 'HTML');
    }
    if (inlineKeyboard) {
      form.append('reply_markup', JSON.stringify({ inline_keyboard: inlineKeyboard }));
    }
    const blob = new Blob([photoBuffer], { type: mimeType || 'image/jpeg' });
    form.append('photo', blob, filename || 'foto_sarpras.jpg');

    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`, {
      method: 'POST',
      body: form
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

export async function sendPhotoToGroupTopic(topicKey, photoBuffer, filename, mimeType = 'image/jpeg', htmlCaption = '', inlineKeyboard = null) {
  const tid = await getTopicId(topicKey);
  return sendTelegramPhoto(GROUP_CHAT_ID, photoBuffer, filename, mimeType, htmlCaption, tid, inlineKeyboard);
}

export async function sendMediaFileToGroupTopic(topicKey, fileObj, htmlCaption = '', inlineKeyboard = null) {
  const parsed = base64ObjToBuffer(fileObj);
  if (!parsed) return sendToGroupTopic(topicKey, htmlCaption, inlineKeyboard);
  if (String(parsed.mimeType).toLowerCase().startsWith('image/')) {
    return sendPhotoToGroupTopic(topicKey, parsed.buffer, parsed.fileName, parsed.mimeType, htmlCaption, inlineKeyboard);
  }
  return sendDocumentToGroupTopic(topicKey, parsed.buffer, parsed.fileName, htmlCaption, inlineKeyboard);
}

export async function sendDocumentToGroupTopic(topicKey, pdfBuffer, filename, htmlCaption = '', inlineKeyboard = null) {
  const tid = await getTopicId(topicKey);
  return sendTelegramDocument(GROUP_CHAT_ID, pdfBuffer, filename, htmlCaption, tid, inlineKeyboard);
}

export async function answerCallbackQuery(callbackId, text = 'Diproses') {
  if (!BOT_TOKEN || !callbackId) return;
  try {
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ callback_query_id: callbackId, text })
    });
  } catch (e) {}
}

export async function sendToGroupTopic(topicKey, htmlText, inlineKeyboard = null) {
  const tid = await getTopicId(topicKey);
  return sendTelegramRaw(GROUP_CHAT_ID, htmlText, tid, inlineKeyboard);
}

export async function getTgState(chatId) {
  const res = await getDb().execute({ sql: 'SELECT state_json FROM tg_states WHERE chat_id = ? LIMIT 1', args: [String(chatId)] });
  if (!res.rows.length) return null;
  try { return JSON.parse(res.rows[0].state_json); } catch (e) { return null; }
}

export async function setTgState(chatId, stateObj) {
  await getDb().execute({
    sql: 'INSERT OR REPLACE INTO tg_states (chat_id, state_json, updated_at) VALUES (?, ?, ?)',
    args: [String(chatId), JSON.stringify(stateObj || {}), new Date().toISOString()]
  });
}

export async function clearTgState(chatId) {
  await getDb().execute({ sql: 'DELETE FROM tg_states WHERE chat_id = ?', args: [String(chatId)] });
}

export async function getTgLinkedUser(chatId) {
  const res = await getDb().execute({ sql: 'SELECT user_json FROM tg_users WHERE chat_id = ? LIMIT 1', args: [String(chatId)] });
  if (!res.rows.length) return null;
  try { return JSON.parse(res.rows[0].user_json); } catch (e) { return null; }
}

export async function linkTgUser(chatId, profileObj) {
  const info = {
    id: profileObj.id,
    email: profileObj.email,
    full_name: profileObj.full_name,
    role: profileObj.role,
    is_wks_humsar: profileObj.is_wks_humsar === true || String(profileObj.is_wks_humsar).toUpperCase() === 'TRUE'
  };
  await getDb().execute({
    sql: 'INSERT OR REPLACE INTO tg_users (chat_id, user_json, updated_at) VALUES (?, ?, ?)',
    args: [String(chatId), JSON.stringify(info), new Date().toISOString()]
  });
  return info;
}

export async function checkAndMarkDedup(key, ttlSeconds = 300) {
  const db = getDb();
  const now = Math.floor(Date.now() / 1000);
  const res = await db.execute({ sql: 'SELECT expires_at FROM tg_dedup WHERE key = ? LIMIT 1', args: [String(key)] });
  if (res.rows.length && Number(res.rows[0].expires_at) > now) return true;
  await db.execute({
    sql: 'INSERT OR REPLACE INTO tg_dedup (key, expires_at) VALUES (?, ?)',
    args: [String(key), now + ttlSeconds]
  });
  return false;
}

export async function getTgLinkedChatsByFilter(filterFn) {
  const res = await getDb().execute('SELECT chat_id, user_json FROM tg_users');
  const out = [];
  for (const row of (res.rows || [])) {
    try {
      const u = JSON.parse(row.user_json || '{}');
      if (filterFn(u)) out.push({ chatId: String(row.chat_id), user: u });
    } catch (e) {}
  }
  return out;
}
