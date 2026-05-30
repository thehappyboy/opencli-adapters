// kimi/ask — 向 Kimi 提问（PUBLIC 策略，缓存 token 直调，不碰浏览器）
// 仅当 token 缓存有效时工作。首次使用请先运行 `opencli kimi login`。
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError, AuthRequiredError } from '@jackwener/opencli/errors';
import { existsSync } from 'node:fs';
import { readCachedToken, kimiChat, uploadFile, pollParse, DOMAIN } from './utils.js';

cli({
  site: 'kimi',
  name: 'ask',
  access: 'write',
  description: '向 Kimi 提问（PUBLIC，缓存 token 直调，不碰浏览器；首次使用先运行 opencli kimi login）',
  domain: DOMAIN,
  strategy: Strategy.PUBLIC,
  browser: false,
  example: 'opencli kimi ask "你好" -f yaml\nopencli kimi ask "分析这张图" --file ~/chart.png -f json',
  args: [
    { name: 'prompt', type: 'string', required: true, positional: true, help: '提示词' },
    { name: 'file', type: 'string', help: '上传文件路径（图片/PDF/文档等）' },
    { name: 'timeout', type: 'int', default: 120, help: '超时秒数（带文件建议设为 180+）' },
  ],
  columns: ['response', 'file', 'sizeKB', 'source'],
  func: async (kwargs) => {
    if (!kwargs.prompt) throw new ArgumentError('prompt is required');

    const cached = readCachedToken();
    if (!cached || !cached.valid) {
      throw new AuthRequiredError(
        DOMAIN,
        'Token 缓存过期或不存在。请先运行: opencli kimi login'
      );
    }
    const token = cached.token;

    let fileId = '', fname = '', sizeKB = 0;
    if (kwargs.file) {
      if (!existsSync(kwargs.file)) throw new ArgumentError(`file not found: ${kwargs.file}`);
      fname = kwargs.file.split('/').pop() || '';
      const r = await uploadFile(token, kwargs.file);
      fileId = r.fileId;
      sizeKB = r.sizeKB;
      await pollParse(token, fileId);
    }

    const response = await kimiChat(token, kwargs.prompt, fileId, kwargs.timeout);
    return [{ response, file: fname || null, sizeKB: sizeKB || null, source: 'cache' }];
  },
});