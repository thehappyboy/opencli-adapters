// qwen/ask — 向 Qwen 提问（API 直调，支持文件/图片上传）
// 全部走 page.evaluate（浏览器自动处理 HttpOnly cookie）
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, AuthRequiredError } from '@jackwener/opencli/errors';
import { existsSync, statSync } from 'node:fs';
import { DOMAIN, qwenChat, uploadAndChat } from './utils.js';

cli({
  site: 'qwen',
  name: 'ask',
  access: 'write',
  description: '向 Qwen 提问（API 直调，支持文件/图片上传，无需额外依赖）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  example: 'opencli qwen ask "你好" -f yaml\nopencli qwen ask "这张图里有什么？" --file ~/photo.png -f json',
  args: [
    { name: 'prompt', type: 'string', required: true, positional: true, help: '提示词' },
    { name: 'file', type: 'string', help: '上传文件路径（图片/PDF/文档等）' },
    { name: 'think', type: 'bool', default: false, help: '启用深度思考' },
    { name: 'timeout', type: 'int', default: 120, help: '超时秒数（带文件建议 240+）' },
  ],
  columns: ['thinking', 'response', 'source', 'file', 'sizeKB'],
  func: async (page, kwargs) => {
    if (!kwargs.prompt) throw new ArgumentError('prompt is required');

    // Navigate to establish anonymous session
    await page.goto('https://chat.qwen.ai/');
    await page.wait(3);

    if (kwargs.file) {
      if (!existsSync(kwargs.file)) throw new ArgumentError(`file not found: ${kwargs.file}`);
      const result = await uploadAndChat(page, kwargs.file, kwargs.prompt, kwargs.timeout, { think: !!kwargs.think });
      return [{
        thinking: result.thinking,
        response: result.response,
        source: 'browser',
        file: result.file || kwargs.file.split('/').pop(),
        sizeKB: result.sizeKB || Math.round(statSync(kwargs.file).size / 1024),
      }];
    }

    const result = await qwenChat(page, kwargs.prompt, kwargs.timeout, { think: !!kwargs.think });
    return [{
      thinking: result.thinking,
      response: result.response,
      source: 'browser',
      file: null,
      sizeKB: null,
    }];
  },
});