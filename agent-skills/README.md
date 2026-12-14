# Personal Hub 助手技能

每个一级技能目录的 SKILL.md 是实际执行指南。manifest.json 只登记审阅过的本地适配版，sources.lock.json 记录上游提交与 SHA-256。upstream 保留对应原文和许可证，不加载第三方脚本或原始指令。会议与排程使用项目自有工具。

在项目根运行 node scripts/build-agent-skills.mjs 检查许可、来源哈希和元数据并生成桌面端技能索引。开发和生产构建均自动执行，离线可用。替换上游版本时需重新审阅内容与许可、更新锁文件及适配版，禁止直接执行下载内容。

助手根据用户当前文字选择技能，最多加载三项。可用 /sleep-review 或 /office-sheet 等目录名指定技能。附件正文不参与选取。健康技能仅作信息整理与一般建议，健康数据沿用原账号和共享权限检查。文件交付以工具实际返回的产物为准。

## 参考与更新

- [MiniMax 官方技能](https://github.com/MiniMax-AI/skills) 提供文档、电子表格、演示和 PDF 的流程参考。
- [Health Advisor](https://github.com/chencheng984/health-advisor) 提供个人健康摘要、睡眠记录与数据覆盖判断方法。
- [Rehab Plan Support](https://github.com/dungnotnull/physical-therapy-rehab-plan-agent-skill) 提供运动损伤风险筛查流程参考。
- 临床边界参考 [NHS 胸痛](https://www.nhs.uk/symptoms/chest-pain/)、[NHS 扭伤与拉伤](https://www.nhs.uk/conditions/sprains-and-strains/) 和 [CDC 睡眠](https://www.cdc.gov/sleep/about/index.html)。社区技能不作为临床依据。

简短追问可沿用上一条用户请求的技能，不沿用读取个人数据的授权。测试使用 npx tsx apps/desktop/src/features/assistant/__tests__/agent-skills.test.ts。
