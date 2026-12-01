//
//  CameraFrameGeometry.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

/**
 * The width and height of a video frame, in pixels.
 */
type FrameSize = Readonly<{ width: number; height: number }>;

/**
 * Dimensions measured when the first camera frame is drawn.
 */
export interface CameraFrameGeometry {

  /**
   * Capture dimensions originally requested by the SDK.
   */
  readonly initialRequest?: FrameSize;

  /**
   * Capture constraints reported by the browser when the first output frame is drawn.
   */
  readonly requested?: FrameSize;

  /**
   * The decoded camera frame dimensions before processing.
   */
  readonly source: FrameSize;

  /**
   * The dimensions of the centered region sampled from the source frame, rounded to whole pixels.
   */
  readonly crop: FrameSize;

  /**
   * The dimensions of the processed output frame.
   */
  readonly output: FrameSize;
}

/**
 * First-frame measurements associated with processed camera tracks.
 */
export const cameraFrameGeometryByTrack = new WeakMap<MediaStreamTrack, CameraFrameGeometry>();
