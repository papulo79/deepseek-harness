# Agent Note: Web GUI 的 LAN 移动端配对

Status: implemented

[English](2026-09-10-lan-mobile-pairing.md) | 中文

## 问题

Web GUI 通常通过带进程启动令牌的 loopback 启动 URL 打开。同一网络中的手机应当在不把该 bearer 凭据复制到地址栏、历史记录或书签的前提下访问同一个 Host。监听器仍然只绑定一个具体地址，公开部署可能经由保留具名 authority 的代理访问，因此配对不能假定通配绑定或自动探测到的 LAN 地址。

## 决策

`dsh web` 接受可重复的 `--pairing-host` authority，每个都必须同时出现在 `--trusted-host` 中；CLI 会在任何消费者激活前拒绝没有配对的取值。Web 组合把 `ctx.webStartup.pairingHosts` 作为 Token 插件的 `pairing.authorities` 传入。

`host-authentication-token` 负责 LAN 配对，因为它持有签名的浏览器 cookie 与注销账本。当配对 authority 非空时，它每个进程生成一个六位 PIN，以根应用上下文为键，因此 Token 热重载会保留操作者已经读到的 PIN。插件扩展 `webserver/request` 中间件：在配对 authority 上，Connection 准入返回 401 的未认证 `GET /` 会收到不含 PIN 的极简 HTML 表单；其他请求继续交给各自的路由拥有者。Connection 的 Host/Origin 栅栏在写页面之前通过 `ctx.connection.admit` 执行，在交换之前通过匿名的精确 `/pair` 路由执行。该路由只接受 `POST`、`application/x-www-form-urlencoded`、最多 1024 字节且恰好一个 `pin` 字段。PIN 匹配后通过登录账本签发与启动令牌交换相同的、签名且绑定 authority 的浏览器 cookie，并重定向到 `./`。同一对端地址失败五次（`maxFailedAttempts`）后，该地址被锁定五分钟（`lockoutMilliseconds`），期间收到 429 且不校验 PIN；所有对端合计失败达到 `maxTotalFailedAttempts`（默认 50）后，配对停止直到进程重启。

Token 插件在自己的 `webserver/entry-url` 入口上添加 `pairing PIN: <pin>` 备注，WebApp 按 `dsh web: <url> (pairing PIN: <pin>)` 打印该入口。PIN 不会进入任何 URL 或浏览器页面。

## 验证

[`browser-auth.host.spec.ts`](../../../../packages/host/authentication-token/tests/browser-auth.host.spec.ts) 固定表单、PIN 交换、按对端锁定、进程预算，以及缺少 authority 或对端地址时的拒绝行为。[`plugin.host.spec.ts`](../../../../packages/host/authentication-token/tests/plugin.host.spec.ts) 固定请求中间件、匿名 `/pair` 路由与入口备注。[`frontend-static.spec.ts`](../../../../packages/host/frontend-static/tests/frontend-static.spec.ts) 通过真实 Loader 组合启动，经 HTTP 提供配对表单、交换 PIN，并用签发的 cookie 提供 shell。[`startup.spec.ts`](../../../../packages/bundle/web-app/tests/startup.spec.ts) 固定 `--pairing-host` 校验，[`startup.host.spec.ts`](../../../../packages/bundle/web-app/tests/startup.host.spec.ts) 固定打印出来的备注。

## 曾考虑的替代方案

**把启动令牌放进移动 URL。** 不予采纳：该 URL 会把进程 bearer 凭据留在手机的地址栏、历史记录与书签中，截图或分享链接都会泄露它。

**在现有 token 查询参数上接受 PIN。** 不予采纳：交换流程占用 `GET /`，而且可见的查询值同样会被日志与书签记录。POST 表单让 PIN 不进入 URL 与浏览器历史。

**允许任何 `trustedHosts` authority 自动配对。** 不予采纳：`--trusted-host` 用于让部署服务某个具名 authority，操作者可能添加它而并不打算将其作为配对端点。配对要求显式的 `--pairing-host` 主动选择。

**在通配绑定上自动探测 LAN 接口。** 不予采纳：监听器仍然拒绝通配地址，而且公开部署可能经由具名代理 authority 而不是 LAN 字面量访问。

**用 IP 地址认证手机。** 不予采纳：DHCP 租约不是身份，对端地址只作为限流键。

## 后果

配对不新增任何权限：有效 PIN 得到的 cookie 与启动令牌交换已签发的完全相同，无效 PIN 得到 401 或 429。PIN 只存在于内存并随进程结束而失效，因此重启会改变它。

监听器仍不提供 TLS。在不可信网络中，无论直接暴露还是经由代理，PIN 与会话 cookie 都以明文传输，因此操作者必须把端口限制在可信网络内。对端状态是以源地址为键的映射，其规模受进程失败预算约束：每个被记录的对端都至少消耗了其中一次提交。`--trusted-host` 绝不授予身份，LAN PIN 流程也不改变 [Host/Origin 栅栏](2026-07-28-api-browser-trust-boundary.zh.md)或[浏览器令牌交换](2026-08-24-browser-token-authentication.zh.md)。
