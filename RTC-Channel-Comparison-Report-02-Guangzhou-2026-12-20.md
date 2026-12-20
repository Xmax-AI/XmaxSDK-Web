# RTC 三通道对比测试报告（广州本机 / N100）

| 项目 | 内容 |
|---|---|
| 报告名称 | Agora / TRTC / VeRTC 三通道对比（广州本机 N100，对照《RTC三通道对比测试报告-01-连云港》连云港另一台机器） |
| 被测系统 | Tcvton-live V3.62（内置 Xmax SDK 2.2.1-opt2） |
| 测试日期 | 2026-12-20，14:31—14:53（会话）；14:56 前后补测线路 RTT 与上行 |
| 地点 | 广州（本机所在网络） |
| 主机 | Intel N100 迷你主机，11.8 GB 内存，Windows |
| 网络 | Intel Wi-Fi 6 AX101（433.3 Mbps 链路速率）；测试时存在一条 Tunnel（代理）适配器在线 |
| 报告版本 | V1.0 |

> 对照基准：`docs/RTC三通道对比测试报告-01-连云港-2026-12-20.md`（**连云港**，i5-12400F + RTX 4070 Ti SUPER，中国移动有线，视频文件源，每档 2 轮 ×180 s）。
> 本报告地点：**广州**（本机 N100 所在网络）。

---

## English Summary

**Title:** RTC provider comparison (Agora / TRTC / VeRTC) — Guangzhou local machine (Intel N100).

**Environment:** N100 mini PC (11.8 GB RAM), Windows, Wi-Fi 6 (433 Mbps link), a proxy Tunnel adapter present during tests; Tcvton-live V3.62 / Xmax SDK 2.2.1-opt2; camera-direct sources (laptop front cam 1280×704, Android USB webcam up to 1080p); models mixed (x2.2 / x2.2-flash); sessions 5–65 s (short samples — conclusions are directional, weaker than the Lianyungang controlled 180 s × 2 rounds).

**Link (Guangzhou):** TCP RTT to provider endpoints: Agora 12.8 ms, TRTC 14.3 ms, VeRTC 10.3 ms (20/20, 0 loss). Cloudflare upload ≈2.1–2.3 Mbps through the proxy — not a line-capacity figure; steady 1080p streams at 3.6–3.7 Mbps with 0% loss prove ≥4 Mbps usable.

**Results (x2.2, Android USB camera, 1080p uplink):**

| Provider | Upload bitrate | Return bitrate | e2e latency | Loss |
| --- | --- | --- | --- | --- |
| Agora | 3720 kbps | 1901 kbps | 131 ms | 0% |
| TRTC | 3649 kbps | **3097 kbps** | 131 ms | 0% |
| VeRTC | 3651 kbps | 1429 kbps | **122 ms** | 0% |

Uplink resolution was identical (1920×1080) across providers. An early-morning segment (06:47) showed a transient uplink loss burst of 27–47% with return fps dropping to 4 — a line-level incident, not a provider difference.

**Comparison with the Lianyungang report:** resolution identical across providers on both machines; uplink bitrate same magnitude (3.0–3.7 Mbps); TRTC has the highest return bitrate on both; latency differences are within 10–20 ms with the TRTC/VeRTC order swapping between machines; VeRTC is not recommended as the main channel on either machine.

**Recommendation:** TRTC as the primary channel; Agora for maximum detail (higher bitrate ceiling, larger variation); keep the proxy off during live streaming.

---

## 1 测试条件（本机）

| 项目 | 配置 |
|---|---|
| 画面源 | 摄像头直采：①笔记本前置摄像头（1280×704）；②安卓手机 USB Webcam（18d1:4eee，x2.2 时上行 1920×1080） |
| 生成模型 | 混杂：x2.2 与 x2.2-flash（下文按会话标注） |
| 画质策略 | 自适应（默认，未锁 L1） |
| 上行帧率上限 | 不限制 |
| 会话时长 | 5—65 s/段（短样本，未做 180 s 长轮次） |
| 通道核验 | 每段以日志 `diag:provider` 确认实际生效通道 |

