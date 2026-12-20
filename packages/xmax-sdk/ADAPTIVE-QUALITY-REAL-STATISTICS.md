# Adaptive quality driven by real transport statistics / 自适应画质改为真实传输统计驱动

## Problem / 问题

1. **Initial level L2 caps a fresh session at 24 fps.** `INITIAL_QUALITY_LEVEL = 2`; L2's frame-rate ceiling is 24 fps, so every new session starts below 30 fps before any measurement exists.
   （初始档 L2 的帧率上限是 24fps，新会话一律从低帧率起步。）
2. **Quality history holds a level for one hour.** After one bad stretch, a session stays one tier low for up to 60 minutes even if the network recovered.
   （历史记忆 1 小时，掉档后恢复太慢。）
3. **Adaptation follows the provider's network-quality rating, not measured transport.** Ratings diverge from actual send/render statistics across Agora / TRTC / VeRTC — e.g. TRTC does not report `sendFrameRate` at all, VeRTC reports `renderFrameRate` as `?` and downlink resolution as `undefined`. Cross-provider behavior is therefore inconsistent and sometimes downgrades healthy streams.
   （升降档看平台评级而非真实发送/渲染统计；三家的字段缺口不一致，导致行为不稳定。）

## Change / 改动

| File | Change |
| --- | --- |
| `Stream/Quality/QualityTiers.ts` | `INITIAL_QUALITY_LEVEL` 2 → 1 (start at L1 / 30 fps ceiling). 初始档改为 L1。 |
| `Stream/Quality/QualityHistory.ts` | Remembered level climbs one tier toward L1 every 60 s instead of expiring after 1 h; invalid/rolled-back entries fall back to the initial level. 历史改为每 60 秒向 L1 回爬一档。 |
| `Core/Realtime/XmaxRealtimeManager.ts` | Derive per-direction health from real statistics (`sendFrameRate/encodeFrameRate`, `bitrateKbps`, `packetLossPercent`, `renderFrameRate/decodeFrameRate`, `endToEndDelayMs`); provider rating kept for UI/logging only. 升降档改为看真实统计，平台评级只保留显示。 |
| `Stream/Quality/QualityPolicy.ts` | Comment clarification only (value unchanged). 仅注释。 |

Classification thresholds (new private helper, original 3-poor/5-good hysteresis untouched) 判定阈值：

| Level | Condition (any) |
| --- | --- |
| bad | loss ≥ 10% or fps < 50% of target or (bitrate < 35% of target and loss ≥ 1%) or e2e ≥ 800 ms |
| poor | loss ≥ 3% or fps < 75% of target or (bitrate < 60% of target and loss ≥ 1%) or e2e ≥ 400 ms |
| excellent | loss < 1% and fps ≥ 90% of target and (bitrate ≥ 50% of target or bitrate = 0) and e2e < 200 ms |
| good | loss < 2% and fps ≥ 80% of target |

A low bitrate without loss (static scene or encoder limit) is intentionally **not** treated as a network fault. 低码率但无丢包不视为网络故障。

## Cross-provider measurements / 三通道实测（two machines, Tcvton-live integration / 两台机器）

| Provider | Upload bitrate (1080p) | Return bitrate | e2e latency | Reported fields 字段缺口 |
| --- | --- | --- | --- | --- |
| Agora | 3.25–3.72 Mbps | 1.90–3.26 Mbps | 121–131 ms | complete 完整 |
| TRTC | 2.98–3.65 Mbps | 3.10–3.26 Mbps | 101–131 ms | no uplink fps 无上行帧率 |
| VeRTC | 2.99–3.65 Mbps | 1.43–3.31 Mbps | 108–122 ms | `render=?`, resolution `undefined` |

Notes / 备注：
- Uplink resolution is identical across providers at equal model/tier; only bitrate dynamics, latency and startup ramp differ. 同档分辨率一致，差异在码率动态、延时与起步。
- Because provider stats are incomplete, the integrating application now measures uplink/downlink fps and resolution locally (rVFC on the shared track / remote video element); this PR keeps SDK behavior robust regardless of which fields a provider reports. 因为字段缺失，集成端已改为本地实测（rVFC），本 PR 使 SDK 自身行为不再依赖平台评级。

## Testing / 验证

- Three providers × multiple ~30–180 s sessions on two machines (N100 mini PC / i5-12400F + RTX 4070 Ti SUPER), 1080p sources, 0% packet loss in steady state.
- After the change, sessions start at L1 (30 fps ceiling), recover one tier per minute after a downgrade, and no longer downgrade on low-bitrate-without-loss scenes.

## Compatibility / 兼容性

- Public API unchanged. 对外 API 不变。
- Behavior defaults change; if maintainers prefer, the initial level and step interval can be exposed as configuration options — happy to adjust. 如更倾向可配置，我们可以把初始档与步长做成配置项。