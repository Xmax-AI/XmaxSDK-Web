import { RtcProvider } from "../src/Foundation/RTC/RtcProvider";
import { RealtimeNetworkQualityLevel } from "../src/Service/Realtime/RealtimeNetworkQuality";
import { describe, expect, it, vi } from "vitest";
import { XmaxError, XmaxErrorCode } from "../src/Foundation/Errors/XmaxError";
import type { RtcEventListener } from "../src/Foundation/RTC/RtcEventListener";
import type { RoomJoinConfiguration } from "../src/Foundation/RTC/RoomJoinConfiguration";
import type { RtcManaging } from "../src/Foundation/RTC/RtcManaging";
import { RealtimeContext } from "../src/Service/Realtime/RealtimeContext";
import { RealtimeSessionConnection } from "../src/Service/Realtime/RealtimeSessionConnection";
import { RealtimeVideoFormat } from "../src/Service/Realtime/RealtimeVideoFormat";
import { RoomController } from "../src/Stream/Room/RoomController";
import { createRoomCommandPeer } from "./RoomCommandPeer";
import { RoomHeartbeat } from "../src/Stream/Room/RoomHeartbeat";
import { StreamController } from "../src/Stream/StreamController";
import type { RemoteStreamBinding } from "../src/Stream/StreamControlling";
import type { VideoEncodingConfiguration } from "../src/Foundation/RTC/VideoEncodingConfiguration";

class RtcManagingStub implements RtcManaging {
  async replaceCameraVideoTrack(): Promise<void> {}
  getRemoteAudioTrack = vi.fn((_userID: string): MediaStreamTrack | undefined => undefined);
  async updateCredentials(): Promise<void> {}
  isInitialized = true;

  // 房间
  joinRoomCalls: RoomJoinConfiguration[] = [];
  leaveRoomCalls = 0;
  failNextJoin?: XmaxError;

  // 发布
  publishLocalVideoCalls = 0;
  unpublishLocalVideoCalls = 0;
  publishLocalAudioCalls = 0;
  unpublishLocalAudioCalls = 0;
  failNextPublishAudio = false;

  // 远端订阅
  subscribeRemoteVideoCalls: Array<[string, boolean]> = [];
  subscribeRemoteAudioCalls: Array<[string, boolean]> = [];
  remoteVideoTrack = { id: "remote-track" } as unknown as MediaStreamTrack;

  // 音量
  volumeCalls: Array<[number, string]> = [];

  // 消息与事件
  sentMessages: string[] = [];
  reply = createRoomCommandPeer(message => this.eventListener?.onCustomMessageReceived("bot001", message));
  failNextSend = false;
  eventListener?: RtcEventListener;

  async initialize(): Promise<void> {}
  async destroy(): Promise<void> {}
  async setExternalMediaTracks(): Promise<void> {}

  encodingConfigurations: VideoEncodingConfiguration[] = [];

  async configureVideoEncoding(
    configuration: VideoEncodingConfiguration,
  ): Promise<void> {
    this.encodingConfigurations.push(configuration);
  }
  async joinRoom(configuration: RoomJoinConfiguration): Promise<void> {
    if (this.failNextJoin) {
      const error = this.failNextJoin;
      this.failNextJoin = undefined;
      throw error;
    }
    this.joinRoomCalls.push(configuration);
  }
  async leaveRoom(): Promise<void> {
    this.leaveRoomCalls += 1;
  }
  async publishLocalVideo(): Promise<void> {
    this.publishLocalVideoCalls += 1;
  }
  async unpublishLocalVideo(): Promise<void> {
    this.unpublishLocalVideoCalls += 1;
  }
  async publishLocalAudio(): Promise<boolean> {
    if (this.failNextPublishAudio) {
      this.failNextPublishAudio = false;
      throw new XmaxError(XmaxErrorCode.mediaError, "microphone busy");
    }
    this.publishLocalAudioCalls += 1;
    return true;
  }
  async unpublishLocalAudio(): Promise<void> {
    this.unpublishLocalAudioCalls += 1;
  }
  async subscribeRemoteVideo(
    userID: string,
    subscribe: boolean,
  ): Promise<MediaStreamTrack | undefined> {
    this.subscribeRemoteVideoCalls.push([userID, subscribe]);
    return subscribe ? this.remoteVideoTrack : undefined;
  }
  async subscribeRemoteAudio(userID: string, subscribe: boolean): Promise<void> {
    this.subscribeRemoteAudioCalls.push([userID, subscribe]);
  }
  supportsRemoteAudioVolumeControl = true;
  setRemoteAudioVolume(volume: number, userID: string): void {
    this.volumeCalls.push([volume, userID]);
  }
  async sendRoomMessage(message: string): Promise<void> {
    if (this.failNextSend) {
      this.failNextSend = false;
      throw new XmaxError(XmaxErrorCode.rtcError, "send failed");
    }
    this.sentMessages.push(message);
    this.reply(message);
  }
  setEventListener(listener?: RtcEventListener): void {
    this.eventListener = listener;
  }
}

