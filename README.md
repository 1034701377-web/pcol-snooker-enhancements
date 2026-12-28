# PCOL 斯诺克增强脚本

在原版 [PCOL](http://www.heyzxz.me/pcol/) 上运行的 Tampermonkey 用户脚本，支持本地“人格分裂”双人局和斯诺克规则改进。

## English overview

PCOL Snooker Enhancements is a community-maintained Tampermonkey userscript developed by a snooker enthusiast. It builds on [PCOL](http://www.heyzxz.me/pcol/) by [heyzxz](https://github.com/heyzxz/all-about-pcol), using the game's existing rendering, physics and controls.

- Snooker rule improvements: foul response options, cue-ball placement, free balls, jump-shot checks, colour nominations, touching-ball handling, corrected pink-ball respotting and tied-frame re-spotted Black play.
- Local hotseat play, including controlling both players yourself.
- Custom layouts edited directly on the 3D table, standard solo practice, and retry of the last completed shot with the table and scoring state restored.
- Celebrations for century breaks and the 147/155 break milestones.

**Install:** open the [userscript installation link](https://raw.githubusercontent.com/1034701377-web/pcol-snooker-enhancements/main/outputs/pcol-rules-patch.user.js) in your Tampermonkey-enabled browser and reload PCOL. Desktop and tablet use the same script. The home switch controls whether your shots against a computer opponent contribute to your local player profile.

**Scope and limitations:** the script targets PCOL `0.1.0.03152018`. Some referee decisions, including whether an obstructed shot warrants a miss and certain ball-in-hand free-ball situations, still require manual confirmation. The original AI cannot automatically handle every added referee choice. This is a community enhancement, not a claim of complete competition-rule compliance. Custom free practice leaves potted object balls off the table and does not record a scored snooker break; standard practice uses the scoring rules.

The original game remains credited to heyzxz. This repository does not distribute a full copy of PCOL or its asset bundle. The detailed usage instructions below are currently in Chinese.

## 安装

在已启用 Tampermonkey 的浏览器（包括 Android Firefox）打开 [用户脚本安装链接](https://raw.githubusercontent.com/1034701377-web/pcol-snooker-enhancements/main/outputs/pcol-rules-patch.user.js)，确认安装或更新后刷新游戏页面。

首页可直接进入「与 AI 对局」「双人对局」或「练球」。旁边的「记录击球」开关会记住这台设备上次的选择。

旧 Gist 安装链接会提供迁移更新；更新到本版本后，后续自动更新从这个仓库获取。

## 已实现

- 犯规时先显示罚分、下一杆目标和资格提示。TOUCHING BALL 和 FREE BALL 单独显示，适用时可同时出现。桌边的「接手」「现位再打」「原位重打」按本次可用选项并列；看台、瞄准与出杆确认沿用原有判罚流程。
- 从现位继续为新一轮：仍有红球先打红，清彩阶段打当值彩球。要求对手再打会撤销该次自由球权。空杆复位则恢复原球位及原目标球阶段；红后彩可重新选彩，罚分保留。
- 白球落袋／离台后的复位与 D 区手中球处理。
- 自由球判定、提名、计分和复位。
- 跳球犯规判定及合法例外。
- 平局争黑：仅剩黑球时，进球或犯规结算后同分则黑球复位、白球回 D 区，抽签得者选择谁先击球；争黑首次进球或犯规立即结局。支持双人局与 AI 对战，单人练习不进入争黑。
- 彩球目标在出杆前确定：意图明确时自动识别，否则要求手动指定。
- 贴球提示、合法打离豁免、出杆推动相贴球的判罚；贴彩球时要求明确声明目标。
- 粉球复位时，所有彩球点不可用则优先沿中线向黑球端找最近的不相贴位置，该方向无位置才向底库找；适用于 AI 对局、双人局和标准练习。自定义自由练习仍不自动复位彩球。
- 换方时，落后方的分差减去台面剩余最高得分达到 20 分，可选择认输。
- 轮到玩家时，画面下方短暂显示目标球或摆球提示。开始操作后提示淡出。记录开关、桌边操作和犯规消息均可直接拖动，单击仍执行原操作。
- 需要观察球台才能回答的裁判问题（自由球、贴球、跳球、犯规与复核等）在左侧弹出，球台保持可见；窄屏改为从底部弹出。
- 100、147、155 分里程碑以短暂的场边播报呈现。它不占用球台输入，并尊重系统的减少动态效果设置。
- 自定义摆球：从球架选择球后在三维球台直接放置。绿色落点可放，橙色不可放；红球可连续添加，已存在的彩球可移动。
- 正常球形练习：一名单人玩家按斯诺克规则持续练习，失误或犯规后继续由自己击球。
- 两种练习每杆停球后均可“复位重打”，恢复整桌球位、目标球、分数及单杆统计；最后一颗黑球也能重打。

## 练球

从首页「练球」或原版 PRACTICE 入口选择练习模式。自定义模式的球架默认展开，点击目标球即可在三维球台摆球。绿圈表示可放置，橙圈表示位置无效。红球可连续添加，选择已有彩球会移动同一颗球。拖动桌面或按 A/D 可调整视角。

按 W 确认摆球并进入瞄准，工具会收起。停球或站起后可再次编辑。「取消本次摆球」或 Esc 恢复编辑前的球形。确认修改后的球形会清零本次练习统计；普通比赛的白球手中球仍限定在原版 D 区。

球架按屏幕空间排列，点圆盘内的球即可选中，剩余红球数显示在上方。练习完成后可复位重打最后一杆、重新练习或退出回到首页。

自定义模式为自由击球：不限制先碰球，目标球进袋后不自动取回，不计算斯诺克单杆分。需要按规则计分时选择“正常球形”。两种模式的“复位重打”只撤销最近完成的一杆，出杆和观看回放期间不可用；原版暂停菜单中的重新开始会重摆本次自定义球形或正常开局球形。

版本标签 `v0.1.6` 保留破百庆祝版本；`v0.2.0` 加入两种练习和复位重打；`v0.2.1` 将自定义摆球改为原生三维操作；`v0.2.2` 精简控制台并自动切换摆球与击球界面。

## 判罚边界

规则参考 [WPBSA 2024–25](https://wpbsa.com/wp-content/uploads/2198_WPBSA-Rulebook-2024-25.pdf)。本脚本面向 PCOL `0.1.0.03152018`。

普通对局默认双方都认真解球。出杆前或罚分后，若分差超过当时台面剩余分数，首次解球失误只提供「接手」和「现位再打」。其他局面按第 3 节 14(c,d) 区分薄边可打和可全厚直击（含贴可选目标球）。只有薄边可打的空杆可以复位，但不累计为三失判负。已开始的全厚球原位重打序列独立于比分：第二次未先碰目标又被要求复位时发正式警告，警告后同一原位再失判负本局。接手、现位再打或实际先碰合法目标都会中断序列。

遮挡下的是否尽力解球、手中球在整个 D 区的自由球证明，以及边界腾空轨迹仍需人工裁判确认。原版 AI 仍使用自己的算法，不能自动处理所有新增裁判选择；争黑抽签由 AI 赢得时，它选择先击球。

## 本地 AI 对局

### 0.29.0 更新

- 遇到斯诺克会尝试薄边和一至四库路线，按实际试杆的偏差修正。所有已完成的路线都未解到时，AI 会从能安全执行的试杆中挑一次尽力解球，实际犯规照常判罚。暂停、球局变化和待裁定状态仍会阻止出杆。
- 防守会试算打带跑、白球回开球线后和借彩球遮挡，同时考虑漏球风险。简单进攻和有把握的得分仍保留在比较中。
- 对手画像不再把犯规进球算成成功的进攻，容易的直球对远台能力影响更小。暂停记录时保留此前积累的画像。

### 开始对局

首页控制条点击 **与 AI 对局**，在新面板选择击球准度与战术倾向，再点击 **开始对局**。增强对局只使用本地 AI；普通击球和特殊回合均由本地算法处理，不请求模型服务。原游戏的 **SINGLE PLAY** 仍使用原版 AI；双人局、练球与人的击球保持原有控制。

「简单」「匹敌」「挑战」分别对应略低于、接近和略高于当前玩家水平。局中可从「更多操作 → 对手设置」调整难度，随后继续本局。

本地搜索比较进攻、衔接、拆球与防守，保存已经验证的候选并按共同证据口径选择。每杆仍沿用原有计算预算。有限误差采样不是必进概率。D 区摆球、自由球提名、贴球声明及犯规后的选择也由本地流程处理；不确定的规则权益保留人工确认。

**记录击球**默认开启，收录增强 AI 或原版 SINGLE PLAY 对局中你自己的击球。关闭后暂停更新，已有画像保留。画像按设备保存，其中的进攻数只计算能识别出目标球和目标袋的进攻杆。

画质沿用原游戏设置。日常记录只保存画像更新，局内计分、判罚和复位使用临时球局状态。旧版完整对局记录保留在原浏览器或已导出的文件中。

### 可选：把画像同步到本机服务

普通游玩无需服务。需要在电脑上同步时，运行 `./scripts/start-recording.ps1 -NoRecording`，在游戏网页的开发者控制台调用 `PCOLPatch.profile.setSyncEnabled(true)`，最新画像会写入 `.local/player-profile.json`。需要从兼容的检查点文件恢复时，可使用 `node scripts/restore-player-profile.js <文件路径>`。

### 后台计算

本地 AI 使用通用的 8 ms 计算片和 2 ms 主动休息。搜索沿用每杆的计算预算，暂停与规则处理继续约束实际出杆。独立的本地开发对局室可用 `npm run codex:arena` 启动，开发工具与其日志不随普通用户构建加载。

## 开发接口

本地 [PCOL UI gallery](http://127.0.0.1:4318/) 可预览当前工作区的界面，使用 `npm run ui:gallery` 启动。切换 `desktop`、`phone` 或 `portrait` 检查不同屏幕；点击样张名称可单独打开。每次调整界面前运行 `npm run ui:gallery -- --snapshot` 保存改前版本，改完使用 `both` 并排对照。

`PCOLPatch.trial` 使用原作完整物理模块在独立 Worker 中试打，只读取真实球局。球台静止且无待处理对话时可调用：

```js
const trial = await PCOLPatch.trial.simulate({
  direction: {x: 1, z: 0}, power: 0.35,
  side: 0, vertical: -0.3, elevation: 0.05
});
const aimed = await PCOLPatch.trial.simulateAim();
const search = await PCOLPatch.search.run({budgetMs:65000});
const decision = await PCOLPatch.ai.decide({budgetMs:65000});
PCOLPatch.ai.cancel();
```

试打返回事件、判罚及复位后的球位；`complete` 只表示球已全部休眠，超预算为 `incomplete`，`reviewReasons` 表示仍需裁定。真实局面变化时结果过期。搜索与 `decide()` 本身不执行真实击球，不能使用空候选或犯规方案代替合法解球。`PCOLPatch.ai.getStatus()` 可查看本地搜索及执行状态。

### 本地回放与对局工具（仅 localhost）

开发版在 localhost 提供 `PCOLPatch.bench.capture()`、`decide()`、`visit()`，从保存局面进行有限搜索或连续试打，不向真实球局写入分支球位。传入已有的 `plan` 可以复用历史计划；这些工具只有本地计算路径。

`PCOLPatch.arena.run({players:[{engine:'local'},{engine:'local'}],seed:1,budgetMs:30000})` 保留原作物理、统一误差、规则裁定、检查点与系列赛控制。仅接受本地 AI；独立 Codex 对局室使用自己的控制器。历史模型比赛的原始结果仍供复盘，不会被改记成本地比赛。

自动裁定沿用 `arena-experimental-v1`：依据直击和合法试打证据判断实验性 Miss，自由球不明确时不授予；依据随记录保存。物理结果不完整时停止并保留恢复状态。这些开发约定不改变真人比赛规则。

构建与测试使用 Node.js，无需第三方运行依赖：

```sh
npm run build
npm test
```

发布脚本更新时必须递增 `package.json` 的版本并重新构建，把 `outputs/pcol-rules-patch.user.js` 发布到 GitHub `main` 分支的同一路径，并核对上方安装链接返回的新版本。仅本地构建不会让篡改猴的“检查更新”发现改动。已连接 Tampermonkey Editors 时同步更新已安装脚本；未连接时也必须完成上述发布，让用户可以手动检查更新。

`npm run check` 完成构建、语法检查和测试；版本号在 `package.json` 修改后重新构建。`outputs/pcol-rules-patch.user.js` 为生成的安装脚本，`src/` 为规则、游戏接入、试打、搜索及 AI 模块；`test/` 与 `fixtures/` 不打包进用户脚本。

当前版本只保留本地选杆流程；旧模型客户端、桥接、配置工具及专用依赖已移除。冻结基准中的历史源码仅供复现旧结果，不参与当前构建。

原游戏由 [heyzxz](https://github.com/heyzxz/all-about-pcol) 制作。本项目提供浏览器侧补丁，不包含原游戏完整资源包，不提供联机对战服务器。

## 独立 Codex 对局室

在本项目运行 `npm run codex:arena`，Chrome 打开 `http://127.0.0.1:4317/`。使用当前已登录的 Codex app-server。页面保留原生 3D 球桌与带编号俯视图；物理、规则与执行误差共用现有模块。新比赛控制器及模型工具独立于原站 userscript。

首轮仅顺序进行 A（GPT-6.1 Sol / Light=`low` / Fast=`priority`）、B（同模型 / Medium / Fast），每场先得三胜，轮换开球。本地 AI 保持当前均衡逻辑与 strong 执行等级；模型可以自主切均衡、进攻、防守、打带跑，并浏览目标、指定试打、误差采样和分支续打。模型看不到综合评分、排名或本地推荐。模型设置由 app-server 返回核对；后台未单独返回执行档位回执时如实标记，不声称额外确认。

总 token 默认不设上限；每杆最多 36 次工具调用、180 次物理试打，模型总时限 240 秒、工具计算时限 180 秒。失败、超时或设置不符会暂停，不自动代打。页面可暂停续赛；每杆提交前后保存进度，服务重启后从保存局面继续。浏览器标签页负责原生物理，请在比赛时保持打开；打开第二个观赛页不会启动第二个比赛循环。

新日志位于 `.local/matches/codex-v1/`，包含模型真实用量（含失败尝试）、完整规则/物理证据、隐藏本地评价、模式切换、分歧与可恢复状态。正式开始记录源码 SHA-256；改变版本后拒绝混用续赛。Miss 与不确定自由球沿用 arena 的实验性自动裁定并明确记载。选择不同、单杆成功或赢局都不会自动变成更优标签。
