//
//  RealtimeTimingSnapshot.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

/**
 * Startup durations for a generation request, in milliseconds.
 *
 * A stage is undefined until measured. Repeated visits to a stage contribute to its
 * accumulated duration. Creating or previewing a local stream precedes this timeline.
 */
export interface RealtimeTiming {

  /**
   * The time spent waiting for a previous request to finish cleanup, when applicable.
   */
  readonly previousCleanupMs?: number;

  /**
   * The time spent creating the business session.
   */
  readonly sessionMs?: number;

  /**
   * The time spent loading and initializing the RTC adapter.
   */
  readonly rtcInitializationMs?: number;

  /**
   * The time spent preparing local media for publication and configuring generation.
   */
  readonly localStreamPreparationMs?: number;

  /**
   * The time spent in the RTC adapter's room-join call.
   */
  readonly rtcJoinMs?: number;

  /**
   * The time spent publishing local media to the RTC room.
   */
  readonly publishMs?: number;

  /**
   * The time spent submitting the start command through its first successful send.
   */
  readonly startSignalSubmissionMs?: number;

  /**
   * The time from sending the start command until the remote video subscription is bound.
   */
  readonly remoteStreamWaitMs?: number;

  /**
   * The time from binding remote video until the required result tracks are ready.
   */
  readonly firstFrameMs?: number;

  /**
   * The elapsed time from the generation request through result-track readiness or startup failure.
   */
  readonly totalMs?: number;
}

/**
 * Receives the full snapshot when a startup stage completes.
 */
export type RealtimeTimingListener = (
  timing: RealtimeTiming
) => void;