class RoomHeartbeatStub extends RoomHeartbeat {
  override start(): void {}
  override stop(): void {}
}

const connection = new RealtimeSessionConnection({
  provider: RtcProvider.trtc,
  roomID: "100000001",
  sdkAppID: "1600126360",
  userID: "rtc-user-001",
  userSig: "sig-v1",
  privateMapKey: "pmk-v1",
  botID: "bot001",
});

const videoFormat = new RealtimeVideoFormat({ width: 832, height: 1472, fps: 30 });
const context = new RealtimeContext({ prompt: "a cat" });
const noopEnsureActive = () => {};

function makeStream() {
  const rtc = new RtcManagingStub();
  const roomController = new RoomController({
    rtcManager: rtc,
    heartbeat: new RoomHeartbeatStub({ rtcManager: rtc }),
  });
  const bindings: Array<RemoteStreamBinding | null> = [];
  const errors: XmaxError[] = [];
  const controller = new StreamController({
    rtcManager: rtc,
    roomController,
    errorListener: (error) => errors.push(error),
    remoteStreamListener: (binding) => bindings.push(binding),
  });
  return { controller, rtc, bindings, errors };
}

function emitRemoteVideo(
  rtc: RtcManagingStub,
  userID: string,
  published: boolean,
): void {
  rtc.eventListener?.onRemoteVideoPublished(userID, published);
}

