import { RtcProvider } from "../src/Foundation/RTC/RtcProvider";
import { XmaxErrorCode } from "../src/Foundation/Errors/XmaxError";
import { RealtimeNetworkQualityLevel } from "../src/Service/Realtime/RealtimeNetworkQuality";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IAgoraRTC, IAgoraRTCRemoteUser, LastmileProbeResult } from "agora-rtc-sdk-ng";
import { AgoraRtcManager } from "../src/Foundation/RTC/Agora/AgoraRtcManager";
import { XmaxEnvironment } from "../src/Core/XmaxEnvironment";
import { XmaxLogger, XmaxLoggerOption } from "../src/Foundation/Logging/XmaxLogger";
import { RtcVideoEncoderPreference } from "../src/Foundation/RTC/VideoEncodingConfiguration";
import type { AgoraRoomJoinConfiguration } from "../src/Foundation/RTC/RoomJoinConfiguration";
import { StreamController } from "../src/Stream/StreamController";
import { RoomController } from "../src/Stream/Room/RoomController";
import { RoomHeartbeat } from "../src/Stream/Room/RoomHeartbeat";
import { RealtimeContext } from "../src/Service/Realtime/RealtimeContext";
import { RealtimeVideoFormat } from "../src/Service/Realtime/RealtimeVideoFormat";
import { InteractionController } from "../src/Media/Interaction/InteractionController";
import { VideoContentMode } from "../src/Foundation/Media/Video/VideoContentMode";

const credentials: AgoraRoomJoinConfiguration = { provider: RtcProvider.agora, appID: "app", roomID: "000123", userID: "rtc-user", roomToken: "secret" };
const managers: AgoraRtcManager[] = [];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function setup(environment = XmaxEnvironment.china) {
  const handlers = new Map<string, (...args: any[]) => void>();
  const native = { kind: "video", getSettings: vi.fn(() => ({ width: 1920, height: 1024, frameRate: 30 })) } as unknown as MediaStreamTrack;
  const camera = { trackMediaType: "video", getMediaStreamTrack: vi.fn(() => native), close: vi.fn(), setDevice: vi.fn(async () => {}),
    getRTCRtpTransceiver: vi.fn(() => undefined),
    setEncoderConfiguration: vi.fn(async () => {}), setOptimizationMode: vi.fn(async () => {}) };
  const microphone = { close: vi.fn() };
  const audio = { play: vi.fn(), stop: vi.fn(), setVolume: vi.fn(),
    getMediaStreamTrack: vi.fn(() => ({ kind: "audio" } as MediaStreamTrack)) };
  const user = { uid: "bot", hasAudio: true, hasVideo: true, audioTrack: audio } as unknown as IAgoraRTCRemoteUser;
  const client = {
    on: vi.fn((event: string, handler: (...args: any[]) => void) => { handlers.set(event, handler); }),
    removeAllListeners: vi.fn(), join: vi.fn(async () => "rtc-user"), leave: vi.fn(async () => {}),
    publish: vi.fn(async (_track: unknown) => {}), unpublish: vi.fn(async () => {}),
    subscribe: vi.fn(async (_user: unknown, kind: string): Promise<any> => kind === "audio" ? audio : camera),
    unsubscribe: vi.fn(async () => {}), renewToken: vi.fn(async () => {}),
    sendStreamMessage: vi.fn(async (_message: string, _retry: boolean) => {}),
    remoteUsers: [user], localTracks: [{ trackMediaType: "video" }],
    getRTCStats: vi.fn(() => ({ RTT: 12, SendBytes: 100, RecvBytes: 200, OutgoingAvailableBandwidth: undefined as number | undefined })),
    getLocalVideoStats: vi.fn(() => ({ sendBytes: 5000, sendResolutionWidth: 1920, sendResolutionHeight: 1024, captureFrameRate: 29, sendFrameRate: 30, sendBitrate: 6000000, currentPacketLossRate: 0.02 })),
    getRemoteVideoStats: vi.fn(() => ({ bot: { receiveResolutionWidth: 1920, receiveResolutionHeight: 1024, receiveFrameRate: 25, decodeFrameRate: 24, renderFrameRate: 23, receiveBitrate: 5000000, currentPacketLossRate: 0.03, end2EndDelay: 90, receiveDelay: 120, transportDelay: 80 } })),
    getLocalAudioStats: vi.fn(() => ({})), getRemoteAudioStats: vi.fn(() => ({})),
  };
  const sdk = { setArea: vi.fn(), setLogLevel: vi.fn(), createClient: vi.fn(() => client),
    startLastmileProbeTest: vi.fn(async (): Promise<LastmileProbeResult> => ({ state: "complete", rtt: 32, packetLossRate: 0, jitter: 4, networkQuality: 1 })),
    createCustomVideoTrack: vi.fn(() => ({ ...camera, close: vi.fn() })),
    createCustomAudioTrack: vi.fn(() => ({ close: vi.fn() })),
    createCameraVideoTrack: vi.fn(async () => camera), createMicrophoneAudioTrack: vi.fn(async () => microphone) };
  const loadSDK = vi.fn(async () => sdk as unknown as IAgoraRTC);
  const manager = new AgoraRtcManager({ environment, loadSDK });
  managers.push(manager);
  const listener = { onRemoteVideoPublished: vi.fn(), onCustomMessageReceived: vi.fn(), onTokenExpired: vi.fn(),
    onTokenWillExpire: vi.fn(), onRoomRejoining: vi.fn(),
    onNetworkStatistics: vi.fn(), onLocalVideoStatistics: vi.fn(), onRemoteVideoStatistics: vi.fn(), onError: vi.fn() };
  manager.setEventListener(listener);
  return { manager, client, sdk, loadSDK, camera, microphone, native, audio, user, listener,
    emit: (event: string, ...args: unknown[]) => handlers.get(event)?.(...args) };
}

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  XmaxLogger.configure(XmaxLoggerOption.none);
  vi.restoreAllMocks();
});

