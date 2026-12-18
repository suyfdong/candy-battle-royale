# 糖果大逃杀（Candy Battle Royale）

双人实时语音的隐藏信息博弈小游戏原型：两人各自排一列彩色糖果，轮流喊颜色，对手从近端拿到第一颗该色（含），先被拿空者输。支持好友邀请房间与人机练习。

- 在线试玩（Cloudflare Workers）：<https://candy-battle-royale.bubudong964.workers.dev>
- GitHub Pages 试玩：<https://suyfdong.github.io/candy-battle-royale/>
- 详细方案文档：[docs/candy-battle-royale-plan.md](docs/candy-battle-royale-plan.md)
- 2026-12-18 工作记录与待办：[docs/2026-12-18-worklog.md](docs/2026-12-18-worklog.md)

> 当前网页原型未内置语音；两人对局请先用微信/电话保持通话。微信小游戏版计划接入 `wx.joinVoIPChat`。
>
> 手机/平板如果连不上联机服务，仍可直接点“单人练手（人机）”，单机模式完全在浏览器本地运行，不需要服务器。

## 玩法速览

- 每人从相同的公共糖袋（默认 6 色 × 20 颗 = 120 颗）随机抓 18 颗，自己排顺序，对手看不到。
- 轮流喊一个颜色；对手从靠近自己的一端开始，拿到第一颗该颜色（含）为止，放入“本次拿走”；没有该颜色就拿 0 颗。
- 攻击方只听到量级声：轻响（1–2）/ 一些（3–5）/ 很多（6+）/ 模糊，不知道真实颗数。
- 每人每局 2 点小动作：藏声（降一档，1 点）、假声（升一档，1 点）、掩盖（任选结果，2 点）。
- 一方糖列被拿空即输；同一房间累计战绩，可连续“再来一局”。

## 本地运行

```bash
npm install
npm start      # http://localhost:3000
npm test       # 规则引擎 + 房间/人机集成测试
```

## 部署

- Cloudflare Workers（静态资源 + Durable Object WebSocket 房间）：`npm run deploy`
- GitHub Pages：发布 `gh-pages` 分支的静态资源，WebSocket 连接到上面的 Workers 地址。

## 目录

- `src/core/`：纯 JS 规则引擎与配置（Node 与 Worker 共用）
- `src/server/`：Node 本地开发服务器（HTTP + ws）
- `worker/`：Cloudflare Worker + Durable Object 在线房间
- `public/`：移动端/平板端网页客户端（含离线人机模式 `local-solo.js`）
- `test/`：规则与联机测试
- `docs/`：设计文档
