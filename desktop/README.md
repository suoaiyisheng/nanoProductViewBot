# Nanobot Desktop MVP

最小桌面端 MVP：左侧静态对话面板，右侧本地 dev server 预览。

## 启动

```bash
cd /Users/wenyue.wei/nanobot/desktop
npm install
npm run dev
```

## 使用流程

1. 输入 Git 仓库地址，点击“克隆项目”。
2.（可选）创建沙箱，默认启用沙箱模式。
3. 填写安装命令与开发命令（默认 `pnpm install` / `pnpm dev`）。
4. 设置预览端口并启动预览。

> 若你的 dev server 需要指定端口，请在“开发命令”中自行带上参数，例如：
> `pnpm dev -- --port 5173`

## 沙箱机制（worktree）

- 创建沙箱：`git worktree add`
- 应用沙箱：合并回主分支并清理 worktree
- 丢弃沙箱：删除 worktree 分支

沙箱目录位于 `~/.nanobot-mvp/sandboxes/`。
