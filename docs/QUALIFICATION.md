# V9 发布门禁

V9.0 建立可构建、可测试的独立候选；不等同 V9.1 全部集成、V9.2 性能和兼容验收、V9.3 默认发布。

| 门禁 | 最低证据 | 当前原则 |
|---|---|---|
| 新编辑 | 同桌面 IPC，至少 30 次，nearest-rank P95 ≤ 20 秒 | 保留每个样本，不剔除慢样本；冷启动另列 |
| 历史恢复 | 至少 20 次 A→B→A，恢复请求中位数 ≤ 10 秒 | 完整资产及最终产物验证不能省略 |
| 相同源码 | 至少 20 次，中位数 ≤ 5 秒 | GCC/链接/镜像任务为零；不能以组件时间代替 IPC |
| 兼容性 | 至少两台不同 Windows 机器、多工程和库组合 | 单机结果不能填补第二台机器证据 |
| 正确性 | 官方 clean 的 CPP、编译数据库、对象和十个交付文件 | 不只看编译退出码 |
| 生命周期 | 多工程/同工程并发、取消、崩溃、重启、缓存破坏、升级失效 | 失败不授权，未证实退出的工作区不得复用 |
| 回退 | 功能关闭/目标不支持/请求未执行可走 v6；其他错误明确失败 | 未知执行状态不能并发启动另一条构建路径 |
| 可复现性 | 源码版本、环境、完整样本、构建命令、SHA256 清单 | 报告区分集成检查与性能资格批次 |

每次优化提交均回答 Correctness、Task Reduction、Validation Cost、IPC Latency、Regression、Fallback、Reproducibility。回归失败、取消和中断样本也保留；它们是失败率证据，不伪装成成功的延迟数据。

V8-G 的五次最终样本和独立确认批次均保留，不能从其推断 V9 的 P95。当前 T1 范围及尚未覆盖的条件必须随预览和发布文档说明。

跨会话 Core 缓存另用 `runtime/node.exe tests/restart-core-controller.mjs <engine.json> <FQBN>` 验收，分别传入与本机环境匹配的配置和板卡，例如 `arduino:avr:uno`、`esp32:esp32:esp32s3`。脚本在配置文件旁新建独立目录，不使用现有工程缓存。每次启动新控制器和 worker，依次验证拒绝导出、成功导出、新工程复用与相同路径关闭缓存对照、原工程改参重开、强制重编、等长篡改并还原时间戳、关闭缓存。对比同路径的交付文件与递归 Core 对象（AVR 只归一化 GCC 的 LTO 随机标识）。这里的时间包含控制器与 ACK，不包含桌面 UI、串口或上传，也不替代官方 clean 对照和多机 P95。

追加 `--members` 可单测多文件工程，如 `runtime/node.exe tests/restart-core-controller.mjs <engine.json> esp32:esp32:esp32s3 --members`。两个不同工程使用完全相同的主程序与文件名，只改变 Value.h 的数值。必须恢复板卡核心、重新编译 src/Helper.cpp，固件必须随之变化，并与同路径强制重编的全部对象、交付文件一致。ESP32 再添加 src/Extra.h 时必须拒绝复用旧范围。

桌面端 AVR 板卡资料复核：公开源码与本地 SDK 分开存放时，可设置 `CK_AVR_REALITY_ROOT` 为同时包含 scripts/Extract-*Reality.mjs、scripts/Extract-AvrCoreEvidence.mjs 与 packages 的 SDK 目录，未设置则沿用 desktop/。另设 `CK_AVR186_SOURCE_ROOT` 为独立的 1.8.6 SDK 根目录、`CK_AVR_REALITY_OUTPUT` 为实际 Uno 编译记录 JSON 后，运行 avr_core_compatibility 和各板卡 reality 测试。
