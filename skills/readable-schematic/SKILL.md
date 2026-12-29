# readable-schematic（可读原理图规范，移植版）

> 来源：Qoder 全局 skill `readable-schematic`（日文原版，出自 tommie-fence 项目）。本文件为中文移植版，保留原规则与出处，并追加「在本项目 wish-easyeda 中的落地」一节。

面向“给人读”的电路图（教科书、说明、文章、README）的布局约定，以及让读者能照着搭的元件取值约定（§1 #13）。

网表和 ERC 只检查“连接”，这份规范的检查靠**把图渲染成图片用眼睛看**（§2 检查表）。

## 1. 通用规则

| # | 规则 | 原因 | 出处 |
|---|---|---|---|
| 1 | **信号从左到右**：输入在左，输出在右 | 与横排文字同向，视线只往一个方向走 | 高知工大、ト技、zepto、Schemalyzer、Flux |
| 2 | 反向（反馈等）或上下流动处，画成一眼能看出的形状 | #1 的例外；模拟电路除反馈环外几乎都能按 #1 画 | 高知工大 |
| 3 | **高电位在上、低电位在下**：正电源在上，负电源在下 | 多数工程师默认正电源在上，画反会读错 | 高知工大、ト技、Schemalyzer、Flux |
| 4 | 单电源电路 GND 线放最下；正负双电源时 GND 居中（0 V 为界，上 + 下 −） | 由 #3 推出 | 高知工大（另有“地线可自由放置”的说法） |
| 5 | GND 符号朝下，正电源符号朝上 | 与 #3 一致 | Flux；SparkFun |
| 6 | 信号线短而直；只用横竖线，拐角直角 | 短直线容易用眼追踪 | zepto、Circuit Cellar |
| 7 | **不出现四向交叉（十字结点）**：分支一律 T 字，连接点打黑点 | 十字处是否连通全靠黑点，缩放/印刷后容易漏看；T 字无黑点也不歧义 | zepto、Schemalyzer、Flux |
| 8 | 减少线交叉；避不开的交叉**不打黑点** | 无黑点的交叉读作不连通 | zepto、Schemalyzer、Flux、SparkFun |
| 9 | 相关元件放一起（电源、测量、负载等），按功能分块（边框或间距） | 同组聚集、分组清楚才能读出结构 | zepto、ト技、Schemalyzer、Flux |
| 10 | 元件必须标出位号（ID）和值；文字**横排正立**，不旋转不倒置；ID 与值紧挨元件 | 号+值才能定位元件；旋转文字难读；飘到旁边会认错归属 | SparkFun、Schemalyzer（位置为惯例，出处未确认） |
| 11 | 不挤也不空 | 挤了字叠，空了图小线多 | Flux；实测 |
| 12 | 电流表串联在被测线上，电压表并联、紧挨被测元件 | 串并联是仪表接法本身 | LibreTexts；位置为惯例 |
| 13 | **给人搭的图，元件的值要能买到**：电阻用 E24；电容/电感优先 E12（电解 E6）。系列没有的值允许用 **E24 两支串联或并联**（如 400Ω = 200Ω+200Ω），BOM 照实写两支；都不行就取最近值并把期望值按圆整后重算。可调电阻用市售值（B5K 等）。等效电路/寄生参数/手绕线圈除外，但要注明是等效电路 | 系列外的值买不到、搭不出来 | IEC 60063 / Wikipedia；C/L 归 E12、两支拼、圆整重算为本规范约定 |
| 14 | **电源与 GND 用符号表示**，不要从每个电源脚拉长线到同一个电源点；同名符号视为相连。**电源符号写带符号的电压**（`+5V` `+3.3V` `−5V`）；只在电压不定的电路（3–15V 均可）里可以只写角色名（VCC/VDD），并注明范围 | 全部拉线会让信号线缠成一团；“VCC”不告诉你几伏 | HamRadio；KiCad 标准电源符号 |
| 15 | **IC 引脚写功能名**（数据手册印字：`TRIG` `THRES` `VCC` 等），**脚号小字附在箱体边缘旁**；功能名为主，脚号在外侧端 | 只有脚号的箱子必须翻手册才懂；脚号用于和对实物 | SparkFun、Schemalyzer |
| 16 | 讲动作的图：IC 引脚按功能排列（输入左、输出右、电源上、GND 下）；与实物接线图配对的制作图可照实物顺序（DIP 脚号序），此时接受电源/GND 走线绕行 | 功能排列与 #1/#3 一致，交叉少 | Schemalyzer、Flux |
| 17 | **逻辑门用逻辑符号画**（AND/OR/NOT 等），不要画成 IC 方框；符号引脚旁用小字标 IC 脚号；不出现的电源脚与未用输入写进图下注释或正文 | 方框图要查表才知道功能和脚号 | IEEE 91 / IEC 60617 |
| 18 | 图内文字和正文提到 IC 脚号时写 `PIN 14` 而不是“脚 14”；导线本身的物理“脚/引脚”含义不变 | `PIN` 与数据手册用语一致 | 本规范约定 |
| 19 | 画电流时：在电流流经的导线上画方向箭头，电流值写在箭头近旁（右侧） | 箭头示向、数字示值，分开就不知道对应谁 | 本规范约定 |
| 20 | 画电压时：用短箭头指向被测节点，电压值紧挨箭头；箭头不要过长以免与其它线混淆 | 值放节点旁不知指哪一点 | 本规范约定 |

## 2. 步骤与检查表

