// qwen/utils — Shared utilities for Qwen API adapters
// Qwen 使用 HttpOnly cookie，需 cookie 的请求走 page.evaluate
// OSS 上传走 ali-oss SDK（Node 原生，CDP 不碰大文件）
import { CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { createRequire } from 'module';
import { readFileSync } from 'node:fs';

export const DOMAIN = 'chat.qwen.ai';
export const BASE = 'https://chat.qwen.ai/';

export const MIME_MAP = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

// ─── ali-oss SDK ────────────────────────────────────────

let OSS;
try {
  const require = createRequire(import.meta.url);
  OSS = require('/Users/hades/.agents/skills/zero-token/node_modules/ali-oss');
} catch {
  OSS = null;
}

// ─── STS token (via page.evaluate) ─────────────────────

export async function getSts(page, filePath) {
  const buf = readFileSync(filePath);
  const fname = filePath.split('/').pop() || 'file';
  const ext = (fname.split('.').pop() || '').toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  const fileType = mime.startsWith('image/') ? 'image' : 'file';
  const body = JSON.stringify({ filename: fname, filesize: buf.length, filetype: fileType });

  const r = await page.evaluate((b) => {
    return fetch('https://chat.qwen.ai/api/v2/files/getstsToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: b,
    }).then(r => r.text()).then(t => t.substring(0, 10000));
  }, body);

  const data = JSON.parse(r);
  if (!data.data?.file_id) {
    throw new CommandExecutionError(`qwen STS failed: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return { sts: data.data, buf, fname, mime };
}

// ─── OSS upload (ali-oss SDK, Node side) ───────────────

export async function ossUpload(sts, buf, mime) {
  if (!OSS) {
    throw new CommandExecutionError(
      'ali-oss not found. Run: cd ~/.agents/skills/zero-token && npm install ali-oss'
    );
  }
  const store = new OSS({
    bucket: sts.bucketname, region: sts.region,
    accessKeyId: sts.access_key_id, accessKeySecret: sts.access_key_secret,
    stsToken: sts.security_token, endpoint: sts.endpoint, cname: false,
  });
  const result = await store.put(sts.file_path, buf, { mime });
  return result.url.replace('http://', 'https://');
}

// ─── Chat (via page.evaluate) ──────────────────────────

export async function qwenChat(page, prompt, timeout, { think = false, fileRef = null } = {}) {
  const r = await page.evaluate((p, th, to, fr) => {
    const hdrs = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      Referer: 'https://chat.qwen.ai/',
      Origin: 'https://chat.qwen.ai',
    };
    const AC = new AbortController();
    const timer = setTimeout(() => AC.abort(), to * 1000);
    const files = fr ? [fr] : [];

    return (async () => {
      // Create session
      const s1 = await fetch('https://chat.qwen.ai/api/v2/chats/new', {
        method: 'POST', headers: hdrs, body: '{}',
      });
      if (!s1.ok) return JSON.stringify({ error: 'session HTTP ' + s1.status });
      const chatId = (await s1.json())?.data?.id;
      if (!chatId) return JSON.stringify({ error: 'no session id' });

      // Chat
      const now = Math.floor(Date.now() / 1000);
      const msg = {
        fid: '', parentId: null, childrenIds: [], role: 'user',
        content: p, user_action: 'chat', files,
        timestamp: now, models: ['qwen3.6-plus'], chat_type: 't2t',
        feature_config: { thinking_enabled: !!th, output_schema: 'phase' },
      };
      const body = JSON.stringify({
        stream: true, version: '2.1', incremental_output: true,
        chat_id: chatId, chat_mode: 'normal', model: 'qwen3.6-plus',
        parent_id: null, messages: [msg],
      });
      const s2 = await fetch(`https://chat.qwen.ai/api/v2/chat/completions?chat_id=${chatId}`, {
        method: 'POST', headers: hdrs, body, signal: AC.signal,
      });
      clearTimeout(timer);
      if (!s2.ok) return JSON.stringify({ error: 'chat HTTP ' + s2.status });
      const raw = await s2.text();

      // Parse SSE
      let answer = '', thinking = '';
      for (const line of raw.split('\n')) {
        const t = line.trim();
        if (!t.startsWith('data: ') || t === 'data: [DONE]') continue;
        try {
          const d = JSON.parse(t.slice(6));
          const delta = d.choices?.[0]?.delta;
          if (!delta?.content) continue;
          if (delta.phase === 'answer') answer += delta.content;
          else if (delta.phase === 'think') thinking += delta.content;
        } catch { /* skip */ }
      }
      const text = answer || thinking;
      if (!text) return JSON.stringify({ error: 'empty SSE', raw: raw.substring(0, 500) });
      return JSON.stringify({ text, thinking: thinking.trim(), response: text.trim() });
    })();
  }, prompt, think, timeout, fileRef);

  const data = JSON.parse(r);
  if (data.error) throw new CommandExecutionError(`qwen chat: ${data.error}`);
  if (!data.text) throw new EmptyResultError('qwen', 'no response');
  return { thinking: data.thinking || '', response: data.response || data.text };
}

// ─── Full pipeline: STS → OSS → Chat ──────────────────

export async function uploadAndChat(page, filePath, prompt, timeout, options) {
  // Step 1: STS in browser
  const { sts, buf, fname, mime } = await getSts(page, filePath);

  // Step 2: OSS upload in Node (ali-oss SDK)
  const fileUrl = await ossUpload(sts, buf, mime);

  // Step 3: Navigate back to Qwen to refresh page identity
  // (prevents "stale page" error from long Node-side ops)
  await page.goto('https://chat.qwen.ai/');
  await page.wait(2);

  // Step 4: Chat with file reference
  const fileRef = { id: sts.file_id, name: fname, size: buf.length, type: 'image', url: fileUrl };
  const result = await qwenChat(page, prompt, timeout, { ...options, fileRef });
  return { ...result, file: fname, sizeKB: Math.round(buf.length / 1024) };
}