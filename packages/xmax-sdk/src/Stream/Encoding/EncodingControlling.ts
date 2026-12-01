//
//  EncodingControlling.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import type { RealtimeVideoFormat } from "../../Service/Realtime/RealtimeVideoFormat";

/**
 * RTC video-encoding configuration from realtime formats.
 */
export interface EncodingControlling {

  /**
   * Requests encoding settings from a video format.
   *
   * @throws Rejects for an invalid format or bitrate range, or if the RTC adapter rejects the update.
   */
  configure(
    videoFormat: RealtimeVideoFormat
  ): Promise<void>;

  /**
   * Updates the target frame rate and returns the complete target format with the other resolved
   * settings retained.
   */
  updateFrameRate(
    fps: number
  ): Promise<RealtimeVideoFormat>;
}
