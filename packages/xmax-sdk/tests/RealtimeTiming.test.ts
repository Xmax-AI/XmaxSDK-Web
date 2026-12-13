import { afterEach, describe, expect, it, vi } from "vitest";
import { RealtimeStartupStage as Stage, RealtimeTiming } from "../src/Service/Realtime/RealtimeTiming";
import { XmaxLogger, XmaxLoggerOption } from "../src/Foundation/Logging/XmaxLogger";
import { XmaxEnvironment } from "../src/Core/XmaxEnvironment";
import { XmaxError, XmaxErrorCode } from "../src/Foundation/Errors/XmaxError";

afterEach(() => {
  XmaxLogger.configure(XmaxLoggerOption.none);
  vi.restoreAllMocks();
});

describe("RealtimeTiming startup stages", () => {
  it("accounts for the whole startup and accumulates repeated stages", () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(now);

    now += 30;
    timing.recordStage(Stage.rtcInitialization);
    now += 60;
    timing.recordStage(Stage.localStreamPreparation);
    now += 20;
    timing.recordStage(Stage.firstFrame);
    expect(listener).toHaveBeenLastCalledWith({ localStreamPreparationMs: 50, rtcInitializationMs: 60 });
    const snapshot = listener.mock.calls.at(-1)![0];
    now += 15;
    timing.complete(timing.attempt, now);
    expect(listener).toHaveBeenLastCalledWith({
      localStreamPreparationMs: 50, rtcInitializationMs: 60, firstFrameMs: 15, totalMs: 125,
    });
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot.firstFrameMs).toBeUndefined();
  });

  it("uses zero first-frame wait if a mounted view submitted a frame before stream readiness", () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(now);
    timing.recordStage(Stage.remoteStreamWait);
    now = 150;
    timing.recordStage(Stage.firstFrame);
    timing.complete(timing.attempt, 130);
    expect(listener).toHaveBeenLastCalledWith({
      localStreamPreparationMs: 0, remoteStreamWaitMs: 50, firstFrameMs: 0, totalMs: 50,
    });
  });

  it("ignores first-frame completions from cancelled and previous attempts", () => {
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(performance.now());
    const stale = timing.attempt;
    timing.cancel();
    timing.complete(stale, performance.now());
    timing.start(performance.now());
    timing.complete(stale, performance.now());
    expect(listener).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenLastCalledWith({});
  });
});

describe("RealtimeTiming console summary", () => {
  it("logs one localized success summary with measured stages only", () => {
    XmaxLogger.configure(XmaxLoggerOption.performance, XmaxEnvironment.global);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const timing = new RealtimeTiming();
    timing.start(now);
    const attempt = timing.attempt;

    timing.recordStage(Stage.rtcInitialization);
    now += 120;
    timing.recordStage(Stage.startSignalSubmission);
    now += 20;
    timing.recordStage(Stage.remoteStreamWait);
    now += 350;
    timing.recordStage(Stage.firstFrame);
    now += 200;
    timing.complete(attempt, now);
    timing.complete(attempt, now);
    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0]!.at(-1)).toContain([
      "Realtime Generation Startup Timing",
      "├─ Total: 690.0 ms",
      "├─ Local Stream Preparation: 0.0 ms",
      "├─ RTC Initialization: 120.0 ms",
      "├─ Start Signal Submission: 20.0 ms",
      "├─ Remote Stream Subscription: 350.0 ms",
      "└─ Remote Stream Readiness: 200.0 ms",
    ].join("\n"));
  });

  it("records the active stage and error for a failed attempt", () => {
    XmaxLogger.configure(XmaxLoggerOption.performance);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(now);
    timing.recordStage(Stage.roomJoin);
    now = 250;
    const error = new XmaxError(XmaxErrorCode.rtcError, "Join failed");
    timing.fail(error);
    timing.fail(error);
    expect(listener).toHaveBeenLastCalledWith({ localStreamPreparationMs: 0, rtcJoinMs: 250, totalMs: 250 });
    expect(info).toHaveBeenCalledOnce();
    expect(info.mock.calls[0]!.at(-1)).toContain([
      "实时生成启动未完成耗时",
      "├─ 已耗时：250.0 ms",
      "├─ 停留阶段：RTC 入房",
      "├─ 准备本地流：0.0 ms",
      "├─ RTC 入房：250.0 ms",
      "└─ 失败原因：RTC_ERROR Join failed",
    ].join("\n"));
  });

  it.each([XmaxLoggerOption.none, XmaxLoggerOption.business])("publishes snapshots when performance logging is disabled (%s)", options => {
    XmaxLogger.configure(options);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(performance.now());
    timing.recordStage(Stage.firstFrame);
    timing.complete(timing.attempt, performance.now());
    expect(listener).toHaveBeenLastCalledWith({
      localStreamPreparationMs: expect.any(Number), firstFrameMs: expect.any(Number), totalMs: expect.any(Number),
    });
    expect(info).not.toHaveBeenCalled();
  });

  it("retains completed stages after cancellation without logging a failure", () => {
    XmaxLogger.configure(XmaxLoggerOption.performance);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const timing = new RealtimeTiming();
    const listener = vi.fn();
    timing.setListener(listener);
    timing.start(performance.now());
    timing.recordStage(Stage.roomJoin);
    timing.fail(new XmaxError(XmaxErrorCode.cancelled, "Cancelled"));
    expect(listener).toHaveBeenLastCalledWith({ localStreamPreparationMs: expect.any(Number) });
    expect(info).not.toHaveBeenCalled();
  });
});
