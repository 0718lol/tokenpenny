# 💰 tokenpenny

[![CI](https://github.com/0718lol/tokenpenny/actions/workflows/ci.yml/badge.svg)](https://github.com/0718lol/tokenpenny/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/tokenpenny)](https://www.npmjs.com/package/tokenpenny)
[![license](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)

**See where your AI coding agents' tokens and dollars actually go — one command, every agent, task-level attribution.**

**看清你的 AI 编程 Agent 把 token 和钱花在了哪里 —— 一条命令，全家桶，任务级归因。**

<p align="center">
  <img src="docs/demo.gif" alt="tokenpenny animated demo: overview, PR cost attribution, live 5h watch and Claude Code statusline" width="760">
</p>

> **ccusage** knows how much you spent on Claude Code. **tokenpenny** knows *where* it went — across **every** coding agent you use — down to the exact branch and pull request.
>
> **ccusage** 知道你在 Claude Code 上花了多少；**tokenpenny** 知道这些钱花到了**哪个项目、哪个分支、哪个 PR**，覆盖你本机全部编程 Agent。

| Capability | `ccusage` | `tokenpenny` |
| --- | :---: | :---: |
| Claude Code usage & 5h billing blocks | ✅ | ✅ |
| Codex · Gemini CLI · OpenCode · DeepSeek Harness | ❌ | ✅ |
| Branch & PR attribution (`--by branch` / `--by pr`, 100% offline git) | ❌ | ✅ |
| Live burn-rate dashboard (`watch`) & Claude Code `statusline` | ✅ | ✅ |
| 2,800+ offline model prices + custom proxy overrides + honest unpriced flags | Partial | ✅ |
| 100% local · zero config · zero API keys (`npx tokenpenny`) | ✅ | ✅ |

One command, zero config, 100% local: tokenpenny reads the session logs your coding agents already write to disk. No daemon, no API keys, nothing leaves your machine.

一条命令、零配置、纯本地：tokenpenny 直接解析编程 Agent 已经写在磁盘上的会话日志。没有后台进程，不需要 API key，数据不出你的电脑。

## Quick start

```bash
npx tokenpenny                              # last 30 days, grouped by project
npx tokenpenny watch                        # live dashboard: active block, burn rate
npx tokenpenny blocks                       # 5-hour billing windows, active-block detection
npx tokenpenny report --by branch           # which branch burned the money
npx tokenpenny report --by pr               # roll it up per pull request
npx tokenpenny report --by week             # weekly rollups (month works too)
npx tokenpenny report --by branch -p api-server  # drill into one project
npx tokenpenny report --by day --csv > usage.csv  # export raw numbers (blocks --csv too)
npx tokenpenny statusline                   # one-liner for Claude Code's status line
npx tokenpenny sources                      # which agents were detected
npx tokenpenny doctor                       # parser diagnostics and event counts
```

Requires Node.js >= 22.5. Requires nothing else.

If one agent's logs can't be read, tokenpenny still reports the others and prints a
warning naming the skipped source (`--json` output carries `complete` / `failures`).
Pass `--strict` to `report` / `blocks` to exit 2 instead of showing partial data.

Days, weeks (starting Monday), months, "today" and `--since YYYY-MM-DD` follow your
system time zone. Override with `--tz <IANA zone>` (or `TOKENPENNY_TZ`), e.g.
`npx tokenpenny --by day --tz UTC`.

**Claude Code status line** — add to `~/.claude/settings.json`:

```json
{ "statusLine": { "type": "command", "command": "npx tokenpenny statusline" } }
```

It shows today's spend, the cost of the **current session** (read from the JSON
Claude Code pipes in), the active 5-hour block and your all-time total, e.g.
`🪙 $3.20 today · session $0.84 · ⏱ $2.10 (~$1.05/h) · Σ $412.77`.

**Budgets** — add daily / weekly / monthly limits (USD) to the same config file.
`report` and `watch` print a Budget section; the status line flags `⚠` at 80%
and `🚨` once a limit is exceeded. Budgets are informational and never block an agent.

```json
{ "budget": { "daily": 10, "weekly": 50, "monthly": 200 } }
```

**Price overrides** — proxies and internal model aliases aren't in any public
pricing database. Price them yourself in `./.tokenpenny.json` or
`~/.tokenpenny.json` (USD per 1M tokens, highest priority of all pricing layers):

```json
{ "prices": { "my-proxy-model": { "input": 3, "output": 15 } } }
```

## Sample output

```text
Project         Reqs   Input  Output  Cache R     Cost
--------------  ----  ------  ------  -------  -------
api-server     1,204   41.2M   1.1M    88.4M  $18.42
ml-notebooks     356   12.7M   240k    25.1M   $4.86
blog               98    3.1M    92k     1.2M   $0.41
TOTAL          1,658   57.0M   1.4M   114.7M  $23.69

? 132 requests on unpriced models (kimi-k3) — counted, costed at $0
```

Note the last line: models tokenpenny has no verified price for are **flagged, never guessed**.（注意最后一行：没有可靠价格的模型会被明确标注，绝不瞎猜。）

## Supported agents

| Agent | Status |
|---|---|
| Claude Code | ✅ shipped |
| Codex (OpenAI) | ✅ shipped |
| DeepSeek Harness (DSH) | ✅ shipped — parses durable JSONL usage events, including zstd artifacts (built-in on Node.js >= 22.15, otherwise falls back to the `zstd` CLI) |
| OpenCode | ✅ shipped — reads assistant token accounting from the local SQLite store (Node.js >= 22.5) |
| Gemini CLI | ✅ shipped — parses recorded session token summaries |

## Roadmap — three pillars

1. **Every agent, one ledger.** One command sums up every coding agent on your machine. 一个命令算清全家所有 Agent 的账。
2. **Task-level attribution.** ✅ Fully shipped: `--by branch` (v0.2) answers *"which branch burned the money"*, and `--by pr` (v0.3) rolls costs up per pull request — PR numbers and titles are mapped from your local git merge commits, still 100% offline, no GitHub API. `-p <project>` drills into one repo. 钱花在哪个分支、哪个 PR 上，一目了然。
3. **Spend less.** ✅ Budget alerts (v0.10). Next: actionable suggestions — which calls could run on a cheaper model. 预算告警已上线；下一步是可执行的省钱建议。

## Design principles

- **Local-only.** Parse files on disk; never call home. 纯本地，绝不上传。
- **Zero config.** Autodetect every agent's data directory. 自动发现一切。
- **Honest numbers.** Unpriced models are labeled, not estimated. 不确定的价格不猜。

Known limitation: `--by pr` maps branches to PRs from GitHub-style merge commits in your local git history. Squash-merged PRs don't record the branch name, so those can't be tied back offline — those branches show up as `(no PR) <branch>`.（已知限制：squash 合并的 PR 不含分支名，无法离线关联，对应分支会显示为 `(no PR) <branch>`。）

## Pricing

Pricing comes from a **vendored [LiteLLM](https://github.com/BerriAI/litellm) snapshot** (`data/model-prices.json`, ~5.5k priced models), committed to the repo so every report works fully offline. A monthly CI job refreshes the snapshot and opens a PR when prices moved; a small hand-curated table keeps priority for models we verified ourselves. Models with no price entry anywhere are **flagged, never guessed**.

Billing details that are modelled: cache reads, 5-minute vs **1-hour cache writes**
(Anthropic bills 1h writes at 2× input instead of 1.25×), and **long-context tiers** —
when a request's prompt (input + cache) exceeds 200k tokens and the model has a
higher >200k rate (e.g. Gemini 2.5 Pro), the whole request is billed at that rate.
5-hour blocks are anchored to the top of the hour, matching Claude's session window.

价格数据来自内置的 LiteLLM 定价快照（约 5500 个模型条目），随仓库分发、完全离线可用；CI 每月自动刷新并开 PR 更新。任何地方都查不到价格的模型会被明确标注，绝不瞎猜。

## Add an agent (great first issue)

Implement one interface and register it — that's the whole adapter:

```ts
// src/sources/<your-agent>.ts
import type { AgentSource } from './index.js';

export const myAgent: AgentSource = {
  id: 'my-agent',
  name: 'My Agent',
  dataDir: () => '/path/to/session/logs',
  isDetected: async () => fs.access('/path/to/session/logs').then(() => true, () => false),
  collectEvents: async () => {
    // read the log files, yield normalized UsageEvent[]
    return [];
  },
};
```

Push it into `SOURCES` in `src/sources/index.ts`, add fixture lines + a test, open a PR. Normalizing to `UsageEvent` is all that matters — aggregation, pricing, and rendering are shared.

## Development

```bash
npm install
npm test                        # type check + unit tests
npm run dev -- report --since 7d --by model
npx tokenpenny doctor           # verify detected sources and parser health
```

## 中文说明

**tokenpenny** 是一个本地优先的 AI 编程 Agent 用量/成本统计 CLI：

- **为什么**：编程 Agent 的会话日志本来就写在本地磁盘上，却没有一个工具能跨 Agent 把这些账算清楚——ccusage 只管 Claude Code，各家实时监控也各管各的。
- **怎么用**：`npx tokenpenny` 一条命令，按项目/天/模型/会话聚合 token 和成本。
- **三大支柱**：① 全家桶适配（Claude Code / Codex / DSH / OpenCode / Gemini CLI）；② 任务级归因（✅ v0.2 按分支 `--by branch`，✅ v0.3 按 PR `--by pr`，PR 号从本地 git 合并提交中离线解析，`-p` 下钻单项目）；③ 省钱闭环（✅ v0.5 精确定价 + 自定义价格覆盖，✅ v0.6 blocks 计费窗口，✅ v0.7 `watch` 实时面板与 `statusline` 状态栏，✅ v0.10 预算提醒、CSV 导出、状态栏显示当前会话花费）。
- **隐私**：纯本地解析，不需要 API key，没有任何网络请求。

欢迎通过 PR 接入新 Agent——实现 `AgentSource` 接口即可，见上文示例。

## License

MIT
