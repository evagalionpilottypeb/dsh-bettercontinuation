# dsh-bettercontinuation

> 把"我 22:40 再来查"变成一个真的会发生的动作——而且到点之后不停下，接着把活干完。

DeepSeek Harness 插件：**到点阻塞核查 + 回合内续跑**。模型给出预估完成时间（ETA）后，一次阻塞调用把当前回合占住到工作真正结束（最长 3 小时），期间不花 token、不花回合；脚本退出后立刻核查并让模型在**同一个回合里**继续干活，而不是把回合交回去等一个迟到的通知。

```
continuation_wait(note="aria2 下载数据集", minutes=25, file="D:\\data\\x.tar", target_bytes=8589934592)
   ↓  Python 脚本 sleep 到 25 分钟（期间每 1 秒轮询文件大小）
   ↓  文件先到 8 GiB → 提前退出
   ↓  观测速率说还需 6 分钟 → 自动延长，不打断回合
verdict: done — watched file reached its completion criterion
waited: 31m 12s (check 1/200)
next: The work finished inside this turn. Keep working: do the next step of the task now...
```

## 它解决什么问题

| 现象 | 原因 |
|---|---|
| 模型说"十分钟后我再看"，然后回合结束，二十分钟后也没人看 | 回合结束后没有任何东西在 ETA 时刻唤醒会话 |
| 想用 `Start-Sleep` 占住回合，结果它超时后被提升为后台任务，还是没人看 | 前台命令到达超时会被 `promoteOnTimeout` 转成后台 job |
| 每次核查都要一次模型回合，长任务烧掉几十轮 | 工具返回即交回回合，模型必须重新决策一次 |
| 下载比预估慢，ETA 悄悄漂移 | 没有人拿观测速率去修正它 |
| 跑完很久才被处理，或者人得一直盯着 | 完成通知只在**完成时**到，完成前的长窗口无人值守 |

本插件的答案：**别结束回合，别被动等通知；写个 sleep 脚本把回合占住，到点自己睁眼，核查完接着干。**

## 机制

`continuation_wait` 做四件事：

1. **生成门控脚本**：一个 Python 脚本（进程内缓存、写到系统临时目录），参数为工作模式、截止时间、监视文件、目标字节、完成正则、停滞阈值。
2. **前台阻塞当前回合**：脚本作为子进程运行，内部 `time.sleep` 到分段截止时间，同时每秒轮询：
   - `size`：文件达到 `target_bytes` → 提前退出
   - `match`：文件尾部（最近 64 KiB）命中正则 → 提前退出
   - `stall`：观测值连续 `stallMinutes` 没变化 → 提前退出
   - `timeout`：本段到点，正常退出
3. **回合内继续推进**：脚本退出**不等于**把回合交回模型。插件立刻重采快照并自行决定：
   - 完成/失败 → 结束等待，返回"继续干活"的结论（同一回合）
   - 还在跑且观测速率证明预算内能完成 → **自动延长**并继续睡，不打断回合
   - 观测值冻结但没超过宽限 → 再给一个窗口（`stallGrace`，默认 1 次）
   - 到总预算、静默时段、用户取消、门控无法运行 → 才真正交回回合
4. **快照汇报**：job 状态与最后一行输出、文件大小与百分比、速率与速率外推 ETA、与你声明 ETA 的偏差。

因为睡眠发生在子进程里，**睡眠期间不消耗任何 token、不消耗任何模型回合**，所以单次调用上限给到 **3 小时**（`maxWaitMinutes`）。门控本身没有宿主超时：DSH 的超时策略只对声明了 `timeoutMs` 的工具生效，本插件不声明。

没有文件可读、只能看 job 时，脚本只负责睡眠，宿主按 `sliceMinutes`（默认 5 分钟）分片重读 job 注册表，仍然在一个回合内完成。

没装 Python 时退回宿主计时器：回合依然被占住，但睡眠期间无法监视文件。

## 工具

| 工具 | 作用 |
|---|---|
| `continuation_wait` | 占住回合直到完成/失败/停滞/预算/静默/取消，返回快照与下一步。**主力**。 |
| `continuation_check` | 立即快照，不阻塞。 |
| `continuation_plan` | `set` 登记计划（ETA + 判据 + 总预算）、`list`、`cancel`、`stats`（ETA 校准）。 |

`continuation_wait` 主要参数：

