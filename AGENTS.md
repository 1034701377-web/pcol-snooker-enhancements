# 协作说明

## 界面改动

修改任何玩家可见的界面前，先读 `docs/ui-design.md`，并按其中第 8 节的方法用样张页（`npm run ui:gallery`）对比改前改后。适用范围：

- `src/ui-style.js`、`src/table-hud.js`、`src/turn-cue.js`、`src/dialog-ui.js`、`src/practice-editor.js`、`src/celebration.js`、`src/frame-result.js` 的样式与结构；
- `src/integration.js` 中的首页原生左墙菜单（`SINGLE PLAY` / `DUO PLAY` / `PRACTICE` / `ABOUT`）、原生 `hmDifBox` 三挡增强 AI、界面文案和显示时机。

每次 UI 改动都同步 PCOL UI gallery。CURRENT 通过正式组件及游戏的界面函数渲染；在 `scripts/ui-gallery/states.js` 提供演示局面和必要的原作 DOM，新增入口或状态时同次补样张。改动前用 `npm run ui:gallery -- --snapshot` 冻结本轮基线，完成后打开受影响的样张，核对视觉与相关的点击、焦点或拖动。涉及实际出杆、原生菜单生命周期的交互用原游戏核对。

核心准则：**「克鲁斯堡电视转播的克制秩序」 × 「深夜球房的绒面光影」 × 「克制全英文斯诺克转播体」**。面代线去线框化（严禁给内部选项和按钮套密集的 `1px` 直角硬描边或刷大面积水泥灰实心砖块）；外廓利落融于暗场、内件 `2px–3px` 微倒角温润点按；玩家可见文案统一使用凝练标准的英文斯诺克转播体（无中英双标）；球台中部只放羽化消融的瞬时无交互提示；持久规则状态（`TOUCHING BALL` / `FREE BALL`）归顶栏下方非交互铭牌，需看台瞄准的决策（犯规方案、超分认输）归左下非模态桌边栏（底边锚定、与首页隔离）。