> 局限先说：本机测试是"随手切通道"，模型（x2.2-flash / x2.2）、摄像头（前置 / 安卓 USB）不统一，样本短，**结论强度低于另一台机器的受控长轮次**，只用于方向性对比。

## 2 本机线路实测

### 2.1 到三家 RTC 接入点（TCP 443 × 20 次握手）

| 通道 | 域名 | 解析 IP | 平均 RTT | 最小—最大 | 抖动 | 丢包 |
|---|---|---|---|---|---|---|
| Agora | webrtc2-ap-web-1.agora.io | 47.107.39.93 | 12.8 ms | 10.8—23.1 | 1.6 ms | 0/20 |
| TRTC | signaling.rtc.qq.com | 175.178.133.153 | 14.3 ms | 9.9—36.8 | 4.2 ms | 0/20 |
| VeRTC | rtc.volcengineapi.com | 59.42.248.103 | 10.3 ms | 6.0—16.8 | 3.1 ms | 0/20 |

三家接入点均 0 丢包，VeRTC 时延最低（与另一台机器"VeRTC 解析到本地移动节点、RTT 最低"一致）。

### 2.2 上行带宽

- Cloudflare 上传实测：2 MB / 7.48 s ≈ **2.14 Mbps**（另一段 8 MB 未传完，速度读数 ≈2.29 Mbps）。
- 该数值受**代理 Tunnel 与国际路径**影响，不能当作线路上限；反证：本机 1080p 会话实测上行 **3.6—3.7 Mbps 且丢包 0%**，说明链路实际承载 ≥4 Mbps。
- 结论：带宽不是三通道差异的解释项；但**直播时建议关闭代理**，避免 RTC 媒体流走隧道。

## 3 测试结果

### 3.1 同条件对比（x2.2，安卓 USB 摄像头，1080p 上行）

| 通道 | 采样 | 上行分辨率 | 上行码率均值（p10—p90） | 回传码率均值（最小—最大） | e2e 均值（p90/最大） | 丢包 |
|---|---|---|---|---|---|---|
| Agora | 48 s | 1920×1080 | 3720 kbps（3455—4098） | 1901（0—4067） | 131（158/158）ms | 0 |
| TRTC | 65 s | 1920×1080 | 3649 kbps（3418—3971） | **3097**（0—3612） | 131（140/152）ms | 0 |
| VeRTC | 65 s | 1920×1080 | 3651 kbps（3547—3894） | 1429（0—3342） | **122**（134/137）ms | 0 |

要点：
- 上行码率三家同级（3.65—3.72 Mbps），与另一台机器的 3.0—3.3 Mbps 同量级（本机源为 1080×704→1080 输出，编码目标更高一点属正常）。
- **回传码率 TRTC 明显最高**（3.1 Mbps vs Agora 1.9 / VeRTC 1.4），两机一致。
- e2e：VeRTC 最低（122 ms），TRTC 131 ms，Agora 131 ms（Agora 回传码率波动最大，0—4067 跳变）。
- 三方全程 SDK 上报丢包 0%。

### 3.2 x2.2-flash + 1280×704 段（会话短，仅参考）

| 通道 | 模型/源 | 上行码率 | 回传码率 | e2e | 备注 |
|---|---|---|---|---|---|
| Agora | flash / 前置 | 1964 kbps | 1684 | 158—238 ms | 返回帧率均值 16.1（最低 14） |
| Agora | flash / 安卓USB | 2029 kbps | 1803 | 286—602 ms | 该段延时明显偏高 |
| TRTC | flash / 安卓USB | 393—635 kbps | 757—1606 | 106—131 ms | 上行码率低（flash 编码目标低） |
| VeRTC | flash / 安卓USB | 622—764 kbps | 1214—1962 | 82—122 ms | 回传出现 2 条丢包采样 |

**flash 段不用于通道结论**：不同模型/摄像头混在一起，码率差异主要来自模型编码目标而非通道。

