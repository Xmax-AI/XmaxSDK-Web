import { RealtimeNetworkQualityLevel } from "@xmaxai/web-sdk";
import type { StatisticsLanguage } from "./statisticsLabels";

const LABELS: Record<StatisticsLanguage, Record<RealtimeNetworkQualityLevel, string>> = {
  "zh-CN": {
    [RealtimeNetworkQualityLevel.unknown]: "未知",
    [RealtimeNetworkQualityLevel.excellent]: "极好",
    [RealtimeNetworkQualityLevel.good]: "良好",
    [RealtimeNetworkQualityLevel.poor]: "一般",
    [RealtimeNetworkQualityLevel.bad]: "差",
    [RealtimeNetworkQualityLevel.veryBad]: "极差",
    [RealtimeNetworkQualityLevel.down]: "断网",
  },
  en: {
    [RealtimeNetworkQualityLevel.unknown]: "Unknown",
    [RealtimeNetworkQualityLevel.excellent]: "Excellent",
    [RealtimeNetworkQualityLevel.good]: "Good",
    [RealtimeNetworkQualityLevel.poor]: "Fair",
    [RealtimeNetworkQualityLevel.bad]: "Poor",
    [RealtimeNetworkQualityLevel.veryBad]: "Very poor",
    [RealtimeNetworkQualityLevel.down]: "Disconnected",
  },
};

export function formatNetworkQuality(quality?: RealtimeNetworkQualityLevel, language: StatisticsLanguage = "zh-CN"): string {
  return quality === undefined ? "—" : LABELS[language][quality] ?? "—";
}
