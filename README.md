# wish-easyeda

#嘉立创EDA AI生态热身赛

许愿式硬件开发 Agent：一句话 → 规范原理图 + PCB + BOM/制造文件，自然语言增量改版。

- 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（MIT）的组合包产品，内核未修改。
- 当前状态：M1 开发中，已可安装域锁定骨架并探测本机嘉立创EDA专业版。

## 环境

- Node.js 24（原生运行 TypeScript）
- 嘉立创EDA专业版桌面客户端 4.1.70+（`lceda-pro` 在 PATH 中）

## 安装与启动

```sh
npm install
npx dsh --profile wish-easyeda --from-default-profile web --help
npx dsh plugin --profile wish-easyeda add ./packages/wish-easyeda-bundle
npm start -- --no-open --port 3081
```

浏览器打开 http://127.0.0.1:3081 。首次使用需在 DSH 设置页填 DeepSeek API Key。

## 开发

```sh
npm test
```

模型可在会话中调用 `wish_plan` / `wish_build` / `board_inspect` / `board_check` / `board_export` 完成用例 1 构建（当前仅内置用例 1 方案；产物默认在 `<cwd>/wish-out/<planId>`，可用 `WISH_OUT_ROOT` 覆盖）。`board_export` 支持 `formats[]` 子集（gerber/bom/pnp/step/sch-pdf/sch-png/sch-svg/pcb-pdf/dxf），默认导出全部。

命令行端到端用例 1（需本机 `lceda-pro`）：`npm run build:case1 -- --out ./out-case1 [--export]`，产出 `out-case1/report.json`、`artifacts/`（BOM 与截图）与 `project/` 工程目录；带 `--export` 额外导出 Gerber/BOM/PnP/STEP/原理图 PDF·PNG·SVG/PCB PDF/DXF 到 `<out>/exports` 并写 `manifest.json`。

原理图生成遵循 `skills/readable-schematic/SKILL.md`：分块自左向右、电源在上与 GND 在下、跨网络用可见网络名标签与电源/GND 符号、文字正立且互不重叠。

设计文档：`docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`

## License

MIT，见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