describe("AgoraRtcManager", () => {
  it("marks the active task on the published video without changing start signaling or queuing on stalled video", async () => {
    vi.useFakeTimers();
    const s = setup();
    const setParameter = vi.fn();
    Object.assign(s.sdk, { setParameter });
    await s.manager.initialize();
    expect(setParameter).toHaveBeenCalledWith("ENABLE_VIDEO_SEI", true);
    expect(setParameter.mock.invocationCallOrder[0]).toBeLessThan(s.sdk.createClient.mock.invocationCallOrder[0]!);
    const { video } = await attachCamera(s);
    const sendSeiData = vi.fn<(data: Uint8Array) => void>();
    Object.assign(video, { sendSeiData });
    const stream = new StreamController({ rtcManager: s.manager, remoteStreamListener: vi.fn() });
    await stream.connect({ ...credentials, botID: "bot" }, false, () => {});
    await vi.advanceTimersByTimeAsync(2000);
    expect(sendSeiData).not.toHaveBeenCalled();

    const options = { taskID: "task-a?os=web", videoFormat: new RealtimeVideoFormat({ width: 1280, height: 720, fps: 30 }),
      context: new RealtimeContext({ prompt: "test" }) };
    await stream.beginGeneration(options);
    const sent = () => sendSeiData.mock.calls.map(([data]) => new TextDecoder().decode(data));
    const marking = "task-a?os=web&ai_generated=true&provider=xmax";
    expect(sent()).toEqual([marking]);
    const start = s.client.sendStreamMessage.mock.calls.map(([message]) => JSON.parse(message)).find(m => m.event === "start");
    expect(start.uid).toBe(options.taskID);
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent()).toEqual([marking, marking]);
    await stream.updateGeneration(options);
    expect(sendSeiData).toHaveBeenCalledTimes(2);
    await stream.beginGeneration({ ...options, taskID: "task-b?os=web", restart: true });
    expect(sent().at(-1)).toBe("task-b?os=web&ai_generated=true&provider=xmax");
    await stream.stopGeneration("task-b?os=web");
    s.client.getLocalVideoStats.mockReturnValue({ ...s.client.getLocalVideoStats(), sendBytes: 9000 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(sendSeiData).toHaveBeenCalledTimes(3);
    await stream.disconnect();
  });

  it("preserves remote SEI text per publisher and rejects stale task and track events", async () => {
    const s = setup();
    const on = vi.fn(), off = vi.fn();
    Object.assign(s.camera, { on, off });
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const first = "task-123?os=web", second = "task-1234?os=web";
    s.manager.setContentMarkingTask(first);
    await s.manager.subscribeRemoteVideo("bot", true);
    const receive = on.mock.calls[0]![1];
    expect(on).toHaveBeenCalledWith("sei-received", receive);
    const read = (taskID: string) => s.manager.getRemoteContentMarking("bot", taskID);
    expect(read(first)).toBeUndefined();
    const original = "task-123?provider=xmax&extra=中文%2F&os=web&ai_generated=true ";
    const data = new TextEncoder().encode(original);
    receive(data, 12345);
    receive(new Uint8Array([0xff]));
    expect(read(first)).toBe(original);
    expect(s.manager.getRemoteContentMarking("other", first)).toBeUndefined();

    s.manager.setContentMarkingTask(second);
    receive(data);
    expect(read(first)).toBeUndefined();
    expect(read(second)).toBeUndefined();
    const next = new TextEncoder().encode("task-1234?custom=1");
    receive(next);
    expect(read(second)).toBe("task-1234?custom=1");
    s.emit("user-unpublished", s.user, "video");
    expect(off).toHaveBeenCalledWith("sei-received", receive);
    await s.manager.subscribeRemoteVideo("bot", true);
    receive(next);
    expect(read(second)).toBeUndefined();
    const replacement = on.mock.calls[1]![1];
    replacement(new TextEncoder().encode('{"custom":"raw SEI"}'));
    expect(read(second)).toBe('{"custom":"raw SEI"}');
    await s.manager.leaveRoom();
    expect(off).toHaveBeenCalledWith("sei-received", replacement);
    expect(read(second)).toBeUndefined();
  });

  it("ignores a subscription that finishes after its publisher left", async () => {
    const s = setup();
    const pending = deferred<typeof s.camera>();
    const on = vi.fn();
    Object.assign(s.camera, { on });
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.client.subscribe.mockReturnValueOnce(pending.promise);
    const subscribe = s.manager.subscribeRemoteVideo("bot", true);
    await vi.waitFor(() => expect(s.client.subscribe).toHaveBeenCalledOnce());
    s.emit("user-left", s.user);
    pending.resolve(s.camera);
    await subscribe;
    expect(on).not.toHaveBeenCalled();
  });

  it("keeps video usable if the Agora runtime rejects SEI", async () => {
    const s = setup();
    const unsupported = vi.fn(() => { throw new Error("unsupported"); });
    Object.assign(s.sdk, { setParameter: unsupported });
    await s.manager.initialize();
    const { video } = await attachCamera(s);
    Object.assign(video, { sendSeiData: unsupported });
    Object.assign(s.camera, { on: unsupported, off: unsupported });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    s.manager.setContentMarkingTask("task-1?os=web");
    await expect(s.manager.subscribeRemoteVideo("bot", true)).resolves.toBe(s.native);
    expect(s.listener.onError).not.toHaveBeenCalled();
  });

  it("resends the active marking after rejoin and waits for fresh remote SEI", async () => {
    const s = setup();
    await s.manager.initialize();
    const { video } = await attachCamera(s);
    const sendSeiData = vi.fn(), on = vi.fn(), off = vi.fn();
    Object.assign(video, { sendSeiData });
    Object.assign(s.camera, { on, off });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    const task = "task-r?os=web";
    s.manager.setContentMarkingTask(task);
    await s.manager.subscribeRemoteVideo("bot", true);
    const previous = on.mock.calls[0]![1];
    previous(new TextEncoder().encode("task-r?old=1"));
    expect(s.manager.getRemoteContentMarking("bot", task)).toBe("task-r?old=1");
    s.emit("token-privilege-did-expire");
    await s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    expect(sendSeiData).toHaveBeenCalledTimes(2);
    expect(sendSeiData.mock.calls[1]).toEqual(sendSeiData.mock.calls[0]);
    expect(off).toHaveBeenCalledWith("sei-received", previous);
    await s.manager.subscribeRemoteVideo("bot", true);
    previous(new TextEncoder().encode("task-r?old=2"));
    expect(s.manager.getRemoteContentMarking("bot", task)).toBeUndefined();
    on.mock.calls[1]![1](new TextEncoder().encode("task-r?new=1"));
    expect(s.manager.getRemoteContentMarking("bot", task)).toBe("task-r?new=1");
    await s.manager.subscribeRemoteVideo("bot", false);
    expect(s.manager.getRemoteContentMarking("bot", task)).toBeUndefined();
    expect(off).toHaveBeenCalledTimes(2);
  });

  it("submits scheduled command retries without waiting for preceding gateway promises", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    const heartbeat = new RoomHeartbeat({ rtcManager: s.manager });
    vi.spyOn(heartbeat, "start").mockImplementation(() => {});
    const room = new RoomController({ rtcManager: s.manager, heartbeat });
    await room.join(credentials, () => {});
    let finishInitial!: () => void;
    s.client.sendStreamMessage.mockImplementation(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise<void>(resolve => { finishInitial = resolve; }));
    const command = room.changeTargetSize({ taskID: "task", targetSize: { width: 640, height: 480 }, ensureActive: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(300);
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(700);
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(3);
    const payload = JSON.parse(s.client.sendStreamMessage.mock.calls[0]![0]);
    room.handleIncomingMessage("bot", JSON.stringify({ event: "xid_ack", xid: payload.xid, count: 2 }));
    finishInitial();
    await command;
    await vi.advanceTimersByTimeAsync(6000);
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(3);
    await room.leave();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes an aborted command queued behind an unrelated ordered send before it reaches the wire", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    let finish!: () => void;
    s.client.sendStreamMessage.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const first = s.manager.sendRoomMessage("first");
    await vi.advanceTimersByTimeAsync(0);
    const abort = new AbortController();
    const obsolete = s.manager.sendRoomMessage("obsolete", "concurrent", abort.signal);
    const rejected = expect(obsolete).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    abort.abort();
    await rejected;
    finish();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage).toHaveBeenCalledOnce();
    await s.manager.leaveRoom();
  });
  it.each([XmaxLoggerOption.none, XmaxLoggerOption.performance])("does not sample startup bandwidth or log bandwidth with options %s", async options => {
    vi.useFakeTimers();
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    XmaxLogger.configure(options);
    const s = setup();
    s.client.getRTCStats.mockReturnValue({ RTT: 12, SendBytes: 100, RecvBytes: 200, OutgoingAvailableBandwidth: 4621 });
    await s.manager.initialize();
    await attachCamera(s);
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    expect(s.client.getRTCStats).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    expect(s.sdk.startLastmileProbeTest).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.client.getRTCStats).toHaveBeenCalledOnce();
    expect(s.listener.onLocalVideoStatistics).toHaveBeenCalledOnce();
    expect(s.listener.onRemoteVideoStatistics).toHaveBeenCalledOnce();
    const logs = info.mock.calls.map(call => String(call[0])).join("\n");
    expect(logs).not.toContain("OutgoingAvailableBandwidth");
    expect(logs).not.toContain("Uplink Bandwidth Estimate");
    if (options === XmaxLoggerOption.performance) {
      expect(logs).toContain("Video Uplink Statistics");
      expect(logs).toContain("Video Downlink Statistics");
      expect(logs).toContain("RTT: 12 ms");
    }
    else expect(info).not.toHaveBeenCalled();
  });

  it("invalidates network samples during reconnect and resumes only with fresh connected samples", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const onNetworkStatistics = vi.fn();
    s.manager.setEventListener({ onNetworkStatistics } as any);
    s.emit("network-quality", { uplinkNetworkQuality: 4, downlinkNetworkQuality: 1 });
    expect(onNetworkStatistics).toHaveBeenLastCalledWith({ uplink: RealtimeNetworkQualityLevel.bad, downlink: RealtimeNetworkQualityLevel.excellent });
    s.emit("connection-state-change", "RECONNECTING", "CONNECTED");
    expect(onNetworkStatistics).toHaveBeenLastCalledWith(undefined);
    s.emit("network-quality", { uplinkNetworkQuality: 4, downlinkNetworkQuality: 1 });
    expect(onNetworkStatistics).toHaveBeenCalledTimes(2);
    s.emit("connection-state-change", "CONNECTED", "RECONNECTING");
    expect(onNetworkStatistics).toHaveBeenCalledTimes(2);
    s.emit("network-quality", { uplinkNetworkQuality: 2, downlinkNetworkQuality: 1 });
    expect(onNetworkStatistics).toHaveBeenLastCalledWith({ uplink: RealtimeNetworkQualityLevel.good, downlink: RealtimeNetworkQualityLevel.excellent });
    s.emit("token-privilege-did-expire");
    expect(onNetworkStatistics).toHaveBeenLastCalledWith(undefined);
  });
  it("sets the Agora encoder profile before publishing and updates it during the session", async () => {
    const s = setup();
    await s.manager.initialize();
    await attachCamera(s);
    const config = { width: 1920, height: 1024, frameRate: 30, minimumBitrate: 3000, maximumBitrate: 6000,
      encoderPreference: RtcVideoEncoderPreference.maintainFramerate };
    await s.manager.configureVideoEncoding(config);
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledWith({ width: 1920, height: 1024, frameRate: 30,
      bitrateMin: 3000, bitrateMax: 6000 });
    expect(s.camera.setOptimizationMode).toHaveBeenCalledWith("motion");
    expect(s.client.publish).not.toHaveBeenCalled();
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledOnce();
    await s.manager.configureVideoEncoding({ ...config, width: 960, height: 512, frameRate: 24,
      minimumBitrate: 1000, maximumBitrate: 2000 });
    expect(s.camera.setEncoderConfiguration).toHaveBeenLastCalledWith({ width: 960, height: 512, frameRate: 24,
      bitrateMin: 1000, bitrateMax: 2000 });
    expect(s.camera.setOptimizationMode).toHaveBeenCalledOnce();
    await s.manager.configureVideoEncoding({ ...config, encoderPreference: RtcVideoEncoderPreference.maintainQuality });
    expect(s.camera.setOptimizationMode).toHaveBeenLastCalledWith("detail");
    expect(s.camera.getRTCRtpTransceiver).not.toHaveBeenCalled();
  });

  it("skips failed encoder configurations before and after publication without retrying", async () => {
    const s = setup();
    await s.manager.initialize();
    const { video } = await attachCamera(s);
    const warning = vi.spyOn(XmaxLogger.rtc, "warning");
    s.camera.setEncoderConfiguration.mockRejectedValue(new Error("unsupported constraints"));
    const config = { width: 1280, height: 720, frameRate: 30, minimumBitrate: 500, maximumBitrate: 2052,
      encoderPreference: RtcVideoEncoderPreference.maintainFramerate };

    await s.manager.configureVideoEncoding(config);
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    await s.manager.configureVideoEncoding({ ...config, frameRate: 24 });

    expect(s.client.publish.mock.calls).toEqual([[video]]);
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledTimes(2);
    expect(s.camera.setOptimizationMode.mock.calls).toEqual([["motion"]]);
    expect(warning).toHaveBeenCalledTimes(2);
  });

  it("republishes the configured Agora camera track after an expired-token rejoin", async () => {
    const s = setup();
    await s.manager.initialize();
    const { video } = await attachCamera(s);
    await s.manager.configureVideoEncoding({ width: 960, height: 512, frameRate: 24,
      minimumBitrate: 1000, maximumBitrate: 2000, encoderPreference: RtcVideoEncoderPreference.maintainFramerate });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    s.emit("token-privilege-did-expire");
    await s.manager.updateCredentials({ ...credentials, roomToken: "renewed" });
    expect(s.client.publish.mock.calls).toEqual([[video], [video]]);
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledOnce();
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledWith({ width: 960, height: 512,
      frameRate: 24, bitrateMin: 1000, bitrateMax: 2000 });
    expect(s.camera.getRTCRtpTransceiver).not.toHaveBeenCalled();
  });

  it("serializes encoder updates and rejects a result after leaving the room", async () => {
    const s = setup();
    await s.manager.initialize();
    await attachCamera(s);
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    const config = { width: 960, height: 512, frameRate: 24, minimumBitrate: 1000, maximumBitrate: 2000,
      encoderPreference: RtcVideoEncoderPreference.maintainFramerate };
    const gate = deferred<void>();
    s.camera.setEncoderConfiguration.mockReturnValueOnce(gate.promise);
    const first = s.manager.configureVideoEncoding(config);
    const second = s.manager.configureVideoEncoding({ ...config, frameRate: 16 });
    const failed = Promise.all([expect(first).rejects.toMatchObject({ code: "CANCELLED" }),
      expect(second).rejects.toMatchObject({ code: "CANCELLED" })]);
    await vi.waitFor(() => expect(s.camera.setEncoderConfiguration).toHaveBeenCalledOnce());
    await s.manager.leaveRoom();
    gate.resolve();
    await failed;
    expect(s.camera.setEncoderConfiguration).toHaveBeenCalledOnce();
    expect(s.camera.setOptimizationMode).not.toHaveBeenCalled();
  });

  function externalTracks(includeAudio = true) {
    const track = (kind: string) => {
      const cloned = { kind, readyState: "live", stop: vi.fn() };
      return { kind, readyState: "live", stop: vi.fn(), clone: vi.fn(() => cloned) };
    };
    return { videoTrack: track("video"), audioTrack: includeAudio ? track("audio") : undefined };
  }

  async function attachCamera(s: ReturnType<typeof setup>, includeAudio = false) {
    const tracks = externalTracks(includeAudio);
    await s.manager.setExternalMediaTracks({
      videoTrack: tracks.videoTrack as unknown as MediaStreamTrack,
      audioTrack: tracks.audioTrack as unknown as MediaStreamTrack | undefined,
      source: "camera",
    });
    return {
      video: s.sdk.createCustomVideoTrack.mock.results.at(-1)!.value,
      audio: s.sdk.createCustomAudioTrack.mock.results.at(-1)?.value,
    };
  }

  it.each([false, true])("reapplies the last accepted profile on camera replacement (reapply rejects: %s)", async reapplyRejects => {
    const s = setup();
    const source = externalTracks(false).videoTrack;
    const next = externalTracks(false).videoTrack;
    const track = { ...s.camera, replaceTrack: vi.fn(async () => {}) };
    s.sdk.createCustomVideoTrack.mockReturnValueOnce(track);
    await s.manager.initialize();
    await s.manager.setExternalMediaTracks({ videoTrack: source as unknown as MediaStreamTrack, source: "camera" });
    expect(s.sdk.createCustomVideoTrack).toHaveBeenCalledWith({ mediaStreamTrack: source.clone.mock.results[0]!.value });
    const config = { width: 960, height: 540, frameRate: 24, minimumBitrate: 500,
      maximumBitrate: 2000, encoderPreference: RtcVideoEncoderPreference.maintainFramerate };
    const profile = { width: 960, height: 540, frameRate: 24, bitrateMin: 500, bitrateMax: 2000 };
    await s.manager.configureVideoEncoding(config);
    expect(track.setEncoderConfiguration).toHaveBeenCalledWith(profile);
    expect(s.client.publish).not.toHaveBeenCalled();
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    track.setEncoderConfiguration.mockRejectedValueOnce(new Error("update failed"));
    await s.manager.configureVideoEncoding({ ...config, frameRate: 20 });
    const warn = vi.spyOn(XmaxLogger.rtc, "warning");
    if (reapplyRejects) {
      track.setEncoderConfiguration.mockRejectedValueOnce(new Error("reapply failed"));
    }
    await s.manager.replaceCameraVideoTrack(next as unknown as MediaStreamTrack);
    const cloned = next.clone.mock.results[0]!.value;
    expect(track.replaceTrack).toHaveBeenCalledWith(cloned, true);
    expect(cloned.stop).not.toHaveBeenCalled();
    expect(track.setEncoderConfiguration).toHaveBeenLastCalledWith(profile);
    expect(track.getRTCRtpTransceiver).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(reapplyRejects ? 1 : 0);
    expect(s.client.join).toHaveBeenCalledOnce();
    expect(s.client.publish.mock.calls).toEqual([[track]]);
    expect(s.sdk.createCameraVideoTrack).not.toHaveBeenCalled();
  });

  it("publishes cloned file tracks without accessing devices and preserves custom dimensions on mobile", async () => {
    vi.stubGlobal("navigator", { userAgent: "iPhone", maxTouchPoints: 5 });
    vi.stubGlobal("window", { screen: { orientation: { type: "portrait-primary" } } });
    const s = setup();
    await s.manager.initialize();
    const tracks = externalTracks();
    await s.manager.setExternalMediaTracks(tracks as unknown as { videoTrack: MediaStreamTrack; audioTrack: MediaStreamTrack });
    const video = s.sdk.createCustomVideoTrack.mock.results[0]!.value;
    const audio = s.sdk.createCustomAudioTrack.mock.results[0]!.value;
    expect(s.sdk.createCustomVideoTrack).toHaveBeenCalledWith({ mediaStreamTrack: tracks.videoTrack.clone.mock.results[0]!.value });
    expect(s.client.publish).not.toHaveBeenCalled();
    await s.manager.configureVideoEncoding({ width: 1024, height: 1920, frameRate: 30, minimumBitrate: 3000, maximumBitrate: 6000, encoderPreference: RtcVideoEncoderPreference.maintainQuality });
    expect(video.setEncoderConfiguration).toHaveBeenCalledWith({ width: 1024, height: 1920, frameRate: 30, bitrateMin: 3000, bitrateMax: 6000 });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    await s.manager.publishLocalAudio();
    expect(s.client.publish.mock.calls.map(call => call[0])).toEqual([video, audio]);
    expect(s.sdk.createCameraVideoTrack).not.toHaveBeenCalled();
    expect(s.sdk.createMicrophoneAudioTrack).not.toHaveBeenCalled();
    await s.manager.unpublishLocalVideo();
    await s.manager.unpublishLocalAudio();
    expect(video.close).not.toHaveBeenCalled();
    await s.manager.destroy();
    expect(video.close).toHaveBeenCalledOnce();
    expect(audio.close).toHaveBeenCalledOnce();
    expect(tracks.videoTrack.stop).not.toHaveBeenCalled();
    expect(tracks.audioTrack!.stop).not.toHaveBeenCalled();
  });

  it("does not fall back to a microphone for an external video without audio", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.setExternalMediaTracks(externalTracks(false) as unknown as { videoTrack: MediaStreamTrack });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalAudio();
    expect(s.client.publish).not.toHaveBeenCalled();
    expect(s.sdk.createMicrophoneAudioTrack).not.toHaveBeenCalled();
  });

  it("restores both custom tracks after an expired-token rejoin", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.setExternalMediaTracks(externalTracks() as unknown as { videoTrack: MediaStreamTrack; audioTrack: MediaStreamTrack });
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    await s.manager.publishLocalAudio();
    s.client.publish.mockClear();
    s.emit("token-privilege-did-expire");
    await s.manager.updateCredentials({ ...credentials, roomToken: "renewed" });
    expect(s.client.publish.mock.calls.map(call => call[0])).toEqual([
      s.sdk.createCustomVideoTrack.mock.results[0]!.value, s.sdk.createCustomAudioTrack.mock.results[0]!.value,
    ]);
    expect(s.sdk.createMicrophoneAudioTrack).not.toHaveBeenCalled();
  });

  it("cleans up a partial custom-track failure without stopping the original tracks", async () => {
    const s = setup();
    await s.manager.initialize();
    const tracks = externalTracks();
    s.sdk.createCustomAudioTrack.mockImplementationOnce(() => { throw new Error("audio failure"); });
    await expect(s.manager.setExternalMediaTracks(tracks as unknown as { videoTrack: MediaStreamTrack; audioTrack: MediaStreamTrack })).rejects.toThrow();
    expect(s.sdk.createCustomVideoTrack.mock.results[0]!.value.close).toHaveBeenCalledOnce();
    expect(tracks.videoTrack.clone.mock.results[0]!.value.stop).toHaveBeenCalledOnce();
    expect(tracks.videoTrack.stop).not.toHaveBeenCalled();
    await s.manager.setExternalMediaTracks(tracks as unknown as { videoTrack: MediaStreamTrack; audioTrack: MediaStreamTrack });
  });

  it("rejects a second source and forwards events after close/reinitialize", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.setExternalMediaTracks(externalTracks(false) as unknown as { videoTrack: MediaStreamTrack });
    await expect(attachCamera(s)).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await s.manager.destroy();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.emit("stream-message", "bot", "message");
    expect(s.listener.onCustomMessageReceived).toHaveBeenCalledWith("bot", "message");
  });
  it.each([[XmaxEnvironment.china, "CHINA"], [XmaxEnvironment.global, "GLOBAL"]])("loads lazily and maps %s to %s", async (environment, region) => {
    const s = setup(environment as XmaxEnvironment);
    expect(s.loadSDK).not.toHaveBeenCalled();
    await Promise.all([s.manager.initialize(), s.manager.initialize()]);
    expect(s.loadSDK).toHaveBeenCalledOnce();
    expect(s.sdk.setArea).toHaveBeenCalledWith([region]);
    expect(s.sdk.createClient).toHaveBeenCalledWith({ mode: "rtc", codec: "h264" });
    expect(s.sdk.setLogLevel).toHaveBeenCalledWith(4);
  });

  it("prevents conflicting global areas from silently affecting another client", async () => {
    const s = setup();
    await s.manager.initialize();
    const other = new AgoraRtcManager({ environment: XmaxEnvironment.global, loadSDK: s.loadSDK });
    managers.push(other);
    await expect(other.initialize()).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
    await s.manager.destroy();
    await other.initialize();
    expect(s.sdk.setArea).toHaveBeenLastCalledWith(["GLOBAL"]);
  });

  it("does not resurrect after destroy during module loading", async () => {
    const s = setup();
    const loading = deferred<IAgoraRTC>();
    s.loadSDK.mockReturnValueOnce(loading.promise);
    const initializing = s.manager.initialize();
    const rejected = expect(initializing).rejects.toMatchObject({ code: "CANCELLED" });
    await s.manager.destroy();
    loading.resolve(s.sdk as unknown as IAgoraRTC);
    await rejected;
    expect(s.sdk.createClient).not.toHaveBeenCalled();
  });

  it("uses the exact channel and RTC UID, not the business identity or a numeric channel", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    expect(s.client.join).toHaveBeenCalledWith("app", "000123", "secret", "rtc-user");
    await s.manager.updateCredentials({ ...credentials, roomToken: "new-token" });
    expect(s.client.renewToken).toHaveBeenCalledWith("new-token");
    await expect(s.manager.updateCredentials({ ...credentials, roomID: "other" })).rejects.toMatchObject({ code: "SESSION_ERROR" });
  });

  it("stays silent on initial audio subscription and applies volume before play", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.manager.setRemoteAudioVolume(0, "bot");
    await s.manager.subscribeRemoteAudio("bot", true);
    expect(s.audio.play).not.toHaveBeenCalled();
    expect(s.manager.getRemoteAudioTrack("bot")).toMatchObject({ kind: "audio" });
    expect(s.audio.getMediaStreamTrack).toHaveBeenCalledOnce();
    expect(s.manager.getRemoteAudioTrack("unrelated-user")).toBeUndefined();
    s.manager.setRemoteAudioVolume(32, "bot");
    expect(s.audio.setVolume).toHaveBeenLastCalledWith(32);
    expect(s.audio.setVolume.mock.invocationCallOrder.at(-1)!).toBeLessThan(s.audio.play.mock.invocationCallOrder.at(-1)!);
    s.manager.setRemoteAudioVolume(0, "bot");
    expect(s.audio.stop).toHaveBeenCalled();
  });

  it("handles audio published after video without playing an unsubscribed track", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.user.hasAudio = false;
    s.manager.setRemoteAudioVolume(50, "bot");
    await s.manager.subscribeRemoteAudio("bot", true);
    s.user.hasAudio = true;
    s.emit("user-published", s.user, "audio");
    await vi.waitFor(() => expect(s.audio.play).toHaveBeenCalledOnce());
    await s.manager.subscribeRemoteAudio("bot", false);
    s.emit("user-published", s.user, "audio");
    expect(s.audio.play).toHaveBeenCalledOnce();
  });

  it("bridges video, UTF-8 messages and expiry events and ignores events after leave", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.emit("user-published", s.user, "video");
    expect(s.listener.onRemoteVideoPublished).toHaveBeenCalledWith("bot", true);
    expect(await s.manager.subscribeRemoteVideo("bot", true)).toBe(s.native);
    s.emit("stream-message", "bot", new TextEncoder().encode('{"text":"中文"}'));
    expect(s.listener.onCustomMessageReceived).toHaveBeenCalledWith("bot", '{"text":"中文"}');
    s.emit("token-privilege-will-expire");
    expect(s.listener.onTokenWillExpire).toHaveBeenCalledOnce();
    expect(s.listener.onTokenExpired).not.toHaveBeenCalled();
    s.emit("token-privilege-did-expire");
    s.emit("token-privilege-did-expire");
    expect(s.listener.onTokenExpired).toHaveBeenCalledOnce();
    await s.manager.leaveRoom();
    s.emit("token-privilege-did-expire");
    s.emit("user-published", s.user, "video");
    expect(s.listener.onTokenExpired).toHaveBeenCalledOnce();
    expect(s.listener.onRemoteVideoPublished).toHaveBeenCalledTimes(2);
  });

  it("renews a token that is only about to expire without rejoining", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.emit("token-privilege-will-expire");
    await s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    expect(s.client.renewToken).toHaveBeenCalledWith("new");
    expect(s.client.join).toHaveBeenCalledOnce();
    expect(s.client.leave).not.toHaveBeenCalled();
    expect(s.listener.onRoomRejoining).not.toHaveBeenCalled();
  });

  it("coalesces TOKEN_EXPIRE disconnection and expiry events without dropping subscription intent", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.listener.onRemoteVideoPublished.mockClear();
    s.emit("connection-state-change", "DISCONNECTED", "CONNECTED", "TOKEN_EXPIRE");
    s.emit("user-unpublished", s.user, "video");
    s.emit("user-left", s.user);
    s.emit("token-privilege-did-expire");
    expect(s.listener.onTokenExpired).toHaveBeenCalledOnce();
    expect(s.listener.onError).not.toHaveBeenCalled();
    expect(s.listener.onRemoteVideoPublished).not.toHaveBeenCalled();
    await s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    expect(s.client.renewToken).not.toHaveBeenCalled();
    expect(s.listener.onRemoteVideoPublished).toHaveBeenCalledWith("bot", true);
  });

  it("waits for a cancelled late join to finish before opening a new room", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const joined = deferred<string>();
    s.client.join.mockReturnValueOnce(joined.promise);
    s.emit("token-privilege-did-expire");
    const recovery = s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    const rejected = expect(recovery).rejects.toMatchObject({ code: "CANCELLED" });
    await vi.waitFor(() => expect(s.client.join).toHaveBeenCalledTimes(2));
    await s.manager.leaveRoom();
    await rejected;
    const newRoom = s.manager.joinRoom({ ...credentials, roomID: "second-room" });
    await Promise.resolve();
    expect(s.client.join).toHaveBeenCalledTimes(2);
    joined.resolve("rtc-user");
    await newRoom;
    expect(s.client.join).toHaveBeenLastCalledWith("app", "second-room", "secret", "rtc-user");
    const lastLeave = s.client.leave.mock.invocationCallOrder.at(-1)!;
    const lastJoin = s.client.join.mock.invocationCallOrder.at(-1)!;
    expect(lastLeave).toBeLessThan(lastJoin);
    await s.manager.sendRoomMessage("new-room-message");
  });

  it.each([0, 32])("rejoins after expiry and restores publication and audio at %s percent", async (volume) => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    const { video, audio } = await attachCamera(s, true);
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    await s.manager.publishLocalAudio();
    s.manager.setRemoteAudioVolume(volume, "bot");
    await s.manager.subscribeRemoteAudio("bot", true);
    s.audio.play.mockClear();
    s.client.publish.mockClear();
    s.client.localTracks = [];
    s.emit("token-privilege-did-expire");
    const next = { ...credentials, roomToken: "new" };
    await Promise.all([s.manager.updateCredentials(next), s.manager.updateCredentials(next)]);

    expect(s.client.renewToken).not.toHaveBeenCalled();
    expect(s.client.leave).toHaveBeenCalledOnce();
    expect(s.client.join).toHaveBeenCalledTimes(2);
    expect(s.client.join).toHaveBeenLastCalledWith("app", "000123", "new", "rtc-user");
    expect(s.client.publish.mock.calls).toEqual([[video], [audio]]);
    expect(video.close).not.toHaveBeenCalled();
    expect(s.sdk.createCustomVideoTrack).toHaveBeenCalledOnce();
    expect(s.sdk.createCustomAudioTrack).toHaveBeenCalledOnce();
    expect(s.listener.onRoomRejoining).toHaveBeenCalledOnce();
    expect(s.audio.setVolume).toHaveBeenLastCalledWith(volume);
    expect(s.audio.play).toHaveBeenCalledTimes(volume === 0 ? 0 : 1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it.each(["resolve", "reject"] as const)("upgrades an in-flight renewal to rejoin when it expires before %s", async (outcome) => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const renewal = deferred<void>();
    s.client.renewToken.mockReturnValueOnce(renewal.promise);
    const updated = s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    s.emit("token-privilege-did-expire");
    if (outcome === "resolve") renewal.resolve();
    else renewal.reject({ code: "TOKEN_EXPIRED" });
    await updated;
    expect(s.client.renewToken).toHaveBeenCalledOnce();
    expect(s.client.join).toHaveBeenCalledTimes(2);
    expect(s.listener.onRoomRejoining).toHaveBeenCalledOnce();
  });

  it("waits for rejoin before sending new room messages and honors mute changes during recovery", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.manager.setRemoteAudioVolume(32, "bot");
    await s.manager.subscribeRemoteAudio("bot", true);
    s.audio.play.mockClear();
    s.emit("token-privilege-did-expire");
    const joined = deferred<string>();
    s.client.join.mockReturnValueOnce(joined.promise);
    const updating = s.manager.updateCredentials({ ...credentials, roomToken: "new" });
    const sending = s.manager.sendRoomMessage("heartbeat");
    await vi.waitFor(() => expect(s.client.join).toHaveBeenCalledTimes(2));
    expect(s.client.sendStreamMessage).not.toHaveBeenCalled();
    s.manager.setRemoteAudioVolume(0, "bot");
    joined.resolve("rtc-user");
    await Promise.all([updating, sending]);
    expect(s.client.sendStreamMessage).toHaveBeenCalledWith("heartbeat", false);
    expect(s.audio.setVolume).toHaveBeenLastCalledWith(0);
    expect(s.audio.play).not.toHaveBeenCalled();
  });

  it.each(["leave", "join"] as const)("cancels recovery immediately during %s and never republishes after cancellation", async (phase) => {
    const s = setup();
    await s.manager.initialize();
    await attachCamera(s);
    await s.manager.joinRoom(credentials);
    await s.manager.publishLocalVideo();
    s.client.publish.mockClear();
    const leaving = deferred<void>();
    const joining = deferred<string>();
    if (phase === "leave") s.client.leave.mockReturnValueOnce(leaving.promise);
    else s.client.join.mockReturnValueOnce(joining.promise);
    s.emit("token-privilege-did-expire");
    const controller = new AbortController();
    const updating = s.manager.updateCredentials({ ...credentials, roomToken: "new" }, controller.signal);
    const rejected = expect(updating).rejects.toMatchObject({ code: "CANCELLED" });
    await vi.waitFor(() => expect(phase === "leave" ? s.client.leave : s.client.join).toHaveBeenCalledTimes(phase === "leave" ? 1 : 2));
    const sending = s.manager.sendRoomMessage("stop");
    const sendRejected = expect(sending).rejects.toMatchObject({ code: "CANCELLED" });
    controller.abort();
    await Promise.all([rejected, sendRejected]);
    await s.manager.leaveRoom();
    leaving.resolve();
    joining.resolve("rtc-user");
    await vi.waitFor(() => expect(s.client.leave).toHaveBeenCalledTimes(phase === "leave" ? 2 : 3));
    expect(s.client.publish).not.toHaveBeenCalled();
    expect(s.client.sendStreamMessage).not.toHaveBeenCalled();
  });

  it("propagates failed rejoin without attempting renewToken", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.emit("token-privilege-did-expire");
    s.client.join.mockRejectedValueOnce({ code: "INVALID_TOKEN", message: "token=secret" });
    await expect(s.manager.updateCredentials({ ...credentials, roomToken: "new" })).rejects.toThrow("Agora operation failed (INVALID_TOKEN)");
    expect(s.client.renewToken).not.toHaveBeenCalled();
    await s.manager.leaveRoom();
  });

  it("rebinds the generated video after rejoin without restarting its business task", async () => {
    const s = setup();
    await s.manager.initialize();
    await attachCamera(s);
    const heartbeat = new RoomHeartbeat({ rtcManager: s.manager });
    vi.spyOn(heartbeat, "start").mockImplementation(() => {});
    const bindings = vi.fn();
    const onCredentialsRequired = vi.fn();
    const roomController = new RoomController({ rtcManager: s.manager, heartbeat });
    s.client.sendStreamMessage.mockImplementation(async message => {
      const command = JSON.parse(message);
      if (command.xid) roomController.handleIncomingMessage("bot", JSON.stringify({ event: "xid_ack", xid: command.xid, count: 1 }));
    });
    const stream = new StreamController({ rtcManager: s.manager,
      roomController, remoteStreamListener: bindings, onCredentialsRequired });
    await stream.connect({ ...credentials, botID: "bot" }, false, () => {});
    stream.setRemoteAudioVolume(0);
    await stream.beginGeneration({ taskID: "same-task", videoFormat: new RealtimeVideoFormat({ width: 1920, height: 1024, fps: 30 }),
      context: new RealtimeContext({ prompt: "test" }) });
    await stream.activateRemoteAudio();
    s.emit("token-privilege-will-expire");
    s.emit("token-privilege-did-expire");
    expect(onCredentialsRequired).toHaveBeenCalledTimes(2);
    const newTrack = { kind: "video", id: "new-remote" } as MediaStreamTrack;
    s.client.subscribe.mockImplementation(async (_user, kind) => kind === "audio" ? s.audio : { getMediaStreamTrack: () => newTrack });
    await stream.updateCredentials({ ...credentials, roomToken: "new" });
    await vi.waitFor(() => expect(bindings).toHaveBeenLastCalledWith(expect.objectContaining({ videoTrack: newTrack })));
    expect(bindings).toHaveBeenCalledWith(null);
    expect(s.client.sendStreamMessage.mock.calls.filter(([message]) => JSON.parse(message).event === "start")).toHaveLength(1);
    expect(s.audio.play).not.toHaveBeenCalled();
    stream.setRemoteAudioVolume(0.32);
    expect(s.audio.setVolume).toHaveBeenLastCalledWith(32);
    expect(s.audio.play).toHaveBeenCalledOnce();
    await stream.disconnect();
  });

  it("propagates asynchronous send failures, redacts secrets and continues later sends", async () => {
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.client.sendStreamMessage.mockRejectedValueOnce({ code: "NETWORK_ERROR", message: "token=secret" });
    await expect(s.manager.sendRoomMessage("first")).rejects.toThrow("NETWORK_ERROR");
    await s.manager.sendRoomMessage("second");
    expect(s.client.sendStreamMessage).toHaveBeenLastCalledWith("second", false);
    await expect(s.manager.sendRoomMessage("中".repeat(334))).rejects.toMatchObject({ code: "INVALID_CONFIGURATION" });
  });

  it("delegates rate limits to Agora without delaying messages at the old packet or byte quotas", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const started = Date.now();
    for (let i = 0; i < 45; i++) {
      await s.manager.sendRoomMessage(String(i).padEnd(1000, "x"));
    }
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(45);
    expect(Date.now()).toBe(started);
    await s.manager.leaveRoom();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("submits new snapshots and ordered controls without waiting for earlier snapshot responses", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const first = deferred<void>();
    const second = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await s.manager.sendRoomMessage("point-1", "latest");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("point-2", "latest");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("stop");
    expect(s.client.sendStreamMessage.mock.calls).toEqual([
      ["point-1", false], ["point-2", false], ["stop", false],
    ]);

    first.resolve();
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.leaveRoom();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps 30Hz interaction submissions flowing through RoomController with 100ms gateway responses", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    const heartbeat = new RoomHeartbeat({ rtcManager: s.manager });
    vi.spyOn(heartbeat, "start").mockImplementation(() => {});
    const room = new RoomController({ rtcManager: s.manager, heartbeat });
    await room.join(credentials, () => {});
    s.client.sendStreamMessage.mockImplementation(() => new Promise<void>(resolve => { setTimeout(resolve, 100); }));
    const interaction = new InteractionController((taskID, points) => room.sendTracks(taskID, points));
    interaction.startInteraction("task", new RealtimeVideoFormat({ width: 1920, height: 1024, fps: 30 }));

    for (let i = 0; i < 30; i++) {
      interaction.submitInteraction({
        points: [{ x: i, y: 50 }], viewportSize: { width: 100, height: 100 }, contentMode: VideoContentMode.fill, mirrored: false,
      });
      await vi.advanceTimersByTimeAsync(34);
    }
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(30);
    const messages = s.client.sendStreamMessage.mock.calls.map(([message]) => JSON.parse(message));
    expect(messages.every(message => message.event === "tracks" && message.runtime === undefined)).toBe(true);

    interaction.stopInteraction();
    await room.leave();
    await vi.advanceTimersByTimeAsync(100);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still waits for an ordered control before dispatching its following snapshot", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const ack = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(ack.promise);
    const start = s.manager.sendRoomMessage("start");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("point", "latest");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls).toEqual([["start", false]]);

    ack.resolve();
    await start;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls).toEqual([["start", false], ["point", false]]);
  });

  it("keeps only the newest snapshot while waiting for a control response", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const ack = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(ack.promise);
    const start = s.manager.sendRoomMessage("start");
    await vi.advanceTimersByTimeAsync(0);

    await s.manager.sendRoomMessage("old-point", "latest");
    await vi.advanceTimersByTimeAsync(100);
    await s.manager.sendRoomMessage("new-point", "latest");
    await s.manager.sendRoomMessage("latest-point", "latest");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls).toEqual([["start", false]]);

    ack.resolve();
    await start;
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls).toEqual([["start", false], ["latest-point", false]]);
  });

  it("preserves the latest snapshot across a heartbeat while giving the heartbeat priority", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const ack = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(ack.promise);
    const start = s.manager.sendRoomMessage("start");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("point", "latest");
    await vi.advanceTimersByTimeAsync(0);
    const heartbeat = s.manager.sendRoomMessage("heartbeat");
    ack.resolve();
    await Promise.all([start, heartbeat]);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls.slice(-2)).toEqual([["heartbeat", false], ["point", false]]);
  });

  it("observes failed snapshot responses without rejecting accepted submissions or blocking controls", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    s.client.sendStreamMessage.mockRejectedValueOnce(new Error("network"));
    await expect(s.manager.sendRoomMessage("point", "latest")).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("stop", "barrier");
    expect(s.client.sendStreamMessage).toHaveBeenLastCalledWith("stop", false);
  });

  it("drops unsent snapshots at an ordered barrier and never revives them in another room", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const ack = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(ack.promise);
    const start = s.manager.sendRoomMessage("start");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("obsolete", "latest");
    await vi.advanceTimersByTimeAsync(0);
    const stop = s.manager.sendRoomMessage("stop", "barrier");
    ack.resolve();
    await Promise.all([start, stop]);
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(2);
    expect(s.client.sendStreamMessage).toHaveBeenLastCalledWith("stop", false);

    const previousRoomResponse = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(previousRoomResponse.promise);
    const pendingControl = s.manager.sendRoomMessage("change-condition");
    const cancelled = expect(pendingControl).rejects.toMatchObject({ code: "CANCELLED" });
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.sendRoomMessage("old-room", "latest");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.leaveRoom();
    await cancelled;
    await s.manager.joinRoom({ ...credentials, roomID: "new-room" });
    await s.manager.sendRoomMessage("new-room", "latest");
    await vi.advanceTimersByTimeAsync(0);
    previousRoomResponse.reject(new Error("late rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage.mock.calls.some(([message]) => message === "old-room")).toBe(false);
    expect(s.client.sendStreamMessage).toHaveBeenLastCalledWith("new-room", false);
  });

  it("bounds in-flight snapshots and releases every timer on leave despite late responses", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const ack = deferred<void>();
    s.client.sendStreamMessage.mockReturnValue(ack.promise);
    for (let i = 0; i < 30; i++) {
      await s.manager.sendRoomMessage(`point-${i}`, "latest");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(30);
    await vi.advanceTimersByTimeAsync(1000);
    await s.manager.sendRoomMessage("final", "latest");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage).toHaveBeenCalledTimes(30);

    ack.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage).toHaveBeenLastCalledWith("final", false);
    const late = deferred<void>();
    s.client.sendStreamMessage.mockReturnValue(late.promise);
    await s.manager.sendRoomMessage("pending", "latest");
    await vi.advanceTimersByTimeAsync(0);
    await s.manager.leaveRoom();
    expect(vi.getTimerCount()).toBe(0);
    late.reject(new Error("late rejection"));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["timeout", "leave"])("bounds an in-flight send on %s and safely consumes late rejection", async (outcome) => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    const sending = deferred<void>();
    s.client.sendStreamMessage.mockReturnValueOnce(sending.promise);
    const pending = s.manager.sendRoomMessage("start");
    const rejected = expect(pending).rejects.toMatchObject({ code: outcome === "timeout" ? "TIMEOUT" : "CANCELLED" });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.client.sendStreamMessage).toHaveBeenCalledOnce();
    if (outcome === "timeout") await vi.advanceTimersByTimeAsync(5000);
    else await s.manager.leaveRoom();
    await rejected;
    sending.reject(new Error("late"));
    await Promise.resolve();
    await s.manager.leaveRoom();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("samples independent of logging, converts bps and ratios, and leaves unsupported metrics absent", async () => {
    vi.useFakeTimers();
    const s = setup();
    await s.manager.initialize();
    await s.manager.joinRoom(credentials);
    await vi.advanceTimersByTimeAsync(2000);
    const local = s.listener.onLocalVideoStatistics.mock.calls[0]![0];
    expect(local).toEqual({ width: 1920, height: 1024, captureFrameRate: 29, sendFrameRate: 30, bitrateKbps: 6000, packetLossPercent: 2 });
    expect(local.encodeFrameRate).toBeUndefined();
    const remote = s.listener.onRemoteVideoStatistics.mock.calls[0]![0][0];
    expect(remote).toEqual({ userID: "bot", width: 1920, height: 1024, decodeFrameRate: 24, renderFrameRate: 23, bitrateKbps: 5000, packetLossPercent: 3, endToEndDelayMs: 90 });
    s.emit("network-quality", { uplinkNetworkQuality: 1, downlinkNetworkQuality: 2 });
    expect(s.listener.onNetworkStatistics).toHaveBeenCalledWith({ uplink: RealtimeNetworkQualityLevel.excellent, downlink: RealtimeNetworkQualityLevel.good });
    await s.manager.leaveRoom();
    await vi.advanceTimersByTimeAsync(4000);
    expect(s.listener.onLocalVideoStatistics).toHaveBeenCalledOnce();
  });
});