1. 按功能分块（电源、测量、负载…），定好从左到右的顺序（§1 #1、#9）
2. 定电源线与 GND 线的高度（§1 #3、#4），摆好各块位置
3. 用工具检查（网表/ERC）确认连接正确
4. **把图渲染成图片（PNG 等）用眼睛看**：只看 SVG/输出文本看不出字叠和拉伸，按下面检查表看
5. 有问题就改**元件位置和间距**，不要改字，回到第 4 步

### 检查表（看图）

- [ ] 信号从左到右、电源在上、GND 在下
- [ ] 文字（ID、值、网络名、仪表标签）不压其它文字/线/符号，**逐字可读**
- [ ] 箭头不压黑点或符号
- [ ] 没有四向汇合点；交叉处没有黑点
- [ ] IC 引脚有功能名（不是只有脚号），名字之间、与型号不重叠
- [ ] 逻辑门用逻辑符号画（不是 IC 框），脚号在符号脚旁；电源脚与未用输入有注释
- [ ] 电源符号写 +5V 等带符号电压（不只是 VCC）
- [ ] GND 符号朝下
- [ ] 图内文字不写“脚 14”，写 `PIN 14`
- [ ] 线只横竖；电源和 GND 用符号表示，没有长距离拉电源线
- [ ] 仪表紧挨被测元件，没有大绕圈
- [ ] 元件不要相对图幅过小；没有大片空白
- [ ] 同类电路在同文档中朝向与排列一致
- [ ] 元件值可购买（电阻 E24、C/L 优先 E12；拼两支的 BOM 写明）
- [ ] 报“无重叠”之前，逐个确认每个字可读（字体缺失会变字形，需区分是图错还是渲染环境问题）

## 3. 在本项目（wish-easyeda）中的落地

`packages/eda-engine/src/schematic/emit.ts` 生成的 SCH_PAGE 必须满足：

1. **分块左→右**：块区域按 `design.blocks` 顺序自左向右排列，块框之间留足间距（≥ 160 单位），块标题在各块左上角、字号明显大于元件标注（建议 ≥ 14，元件位号/值 ≥ 10）。
2. **元件不挤不孤**：按符号实际包围盒（symbol 文档的 PIN + 图形 RECORD 范围）计算格位与间距，格宽/格高 ≥ 符号尺寸 + 标注留白；位号与值紧挨元件（上下或左右），横排正立 `rotation: 0`，不得压在符号引脚/走线上；不同元件标注不得互相重叠。
3. **电源与地**：`*VBUS*`/`VBAT`/`+5V` 等在引脚外侧画向上电源符号并写电源名；`GND` 画向下 GND 符号（横杠/三角）；符号同名即相连。禁止“从每个电源脚拉长线绕全图”。
4. **信号网络**：
   - 块内相邻两脚的二端网络优先用短直角导线直连（横竖走线，T 字分支，不打四向结点、不穿过元件/文字）。
   - 跨块或无法短连的网络：引脚端画 ≤ 40 单位短线 + **可见网络名标签**（`ATTR key='NET'` 且 `valueVisible: true`，文字放在短线端外侧、横排正立、不压任何东西）。禁止“无标签的隐形短桩”。
5. **图幅利用**：内容应占据页面主要区域，不出现 >40% 的空白条带；块高/块间距按内容撑开，不要固定小格子把元件挤在左上角。
6. **正立可读**：所有 TEXT/ATTR `rotation: 0`；元件旋转后其标注仍横排正立。
7. **检查方式**：改动后必须在真实 lceda-pro 上构建并**读渲染出的 `sch-sheet.png` 逐项对照 §2 检查表**（不是只看单测通过）。verify 脚本可断言以上几何规则：无文字包围盒重叠、每根 WIRE 至少有一个可见 NET 标签或连接两个引脚端点、无长电源拉线、图幅填充率下限。

## 出处

- ト技：[回路図の描き方作法 その①（トランジスタ技術 2018 年 6 月号 p.63）](https://toragi.cqpub.co.jp/Portals/0/backnumber/2018/06/p063.pdf)
- 高知工大：[回路図 Schematics — 高知工科大学 橘 昌良](https://www.ele.kochi-tech.ac.jp/tacibana/etc/analog-intro/schematics.html)
- zepto：[見やすい電子回路図の書き方とは？](https://zeptoelecdesign.com/schematics/)
- Circuit Cellar：[Drawing Schematics — Andrew Levido, 2024](https://circuitcellar.com/resources/quickbits/drawing-schematics/)
- HamRadio：[Power Rails and Ground Symbols on Schematics](https://www.hamradbase.com/electronics/power-rails-and-ground-symbols/)
- Schemalyzer：[Schematic Design Best Practices: 30 Rules for Clear, Professional Circuits](https://www.schemalyzer.com/en/blog/schematic-review/best-practices/schematic-design-best-practices)
- Flux：[PCB Schematic Design Best Practices for Clean Circuit Diagrams](https://www.flux.ai/p/blog/pcb-schematic-best-practices)
- SparkFun：[How to Read a Schematic](https://learn.sparkfun.com/tutorials/how-to-read-a-schematic/all)
- LibreTexts：[Voltmeters and Ammeters](https://phys.libretexts.org/Bookshelves/University_Physics/Physics_(Boundless)/20:_Electric_Current,_Resistance,_and_Ohm's_Law/20.4:_Voltmeters_and_Ammeters)
- Wikipedia：[E series of preferred numbers](https://en.wikipedia.org/wiki/E_series_of_preferred_numbers)
