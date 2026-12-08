# HAL 事项状态对照

合成的 HAL 机器人使用中文暗色桌面。展开左侧机器人卡片和主聊天后，可见两行工作者、“再显示 7 个工作者”和下方的事项。四张左侧截图均在同一视口裁剪，观察“确认蓝色展台样品”这一行。

| 已合并的 PR #9 | 修复后，仍活跃 |
| --- | --- |
| ![原侧栏](00-main.png) | ![活跃](01-active.png) |

| 24 小时到期 | 原事项被召回 |
| --- | --- |
| ![到期](02-expired.png) | ![召回](03-recalled.png) |

[同一时间的右侧 Chats 面板](04-chats.png)

## 验证方式

macOS 隐藏 Electron 窗口，独立临时用户目录和随机 CDP 端口，Playwright 视口 830 × 620 CSS 像素。真实的 SidebarBotsSection 和 BotChatsTab 同时挂载，复用桌面主进程 IPC、日志读取和到期逻辑。机器人、聊天目录、工作者与日志均为合成数据。原用户截图仅用于本地辨认入口。

初始空日志没有事项标签。写入合成日志后，已回答的目标事项离 24 小时截止时间还有 22 秒。保留当前视图，等截止时间到达，再让独立 Node 进程调用 resolveTopicSession 召回原事项。验证两处可访问名称、行内标签、侧栏行位置和顺序、两侧操作菜单，以及召回后右侧筛选的选中状态。另一条超过两天、仍有开放任务的事项一直保持活跃，普通聊天、主聊天及工作者均无事项标签。

## 复现

在含有桌面依赖的功能分支工作树运行。将本证据分支下载到单独目录，将 HalMatter.fixture.tsx 临时复制到 src/renderer/src/components/bots/。在第一个终端启动组件开发服务器。

```sh
ORCA_BACKGROUND_LAUNCH=1 pnpm dev:fixtures --host 127.0.0.1 --port 47942 --strictPort
```

在同一工作树的第二个终端执行以下命令，其中 evidence 是本证据所在目录。脚本创建独立用户目录，检查完成后会关闭隐藏窗口并清理该目录。

```sh
bash "$evidence/reproduce.sh"
```

旧版对照使用合并 PR #9 后的 main 提交 24dedad9d。同样放置合成 fixture，在该工作树启动 47943 端口的组件服务器，再运行 bash "$evidence/reproduce.sh" --baseline。验证完成后停止开发服务器并移除临时 fixture。
