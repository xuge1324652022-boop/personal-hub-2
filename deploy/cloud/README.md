# Personal Hub 云服务器部署包

适用于专用空白 Linux 主机，如腾讯云 CVM、阿里云 ECS。仅连接已有兼容服务时不需要安装此包。不要在已有 Supabase 部署或已有业务数据的主机上执行初始化。部署前自行核对主机费用、域名、合规要求及镜像网络可用性。

1. 准备 Docker Engine 和支持 !reset、--wait 的新版 Compose v2、Bash、OpenSSL、Node.js 20+。域名解析到主机，允许外部访问 TCP 80 和 443。不要公开数据库、管理面板和网关端口。使用独立的受限目录解压，在含 hub.sh 的目录操作。
2. 运行 bash hub.sh init hub.example.com，把示例替换为真实域名。此步只生成配置，不对外发布。安全备份 docker/.env，不上传到聊天或版本库。
3. 编辑 docker/.env 的 SMTP_HOST、SMTP_PORT、SMTP_USER、SMTP_PASS、SMTP_ADMIN_EMAIL、SMTP_SENDER_NAME，保持邮箱验证。个人部署建议完成首个账号注册后将 DISABLE_SIGNUP=true 并再次 start。使用 Google 时在 Google Cloud 的 Web 客户端允许 https://你的域名/auth/v1/callback，再设置 GOOGLE_ENABLED=true、GOOGLE_CLIENT_ID、GOOGLE_SECRET。密钥只保存在服务器。每个服务器独立配置。
4. 运行 bash hub.sh start。脚本先启动数据库和认证，单事务应用 00001 至 00020 及公开角色的待办 ID 列读取许可，再启动其余服务。Caddy 自动签发证书，只开放指定 API 和公开配置。用 bash hub.sh status 查看状态。不要删除 .hub-migrated。升级前先备份，并单独应用新增迁移。
5. 打开 Personal Hub 设置 → 账号与同步 → 云服务器。输入 https://你的域名，检测连接，确认切换，完全退出再打开。客户端只从同一域名 /.well-known/personal-hub.json 获取公开密钥。使用其他兼容部署可手动填入 publishable 或 anon 公开密钥。测试使用新账号写入一条待办，在第二台设备登录核对。恢复默认服务器也需要重启。不同服务器不会自动合并已有数据。
6. 本包配置核心认证和数据库同步。依赖外部凭据、计划任务或独立 Edge Functions 的扩展服务（如 Strava、邮件自动化）需另行部署。未包含用户数据、Google 密钥或默认项目凭据。生产使用前还需在目标主机检查证书、RLS、账号隔离和备份恢复。

Supabase 官方 Docker 源码版本 6cf74b7e208c3682e80d6fc0046357675a48177d，附原始 LICENSE。参考 https://supabase.com/docs/guides/self-hosting/docker 和 https://supabase.com/docs/guides/auth/social-sign-in/auth-google 。


### 函数与升级

新装包包含晨报、收件人验证、Strava 三个函数。初始化会在 docker/.env 生成独立的 AUTOMATION_RECIPIENT_HMAC_SECRET、HUB_CRON_SECRET、STRAVA_TOKEN_KEY，妥善加密备份，重启和升级不得重新生成。旧部署须在升级前补齐这三个变量，分别使用两组独立的 openssl rand -hex 32 和一组 openssl rand -base64 32。旧设备先更新客户端再应用 00020，防止旧版写入被拒绝。

Strava 需在 docker/.env 填入平台颁发的 STRAVA_CLIENT_ID 和 STRAVA_CLIENT_SECRET。需要发信时配置 RESEND_API_KEY 和 RESEND_FROM_EMAIL。晨报默认演练，启用真实发信前先核对收件人和调度器。定时调用需要独立的 x-cron-secret 和网关要求的有效授权。部署包不含用户密钥或业务数据。
