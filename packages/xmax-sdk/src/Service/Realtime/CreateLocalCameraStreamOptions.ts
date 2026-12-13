//
//  CreateLocalCameraStreamOptions.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import type { CameraRotation } from "../../Foundation/Media/Camera/CameraRotation";
import type { RealtimeCamera } from "./RealtimeCamera";
import type { RealtimeCameraFormat } from "./RealtimeCameraFormat";
import type { RealtimeMicrophone } from "./RealtimeMicrophone";
import type { RealtimeVideoFormat } from "./RealtimeVideoFormat";

/**
 * Options for camera capture.
 */
export interface CreateLocalCameraStreamOptions {

  /**
   * The requested output format after camera rotation. XmaxSDK requests the common capture preset
   * closest to this aspect ratio and resolves the output dimensions under the model's limits.
   * Models with fixed output resolutions require one of their supported sizes.
   *
   * A predefined format uses the model's recommended frame rate and encoding settings. Omission
   * uses the model's default target.
   */
  videoFormat?: RealtimeVideoFormat | RealtimeCameraFormat;

  /**
   * The selected camera. Defaults to a front-facing preference.
   */
  camera?: RealtimeCamera;

  /**
   * The microphone used during connection. Defaults to disabled.
   */
  microphone?: RealtimeMicrophone;

  /**
   * The clockwise rotation in degrees. Defaults to zero.
   */
  rotation?: CameraRotation;

  /**
   * Whether to mirror pixels after rotation. Omit to mirror a front camera. When selecting by ID
   * and the facing direction is unknown, the system default camera is mirrored.
   */
  mirror?: boolean;

  /**
   * The additional warmup before publication in milliseconds. Accepts a finite, non-negative value
   * and defaults to zero.
   */
  warmupMs?: number;
}
