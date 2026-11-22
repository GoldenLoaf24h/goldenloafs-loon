# Loon 插件

面向 Loon **3.5.1 (978)+** 新版声明式 Rewrite 语法维护的个人插件集合。

## 插件列表

### Google One（`GoogleOne.lpx`）

对 `https://one.google.com/ai`（含查询参数）的响应 Body 执行套餐 SKU 替换，并通过 `[Argument]` 提供模式切换，避免两套替换规则同时生效造成冲突。

- **Raw 地址**：
  ```text
  https://raw.githubusercontent.com/GoldenLoaf24h/goldenloafs-loon/main/plugins/GoogleOne.lpx
  ```
- **jsDelivr 地址**：
  ```text
  https://cdn.jsdelivr.net/gh/GoldenLoaf24h/goldenloafs-loon@main/plugins/GoogleOne.lpx
  ```
- **一键导入 Scheme**：
  ```text
  loon://import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FGoldenLoaf24h%2Fgoldenloafs-loon%2Fmain%2Fplugins%2FGoogleOne.lpx
  ```

#### 参数说明（`mode`）

- `ultra_promo`（默认）：将 `g1.ios.30tb.ai.pro.m` 替换为 `g1.ai.ultra.3months_ip_90p.acq`
- `storage_sku`：将 `30tb.ai.pro.m` 替换为 `30tb.m`，并将 `20tb.m.v2` 替换为 `20tb.m`

#### 使用注意

- 需在 Loon 中开启 **MitM** 并信任已安装的 CA 证书，插件会自动将 `one.google.com` 合并到 MitM 主机名列表。
- 需要 Loon **3.5.1 (978)** 及以上版本（使用新版声明式 `[Rewrite]` 语法，且严格遵循官方正则 Flag 规范，仅支持 `i`/`m`/`s`，不使用无效的 `/g`）。
- 仅在需要时开启，用完建议关闭插件以减少不必要的 HTTPS 解密。
