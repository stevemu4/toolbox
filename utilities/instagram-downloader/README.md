# Instagram 照片下载器

生产入口在主站 `/instagram/`。页面与资源以本目录 `public/` 为源，根目录 `npm run sync` 同步到主站。EdgeOne 云函数通过 `server/instagram.mjs` 调用公开帖子解析器。主站开发预览见根目录 README。以下为独立开发和历史 Sites 部署的参考。

## 本机预览与联调

### 方式一：轻量本机网关（无需 Cloudflare 依赖）

```bash
node scripts/instagram-gateway.mjs
```

默认监听 `http://127.0.0.1:4318/instagram/`。独立网关仅用于组件调试。主站在根目录独立启动：

```bash
npm run dev
```

环境变量：
- `IG_GATEWAY_HOST`（默认 `127.0.0.1`）
- `IG_GATEWAY_PORT`（默认 `4318`）
- `IG_GATEWAY_TOKEN`（绑定非环回地址时必须提供至少 32 字符的 Bearer Token）

### 方式二：Sites Worker 本地运行

```bash
npm run install:ci
npm run build
npm run start
```

D1 建表迁移文件位于 `drizzle/0000_lively_mandarin.sql`（对应 `db/schema.ts` 中的 `instagram_state` 表）。

## 运行测试

```bash
npm test
```

或直接运行：

```bash
node --test tests/*.test.mjs
```

## 安全与缓存说明

- 仅解析公开帖子（`instagram.com/p|reel|reels|tv/<shortcode>` 及 `/<username>/p/<shortcode>`），拒绝私密账号与非 CDN 图片地址。
- `POST /api/instagram` 通过 D1 租约串行化上游读取并缓存结果（最长 1 小时，且不超过 CDN `oe` 签名有效期）。
- `GET /api/instagram?image=...` 仅代理已记录在当前缓存中的 Instagram CDN 图片，单张限制 24 MB，并校验 `Sec-Fetch-Site`。
