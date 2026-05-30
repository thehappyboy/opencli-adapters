// kimi/login — 从浏览器获取 Kimi token 并缓存
// 运行一次后，opencli kimi ask 即可直调无需浏览器
import { cli, Strategy } from '@jackwener/opencli/registry';
import { readCachedToken, resolveTokenFromBrowser, writeTokenCache, DOMAIN } from './utils.js';

cli({
  site: 'kimi',
  name: 'login',
  access: 'write',
  description: '从浏览器获取 Kimi token 并缓存（之后 opencli kimi ask 可不碰浏览器直调）',
  domain: DOMAIN,
  strategy: Strategy.COOKIE,
  browser: true,
  navigateBefore: false,
  example: 'opencli kimi login',
  args: [],
  columns: ['status', 'message'],
  func: async (page) => {
    // Check existing
    const existing = readCachedToken();
    if (existing && existing.valid) {
      const exp = existing.payload?.exp || 0;
      const remaining = Math.round((exp * 1000 - Date.now()) / 86400000);
      return [{
        status: 'ok',
        message: `Token 缓存有效，剩余 ${remaining} 天。如需刷新请运行: opencli kimi live`,
      }];
    }

    const token = await resolveTokenFromBrowser(page);
    if (!token) {
      return [{
        status: 'error',
        message: '无法获取 token，请在 Chrome 中登录 kimi.moonshot.cn 后重试',
      }];
    }
    writeTokenCache(token);

    return [{
      status: 'ok',
      message: 'Token 获取成功，已缓存。现在可以使用 opencli kimi ask 直调无需浏览器。',
    }];
  },
});