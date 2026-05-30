## DeepSeek API Adapter Notes

### 2026-05-30 by agent

API 直调 adapter（非 DOM 模拟）。PoW 解算（WASM DeepSeekHashV1 / SHA256）→ session → chat completion（SSE）。

### 认证

- Bearer token 从 `localStorage.getItem("userToken").value` 取（嵌套 JSON）
- Token 是纯哈希字符串（非 JWT），缓存 24 小时（时间戳文件 `token.cache.ts`）
- WASM 文件：`~/.agents/skills/zero-token/assets/deepseek_wasm.wasm`

### 已知问题

1. PoW 解算对 WASM 文件路径敏感。如果 zero-token skill 被删除，需要单独部署 WASM。
2. 文件上传需两次独立 PoW（一次上传一次 chat），总耗时 ~2-3s PoW 解算。
3. `model_type=vision` 时不支持 search。
4. DeepSeek 的 SSE 响应结构在 `v2.0.0+` 和旧版略有差异（`biz_data.chat_session.id` vs `biz_data.id`），当前适配两版。
