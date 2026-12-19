# GitHub Desktop 4.0.1 行内差异定制版

基线是上游 `release-4.0.1`。此版在 History 和 Changes 的文本 diff 中，
保留原有的整行底色，但只加深实际增删的片段。分栏和统一视图共用同一套行内差异。
单行支持到 32,768 个 UTF-16 单元；超过长度或 edit-distance 预算时，
保留整行差异，不猜测行内位置。行配对方式保持不变。

## macOS（Apple Silicon）

在 Fork 的 Actions 中打开 **Precise Diff macOS package** 的成功运行，
下载 `precise-diff-macos-arm64` 并解压，得到 DMG 和 SHA-256 校验文件。
打开 DMG 后将 **GitHub Desktop-dev** 拖到 Applications。
这是 ad-hoc 签名的自用版本，未经 Apple 公证，并使用上游开发版应用 ID；
它不是官方发布包，不应覆盖正式版 GitHub Desktop，也不会使用官方自动更新。
如果机器已有旧的 GitHub Desktop-dev，安装前请确认是否要替换那个开发版。
macOS 可能阻止打开未经公证的下载。如果不能信任下载来源，
可以在自己的 Mac 上从已审核的源码构建；不要禁用系统保护。

如需本机打包（也支持使用原生 x64 Node 的 Intel Mac），在装好 Xcode Command Line
Tools、Python 3.11 和仓库要求的 Node/npm 后运行：

```bash
npm ci
bash script/package-precise-diff-macos.sh
```

产物在 `dist/precise-diff/`。双架构分别构建，不是 Universal 包。

## 验收

在测试仓库提交一条长 JSONL；下一次提交只修改这一行首尾两个字段的值。
在 History 选择第二次提交并打开该文件：旧值和新值各有两处深色高亮，
相同的中间内容只有原来的行背景色。切换分栏和统一视图，结果应一致。

```bash
npm test -- app/test/unit/ui/intraline-diff-test.tsx \
  app/test/unit/ui/side-by-side-diff-row-test.tsx \
  app/test/unit/diff-parser-test.ts
```