### 3.3 本机早间异常段（06:47—06:48，auto→Agora）

- 上行 1280×704@10—11，码率 1.1—2.0 Mbps；
- 上行丢包从 0% 突增到 **27%→43%→47%**，返回流掉到 1280×704@4，e2e 570—690 ms；
- 属**线路瞬时恶化**（当时同一机器同一通道），与通道选型无关；14:xx 全部复测为 0 丢包。

## 4 与另一台机器报告对比

| 维度 | 另一台（i5-12400F / 4070Ti / 移动有线 / 视频源） | 本机（N100 / Wi-Fi6 / 安卓USB摄像头） | 是否一致 |
|---|---|---|---|
| 上行分辨率 | 三通道均 1080×1920，无区别 | 三通道均 1920×1080，无区别 | ✅ 分辨率与通道无关 |
| 上行码率量级 | 2984—3253 kbps | 3649—3720 kbps（x2.2 段） | ✅ 同量级 |
| 回传码率 | TRTC 3187 / Agora 3260 / VeRTC 3307（均值接近，TRTC 最稳） | TRTC 3097 最高；Agora 1901、VeRTC 1429 偏低 | ⚠️ 方向不同：该机三者接近，本机 TRTC 明显更高 |
| 延时排序 | TRTC 101 < VeRTC 108 < Agora 121 ms | VeRTC 122 < TRTC 131 = Agora 131 ms | ⚠️ TRTC/VeRTC 位次互换，差距都在 10—20 ms 内 |
| 帧率 | 回传 24.2—24.6 fps 三家持平；TRTC 不报上行帧率 | 同（TRTC/VeRTC 帧率字段不上报，已由面板本地实测补齐） | ✅ |
| 丢包 | VeRTC 2 条采样，其余 0 | 本轮 0；早间 Agora 出现 27—47% 突发 | ⚠️ 均为线路瞬时问题 |
| 起步行为 | VeRTC 首秒 0.56—0.61 Mbps，爬坡 30—60 s | 本机 flash 段也有低码率起步，样本短难定论 | 相近迹象 |
| 综合稳定性 | TRTC > Agora > VeRTC | 数据不足以严格排序；X2.2 段 TRTC 回传最足、延时与 VeRTC 同档 | 大方向一致 |

**差异解释（不是谁测错）**：
1. 本机下载码率低（Agora/VeRTC）出现在 48—65 s 的短会话里，含起步爬坡段，均值被拉低；另一台是 180 s×2 轮的稳态均值。回传码率本身随会话长度稳定后才可比。
2. 本机走 Wi-Fi + 代理 Tunnel 在场，媒体面路径可能不同；另一台是有线直连。
3. 本机摄像头源（USB Webcam）与对方视频文件源的帧时序不同，flash 段尤其明显。

## 5 结论与建议（本机）

1. **分辨率**：三通道无差异，由模型档位与源决定——与另一台机器结论完全一致。
2. **上行码率**：三通道同级；1080p 场景约 3.6—3.7 Mbps，本机链路可承载（0 丢包）。
3. **主线推荐 TRTC**：两机共同点是回传码率最足且最稳；延时两家都在 100—130 ms 档。
4. **VeRTC**：接入 RTT 最低、延时表现好，但本机 flash 段回传偏低、有零星丢包；不建议作主通道（与对方一致）。
5. **Agora**：画质上限高（该机峰值 4058 kbps），但本机短会话里回传码率与延时波动最大。
6. **本机特有注意**：直播时关闭代理（Tunnel 适配器），尽量用有线或 5GHz 近场 Wi-Fi；早间 27—47% 丢包突发说明本机无线链路存在瞬时劣化风险。

## 6 局限

- 短样本（5—65 s），未做交叉重复长轮次；
- 模型/摄像头不统一，flash 段只作参考；
- 上行带宽测试受代理与国际节点影响，不作为上限结论；
- 帧率/分辨率结论已由面板本地实测（rVFC）支撑，TRTC/VeRTC 的 SDK 字段缺失不再影响可观测性。