| 参数 | 说明 |
|---|---|
| `note` | 你在等什么（同一 note 复用同一计划，检查次数与校准样本累积在它上面） |
| `minutes` / `until` | ETA：分钟数，或 `22:40`、`+90m`、ISO。刚刚过去的钟点按"已逾期"处理，不会跳到明天 |
| `job` | 后台 job id，逗号分隔；省略则看本会话所有活跃 job |
| `file` + `target_bytes` | 完成判据，可让等待提前返回 |
| `match` | 日志尾部命中正则即完成，例如 `Download complete` |
| `success` | `auto`（默认，任一来源证明完成即算完成）/ `job` / `file` / `match` / `manual` |
| `kind` | `download` / `build` / `subagent` / `generic`，用于 ETA 校准分桶 |
| `max_minutes` | 这份工作的总预算；不填就用 `maxWaitMinutes`（默认 180） |

返回的 `verdict`：

| verdict | 含义 | 该做什么 |
|---|---|---|
| `done` | 完成判据满足 | **同一回合继续任务**，不要结束回合 |
| `failed` | 被监视的 job 失败/被杀 | 读输出，同一回合修/重试 |
| `stalled` | 宽限窗口内仍无进展 | 停止等待，检查进程/网络 |
| `running` / `eta-reached` | 预算用尽 / ETA 已过仍未完成 | 明确给出新时间点，再决定是否再等 |
| `quiet-hours` | 落在免打扰时段 | 窗口结束前不可能有进展 |
| `cancelled` | 等待被打断 | 需要的话重新发起 |

## 安装

```sh
dsh plugin --profile web add https://github.com/evagalionpilottypeb/dsh-bettercontinuation
# 或从本地目录
dsh plugin --profile web add D:\path\to\dsh-bettercontinuation
```

安装会应用包内 `cordis.patch.yml`（插入一行 host 插件）。**重启 DSH** 后生效。开发期可以不改 profile：

```sh
dsh web --patch D:\path\to\dsh-bettercontinuation\cordis.patch.yml
```

## 配置

```yaml
- insert:
    - id: dsh-bettercontinuation
      name: 'dsh-bettercontinuation'
      config:
        quietHours: '23:55-07:30'
        maxWaitMinutes: 180
```

| 键 | 默认 | 说明 |
|---|---|---|
| `maxWaitMinutes` | `180` | 单次调用最多占住多久。睡眠不花 token，可以给足 |
| `segmentMinutes` | `30` | 一段睡眠最长多久，之后重采一次快照（用于速率外推与延长） |
| `defaultEtaMinutes` | `10` | 既没给 ETA、也没给完成判据时的默认占住时长 |
| `pollSeconds` | `2` | 脚本与宿主的轮询间隔 |
| `stallMinutes` | `5` | 观测值多久不动判定为停滞 |
| `stallGrace` | `1` | 停滞宽限：容忍几次冻结窗口后才汇报 |
| `missingFileMinutes` | `2` | 监视的文件超过这么久仍不存在就结束等待并报告（0 关闭） |
| `sliceMinutes` | `5` | 只有 job 可看时，多久重读一次注册表 |
| `quietHours` | 关闭 | `HH:MM-HH:MM` 本地时间；落在窗口内的等待/唤醒顺延到窗口结束 |
| `autoGuard` | `true` | 回合结束时仍有活跃 job 且无等待在跑 → 武装一次到点唤醒 |
| `guardMinutes` | `10` | 兜底唤醒首次延迟 |
| `maxGuardChecks` | `6` | 一条兜底链最多唤醒次数 |
| `guardBackoff` | `1.4` | 兜底链退避倍数 |
| `maxChecks` | `200` | 单计划检查次数上限 |
| `calibration` | `true` | 记录 ETA 估计与实际耗时样本 |
| `stateFile` | `<DSH_HOME>/data/dsh-bettercontinuation/state.json` | 状态文件覆盖 |
| `verbose` | `false` | 每次门控/唤醒的诊断日志 |

## 省轮数、省 token、省盯岗