describe("StreamController", () => {
  it("starts rendering with no ACK and keeps the task active after background retries expire", async () => {
    vi.useFakeTimers();
    const { controller, rtc, errors } = makeStream();
    rtc.reply = () => {};
    try {
      await controller.connect(connection, false, noopEnsureActive);
      const pending = controller.beginGeneration({ taskID: "no-ack", videoFormat, context });
      await vi.advanceTimersByTimeAsync(0);
      emitRemoteVideo(rtc, "bot001", true);
      await pending;
      await vi.advanceTimersByTimeAsync(6000);
      expect(errors).toEqual([]);
      expect(rtc.sentMessages.filter(raw => JSON.parse(raw).event === "start")).toHaveLength(6);
      await controller.updateGeneration({ taskID: "no-ack", videoFormat, context: new RealtimeContext({ prompt: "still running" }) });
      expect(JSON.parse(rtc.sentMessages.at(-1)!).event).toBe("change_condition");
      await controller.disconnect();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      await controller.disconnect();
      vi.useRealTimers();
    }
  });
  it("measures only RTC join before media preparation and publication", async () => {
    const { controller, rtc } = makeStream();
    const events: string[] = [];
    vi.spyOn(rtc, "joinRoom").mockImplementation(async () => { events.push("join"); });
    const beforePublish = vi.fn(async () => { events.push("warmup"); });

    await controller.connect(connection, false, noopEnsureActive, beforePublish, () => {
      events.push("start");
      return () => { events.push("complete"); };
    });

    expect(events).toEqual(["start", "join", "complete", "warmup"]);
    expect(rtc.publishLocalVideoCalls).toBe(1);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    await controller.disconnect();
  });

  it("delegates frame rate changes without recomputing bitrates or sending room signals", async () => {
    const { controller, rtc } = makeStream();
    await controller.updateUplinkVideoFormat(videoFormat);
    const initial = { ...rtc.encodingConfigurations[0]! };
    const result = await controller.updateUplinkFrameRate(24);
    expect(rtc.encodingConfigurations.at(-1)).toEqual({ ...initial, frameRate: 24 });
    expect(result).toMatchObject({ width: videoFormat.width, height: videoFormat.height, fps: 24,
      minimumBitrate: initial.minimumBitrate, maximumBitrate: initial.maximumBitrate });
    expect(rtc.sentMessages).toEqual([]);
    expect(rtc.publishLocalVideoCalls).toBe(0);
  });

  it("does not publish when preparation fails or the connection is cancelled", async () => {
    const { controller, rtc } = makeStream();
    await expect(controller.connect(connection, true, noopEnsureActive, async () => {
      throw new Error("preparation failed");
    })).rejects.toThrow("preparation failed");
    expect(rtc.publishLocalVideoCalls).toBe(0);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    await controller.disconnect();

    let cancelled = false;
    await expect(controller.connect(connection, true, () => {
      if (cancelled) {
        throw new Error("cancelled");
      }
    }, async () => {
      cancelled = true;
    })).rejects.toThrow("cancelled");
    expect(rtc.publishLocalVideoCalls).toBe(0);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    await controller.disconnect();
  });
  it("starts file playback after sending the start signal but before remote confirmation", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, true, noopEnsureActive);
    let sent!: () => void;
    const gate = new Promise<void>(resolve => { sent = resolve; });
    vi.spyOn(rtc, "sendRoomMessage").mockReturnValueOnce(gate);
    const play = vi.fn(async () => {});
    const generating = controller.beginGeneration({ taskID: "file", videoFormat, context, onStartSent: play });
    await Promise.resolve();
    expect(play).not.toHaveBeenCalled();
    sent();
    await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
    expect(rtc.subscribeRemoteVideoCalls).toHaveLength(0);
    const message = JSON.parse(vi.mocked(rtc.sendRoomMessage).mock.calls[0]![0]);
    rtc.eventListener?.onCustomMessageReceived("bot001", JSON.stringify({ event: "xid_ack", xid: message.xid, count: 1 }));
    emitRemoteVideo(rtc, "bot001", true);
    await generating;
    await controller.disconnect();
  });

  it("does not play on send failure, and rejects generation when playback fails", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const play = vi.fn(async () => {});
    rtc.failNextSend = true;
    await expect(controller.beginGeneration({ taskID: "fail-send", videoFormat, context, onStartSent: play })).rejects.toThrow();
    expect(play).not.toHaveBeenCalled();
    play.mockRejectedValueOnce(new XmaxError(XmaxErrorCode.mediaError, "play blocked"));
    await expect(controller.beginGeneration({ taskID: "fail-play", videoFormat, context, onStartSent: play })).rejects.toThrow("play blocked");
    await controller.disconnect();
  });
  it("uses a video published during join without waiting for another publication event", async () => {
    const { controller, rtc, bindings } = makeStream();
    vi.spyOn(rtc, "joinRoom").mockImplementation(async () => { emitRemoteVideo(rtc, "bot001", true); });
    await controller.connect(connection, false, noopEnsureActive);
    await controller.beginGeneration({ taskID: "early-bot", videoFormat, context });
    expect(rtc.subscribeRemoteVideoCalls).toEqual([["bot001", true]]);
    expect(bindings.filter(Boolean)).toHaveLength(1);
    await controller.disconnect();
  });

  it("does not accept a subscription that completes after remote unpublication", async () => {
    const { controller, rtc, bindings } = makeStream();
    let complete!: (track: MediaStreamTrack) => void;
    vi.spyOn(rtc, "subscribeRemoteVideo").mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    await controller.connect(connection, false, noopEnsureActive);
    emitRemoteVideo(rtc, "bot001", true);
    emitRemoteVideo(rtc, "bot001", false);
    complete({ kind: "video" } as MediaStreamTrack);
    await Promise.resolve();
    expect(bindings.filter(Boolean)).toHaveLength(0);
    const generation = controller.beginGeneration({ taskID: "fresh", videoFormat, context });
    emitRemoteVideo(rtc, "bot001", true);
    await generation;
    expect(bindings.filter(Boolean)).toHaveLength(1);
    await controller.disconnect();
  });

  it("waits for an asynchronous start send even if the video is already ready", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    let sent!: () => void;
    vi.spyOn(rtc, "sendRoomMessage").mockReturnValueOnce(new Promise(resolve => { sent = resolve; }));
    let completed = false;
    const generation = controller.beginGeneration({ taskID: "async-start", videoFormat, context }).then(() => { completed = true; });
    emitRemoteVideo(rtc, "bot001", true);
    await Promise.resolve();
    await Promise.resolve();
    expect(completed).toBe(false);
    sent();
    await generation;
    expect(completed).toBe(true);
    await controller.disconnect();
  });
  it("先进入房间，曝光屏障通过后才发布视频和音频", async () => {
    const { controller, rtc } = makeStream();
    let ready!: () => void;
    const gate = new Promise<void>((resolve) => { ready = resolve; });
    const beforePublish = vi.fn(() => gate);
    const pending = controller.connect(connection, true, noopEnsureActive, beforePublish);
    await vi.waitFor(() => expect(beforePublish).toHaveBeenCalledOnce());
    expect(rtc.joinRoomCalls).toHaveLength(1);
    expect(rtc.publishLocalVideoCalls).toBe(0);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    ready();
    await pending;
    expect(rtc.publishLocalVideoCalls).toBe(1);
    expect(rtc.publishLocalAudioCalls).toBe(1);
    await controller.disconnect();
  });

  it("曝光检查失败不会发布任何媒体", async () => {
    const { controller, rtc } = makeStream();
    await expect(controller.connect(connection, true, noopEnsureActive, async () => {
      throw new XmaxError(XmaxErrorCode.mediaError, "sampling failed");
    })).rejects.toMatchObject({ code: XmaxErrorCode.mediaError });
    expect(rtc.publishLocalVideoCalls).toBe(0);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    await controller.disconnect();
  });

  it("曝光等待结束后再次校验租约，避免取消后发布", async () => {
    const { controller, rtc } = makeStream();
    let cancelled = false;
    await expect(controller.connect(connection, true, () => {
      if (cancelled) throw new XmaxError(XmaxErrorCode.cancelled, "cancelled");
    }, async () => { cancelled = true; })).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    expect(rtc.publishLocalVideoCalls).toBe(0);
    expect(rtc.publishLocalAudioCalls).toBe(0);
    await controller.disconnect();
  });

  it("forwards network statistics after publishing without a generated stream and supports unsubscribe", async () => {
    const { controller, rtc } = makeStream();
    const listener = vi.fn();
    const stats = { uplink: RealtimeNetworkQualityLevel.excellent, downlink: RealtimeNetworkQualityLevel.unknown };
    controller.setNetworkQualityListener(listener);
    rtc.eventListener?.onNetworkStatistics?.(stats);
    expect(listener).not.toHaveBeenCalled();
    await controller.connect(connection, false, noopEnsureActive);
    rtc.eventListener?.onNetworkStatistics?.(stats);
    expect(listener).toHaveBeenLastCalledWith(stats);
    controller.setNetworkQualityListener();
    rtc.eventListener?.onNetworkStatistics?.(stats);
    expect(listener).toHaveBeenCalledOnce();
    controller.setNetworkQualityListener(listener);
    await controller.disconnect();
    rtc.eventListener?.onNetworkStatistics?.(stats);
    expect(listener).toHaveBeenCalledOnce();
  });

  it("selects the actual generated stream's metrics, not the first remote user or configured bot", async () => {
    const { controller, rtc } = makeStream();
    const listener = vi.fn();
    controller.setDownlinkVideoStatisticsListener(listener);
    await controller.connect(connection, false, noopEnsureActive);
    const actual = { userID: "bot-actual", width: 1920, height: 1024, decodeFrameRate: 26, renderFrameRate: 24, bitrateKbps: 6400, endToEndDelayMs: 87 };
    const other = { ...actual, userID: "bot001", width: 320 };
    rtc.eventListener?.onRemoteVideoStatistics?.([other, actual]);
    expect(listener).toHaveBeenLastCalledWith(undefined);

    const pending = controller.beginGeneration({ taskID: "task-stats", videoFormat, context });
    emitRemoteVideo(rtc, actual.userID, true);
    await pending;
    rtc.eventListener?.onRemoteVideoStatistics?.([other, actual]);
    expect(listener).toHaveBeenLastCalledWith(actual);
    rtc.eventListener?.onRemoteVideoStatistics?.([other]);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    rtc.eventListener?.onRemoteVideoStatistics?.([actual]);
    expect(listener).toHaveBeenLastCalledWith(actual);

    emitRemoteVideo(rtc, actual.userID, false);
    await vi.waitFor(() => expect(listener).toHaveBeenLastCalledWith(undefined));
    rtc.eventListener?.onRemoteVideoStatistics?.([actual]);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    const next = { ...actual, userID: "bot-next", decodeFrameRate: 24 };
    emitRemoteVideo(rtc, next.userID, true);
    await vi.waitFor(() => expect(rtc.subscribeRemoteVideoCalls).toContainEqual([next.userID, true]));
    // 等待订阅完成、实际结果流身份更新。
    await vi.waitFor(() => {
      rtc.eventListener?.onRemoteVideoStatistics?.([actual, next]);
      expect(listener).toHaveBeenLastCalledWith(next);
    });
    await controller.disconnect();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    controller.setDownlinkVideoStatisticsListener();
    listener.mockClear();
    rtc.eventListener?.onRemoteVideoStatistics?.([next]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("forwards local metrics only after publishing and supports listener removal", async () => {
    const { controller, rtc } = makeStream();
    const received: unknown[] = [];
    const stats = { width: 1920, height: 1024, captureFrameRate: 30, encodeFrameRate: 29, sendFrameRate: 28, bitrateKbps: 6000 };
    controller.setUplinkVideoStatisticsListener((value) => received.push(value));
    rtc.eventListener?.onLocalVideoStatistics?.(stats);
    expect(received).toEqual([]);
    await controller.connect(connection, false, noopEnsureActive);
    rtc.eventListener?.onLocalVideoStatistics?.(stats);
    expect(received).toEqual([stats]);
    controller.setUplinkVideoStatisticsListener();
    rtc.eventListener?.onLocalVideoStatistics?.(stats);
    expect(received).toEqual([stats]);
    controller.setUplinkVideoStatisticsListener((value) => received.push(value));
    await controller.disconnect();
    rtc.eventListener?.onLocalVideoStatistics?.(stats);
    expect(received).toEqual([stats]);
  });

  it("connects by joining the room and publishing local streams", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, true, noopEnsureActive);

    expect(rtc.joinRoomCalls).toHaveLength(1);
    expect(rtc.publishLocalVideoCalls).toBe(1);
    expect(rtc.publishLocalAudioCalls).toBe(1);
  });

  it("skips local audio when not requested", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    expect(rtc.publishLocalVideoCalls).toBe(1);
    expect(rtc.publishLocalAudioCalls).toBe(0);
  });

  it("rolls back video publication when audio publish fails", async () => {
    const { controller, rtc } = makeStream();
    rtc.failNextPublishAudio = true;

    await expect(
      controller.connect(connection, true, noopEnsureActive),
    ).rejects.toMatchObject({ code: XmaxErrorCode.mediaError });
    expect(rtc.unpublishLocalVideoCalls).toBe(1);
  });

  it("disconnects by unpublishing, unsubscribing and leaving the room", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, true, noopEnsureActive);
    await controller.disconnect();

    expect(rtc.unpublishLocalAudioCalls).toBe(1);
    expect(rtc.unpublishLocalVideoCalls).toBe(1);
    expect(rtc.leaveRoomCalls).toBe(1);

    // 空闲时重复断开安全返回。
    await controller.disconnect();
    expect(rtc.leaveRoomCalls).toBe(1);
  });

  it("validates generation task before sending the start signal", async () => {
    const { controller } = makeStream();

    expect(() =>
      controller.beginGeneration({ taskID: "  ", videoFormat, context }),
    ).toThrowError(
      expect.objectContaining({ code: XmaxErrorCode.invalidConfiguration }),
    );
    expect(() =>
      controller.beginGeneration({ taskID: "task-001", videoFormat, context }),
    ).toThrowError(expect.objectContaining({ code: XmaxErrorCode.rtcError }));
  });

  it("observes only the active result user's media and refreshes late audio without rebinding video", async () => {
    const { controller, rtc } = makeStream();
    const media = vi.fn();
    controller.setRemoteMediaListener(media);
    expect(media).toHaveBeenLastCalledWith(undefined);
    expect(rtc.getRemoteAudioTrack).not.toHaveBeenCalled();
    await controller.connect(connection, false, noopEnsureActive);
    const ready = controller.beginGeneration({ taskID: "record", videoFormat, context });
    emitRemoteVideo(rtc, "bot001", true);
    await ready;
    const audio = { kind: "audio" } as MediaStreamTrack;
    rtc.getRemoteAudioTrack.mockReturnValue(audio);
    rtc.eventListener?.onRemoteAudioTrackChanged?.("other-user");
    expect(media).toHaveBeenLastCalledWith(expect.objectContaining({ audioTrack: undefined }));
    rtc.eventListener?.onRemoteAudioTrackChanged?.("bot001");
    expect(media).toHaveBeenLastCalledWith({ bindingID: "record", userID: "bot001", videoTrack: rtc.remoteVideoTrack, audioTrack: audio });
    expect(rtc.getRemoteAudioTrack).toHaveBeenCalledWith("bot001");
    await controller.disconnect();
    expect(media).toHaveBeenLastCalledWith(undefined);
    controller.setRemoteMediaListener(undefined);
  });

  it("replaces a running generation with start without stop, republishing, or rejoining", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const first = controller.beginGeneration({ taskID: "first", videoFormat, context });
    emitRemoteVideo(rtc, "bot001", true);
    await first;
    const subscriptions = rtc.subscribeRemoteVideoCalls.length;
    expect(() => controller.beginGeneration({ taskID: "blocked", videoFormat, context })).toThrow("already active");
    await controller.beginGeneration({ taskID: "second", videoFormat, context, restart: true, extraParams: { static_generate: true } });
    const messages = rtc.sentMessages.map(raw => JSON.parse(raw));
    expect(messages.filter(event => event.event === "start").map(event => event.uid)).toEqual(["first", "second"]);
    expect(messages.some(event => event.event === "stop")).toBe(false);
    expect(messages[1].params.static_generate).toBe(true);
    expect(messages[1].params).not.toHaveProperty("restart");
    expect(rtc.joinRoomCalls).toHaveLength(1);
    expect(rtc.leaveRoomCalls).toBe(0);
    expect(rtc.publishLocalVideoCalls).toBe(1);
    expect(rtc.subscribeRemoteVideoCalls).toHaveLength(subscriptions);
    await controller.disconnect();
  });

  it("does not replace a generation that is still waiting to start", async () => {
    const { controller } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const first = controller.beginGeneration({ taskID: "first", videoFormat, context });
    const rejected = expect(first).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    expect(() => controller.beginGeneration({ taskID: "second", videoFormat, context, restart: true })).toThrow("already active");
    await controller.disconnect();
    await rejected;
  });

  it("merges extraParams into start and change_condition params without retaining them", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const extraParams = { static_generate: true, static_image_path: "https://example.com/image.jpg" };
    const confirmation = controller.beginGeneration({ taskID: "extra-task", videoFormat, context, extraParams });
    await vi.waitFor(() => expect(rtc.sentMessages.length).toBeGreaterThan(0));
    const start = JSON.parse(rtc.sentMessages[0]!);
    expect(start.event).toBe("start");
    expect(start.params).toMatchObject(extraParams);
    expect(start).not.toHaveProperty("static_generate");
    expect(start.params).not.toHaveProperty("extraParams");
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;

    await controller.updateGeneration({ taskID: "extra-task", videoFormat, context, extraParams });
    await controller.updateGeneration({ taskID: "extra-task", videoFormat, context });
    const updates = rtc.sentMessages.map(raw => JSON.parse(raw)).filter(event => event.event === "change_condition");
    expect(updates[0].params).toMatchObject(extraParams);
    expect(updates[1].params).not.toHaveProperty("static_generate");
    expect(updates[1].params).not.toHaveProperty("static_image_path");
    await controller.disconnect();
  });

  it.each([true, false])("sends health_check=%s only in start params", async safetyCheck => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const options = { taskID: "safety-task", videoFormat, context, safetyCheck };
    const confirmation = controller.beginGeneration(options);
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;

    await controller.updateGeneration(options);
    const [start, update] = rtc.sentMessages.map(raw => JSON.parse(raw));
    expect(start.event).toBe("start");
    expect(start.params.health_check).toBe(safetyCheck);
    expect(start.params).not.toHaveProperty("safetyCheck");
    expect(update.event).toBe("change_condition");
    expect(update.params).not.toHaveProperty("health_check");
    await controller.disconnect();
  });

  it("uses face_replace for face restoration in start and condition updates", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);

    const confirmation = controller.beginGeneration({ taskID: "face-task", videoFormat, context, faceRestoration: true });
    await vi.waitFor(() => expect(rtc.sentMessages.length).toBeGreaterThan(0));
    const message = JSON.parse(rtc.sentMessages[0]!);
    expect(message.event).toBe("start");
    expect(message.params.face_replace).toBe(true);
    expect(message.params).not.toHaveProperty("faceRestoration");

    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;
    for (const enabled of [true, false, undefined]) {
      await controller.updateGeneration({ taskID: "face-task", videoFormat, context, faceRestoration: enabled });
      const messages = rtc.sentMessages.map(raw => JSON.parse(raw)).filter(event => event.event === "change_condition");
      const update = messages[messages.length - 1]!;
      expect(update.params.face_replace).toBe(enabled ?? false);
      expect(update.params).not.toHaveProperty("faceRestoration");
    }
    await controller.disconnect();
  });

  it.each([true, false, undefined])("serializes paddingContain=%s without changing generation or target sizes", async paddingContain => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const generationFormat = videoFormat.resized(1920, 1024);
    const options = {
      taskID: "padding-task", videoFormat: generationFormat, context, paddingContain,
      targetSize: { width: 1024, height: 576 },
    };
    const confirmation = controller.beginGeneration(options);
    await vi.waitFor(() => expect(rtc.sentMessages.length).toBeGreaterThan(0));
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;
    await controller.updateGeneration(options);
    const messages = rtc.sentMessages.map(raw => JSON.parse(raw))
      .filter(event => event.event === "start" || event.event === "change_condition");
    expect(messages).toHaveLength(2);
    for (const message of messages) {
      expect(message.params).toMatchObject({ size: [1920, 1024], target_size: [1024, 576] });
      if (paddingContain) {
        expect(message.params.padding).toBe("contain");
      } else {
        expect(message.params).not.toHaveProperty("padding");
      }
      expect(message.params).not.toHaveProperty("paddingContain");
    }
    await controller.disconnect();
  });

  it.each([true, false])("forwards mirror=%s and confirms generation when the bot publishes", async (mirror) => {
    const { controller, rtc, bindings } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);

    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
      mirror,
    });
    await vi.waitFor(() => expect(rtc.sentMessages.length).toBeGreaterThan(0));
    expect(JSON.parse(rtc.sentMessages[0]!).event).toBe("start");
    expect(JSON.parse(rtc.sentMessages[0]!).params.mirror).toBe(mirror);

    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;

    expect(rtc.subscribeRemoteVideoCalls).toEqual([["bot001", true]]);
    expect(bindings).toHaveLength(1);
    expect(bindings[0]?.stream.userID).toBe("bot001");
    expect(bindings[0]?.stream.roomID).toBe("100000001");
    expect(bindings[0]?.videoTrack).toBe(rtc.remoteVideoTrack);
  });

  it("ignores video publish events from non-bot users when no generation is active", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);

    emitRemoteVideo(rtc, "someone-else", true);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(rtc.subscribeRemoteVideoCalls).toHaveLength(0);
  });

  it("accepts a mismatched publisher while generation is pending", async () => {
    const { controller, rtc, bindings } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);

    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });

    // 会话下发的 botID 与实际发布者不一致时，仍按生成结果流接受。
    emitRemoteVideo(rtc, "bot-other", true);
    await confirmation;

    expect(rtc.subscribeRemoteVideoCalls).toEqual([["bot-other", true]]);
    expect(bindings).toHaveLength(1);
    expect(bindings[0]?.stream.userID).toBe("bot-other");
  });


  it("cleans up when the start signal fails to send", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    rtc.failNextSend = true;

    await expect(
      controller.beginGeneration({ taskID: "task-001", videoFormat, context }),
    ).rejects.toMatchObject({ code: XmaxErrorCode.rtcError });

    const retry = controller.beginGeneration({ taskID: "task-002", videoFormat, context });
    emitRemoteVideo(rtc, "bot001", true);
    await expect(retry).resolves.toBeUndefined();
    await controller.disconnect();
  });

  it("rejects a second generation while one is active", async () => {
    const { controller } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });
    const settled = expect(confirmation).rejects.toMatchObject({
      code: XmaxErrorCode.cancelled,
    });

    expect(() =>
      controller.beginGeneration({ taskID: "task-002", videoFormat, context }),
    ).toThrowError(expect.objectContaining({ code: XmaxErrorCode.rtcError }));

    await controller.stopGeneration("");
    await settled;
  });

  it("stops generation by rejecting the waiter, clearing the stream and signaling stop", async () => {
    const { controller, rtc, bindings } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;
    await controller.activateRemoteAudio();

    await controller.stopGeneration("");

    const events = rtc.sentMessages.map((raw) => JSON.parse(raw).event);
    expect(events).toContain("stop");
    expect(bindings[bindings.length - 1]).toBeNull();
    expect(rtc.subscribeRemoteAudioCalls).toContainEqual(["bot001", false]);
  });

  it.each([0, 0.4, 1])("applies volume %s before explicitly activating confirmed remote audio", async (volume) => {
    const { controller, rtc } = makeStream();
    const setVolume = vi.spyOn(rtc, "setRemoteAudioVolume");
    const subscribeAudio = vi.spyOn(rtc, "subscribeRemoteAudio");
    controller.setRemoteAudioVolume(volume);
    await controller.connect(connection, false, noopEnsureActive);

    await expect(controller.activateRemoteAudio()).rejects.toMatchObject({
      code: XmaxErrorCode.rtcError,
    });

    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;

    expect(subscribeAudio).not.toHaveBeenCalled();
    await controller.activateRemoteAudio();
    expect(rtc.volumeCalls).toContainEqual([volume * 100, "bot001"]);
    expect(rtc.subscribeRemoteAudioCalls).toEqual([["bot001", true]]);
    expect(setVolume.mock.invocationCallOrder[0]).toBeLessThan(subscribeAudio.mock.invocationCallOrder[0]!);

    // 静音订阅后仍可以通过滑杆恢复音量，无需重新订阅。
    controller.setRemoteAudioVolume(0.65);
    expect(rtc.volumeCalls.at(-1)).toEqual([65, "bot001"]);
    expect(subscribeAudio).toHaveBeenCalledOnce();
    await controller.disconnect();
  });

  it("subscribes before applying volume when the platform lacks volume control", async () => {
    const { controller, rtc } = makeStream();
    rtc.supportsRemoteAudioVolumeControl = false;
    const setVolume = vi.spyOn(rtc, "setRemoteAudioVolume");
    const subscribeAudio = vi.spyOn(rtc, "subscribeRemoteAudio");
    controller.setRemoteAudioVolume(0);
    await controller.connect(connection, false, noopEnsureActive);

    await expect(controller.activateRemoteAudio()).rejects.toMatchObject({
      code: XmaxErrorCode.rtcError,
    });

    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;

    expect(subscribeAudio).not.toHaveBeenCalled();
    await controller.activateRemoteAudio();
    expect(rtc.subscribeRemoteAudioCalls).toEqual([["bot001", true]]);
    expect(rtc.volumeCalls).toContainEqual([0, "bot001"]);
    // iOS 上音量降级为播放/静音：必须先订阅（恢复播放）再按需静音。
    expect(subscribeAudio.mock.invocationCallOrder[0]).toBeLessThan(
      setVolume.mock.invocationCallOrder[0]!,
    );

    await controller.disconnect();
  });

  it("requests the declared bot's audio before video confirmation", async () => {
    const { controller, rtc, bindings } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    let resolveVideo!: (video: MediaStreamTrack) => void;
    const videoSubscription = new Promise<MediaStreamTrack>(resolve => { resolveVideo = resolve; });
    vi.spyOn(rtc, "subscribeRemoteVideo").mockImplementation(async (userID, subscribe) =>
      subscribe && userID === "bot001" ? videoSubscription : undefined
    );

    const confirmation = controller.beginGeneration({ taskID: "task-001", videoFormat, context });
    emitRemoteVideo(rtc, "bot001", true);
    await controller.activateRemoteAudio();

    expect(rtc.subscribeRemoteAudioCalls).toEqual([["bot001", true]]);
    emitRemoteVideo(rtc, "other-user", true);
    expect(rtc.subscribeRemoteVideo).not.toHaveBeenCalledWith("other-user", true);
    expect(bindings).toHaveLength(0);

    resolveVideo(rtc.remoteVideoTrack);
    await confirmation;
    expect(bindings[0]?.stream.userID).toBe("bot001");
    await controller.disconnect();
  });

  it("clears the remote video when the bot unpublishes while keeping the audio subscription", async () => {
    const { controller, rtc, bindings } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);
    const confirmation = controller.beginGeneration({
      taskID: "task-001",
      videoFormat,
      context,
    });
    emitRemoteVideo(rtc, "bot001", true);
    await confirmation;
    await controller.activateRemoteAudio();

    emitRemoteVideo(rtc, "bot001", false);
    // 取消发布处理是异步链路，等待其完成。
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    expect(bindings[bindings.length - 1]).toBeNull();
    expect(rtc.subscribeRemoteAudioCalls).toEqual([["bot001", true]]);
    await controller.disconnect();
  });

  it("sends condition updates, target size changes and tracks through the room", async () => {
    const { controller, rtc } = makeStream();
    await controller.connect(connection, false, noopEnsureActive);

    await controller.updateGeneration({ taskID: "task-001", videoFormat, context });
    await controller.updateDownlinkVideoResolution("task-001", { width: 640, height: 960 }, noopEnsureActive);
    await controller.sendTracks("task-001", [{ x: 0.1, y: 0.2 } as never]);

    const events = rtc.sentMessages.map((raw) => JSON.parse(raw).event);
    expect(events).toEqual(["change_condition", "change_target_size", "tracks"]);
  });
});
