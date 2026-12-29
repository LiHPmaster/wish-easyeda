# wish-easyeda

#嘉立创EDA AI生态热身赛

许愿式硬件开发 Agent：一句话 → 规范原理图 + PCB + BOM/制造文件，自然语言增量改版。

- 基于 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（MIT）的组合包产品，内核未修改。
- 当前状态：M1 开发中，已可安装域锁定骨架并探测本机嘉立创EDA专业版。

## 环境

- Node.js 24（原生运行 TypeScript）
- 嘉立创EDA专业版桌面客户端 4.1.70+（`lceda-pro` 在 PATH 中）

## 开发

```sh
npm install
npm test
```

设计文档：`docs/superpowers/specs/2026-12-29-wish-easyeda-design.md`

## License

MIT，见 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
