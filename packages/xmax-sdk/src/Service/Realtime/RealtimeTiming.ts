//
//  RealtimeTiming.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import { XmaxError, XmaxErrorCode } from "../../Foundation/Errors/XmaxError";
import { XmaxLogger, XmaxLoggerOption } from "../../Foundation/Logging/XmaxLogger";
import type {
  RealtimeTiming as RealtimeTimingSnapshot,
  RealtimeTimingListener,
} from "./RealtimeTimingSnapshot";

/**
 * The startup stages and their corresponding statistics fields.
 */
export enum RealtimeStartupStage {

  /**
   * Waits for a preceding startup request to finish cleaning up.
   */
  previousCleanup = "previousCleanupMs",

  /**
   * Creates the service session and obtains RTC credentials.
   */
  sessionCreation = "sessionMs",

  /**
   * Loads and initializes the RTC adapter.
   */
  rtcInitialization = "rtcInitializationMs",

  /**
   * Prepares media, encoding, and generation settings.
   */
  localStreamPreparation = "localStreamPreparationMs",

  /**
   * Joins the RTC room.
   */
  roomJoin = "rtcJoinMs",

  /**
   * Publishes the prepared local tracks.
   */
  publication = "publishMs",

  /**
   * Submits the generation start command.
   */
  startSignalSubmission = "startSignalSubmissionMs",

  /**
   * Waits for the remote video subscription to be bound.
   */
  remoteStreamWait = "remoteStreamWaitMs",

  /**
   * Waits for the required result tracks to become ready.
   */
  firstFrame = "firstFrameMs",
}

/**
 * The localized names used in startup performance logs.
 */
const stageLabels: Record<RealtimeStartupStage, readonly [string, string]> = {
  [RealtimeStartupStage.previousCleanup]: ["等待上一轮清理", "Previous Request Cleanup"],
  [RealtimeStartupStage.sessionCreation]: ["创建会话", "Session Creation"],
  [RealtimeStartupStage.rtcInitialization]: ["初始化 RTC", "RTC Initialization"],
  [RealtimeStartupStage.localStreamPreparation]: ["准备本地流", "Local Stream Preparation"],
  [RealtimeStartupStage.roomJoin]: ["RTC 入房", "RTC Room Join"],
  [RealtimeStartupStage.publication]: ["发布本地流", "Local Stream Publication"],
  [RealtimeStartupStage.startSignalSubmission]: ["提交开始信令", "Start Signal Submission"],
  [RealtimeStartupStage.remoteStreamWait]: ["订阅远端流", "Remote Stream Subscription"],
  [RealtimeStartupStage.firstFrame]: ["等待远端流就绪", "Remote Stream Readiness"],
};

/**
 * Records consecutive stages and reports the outcome of a generation startup.
 *
 * @internal
 */
export class RealtimeTiming {

  /**
   * The most recent immutable timing snapshot.
   */
  private snapshot: RealtimeTimingSnapshot = Object.freeze({});

  /**
   * The app's startup timing listener.
   */
  private listener?: RealtimeTimingListener;

  /**
   * The revision used to reject first-frame callbacks from previous attempts.
   */
  private sequence = 0;

  /**
   * The current stage, which is cleared when the attempt stops.
   */
  private activeStage?: RealtimeStartupStage;

  /**
   * The request's origin on the monotonic clock, in milliseconds.
   */
  private startedAt = 0;

  /**
   * The current stage's origin on the monotonic clock, in milliseconds.
   */
  private stageStartedAt = 0;

  /**
   * The identity of the active startup attempt.
   */
  get attempt(): number | undefined {
    return this.activeStage === undefined ? undefined : this.sequence;
  }

  /**
   * Sets the listener and immediately replays the snapshot.
   *
   * @param listener - The observer, or undefined to remove it.
   */
  setListener(
    listener?: RealtimeTimingListener
  ): void {
    this.listener = listener;
    this.notify();
  }

  /**
   * Starts a timeline at the generation request's entry point.
   *
   * @param startedAt - The request's timestamp in milliseconds on the performance clock.
   */
  start(
    startedAt: number
  ): void {
    this.sequence += 1;
    this.activeStage = RealtimeStartupStage.localStreamPreparation;
    this.stageStartedAt = startedAt;
    this.startedAt = startedAt;
    this.snapshot = Object.freeze({});
    this.notify();
  }

