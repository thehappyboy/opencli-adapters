// kimi/utils — Shared utilities for Kimi Connect RPC adapters
import { AuthRequiredError, CommandExecutionError, EmptyResultError } from '@jackwener/opencli/errors';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

export const DOMAIN = 'kimi.moonshot.cn';
export const BASE = 'https://kimi.moonshot.cn/';
export const CHAT_URL = 'https://kimi.moonshot.cn/apiv2/kimi.gateway.chat.v1.ChatService/Chat';
export const UPLOAD_URL = 'https://www.kimi.com/apiv2-files/file/upload';
export const PARSE_URL = 'https://www.kimi.com/apiv2-files/kimi.gateway.file.v1.FileService/GetFileParseProgress';

export const MIME_MAP = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
};

const CACHE_DIR = `${homedir()}/.opencli/sites/kimi`;
const CACHE_FILE = `${CACHE_DIR}/token.cache`;

// ─── Token cache ───────────────────────────────────────

function decodeJwtPayload(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
  } catch { return null; }
}

export function readCachedToken() {
  try {
    if (!existsSync(CACHE_FILE)) return null;
    const data = readFileSync(CACHE_FILE, 'utf-8').trim();
    if (!data) return null;
    const payload = decodeJwtPayload(data);
    if (!payload) return { token: data, valid: false };
    const valid = (payload.exp || 0) * 1000 > Date.now() + 300_000;
    return { token: data, valid, payload };
  } catch { return null; }
}

export function writeTokenCache(token) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    writeFileSync(CACHE_FILE, token, 'utf-8');
  } catch { /* best effort */ }
}

// ─── Connect RPC binary helpers ────────────────────────

export function buildRPC(jsonObj) {
  const enc = new TextEncoder().encode(JSON.stringify(jsonObj));
  const frame = new Uint8Array(5 + enc.byteLength);
  frame[0] = 0x00; // unary
  new DataView(frame.buffer).setUint32(1, enc.byteLength, false);
  frame.set(enc, 5);
  return frame;
}

// Extract response text from Connect RPC binary frames.
// Kimi RPC 协议中无独立 reasoning 通道（thinking 混在回复正文），
// 所以只提取 append/set 帧的文本和最终 message.blocks 文本。
export function extractRpcText(buf) {
  const u8 = new Uint8Array(buf);
  let text = '';
  let off = 0;

  while (off + 5 <= u8.length) {
    const len = new DataView(u8.buffer, u8.byteOffset + off + 1, 4).getUint32(0, false);
    if (off + 5 + len > u8.length) break;
    try {
      const f = JSON.parse(new TextDecoder().decode(u8.slice(off + 5, off + 5 + len)));
      const op = f.op || '';
      if ((op === 'append' || op === 'set') && f.block?.text?.content) {
        text += f.block.text.content;
      } else if (f.message?.role === 'assistant' && f.message?.blocks) {
        for (const blk of f.message.blocks) text += blk.text?.content || '';
      }
      if (f.done) break;
    } catch { /* skip malformed */ }
    off += 5 + len;
  }
  return text.trim();
}

// ─── File upload ───────────────────────────────────────

export async function uploadFile(token, filePath) {
  const buf = readFileSync(filePath);
  const fname = filePath.split('/').pop() || 'file';
  const ext = (fname.split('.').pop() || '').toLowerCase();
  const mime = MIME_MAP[ext] || 'application/octet-stream';
  const sizeKB = Math.round(buf.length / 1024);

  const fd = new FormData();
  fd.append('file', new Blob([buf], { type: mime }), fname);

  let resp;
  try {
    resp = await fetch(UPLOAD_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: fd,
    });
  } catch (err) {
    throw new CommandExecutionError(`kimi upload network: ${err.message}`);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new CommandExecutionError(`kimi upload HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }
  const data = await resp.json();
  const fileId = data.file?.id;
  if (!fileId) {
    throw new CommandExecutionError(`kimi upload no fileId: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return { fileId, sizeKB };
}

export async function pollParse(token, fileId) {
  for (let i = 0; i < 30; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const resp = await fetch(PARSE_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ file_ids: [fileId] }),
      });
      if (!resp.ok) continue;
      const d = await resp.json();
      const status = d.progresses?.[0]?.status;
      if (status === 'PROCESS_STATUS_SUCCESS') return;
      if (status === 'PROCESS_STATUS_FAILED') throw new CommandExecutionError('kimi file parse failed');
    } catch (err) {
      if (err instanceof CommandExecutionError) throw err;
    }
  }
  throw new CommandExecutionError('kimi file parse poll timeout (60s)');
}

// ─── Connect RPC chat ──────────────────────────────────

export async function kimiChat(token, prompt, fileId, timeout) {
  const blocks = [{ message_id: '', text: { content: prompt } }];
  if (fileId) blocks.push({ file: { id: fileId, status: 'PROCESS_STATUS_SUCCESS' } });

  const body = buildRPC({
    scenario: 'SCENARIO_K2D5',
    tools: [{ type: 'TOOL_TYPE_SEARCH', search: {} }],
    message: { role: 'user', blocks, scenario: 'SCENARIO_K2D5' },
    options: { thinking: false },
  });

  let resp;
  try {
    resp = await fetch(CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/connect+json',
        'Connect-Protocol-Version': '1',
        'X-Language': 'zh-CN',
        'X-Msh-Platform': 'web',
      },
      body,
      signal: AbortSignal.timeout(timeout * 1000),
    });
  } catch (err) {
    throw new CommandExecutionError(`kimi chat network: ${err.message}`);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new CommandExecutionError(`kimi chat HTTP ${resp.status}: ${txt.slice(0, 200)}`);
  }

  const buf = await resp.arrayBuffer();
  const text = extractRpcText(buf);
  if (!text) throw new EmptyResultError('kimi', 'no response content');
  return text;
}

// ─── Token resolver (browser only) ─────────────────────

export async function resolveTokenFromBrowser(page) {
  await page.goto(BASE);
  await page.wait(3);
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  if (!token) throw new AuthRequiredError(DOMAIN);
  writeTokenCache(token);
  return token;
}