| 手段 | 省掉什么 |
|---|---|
| 单次调用最长 3 小时 | 一个长任务只占**一个**模型回合，而不是每 10 分钟一轮 |
| 脚本内 sleep | 等待期间 0 token（不产生任何 LLM 调用） |
| 完成即退出 | 不等满 ETA，下载一好就返回，省掉尾部空等 |
| 速率外推自动延长 | 预估偏短时不返回、不再决策，直接续到真实完成时间 |
| 停滞宽限 | 一次网络抖动不再把回合交回去问模型"要不要继续" |
| 只有 job 时分片重读 | 不需要为此另起一个后台轮询 job |
| 静默时段顺延 | 夜间断网时不空转唤醒，早上窗口一开就补上 |
| 兜底 guard | 模型忘了 arm 时也有人接手，不用人盯 |
| ETA 校准 | 下次估时直接乘历史倍数，减少"估短→超时→再来一轮"的循环 |
| 紧凑快照 | 只回状态尾行 + 速率 + 偏差，不需要模型再调一堆工具拼状态 |

还有一件**故意不做**的事：插件不会替模型猜"完成之后该干什么"。它只保证回合不提前结束、状态准确、下一步指令明确——真正的业务动作仍由模型在同一回合里执行。

## 兜底 guard（回合已经结束时）

`continuation_wait` 是主动路径；guard 是安全网。当回合停止时如果：

- 本会话还有 `running` / `stopping` 的后台 job，
- 没有任何进行中的等待或已登记的计划，
- inbox 里也没有排队的工作，
- 且不是 subagent 会话、当前不在静默时段，

插件武装一次到点唤醒：时间到了用 `followup` 唤醒会话（开启新回合），附上快照与指示；未完成则按退避再武装，最多 `maxGuardChecks` 次。job 结束或停滞时链退休。唤醒会消耗模型回合，所以它只做兜底。

## ETA 校准

计划完成时记录"声明估计 vs 实际耗时"。`continuation_plan` 的 `action=stats` 返回中位倍数：

```
calibration: 7 samples, factor x1.62
  Your ETAs have recently run x1.62 longer than declared; multiply the next estimate by about 1.62 and say the new time out loud.
```

## 与 `schedule` 的关系

| | `schedule` | `dsh-bettercontinuation` |
|---|---|---|
| 用途 | 长期定时提醒（每天/每周/cron） | 单次工作的到点核查与回合内续跑 |
| 触发 | 定时投递消息，开启新回合 | 阻塞当前回合，或兜底唤醒同一会话 |
| 时间来源 | 用户给的规则 | 模型给的 ETA + 观测速率外推 |
| 花费 | 每次投递一个回合 | 阻塞期间 0 token |

## 状态与持久化

`<DSH_HOME>/data/dsh-bettercontinuation/state.json`（默认 `~/.dsh/data/...`）：`plans` / `guards` / `samples`。写入是原子替换，读取容错：损坏或字段非法时降级为空状态，不会阻塞插件加载。

## 开发

本包把 `@deepseek-ai/*` 当作宿主提供的 peer，`npm install` 不会安装它们。构建与测试前先把 DSH 检出链接进来：

```sh
node scripts/link-dsh.mjs E:\deepseek-harness   # 在 node_modules 下建立 junction
npm run verify                                  # typecheck + build + test + 包解析检查
```

## 验证

```sh
npm run build      # tsc → lib/
npm test           # 42 个测试
npm run verify     # typecheck + build + test + 包解析检查
```

测试覆盖：ETA 解析（分钟、`+90m`、`HH:MM`、逾期、ISO）、静默窗口跨零点、完成/失败/停滞判定、**停滞宽限**、**速率外推延长**、**预算终止**、guard 唤醒与退休、计划管理、校准、状态容错，以及**真实 Python 门控**（阻塞到点/达标提前退出/停滞退出/取消杀进程）与**端到端**（后台写入的文件、`Download complete` 日志行）。

真实装载管线验证：

```sh
dsh --profile web --dump-config --patch ./cordis.patch.yml   # 退出码 0，解析出本插件的行
```

## 已知限制

- **没有 Python 时**：退回宿主计时器，回合仍被占住，但睡眠期间无法监视文件。
- **只有 job 可看时**：分片粒度 `sliceMinutes` 决定了 job 结束被看见的最长延迟；把 `file` 交给等待可以做到秒级。
- **3 小时是上限不是承诺**：宿主重启会让门控进程消失（guard 记录持久化，重启后补投一次）。
- **静默推迟仍靠模型**：ETA 过了仍未完成时工具会给出新时间点，但"真的说出口"取决于模型照做（提示词已强制）。
- **guard 会花 token**：它是安全网，不是主路径。
- 不替代工具自身的超时策略；`max_minutes` 只约束本插件。

## 许可

MIT