  /**
   * Ends the previous stage and begins the next at the same timestamp.
   *
   * @param stage - The next stage to measure.
   */
  recordStage(
    stage: RealtimeStartupStage
  ): void {
    if (this.activeStage === undefined || stage === this.activeStage) {
      return;
    }

    const now = performance.now();
    this.accumulate(
      this.activeStage,
      now
    );
    this.activeStage = stage;
    this.stageStartedAt = now;
    this.notify();
  }

  /**
   * Completes the active attempt when RTC confirms the result stream.
   *
   * @param attempt - The identity captured when the task started.
   * @param firstFrameAt - The media readiness timestamp on the performance clock.
   */
  complete(
    attempt: number | undefined,
    firstFrameAt: number
  ): void {
    if (attempt !== undefined && attempt === this.attempt) {
      this.finish(
        undefined,
        Math.max(firstFrameAt, this.stageStartedAt)
      );
    }
  }

  /**
   * Captures the last stage and elapsed time when the lifecycle reports startup failure.
   *
   * @param error - The failure that ended startup.
   */
  fail(
    error: XmaxError
  ): void {
    if (error.code === XmaxErrorCode.cancelled) {
      this.cancel();
      return;
    }
    this.finish(error);
  }

  /**
   * Cancels the current timeline and retains completed stages for inspection.
   */
  cancel(): void {
    this.activeStage = undefined;
  }

  /**
   * Clears the timing from an obsolete local media source.
   */
  reset(): void {
    this.cancel();
    if (Object.keys(this.snapshot).length > 0) {
      this.snapshot = Object.freeze({});
      this.notify();
    }
  }

  /**
   * Records the last stage, freezes the total, and outputs the timing summary.
   */
  private finish(
    error?: XmaxError,
    now = performance.now()
  ): void {
    const stage = this.activeStage;
    if (stage === undefined) {
      return;
    }

    this.accumulate(
      stage,
      now
    );
    const snapshot = Object.freeze({
      ...this.snapshot,
      totalMs: now - this.startedAt,
    });
    this.snapshot = snapshot;
    this.activeStage = undefined;

    XmaxLogger.timing.info(
      () => this.format(
        snapshot,
        error,
        stage
      ),
      XmaxLoggerOption.performance
    );
    this.notify();
  }

  /**
   * Adds elapsed time to the stage's previous visits.
   */
  private accumulate(
    stage: RealtimeStartupStage,
    now: number
  ): void {
    this.snapshot = Object.freeze({
      ...this.snapshot,
      [stage]: (this.snapshot[stage] ?? 0) + (now - this.stageStartedAt),
    });
  }

  /**
   * Formats the elapsed time, measured stages, and any startup failure.
   */
  private format(
    snapshot: RealtimeTimingSnapshot & { readonly totalMs: number },
    error: XmaxError | undefined,
    stage: RealtimeStartupStage
  ): string {
    const title = error
      ? XmaxLogger.localized(
        "实时生成启动未完成耗时",
        "Incomplete Realtime Generation Startup Timing"
      )
      : XmaxLogger.localized(
        "实时生成启动耗时",
        "Realtime Generation Startup Timing"
      );
    const separator = XmaxLogger.localized(
      "：",
      ": "
    );
    const total = error
      ? XmaxLogger.localized(
        "已耗时",
        "Elapsed"
      )
      : XmaxLogger.localized(
        "总耗时",
        "Total"
      );
    const rows = [`${total}${separator}${snapshot.totalMs.toFixed(1)} ms`];

    if (error) {
      const pending = XmaxLogger.localized(
        "停留阶段",
        "Pending Stage"
      );
      rows.push(`${pending}${separator}${XmaxLogger.localized(...stageLabels[stage])}`);
    }
    for (const [key, duration] of Object.entries(snapshot) as [keyof RealtimeTimingSnapshot, number][]) {
      if (key !== "totalMs") {
        rows.push(`${XmaxLogger.localized(...stageLabels[key])}${separator}${duration.toFixed(1)} ms`);
      }
    }
    if (error) {
      const reason = XmaxLogger.localized(
        "失败原因",
        "Failure Reason"
      );
      rows.push(`${reason}${separator}${error.code} ${error.message}`);
    }

    return [title, ...rows.map((row, index) => `${index === rows.length - 1 ? "└─" : "├─"} ${row}`)].join("\n");
  }

  /**
   * Delivers immutable snapshots while isolating synchronous and asynchronous observer failures.
   */
  private notify(): void {
    try {
      void Promise.resolve(this.listener?.(this.snapshot)).catch(() => { });
    } catch {
      // Observer failures do not affect the media lifecycle.
    }
  }
}
