import { RealtimeCamera } from "../src/Service/Realtime/RealtimeCamera";
import { RealtimeMicrophone } from "../src/Service/Realtime/RealtimeMicrophone";
import { RtcProvider } from "../src/Foundation/RTC/RtcProvider";
import type { ApiServicing } from "../src/Service/Network/ApiServicing";
import { RemoteMediaFrameController } from "../src/Render/Video/RemoteMediaFrameController";
import type { RemoteMediaTracks } from "../src/Foundation/Media/RemoteMediaTracks";
import { TrajectoryRegistry } from "../src/Render/Trajectory/TrajectoryRegistry";
import { QualityHistory } from "../src/Stream/Quality/QualityHistory";
import type { RtcManaging } from "../src/Foundation/RTC/RtcManaging";
import { VideoController } from "../src/Media/Video/VideoController";
import { ImageController } from "../src/Media/Image/ImageController";
import { ExternalVideoController } from "../src/Media/External/ExternalVideoController";
import type { RealtimeExternalVideoSource } from "../src/Media/External/RealtimeExternalVideoSource";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RealtimeNetworkQualityListener } from "../src/Service/Realtime/RealtimeNetworkQuality";
import { RealtimeNetworkQualityLevel } from "../src/Service/Realtime/RealtimeNetworkQuality";
import { networkQualityLevel } from "../src/Foundation/RTC/RtcQualityConverter";
import { XmaxError, XmaxErrorCode } from "../src/Foundation/Errors/XmaxError";
import { CameraPosition } from "../src/Foundation/Media/Camera/CameraPosition";
import type { CameraControlling, CameraPreviewReadyHandler, CameraStreamOptions } from "../src/Media/Camera/CameraControlling";
import { RealtimeConfiguration } from "../src/Core/Realtime/RealtimeConfiguration";
import { XmaxEnvironment } from "../src/Core/XmaxEnvironment";
import { RealtimeCameraFormat, cameraFormatSize } from "../src/Service/Realtime/RealtimeCameraFormat";
import { RealtimeQualityLevel } from "../src/Stream/Quality/RealtimeQualityLevel";
import { RealtimeModel, defaultCameraVideoFormat, supportedVideoFormats } from "../src/Service/Realtime/RealtimeModel";
import { XmaxRealtimeManager } from "../src/Core/Realtime/XmaxRealtimeManager";
import { RealtimeContext } from "../src/Service/Realtime/RealtimeContext";
import { RealtimeMediaStream } from "../src/Service/Realtime/RealtimeMediaStream";
import { RealtimeSession } from "../src/Service/Realtime/RealtimeSession";
import { RealtimeSessionConnection } from "../src/Service/Realtime/RealtimeSessionConnection";
import type {
  RealtimeSessionHeartbeatHandlers,
  RealtimeSessionServicing,
} from "../src/Service/Realtime/RealtimeSessionServicing";
import { RealtimeConnectionState } from "../src/Service/Realtime/RealtimeState";
import type { RtcEventListener } from "../src/Foundation/RTC/RtcEventListener";
import { RealtimeVideoEncoderPreference, RealtimeVideoFormat } from "../src/Service/Realtime/RealtimeVideoFormat";
import { RealtimeVideoTrack } from "../src/Service/Realtime/RealtimeVideoTrack";
import { StreamID } from "../src/Stream/StreamID";
import type { RealtimeTiming } from "../src/Service/Realtime/RealtimeTimingSnapshot";
import type { DownlinkVideoStatisticsListener, UplinkVideoStatisticsListener } from "../src/Foundation/RTC/VideoStatistics";
import { VideoRenderRegistry } from "../src/Render/Video/VideoRenderRegistry";
import { VideoContentMode } from "../src/Foundation/Media/Video/VideoContentMode";
import type {
  StreamControlling,
  StreamGenerationOptions,
} from "../src/Stream/StreamControlling";

/** Node 环境没有 MediaStream，提供最小实现供渲染绑定逻辑使用。 */
class MediaStreamStub {
  private tracks: MediaStreamTrack[];

  constructor(tracks: MediaStreamTrack[] = []) {
    this.tracks = [...tracks];
  }

  addTrack(track: MediaStreamTrack): void {
    this.tracks.push(track);
  }

  removeTrack(track: MediaStreamTrack): void {
    this.tracks = this.tracks.filter((item) => item !== track);
  }

  getTracks(): MediaStreamTrack[] {
    return [...this.tracks];
  }
}

(globalThis as Record<string, unknown>).MediaStream ??= MediaStreamStub;

/** 可控的异步结果。 */
interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function makeDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const testVideoFormat = new RealtimeVideoFormat({
  width: 1280,
  height: 720,
  fps: 30,
});

/** 相机控制器桩：直接持有当前轨道，记录停止次数。 */
class CameraControllingStub implements CameraControlling {
  currentTrack?: RealtimeVideoTrack;
  useMicrophone = true;
  warmupMs = 0;
  stopCalls = 0;
  previewReadyHandler?: CameraPreviewReadyHandler;
  waitForCameraWarmup = vi.fn(async (_signal: AbortSignal): Promise<void> => {});
  setLocalMediaFrameListener = vi.fn(async (..._args: Parameters<CameraControlling["setLocalMediaFrameListener"]>) => {});
  async prepareForConnection(..._args: Parameters<CameraControlling["prepareForConnection"]>): Promise<void> {}
  async releaseConnectionMedia(): Promise<void> {}
  updateVideoFormat = vi.fn(async (format: RealtimeVideoFormat): Promise<void> => {
    this.currentTrack?.updateVideoFormat(format);
  });

  setPreviewReadyHandler(handler?: CameraPreviewReadyHandler): void {
    this.previewReadyHandler = handler;
  }

  async createLocalCameraStream(options: CameraStreamOptions): Promise<RealtimeMediaStream> {
    this.warmupMs = options.warmupMs ?? 0;
    this.useMicrophone = options.microphone !== undefined && options.microphone.kind !== "disabled";
    const track = new RealtimeVideoTrack({
      id: "video0",
      videoFormat: options.videoFormat,
      position: options.camera.kind === "position" ? options.camera.position : undefined,
    });
    this.currentTrack = track;
    return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
  }

  async stopLocalCameraStream(): Promise<void> {
    this.stopCalls += 1;
    this.currentTrack = undefined;
  }

  async switchCamera(): Promise<RealtimeMediaStream> {
    const track = this.currentTrack;
    if (!track) {
      throw new XmaxError(XmaxErrorCode.rtcError, "no camera");
    }
    return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
  }

  /** 准备一条由该控制器持有的本地轨道。 */
  makeActiveTrack(): RealtimeVideoTrack {
    this.warmupMs = 200;
    const track = new RealtimeVideoTrack({
      id: "video0",
      videoFormat: testVideoFormat,
      position: CameraPosition.front,
    });
    this.currentTrack = track;
    return track;
  }
}

/** 传输层桩：记录全部调用，生成确认由测试手动控制。 */
class StreamControllingStub implements StreamControlling {
  hasPublishedLocalAudio = false;
  private readonly resultAudioTrack = Object.assign(new EventTarget(), {
    kind: "audio", muted: false, readyState: "live",
  }) as MediaStreamTrack;

  getStartupAudioTrack(): MediaStreamTrack | undefined {
    return this.hasPublishedLocalAudio ? this.resultAudioTrack : undefined;
  }

  remoteMediaListener?: (tracks?: RemoteMediaTracks) => void;
  setRemoteMediaListener(listener?: (tracks?: RemoteMediaTracks) => void): void { this.remoteMediaListener = listener; }
  async updateCredentials(): Promise<void> {}
  networkStatisticsListener?: RealtimeNetworkQualityListener;

  setNetworkQualityListener(listener?: RealtimeNetworkQualityListener): void {
    this.networkStatisticsListener = listener;
  }

  remoteVideoStatisticsListener?: DownlinkVideoStatisticsListener;

  setDownlinkVideoStatisticsListener(listener?: DownlinkVideoStatisticsListener): void {
    this.remoteVideoStatisticsListener = listener;
  }

  localVideoStatisticsListener?: UplinkVideoStatisticsListener;

  setUplinkVideoStatisticsListener(listener?: UplinkVideoStatisticsListener): void {
    this.localVideoStatisticsListener = listener;
  }

  connectCalls: { connection: RealtimeSessionConnection; includeLocalAudio: boolean }[] = [];
  disconnectCalls = 0;
  beginCalls: StreamGenerationOptions[] = [];
  updateCalls: StreamGenerationOptions[] = [];
  stopGenerationCalls: string[] = [];
  activateAudioCalls = 0;
  volumes: number[] = [];

  failConnect?: XmaxError;
  failBegin?: XmaxError;
  failEncoderConfig?: XmaxError;
  confirmationDeferreds: Deferred<void>[] = [];
  encoderConfigFormats: RealtimeVideoFormat[] = [];

  async updateUplinkFrameRate(fps: number): Promise<RealtimeVideoFormat> {
    const previous = this.encoderConfigFormats.at(-1)!;
    const format = new RealtimeVideoFormat({ ...previous, fps, minimumBitrate: 1000, maximumBitrate: 4000 });
    await this.updateUplinkVideoFormat(format);
    return format;
  }

  async updateUplinkVideoFormat(videoFormat: RealtimeVideoFormat): Promise<void> {
    if (this.failEncoderConfig) {
      throw this.failEncoderConfig;
    }
    this.encoderConfigFormats.push(videoFormat);
  }

  async connect(
    connection: RealtimeSessionConnection,
    includeLocalAudio: boolean,
    ensureActive: () => void,
    beforePublish?: () => Promise<void>,
    measureRtcJoin?: () => () => void,
  ): Promise<void> {
    const completeRtcJoin = measureRtcJoin?.();
    if (this.failConnect) {
      throw this.failConnect;
    }
    this.connectCalls.push({ connection, includeLocalAudio });
    this.hasPublishedLocalAudio = includeLocalAudio;
    ensureActive();
    completeRtcJoin?.();
    await beforePublish?.();
    ensureActive();
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
    this.hasPublishedLocalAudio = false;
  }

  onGenerationConfirmed?: () => void;

  bindResultTrack(manager: XmaxRealtimeManager): void {
    const connection = manager["connectionManager"];
    this.onGenerationConfirmed = () => {
      const track = connection.makeRemoteStream().videoTrack!;
      track.mediaStreamTrack ??= Object.assign(new EventTarget(), {
        kind: "video", muted: false, readyState: "live",
      }) as MediaStreamTrack;
    };
  }

  beginGeneration(options: StreamGenerationOptions): Promise<void> {
    if (this.failBegin) {
      throw this.failBegin;
    }
    this.beginCalls.push(options);
    const deferred = makeDeferred<void>();
    this.confirmationDeferreds.push(deferred);
    return deferred.promise.then(() => this.onGenerationConfirmed?.());
  }

  async activateRemoteAudio(): Promise<void> {
    this.activateAudioCalls += 1;
  }

  async updateGeneration(options: StreamGenerationOptions): Promise<void> {
    this.updateCalls.push(options);
  }

  updateDownlinkVideoResolution = vi.fn();

  async stopGeneration(taskID: string): Promise<void> {
    this.stopGenerationCalls.push(taskID);
  }

  async sendTracks(): Promise<void> {}

  setRemoteAudioVolume(volume: number): void {
    this.volumes.push(volume);
  }
}

/** 会话 Service 桩：返回固定会话，记录心跳与关闭调用。 */
class RealtimeSessionServicingStub implements RealtimeSessionServicing {
  async heartbeatSession(): Promise<RealtimeSession> { return this.session; }
  readonly session = new RealtimeSession({
    id: "session-1",
    userID: "user-1",
    status: "ACTIVE",
    connection: new RealtimeSessionConnection({
      provider: RtcProvider.trtc,
      roomID: "room-1",
      sdkAppID: "app-1",
      userID: "rtc-user-1",
      userSig: "sig-1",
      privateMapKey: "key-1",
      botID: "bot-1",
    }),
  });

  createCalls = 0;
  failCreate?: XmaxError;
  heartbeatSessionID?: string;
  heartbeatHandlers?: RealtimeSessionHeartbeatHandlers;
  firstHeartbeatGraceSeconds?: number;
  stopHeartbeatCalls = 0;
  closedSessionIDs: string[] = [];

  async createSession(): Promise<RealtimeSession> {
    this.createCalls += 1;
    if (this.failCreate) {
      throw this.failCreate;
    }
    return this.session;
  }

  startHeartbeat(
    sessionID: string,
    handlers: RealtimeSessionHeartbeatHandlers,
    firstHeartbeatGraceSeconds?: number,
  ): void {
    this.heartbeatSessionID = sessionID;
    this.heartbeatHandlers = handlers;
    this.firstHeartbeatGraceSeconds = firstHeartbeatGraceSeconds;
  }

  stopHeartbeat(): void {
    this.stopHeartbeatCalls += 1;
  }

  async closeSession(sessionID: string): Promise<void> {
    this.closedSessionIDs.push(sessionID);
  }
}

/** 组装 Manager 与各层桩。 */
function makeManager(model = "test-trtc", adaptiveQualityEnabled = true, environment?: XmaxEnvironment) {
  const camera = new CameraControllingStub();
  const stream = new StreamControllingStub();
  const session = new RealtimeSessionServicingStub();
  const rtc = {
    supportsRemoteAudioVolumeControl: true,
    initialize: vi.fn(async () => {}), destroy: vi.fn(async () => {}),
    setExternalMediaTracks: vi.fn(async (_tracks: { videoTrack: MediaStreamTrack; audioTrack?: MediaStreamTrack }) => {}),
  };
  const manager = new XmaxRealtimeManager(
    new RealtimeConfiguration({
      model,
      provider: model === "test-trtc" ? RtcProvider.trtc : model === "test-vertc" ? RtcProvider.vertc : undefined,
      isAdaptiveQualityEnabled: adaptiveQualityEnabled,
    }),
    {
      environment,
      cameraController: camera,
      streamController: stream,
      sessionService: session,
      rtcManager: rtc as unknown as RtcManaging,
    },
  );
  stream.bindResultTrack(manager);
  return { manager, camera, stream, session, rtc };
}

/** 模拟 SDK 视频视图报告首帧与预热完成，不推进业务确认。 */
function completeRenderWarmup(remote: RealtimeMediaStream): void {
  const binding = VideoRenderRegistry.binding(remote.videoTrack!)!;
  binding.frameDisplayHandler?.();
  binding.renderWarmupCompletedHandler?.();
}

async function startDisplayedGeneration(
  manager: XmaxRealtimeManager,
  stream: StreamControllingStub,
  localStream: RealtimeMediaStream,
): Promise<RealtimeMediaStream> {
  const pending = manager.startGeneration({ localStream, context: testContext });
  await vi.waitFor(() => expect(stream.confirmationDeferreds).toHaveLength(1));
  stream.confirmationDeferreds[0]!.resolve();
  const remote = await pending;
  completeRenderWarmup(remote);
  return remote;
}

/** 准备本地流并返回。 */
function makeLocalStream(camera: CameraControllingStub): RealtimeMediaStream {
  const track = camera.makeActiveTrack();
  return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
}

const testContext = new RealtimeContext({ prompt: "a red cube" });

describe("resolved media size observation", () => {
  async function camera() {
    const s = makeManager();
    const local = await s.manager.createLocalCameraStream({
      videoFormat: testVideoFormat,
      camera: RealtimeCamera.position(CameraPosition.front),
      microphone: RealtimeMicrophone.disabled,
    });
    s.camera.previewReadyHandler?.(() => true);
    await vi.waitFor(() => expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready));
    return { ...s, local };
  }

  it("reports the resolved baseline before creation returns and replays it to late listeners", async () => {
    const s = makeManager();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    await s.manager.createLocalCameraStream({ videoFormat: testVideoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled });
    expect(listener).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    const snapshot = listener.mock.lastCall![0];
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Reflect.set(snapshot, "width", 1)).toBe(false);
    expect(s.manager.currentCameraFormat?.width).toBe(1280);
    const late = vi.fn();
    s.manager.setResolvedMediaSizeListener(late);
    expect(late).toHaveBeenCalledOnce();
    expect(late).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    s.manager.setResolvedMediaSizeListener(undefined);
    await s.manager.close();
    expect(late).toHaveBeenCalledOnce();
  });

  it("reports successful camera-size changes but excludes encoding-only updates and failures", async () => {
    const s = await camera();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await s.manager.updateCameraFormat(new RealtimeVideoFormat({ width: 1080, height: 1920, fps: 30 }));
    expect(listener).toHaveBeenLastCalledWith({ width: 1080, height: 1920 });
    const count = listener.mock.calls.length;
    await s.manager.updateCameraFormat(new RealtimeVideoFormat({ width: 1080, height: 1920, fps: 24 }));
    s.camera.updateVideoFormat.mockRejectedValueOnce(new Error("capture failed"));
    await expect(s.manager.updateCameraFormat(testVideoFormat)).rejects.toThrow("capture failed");
    expect(listener).toHaveBeenCalledTimes(count);
    await s.manager.close();
    expect(listener).toHaveBeenLastCalledWith(undefined);
  });

  it("retains the baseline through uplink and downlink changes and disconnection", async () => {
    const s = await camera();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await startDisplayedGeneration(s.manager, s.stream, s.local);
    await s.manager.setUplinkQualityLevel(RealtimeQualityLevel.l3);
    await s.manager.setDownlinkQualityLevel(RealtimeQualityLevel.l3);
    await s.manager.updateUplinkVideoFormat(new RealtimeVideoFormat({ width: 640, height: 360, fps: 15 }));
    expect(s.local.videoTrack?.videoFormat?.width).toBe(640);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    await s.manager.disconnect();
    expect(listener).toHaveBeenCalledOnce();
    await s.manager.close();
    expect(listener).toHaveBeenLastCalledWith(undefined);
  });

  it("clears released media and retains the listener for another source after close", async () => {
    const s = await camera();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await s.manager.close();
    await s.manager.createLocalCameraStream({ videoFormat: testVideoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled });
    expect(listener.mock.calls.map(call => call[0])).toEqual([
      { width: 1280, height: 720 }, undefined, { width: 1280, height: 720 },
    ]);
    await s.manager.close();
  });

  it.each(["throw", "reject"])("isolates observer failures that %s", async mode => {
    const s = makeManager();
    s.manager.setResolvedMediaSizeListener(() => {
      if (mode === "throw") throw new Error("observer failed");
      return Promise.reject(new Error("observer failed"));
    });
    await s.manager.createLocalCameraStream({ videoFormat: testVideoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled });
    await s.manager.close();
  });

  it("does not publish a size when media creation fails", async () => {
    const s = makeManager();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    vi.spyOn(s.camera, "createLocalCameraStream").mockRejectedValueOnce(new Error("capture failed"));
    await expect(s.manager.createLocalCameraStream({ videoFormat: testVideoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled })).rejects.toThrow("capture failed");
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    await s.manager.close();
  });
});

describe("XmaxRealtimeManager camera formats", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(Object.values(RealtimeCameraFormat))("resolves %s to a model video format before capture", async cameraFormat => {
    const size = cameraFormatSize(cameraFormat);
    const matches = (format: RealtimeVideoFormat) => format.width === size.width && format.height === size.height;
    const model = supportedVideoFormats(RealtimeModel.x2_1).some(matches) ? RealtimeModel.x2_1 : RealtimeModel.x2_1_flash;
    const expected = supportedVideoFormats(model).find(matches)!;
    const s = makeManager(model);
    const create = vi.spyOn(s.camera, "createLocalCameraStream");
    const local = await s.manager.createLocalCameraStream({
      videoFormat: cameraFormat, camera: RealtimeCamera.position(CameraPosition.back), microphone: RealtimeMicrophone.systemDefault, warmupMs: 0,
    });
    expect(create).toHaveBeenCalledWith({ videoFormat: expected, camera: RealtimeCamera.position(CameraPosition.back),
      microphone: RealtimeMicrophone.systemDefault, warmupMs: 0 }, expect.any(AbortSignal));
    expect(local.videoTrack?.videoFormat).toEqual(expected);
    expect(s.manager.currentCameraFormat).toEqual(expected);
    expect(s.session.createCalls).toBe(0);
    await s.manager.close();
  });

  it("rejects unknown or unsupported camera formats before starting capture", async () => {
    for (const [model, cameraFormat] of [
      [RealtimeModel.x2_1, "invalid-camera-format"],
      [RealtimeModel.x2_0, RealtimeCameraFormat.resolution1080x1920],
      [RealtimeModel.x2_1_flash, RealtimeCameraFormat.resolution1080x1920],
    ] as const) {
      const s = makeManager(model);
      const create = vi.spyOn(s.camera, "createLocalCameraStream");
      await expect(s.manager.createLocalCameraStream({ videoFormat: cameraFormat as RealtimeCameraFormat,
        camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled })).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
      expect(create).not.toHaveBeenCalled();
      expect(s.rtc.initialize).not.toHaveBeenCalled();
      expect(s.session.createCalls).toBe(0);
      await s.manager.close();
    }
  });

  it.each([undefined, RealtimeCamera.device("camera-id")])(
    "opens a camera with the default video format and microphone disabled using selection %s",
    async camera => {
      const s = makeManager();
      const create = vi.spyOn(s.camera, "createLocalCameraStream");
      const stream = await s.manager.createLocalCameraStream(camera && { camera });
      const expected = defaultCameraVideoFormat(RealtimeModel.x2_1);
      expect(create).toHaveBeenCalledWith({
        camera: camera ?? RealtimeCamera.position(CameraPosition.front),
        microphone: RealtimeMicrophone.disabled,
        videoFormat: expected,
      }, expect.any(AbortSignal));
      expect(stream.videoTrack?.videoFormat).toEqual(expected);
      await s.manager.close();
    }
  );

  it("uses a front-facing camera when only a preset is supplied", async () => {
    const s = makeManager();
    const local = await s.manager.createLocalCameraStream({ videoFormat: RealtimeCameraFormat.resolution1080x1920 });
    expect(local.videoTrack?.position).toBe(CameraPosition.front);
    expect(local.videoTrack?.videoFormat).toMatchObject({ width: 1080, height: 1920 });
    await s.manager.close();
  });

  it("rejects legacy preset and position fields from JavaScript", async () => {
    type Options = Parameters<XmaxRealtimeManager["createLocalCameraStream"]>[0];
    const common = { camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled };
    for (const options of [
      { position: CameraPosition.front, videoFormat: testVideoFormat },
      { ...common, preset: RealtimeCameraFormat.resolution1080x1920 },
    ]) {
      const s = makeManager();
      const create = vi.spyOn(s.camera, "createLocalCameraStream");
      await expect(s.manager.createLocalCameraStream(options as unknown as Options)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
      expect(create).not.toHaveBeenCalled();
      await s.manager.close();
    }
  });

  async function preview() {
    const s = makeManager();
    const format = new RealtimeVideoFormat({ width: 1080, height: 1920, fps: 24, minimumBitrate: 1000, maximumBitrate: 4000 });
    const local = await s.manager.createLocalCameraStream({ videoFormat: format, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled });
    s.camera.previewReadyHandler?.(() => true);
    await vi.waitFor(() => expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready));
    return { ...s, local, format };
  }

  it("switches preview presets without replacing the SDK track or bitrate options", async () => {
    const s = await preview();
    expect(s.manager.currentCameraFormat).toEqual(s.format);
    const track = s.local.videoTrack;
    await s.manager.updateCameraFormat(RealtimeCameraFormat.resolution1408x1408);
    expect(s.local.videoTrack).toBe(track);
    expect(s.manager.currentCameraFormat).toEqual(s.format.resized(1408, 1408));
    expect(s.stream.encoderConfigFormats).toHaveLength(0);
    expect(s.session.createCalls).toBe(0);
    await s.manager.connect(s.local);
    await expect(s.manager.updateCameraFormat(RealtimeCameraFormat.resolution1920x1080)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    await s.manager.close();
    expect(s.manager.currentCameraFormat).toBeUndefined();
  });

  it("keeps the original media format after failure and prevents overlapping updates", async () => {
    const s = await preview();
    s.camera.updateVideoFormat.mockRejectedValueOnce(new Error("capture failed"));
    await expect(s.manager.updateCameraFormat(RealtimeCameraFormat.resolution1408x1408)).rejects.toThrow("capture failed");
    expect(s.manager.currentCameraFormat).toBe(s.format);
    const gate = makeDeferred<void>();
    s.camera.updateVideoFormat.mockReturnValueOnce(gate.promise);
    const pending = s.manager.updateCameraFormat(RealtimeCameraFormat.resolution1408x1408);
    await expect(s.manager.updateCameraFormat(RealtimeCameraFormat.resolution1920x1080)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    const closing = s.manager.close();
    gate.resolve(); await rejected; await closing;
    expect(s.manager.currentCameraFormat).toBeUndefined();
  });
});

describe("XmaxRealtimeManager interaction lifecycle", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each(["test-trtc", RealtimeModel.x2_1, "test-vertc"])("binds %s output gestures only after generation and keeps model coordinates during quality changes", async model => {
    const s = makeManager(model);
    const provider = s.manager.configuration.provider;
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({ id: "interaction-session", connection: {
        provider, appID: "app", roomID: "room", userID: "user", roomToken: "token", botID: "bot",
      } }));
    }
    const send = vi.spyOn(s.stream, "sendTracks");
    const local = makeLocalStream(s.camera);
    const remote = await s.manager.connect(local);
    const binding = TrajectoryRegistry.binding(remote.videoTrack!)!;
    const sample = { points: [{ x: 320, y: 180 }], viewportSize: { width: 640, height: 360 }, contentMode: VideoContentMode.fill, mirrored: false };
    expect(TrajectoryRegistry.binding(local.videoTrack!)).toBeUndefined();
    binding.submit(sample);
    expect(send).not.toHaveBeenCalled();

    const start = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    binding.submit(sample);
    expect(send).not.toHaveBeenCalled();
    s.stream.confirmationDeferreds[0]!.resolve();
    await start;
    completeRenderWarmup(remote);
    const taskID = s.manager.currentState.taskID;
    binding.submit(sample);
    expect(send).toHaveBeenLastCalledWith(taskID, [{ x: 0.5, y: 0.5 }]);
    await Promise.resolve();

    if (provider !== RtcProvider.vertc) {
      await s.manager.adjustUplinkQuality("downgrade");
      await s.manager.adjustDownlinkQuality("downgrade");
      binding.submit(sample);
      expect(send).toHaveBeenLastCalledWith(taskID, [{ x: 0.5, y: 0.5 }]);
      await Promise.resolve();
    }
    await s.manager.startGeneration({ localStream: local, context: new RealtimeContext({ prompt: "drag" }) });
    binding.submit(sample);
    expect(send).toHaveBeenLastCalledWith(taskID, [{ x: 0.5, y: 0.5 }]);
    await Promise.resolve();
    const count = send.mock.calls.length;

    await s.manager.disconnect();
    expect(TrajectoryRegistry.binding(remote.videoTrack!)).toBeUndefined();
    binding.submit(sample);
    expect(send).toHaveBeenCalledTimes(count);
    expect(local.videoTrack).toBe(s.camera.currentTrack);
    await s.manager.close();
  });

  it("never enables interaction after failed generation confirmation", async () => {
    const s = makeManager();
    const local = makeLocalStream(s.camera);
    const remote = await s.manager.connect(local);
    const binding = TrajectoryRegistry.binding(remote.videoTrack!)!;
    const send = vi.spyOn(s.stream, "sendTracks");
    const start = s.manager.startGeneration({ localStream: local, context: testContext });
    const rejected = expect(start).rejects.toThrow("generation failed");
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    s.stream.confirmationDeferreds[0]!.reject(new Error("generation failed"));
    await rejected;
    binding.submit({ points: [{ x: 1, y: 1 }], viewportSize: { width: 100, height: 100 }, contentMode: VideoContentMode.fill, mirrored: false });
    expect(send).not.toHaveBeenCalled();
    await s.manager.close();
  });
});

describe("XmaxRealtimeManager adaptive quality", () => {
  const adaptiveModel = RealtimeModel.x2_1;
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function historyStorage() {
    const values = new Map<string, string>();
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    };
    vi.stubGlobal("localStorage", storage);
    return storage;
  }

  function setup(fps = 30, model: string = adaptiveModel, adaptiveQualityEnabled = true) {
    const s = makeManager(model, adaptiveQualityEnabled);
    if (s.manager.configuration.provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "adaptive-session", connection: { provider: s.manager.configuration.provider, roomID: "room", appID: "app",
          userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    const localStream = makeLocalStream(s.camera);
    localStream.videoTrack!.updateVideoFormat(new RealtimeVideoFormat({ ...testVideoFormat, width: 1920, height: 1024, fps }));
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const sample = async (uplink: 0 | 1 | 2 | 3 | 4 | 5 | 6, downlink: 0 | 1 | 2 | 3 | 4 | 5 | 6 = 1) => {
      now += 2000;
      s.stream.networkStatisticsListener?.({ uplink: networkQualityLevel(uplink), downlink: networkQualityLevel(downlink) });
      // 自动调档跨控制器/协调器多个 Promise 边界，等待本次事件的微任务结束。
      await new Promise(resolve => setTimeout(resolve, 0));
    };
    const samples = async (quality: 1 | 4 | 5, count: number) => {
      for (let i = 0; i < count; i++) await sample(quality);
    };
    const start = async () => {
      const count = s.stream.beginCalls.length;
      const starting = s.manager.startGeneration({ localStream, context: testContext });
      await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(count + 1));
      s.stream.confirmationDeferreds[count]!.resolve();
      const remote = await starting;
      completeRenderWarmup(remote);
      return remote;
    };
    return { ...s, localStream, sample, samples, start };
  }

  it("exposes typed levels, retains the media baseline and continues automatic adaptation after manual selection", async () => {
    const s = setup();
    expect(s.manager.uplinkQualityLevel).toBeUndefined();
    expect(s.manager.downlinkQualityLevel).toBeUndefined();
    await s.start();
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l2);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l2);
    const baseline = s.manager.currentCameraFormat;
    await s.manager.setUplinkQualityLevel(RealtimeQualityLevel.l4);
    await s.manager.setDownlinkQualityLevel(RealtimeQualityLevel.l5);
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l4);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l5);
    expect(s.manager.currentCameraFormat).toBe(baseline);
    await s.samples(1, 6);
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l3);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l4);
    await s.manager.disconnect();
    expect(s.manager.uplinkQualityLevel).toBeUndefined();
    expect(s.manager.downlinkQualityLevel).toBeUndefined();
    await s.manager.close();
  });

  it.each([adaptiveModel, "test-trtc", RealtimeModel.x2_0])("disables automatic adaptation and history but retains statistics and manual levels on %s", async model => {
    const storage = historyStorage();
    const s = setup(30, model, false);
    const history = new QualityHistory(model, s.manager.configuration.provider);
    history.write("uplink", 4);
    history.write("downlink", 5);
    storage.getItem.mockClear();
    storage.setItem.mockClear();

    const network = vi.fn();
    const uplink = vi.fn();
    const downlink = vi.fn();
    await s.manager.setNetworkQualityListener(network);
    await s.manager.setUplinkVideoStatisticsListener(uplink);
    await s.manager.setDownlinkVideoStatisticsListener(downlink);
    await s.start();
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l1);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l1);
    expect(s.stream.encoderConfigFormats[0]).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    expect(s.stream.beginCalls[0]?.targetSize).toEqual({ width: 1920, height: 1024 });

    const updateVideo = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    const updateFps = vi.spyOn(s.stream, "updateUplinkFrameRate");
    for (let i = 0; i < 6; i++) await s.sample(5, 5);
    expect(updateVideo).not.toHaveBeenCalled();
    expect(updateFps).not.toHaveBeenCalled();
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    expect(network).toHaveBeenLastCalledWith({ uplink: RealtimeNetworkQualityLevel.veryBad, downlink: RealtimeNetworkQualityLevel.veryBad });
    s.stream.localVideoStatisticsListener?.({ width: 1920, height: 1024, sendFrameRate: 30 });
    s.stream.remoteVideoStatisticsListener?.({ userID: "bot", decodeFrameRate: 24 });
    expect(uplink).toHaveBeenLastCalledWith({ width: 1920, height: 1024, sendFrameRate: 30 });
    expect(downlink).toHaveBeenLastCalledWith({ userID: "bot", decodeFrameRate: 24 });

    await s.manager.setUplinkQualityLevel(RealtimeQualityLevel.l4);
    await s.manager.setDownlinkQualityLevel(RealtimeQualityLevel.l5);
    updateVideo.mockClear();
    updateFps.mockClear();
    s.stream.updateDownlinkVideoResolution.mockClear();
    for (let i = 0; i < 8; i++) await s.sample(1, 1);
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l4);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l5);
    expect(updateVideo).not.toHaveBeenCalled();
    expect(updateFps).not.toHaveBeenCalled();
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();

    await s.manager.disconnect();
    await s.start();
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l1);
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l1);
    expect(s.stream.encoderConfigFormats.at(-1)).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    expect(s.stream.beginCalls.at(-1)?.targetSize).toEqual({ width: 1920, height: 1024 });
    await s.manager.close();
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps the previous typed levels after failures and rejects invalid levels", async () => {
    const s = setup(); await s.start();
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "encoder failed");
    await expect(s.manager.setUplinkQualityLevel(RealtimeQualityLevel.l5)).rejects.toThrow("encoder failed");
    expect(s.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l2);
    s.stream.updateDownlinkVideoResolution.mockRejectedValueOnce(new Error("send failed"));
    await expect(s.manager.setDownlinkQualityLevel(RealtimeQualityLevel.l5)).rejects.toThrow("send failed");
    expect(s.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l2);
    for (const level of [0, 6, 1.5, NaN, "upgrade"]) {
      await expect(s.manager.setUplinkQualityLevel(level as RealtimeQualityLevel)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    }
    await s.manager.close();
  });

  it("selects a compatible initial uplink tier and rejects incompatible manual or automatic downgrades", async () => {
    historyStorage();
    const s = setup();
    s.localStream.videoTrack!.updateVideoFormat(new RealtimeVideoFormat({ width: 1920, height: 1024, fps: 30, minimumBitrate: 3000 }));
    new QualityHistory(adaptiveModel, RtcProvider.agora).write("uplink", 5);
    await s.start();
    expect(s.stream.encoderConfigFormats[0]).toMatchObject({ width: 1920, height: 1024, fps: 30, minimumBitrate: 3000 });
    expect(new QualityHistory(adaptiveModel, RtcProvider.agora).read("uplink")).toBe(1);
    const configure = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.samples(5, 6);
    expect(configure).not.toHaveBeenCalled();
    await expect(s.manager.adjustUplinkQuality("downgrade")).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(configure).not.toHaveBeenCalled();
    expect(new QualityHistory(adaptiveModel, RtcProvider.agora).read("uplink")).toBe(1);
    await s.manager.close();
  });

  it("keeps TRTC uplink dimensions fixed through manual tiers while downlink still changes resolution", async () => {
    historyStorage();
    const s = setup(30, "test-trtc"); await s.start();
    expect(s.stream.encoderConfigFormats[0]).toMatchObject({ width: 1920, height: 1024, fps: 24 });
    expect(s.stream.beginCalls[0]!.targetSize).toEqual({ width: 1680, height: 896 });
    const rate = vi.spyOn(s.stream, "updateUplinkFrameRate");

    for (const fps of [24, 20, 16]) {
      await s.manager.adjustUplinkQuality("downgrade");
      expect(rate).toHaveBeenLastCalledWith(fps);
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps,
        minimumBitrate: 1000, maximumBitrate: 4000 });
    }
    await s.manager.adjustUplinkQuality("downgrade");
    expect(rate).toHaveBeenCalledTimes(3);
    for (const fps of [20, 24, 24, 30]) {
      await s.manager.adjustUplinkQuality("upgrade");
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps });
    }
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.manager.adjustDownlinkQuality("downgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID,
      { width: 1440, height: 768 }, expect.any(Function));
    expect(s.stream.beginCalls).toHaveLength(1);
    await s.manager.close();
  });

  it("automatically adjusts TRTC FPS only and restores history with full resolution", async () => {
    historyStorage();
    const s = setup(30, "test-trtc"); await s.start();
    for (const [count, fps] of [[3, 24], [4, 20], [4, 16]] as const) {
      for (let i = 0; i < count; i++) await s.sample(5, 3);
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps });
    }
    expect(new QualityHistory("test-trtc", RtcProvider.trtc).read("uplink")).toBe(5);
    await s.manager.close();

    const next = setup(30, "test-trtc"); await next.start();
    expect(next.stream.encoderConfigFormats[0]).toMatchObject({ width: 1920, height: 1024, fps: 16 });
    for (const count of [5, 6, 6, 6]) {
      for (let i = 0; i < count; i++) await next.sample(1, 3);
    }
    expect(next.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    expect(next.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await next.manager.close();
  });

  it("preserves TRTC state on FPS failures and cancellation", async () => {
    historyStorage();
    const s = setup(30, "test-trtc"); await s.start();
    const previous = s.localStream.videoTrack!.videoFormat;
    const rate = vi.spyOn(s.stream, "updateUplinkFrameRate").mockRejectedValueOnce(new Error("fps failed"));
    await expect(s.manager.adjustUplinkQuality("upgrade")).rejects.toThrow("fps failed");
    expect(s.localStream.videoTrack!.videoFormat).toBe(previous);
    const history = new QualityHistory("test-trtc", RtcProvider.trtc);
    expect(history.read("uplink")).toBe(2);

    const gate = makeDeferred<RealtimeVideoFormat>();
    rate.mockReturnValueOnce(gate.promise);
    const changing = s.manager.adjustUplinkQuality("upgrade");
    const rejected = expect(changing).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    const closing = s.manager.close();
    gate.resolve(new RealtimeVideoFormat({ ...previous!, fps: 30 }));
    await rejected; await closing;
    expect(s.localStream.videoTrack!.videoFormat).toBe(previous);
    expect(history.read("uplink")).toBe(2);
  });

  it.each([adaptiveModel, "test-vertc"])("restores %s tiers in a new manager without changing the original baseline", async model => {
    historyStorage();
    const first = setup(30, model);
    await first.start();
    await first.samples(5, 3);
    await first.manager.adjustDownlinkQuality("downgrade");
    await first.manager.adjustDownlinkQuality("downgrade");
    const history = new QualityHistory(model, first.manager.configuration.provider);
    expect(history.read("uplink")).toBe(3);
    expect(history.read("downlink")).toBe(4);
    await first.manager.close();

    const next = setup(30, model);
    await next.start();
    expect(next.stream.encoderConfigFormats[0]).toMatchObject({ width: 1440, height: 768, fps: 24 });
    expect(next.stream.beginCalls[0]!.targetSize).toEqual({ width: 1140, height: 608 });
    expect(next.stream.beginCalls[0]!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    await next.manager.close();
  });

  it("does not persist failed tier changes", async () => {
    historyStorage();
    const s = setup(); await s.start();
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "failed");
    await s.samples(5, 3);
    s.stream.updateDownlinkVideoResolution.mockRejectedValueOnce(new Error("failed"));
    await expect(s.manager.adjustDownlinkQuality("downgrade")).rejects.toThrow("failed");
    const history = new QualityHistory(adaptiveModel, s.manager.configuration.provider);
    expect(history.read("uplink")).toBe(2);
    expect(history.read("downlink")).toBe(2);
    await s.manager.close();
  });

  it("manually changes the current downlink tier, clamps boundaries and resumes automatic adjustment from it", async () => {
    const s = setup(); await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.manager.adjustDownlinkQuality("upgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1920, height: 1024 }, expect.any(Function));
    await s.manager.adjustDownlinkQuality("upgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i++) await s.manager.adjustDownlinkQuality("downgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 960, height: 512 }, expect.any(Function));
    await s.manager.adjustDownlinkQuality("downgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(5);
    await s.manager.adjustDownlinkQuality("upgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1140, height: 608 }, expect.any(Function));
    for (let i = 0; i < 3; i++) await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 960, height: 512 }, expect.any(Function));
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(7);
    expect(apply).not.toHaveBeenCalled();
    expect(s.stream.beginCalls).toHaveLength(1);
    expect(s.stream.updateCalls).toHaveLength(0);
    await s.manager.close();
  });

  it("manually changes uplink tiers without replacing the baseline or touching downlink", async () => {
    historyStorage();
    const s = setup(); await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.manager.adjustUplinkQuality("upgrade");
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    await s.manager.adjustUplinkQuality("upgrade");
    expect(apply).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 4; i++) await s.manager.adjustUplinkQuality("downgrade");
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 960, height: 512, fps: 16 });
    await s.manager.adjustUplinkQuality("downgrade");
    expect(apply).toHaveBeenCalledTimes(5);
    await s.manager.adjustUplinkQuality("upgrade");
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1140, height: 608, fps: 20 });

    for (let i = 0; i < 3; i++) await s.sample(5, 3);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 960, height: 512, fps: 16 });
    for (let i = 0; i < 4; i++) await s.manager.adjustUplinkQuality("upgrade");
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    const history = new QualityHistory(adaptiveModel, s.manager.configuration.provider);
    expect(history.read("uplink")).toBe(1);
    expect(history.read("downlink")).toBe(2);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    expect(s.stream.beginCalls).toHaveLength(1);
    expect(s.stream.updateCalls).toHaveLength(0);
    await s.manager.close();
  });

  it("does not commit failed manual uplink changes and allows retry from the previous tier", async () => {
    historyStorage();
    const s = setup(); await s.start();
    const previous = s.localStream.videoTrack!.videoFormat;
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "failed");
    await expect(s.manager.adjustUplinkQuality("downgrade")).rejects.toThrow("failed");
    expect(s.localStream.videoTrack!.videoFormat).toBe(previous);
    expect(new QualityHistory(adaptiveModel, s.manager.configuration.provider).read("uplink")).toBe(2);
    s.stream.failEncoderConfig = undefined;
    await s.manager.adjustUplinkQuality("downgrade");
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1440, height: 768, fps: 24 });
    await s.manager.close();
  });

  it("rejects unavailable uplink adjustments and cancels pending changes on close", async () => {
    const s = setup();
    await expect(s.manager.adjustUplinkQuality("upgrade")).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    await s.start();
    const previous = s.localStream.videoTrack!.videoFormat;
    const gate = makeDeferred<void>();
    vi.spyOn(s.stream, "updateUplinkVideoFormat").mockReturnValueOnce(gate.promise);
    const changing = s.manager.adjustUplinkQuality("downgrade");
    const rejected = expect(changing).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await expect(s.manager.adjustUplinkQuality("upgrade")).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    const closing = s.manager.close();
    gate.resolve(); await rejected; await closing;
    expect(s.localStream.videoTrack!.videoFormat).toBe(previous);

    const other = setup(30, "test-vertc"); await other.start();
    await other.manager.adjustUplinkQuality("downgrade");
    expect(other.manager.uplinkQualityLevel).toBe(RealtimeQualityLevel.l3);
    await other.manager.close();
  });

  it("retains the target after a manual size send fails", async () => {
    const s = setup(); await s.start();
    s.stream.updateDownlinkVideoResolution.mockRejectedValueOnce(new Error("send failed"));
    await expect(s.manager.adjustDownlinkQuality("downgrade")).rejects.toThrow("send failed");
    await s.manager.adjustDownlinkQuality("upgrade");
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1920, height: 1024 }, expect.any(Function));
    expect(s.stream.disconnectCalls).toBe(0);
    await s.manager.close();
  });

  it("rejects debug size changes without an active supported generation", async () => {
    const s = setup();
    await expect(s.manager.adjustDownlinkQuality("downgrade")).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    await s.manager.connect(s.localStream);
    await expect(s.manager.adjustDownlinkQuality("upgrade")).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.manager.close();
    const other = setup(30, "test-vertc"); await other.start();
    await other.manager.adjustDownlinkQuality("downgrade");
    expect(other.manager.downlinkQualityLevel).toBe(RealtimeQualityLevel.l3);
    expect(other.stream.updateDownlinkVideoResolution).toHaveBeenCalledOnce();
    await other.manager.close();
  });

  it("cancels a pending manual size change on close", async () => {
    const s = setup(); await s.start();
    const gate = makeDeferred<void>();
    s.stream.updateDownlinkVideoResolution.mockReturnValueOnce(gate.promise);
    const changing = s.manager.adjustDownlinkQuality("downgrade");
    const rejected = expect(changing).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    const ensureActive = s.stream.updateDownlinkVideoResolution.mock.calls[0]![2] as () => void;
    const closing = s.manager.close();
    expect(ensureActive).toThrow();
    gate.resolve(); await rejected; await closing;
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("starts both directions at L2 before publishing/generating and recovers L1; portrait=%s", async portrait => {
    const s = setup();
    const baseline = new RealtimeVideoFormat({ width: portrait ? 1024 : 1920, height: portrait ? 1920 : 1024, fps: 30 });
    s.localStream.videoTrack!.updateVideoFormat(baseline);
    const size = { width: portrait ? 896 : 1680, height: portrait ? 1680 : 896 };
    const targetSize = { width: portrait ? 896 : 1680, height: portrait ? 1680 : 896 };
    const connect = s.stream.connect.bind(s.stream);
    vi.spyOn(s.stream, "connect").mockImplementation((...args) => {
      expect(s.stream.encoderConfigFormats).toHaveLength(1);
      expect(s.stream.encoderConfigFormats[0]).toMatchObject({ ...size, fps: 24 });
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ ...size, fps: 24 });
      return connect(...args);
    });
    await s.start();
    expect(s.stream.beginCalls[0]!.videoFormat).toBe(baseline);
    expect(s.stream.beginCalls[0]!.targetSize).toEqual(targetSize);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.samples(1, 4);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ ...size, fps: 24 });
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.sample(1);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject(baseline);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID,
      { width: baseline.width, height: baseline.height }, expect.any(Function));
    await s.manager.close();
  });

  it("does not replace the original baseline when the initial encoder configuration fails", async () => {
    const s = setup();
    const baseline = s.localStream.videoTrack!.videoFormat;
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "initial config failed");
    await expect(s.manager.connect(s.localStream)).rejects.toThrow("initial config failed");
    expect(s.localStream.videoTrack!.videoFormat).toBe(baseline);
    expect(s.stream.beginCalls).toHaveLength(0);
    s.stream.failEncoderConfig = undefined;
    await s.start();
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 24 });
    expect(s.stream.beginCalls[0]!.videoFormat).toBe(baseline);
    expect(s.stream.beginCalls[0]!.targetSize).toEqual({ width: 1680, height: 896 });
    await s.samples(1, 5);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject(baseline!);
    await s.manager.close();
  });

  it("does not commit a cancelled initial encoder configuration", async () => {
    const s = setup();
    const baseline = s.localStream.videoTrack!.videoFormat;
    const gate = makeDeferred<void>();
    const configure = vi.spyOn(s.stream, "updateUplinkVideoFormat").mockReturnValueOnce(gate.promise);
    const connecting = s.manager.connect(s.localStream);
    const rejected = expect(connecting).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(configure).toHaveBeenCalledOnce());
    const closing = s.manager.close();
    gate.resolve();
    await rejected; await closing;
    expect(s.localStream.videoTrack!.videoFormat).toBe(baseline);
    expect(s.stream.connectCalls).toHaveLength(0);
  });

  it("automatically enables adaptation after generation confirmation without a configuration flag", async () => {
    const s = setup();
    await s.manager.connect(s.localStream);
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.samples(5, 5);
    expect(apply).not.toHaveBeenCalled();
    await s.start();
    for (let i = 0; i < 4; i++) await s.sample(1, 5);
    expect(apply).not.toHaveBeenCalled();
    await s.samples(4, 2);
    expect(apply).not.toHaveBeenCalled();
    await s.sample(5);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1440, height: 768, fps: 24 }));
    expect(s.localStream.videoTrack!.videoFormat!.fps).toBe(24);
    expect(s.stream.beginCalls).toHaveLength(1);
    expect(s.stream.connectCalls).toHaveLength(1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    expect(s.stream.updateCalls).toHaveLength(0);
    await s.sample(1); // 稳定期
    await s.samples(1, 5);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1680, height: 896, fps: 24 }));
    await s.samples(1, 6);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1920, height: 1024, fps: 30 }));
    await s.manager.close();
  });

  it.each([adaptiveModel, "test-vertc"])("adapts the %s uplink through all five resolution/FPS tiers without changing generation", async model => {
    const s = setup(30, model); const remote = await s.start();
    const originalRemoteFormat = remote.videoTrack!.videoFormat;
    const tiers = [
      { width: 1920, height: 1024, fps: 30 },
      { width: 1680, height: 896, fps: 24 },
      { width: 1440, height: 768, fps: 24 },
      { width: 1140, height: 608, fps: 20 },
      { width: 960, height: 512, fps: 16 },
    ];
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject(tiers[1]!);
    for (let index = 2; index < tiers.length; index++) {
      await s.samples(5, index === 2 ? 3 : 4);
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject(tiers[index]!);
    }
    await s.samples(5, 10);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject(tiers[4]!);
    for (let index = 3; index >= 0; index--) {
      await s.samples(1, 6);
      expect(s.localStream.videoTrack!.videoFormat).toMatchObject(tiers[index]!);
    }
    expect(remote.videoTrack!.videoFormat).toBe(originalRemoteFormat);
    expect(s.stream.beginCalls).toHaveLength(1);
    // 下行一直为好，从初始 L2 恢复到 L1，仅发送一次。
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    await s.manager.close();
  });

  it("retains L3 and its original baseline across reconnect despite sharing L2's FPS", async () => {
    const s = setup(); await s.start();
    await s.samples(5, 3);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1440, height: 768, fps: 24 });
    await s.manager.disconnect(); await s.start();
    await s.samples(5, 3);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1140, height: 608, fps: 20 });
    for (let index = 0; index < 3; index++) await s.samples(1, 6);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    await s.manager.close();
  });

  it("ignores replayed statistics and resets samples on disconnect or transient reconnect", async () => {
    const s = setup(); await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.samples(5, 2);
    for (let i = 0; i < 5; i++) await s.manager.setNetworkQualityListener(() => {});
    expect(apply).not.toHaveBeenCalled();
    s.stream.networkStatisticsListener?.(undefined);
    await s.samples(5, 2);
    expect(apply).not.toHaveBeenCalled();
    await s.sample(6);
    await s.samples(5, 2);
    expect(apply).not.toHaveBeenCalled();
    await s.manager.disconnect();
    await s.samples(5, 5);
    await s.start();
    apply.mockClear(); // 重连本身会恢复已应用的编码格式。
    await s.samples(5, 2);
    expect(apply).not.toHaveBeenCalled();
    await s.sample(5);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1440, height: 768, fps: 24 }));
    await s.manager.close();
  });

  it("skips samples during foreground configuration and starts counting fresh afterwards", async () => {
    const s = setup(); await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    await s.samples(5, 2);
    const gate = makeDeferred<void>();
    vi.spyOn(s.stream, "updateGeneration").mockReturnValueOnce(gate.promise);
    const foreground = s.manager.startGeneration({ localStream: s.localStream, context: testContext });
    await s.samples(5, 4);
    expect(apply).not.toHaveBeenCalled();
    gate.resolve(); await foreground;
    await s.samples(5, 2);
    expect(apply).not.toHaveBeenCalled();
    await s.sample(5);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ width: 1440, height: 768, fps: 24 }));
    await s.manager.close();
  });

  it("retains the last applied tier after an encoder failure and retries without disconnecting", async () => {
    const s = setup(); await s.start();
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "weak-network update failed");
    await s.samples(5, 3);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 24 });
    expect(s.stream.disconnectCalls).toBe(0);
    s.stream.failEncoderConfig = undefined;
    await s.samples(5, 4);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1440, height: 768, fps: 24 });
    await s.manager.close();
  });

  it("does not commit a pending auto update after closing", async () => {
    const s = setup(); await s.start();
    const gate = makeDeferred<void>();
    vi.spyOn(s.stream, "updateUplinkVideoFormat").mockReturnValueOnce(gate.promise);
    await s.samples(5, 3);
    const closing = s.manager.close();
    gate.resolve();
    await closing;
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 24 });
    await s.samples(5, 5);
    expect(s.stream.updateUplinkVideoFormat).toHaveBeenCalledTimes(1);
  });

  it("honors the baseline FPS ceiling and rebases after manual format updates", async () => {
    const s = setup(24); await s.start();
    await s.samples(1, 12);
    expect(s.localStream.videoTrack!.videoFormat!.fps).toBe(24);
    await s.samples(5, 3);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 24 });
    await s.samples(1, 12);
    expect(s.localStream.videoTrack!.videoFormat!.fps).toBe(24);
    await s.manager.updateUplinkFrameRate(16);
    await s.samples(1, 12);
    expect(s.localStream.videoTrack!.videoFormat!.fps).toBe(16);
    await s.manager.updateUplinkVideoFormat(new RealtimeVideoFormat({ ...testVideoFormat, fps: 25 }));
    await s.samples(5, 5);
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1152, height: 648, fps: 24 });
    await s.manager.close();
  });

  it.each([adaptiveModel, "test-vertc"])("adapts the %s downlink through all five tiers without changing generation or uplink", async model => {
    const s = setup(30, model);
    await s.manager.connect(s.localStream);
    for (let i = 0; i < 5; i++) await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    const sizes = [
      { width: 1920, height: 1024 }, { width: 1680, height: 896 },
      { width: 1440, height: 768 }, { width: 1140, height: 608 }, { width: 960, height: 512 },
    ];
    const downSamples = async (quality: 1 | 5, count: number) => {
      for (let i = 0; i < count; i++) await s.sample(3, quality);
    };
    expect(s.stream.beginCalls[0]!.targetSize).toEqual(sizes[1]);
    for (let level = 2; level < sizes.length; level++) {
      await downSamples(5, level === 2 ? 3 : 4);
      expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, sizes[level], expect.any(Function));
    }
    await downSamples(5, 10);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(3);
    for (let level = 3; level >= 0; level--) {
      await downSamples(1, 6);
      expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, sizes[level], expect.any(Function));
    }
    await downSamples(1, 12);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(7);
    expect(apply).not.toHaveBeenCalled();
    expect(s.localStream.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 24 });
    expect(s.stream.beginCalls).toHaveLength(1);
    expect(s.stream.updateCalls).toHaveLength(0);
    await s.manager.close();
  });

  it("allows both directions to degrade on the same sample without operation conflicts", async () => {
    const s = setup(); await s.start();
    const apply = vi.spyOn(s.stream, "updateUplinkVideoFormat");
    for (let i = 0; i < 3; i++) await s.sample(5, 5);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1440, height: 768 }, expect.any(Function));
    for (let i = 0; i < 4; i++) await s.sample(6, 5);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1140, height: 608 }, expect.any(Function));
    await s.manager.close();
  });

  it("retains the generation baseline after uplink reduction and prompt changes", async () => {
    const s = setup(); await s.start();
    // 下行维持一般，避免先升到 L1；这里只验证上行降档不会改写下行基准。
    for (let i = 0; i < 7; i++) await s.sample(5, 3);
    for (let i = 0; i < 3; i++) await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1440, height: 768 }, expect.any(Function));
    await s.manager.startGeneration({ localStream: s.localStream, context: new RealtimeContext({ prompt: "updated" }) });
    expect(s.stream.updateCalls[0]!.videoFormat).toMatchObject({ width: 1920, height: 1024, fps: 30 });
    expect(s.stream.updateCalls[0]!.targetSize).toEqual({ width: 1440, height: 768 });
    for (let i = 0; i < 4; i++) await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1140, height: 608 }, expect.any(Function));
    await s.manager.close();
  });

  it("preserves the requested downlink tier through missing statistics but resets it for a new task", async () => {
    const s = setup(); await s.start();
    for (let i = 0; i < 3; i++) await s.sample(1, 5);
    await s.sample(1, 5); await s.sample(1, 5);
    s.stream.networkStatisticsListener?.(undefined);
    for (let i = 0; i < 8; i++) await s.manager.setNetworkQualityListener(() => {});
    await s.sample(1, 5); await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1140, height: 608 }, expect.any(Function));
    await s.manager.disconnect();
    for (let i = 0; i < 5; i++) await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(2);
    await s.start();
    for (let i = 0; i < 3; i++) await s.sample(1, 5);
    expect(s.stream.beginCalls[1]!.targetSize).toEqual({ width: 1680, height: 896 });
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1440, height: 768 }, expect.any(Function));
    await s.manager.close();
  });

  it("retries the same downlink target after send failure and does not block it on uplink failure", async () => {
    const s = setup(); await s.start();
    s.stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "encoder failed");
    s.stream.updateDownlinkVideoResolution.mockRejectedValueOnce(new XmaxError(XmaxErrorCode.rtcError, "send failed"));
    for (let i = 0; i < 3; i++) await s.sample(5, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 4; i++) await s.sample(5, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(2);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1440, height: 768 }, expect.any(Function));
    expect(s.stream.disconnectCalls).toBe(0);
    await s.manager.close();
  });

  it("updates downlink targets without changing the media baseline and invalidates pending sends on close", async () => {
    const s = setup(30, RealtimeModel.x2_1);
    await s.start();
    const baseline = s.localStream.videoTrack!.videoFormat;
    expect(s.stream.beginCalls[0]!.targetSize).toEqual({ width: 1680, height: 896 });
    for (let i = 0; i < 3; i++) await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID,
      { width: 1440, height: 768 }, expect.any(Function));
    expect(s.localStream.videoTrack!.videoFormat).toBe(baseline);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    const gate = makeDeferred<void>();
    s.stream.updateDownlinkVideoResolution.mockReturnValueOnce(gate.promise);
    for (let i = 0; i < 4; i++) await s.sample(3, 5);
    expect(s.localStream.videoTrack!.videoFormat).toBe(baseline);
    const ensureActive = s.stream.updateDownlinkVideoResolution.mock.calls.at(-1)![2] as () => void;
    const closing = s.manager.close();
    expect(ensureActive).toThrow();
    gate.resolve(); await closing;
    for (let i = 0; i < 5; i++) await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(2);
  });

  it("does not count downlink samples while generation is awaiting confirmation", async () => {
    const s = setup();
    const starting = s.manager.startGeneration({ localStream: s.localStream, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    for (let i = 0; i < 5; i++) await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    s.stream.confirmationDeferreds[0]!.resolve(); completeRenderWarmup(await starting);
    for (let i = 0; i < 2; i++) await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    await s.manager.close();
  });

  it("discards queued downlink samples after newer statistics arrive during a slow uplink update", async () => {
    const s = setup(); await s.start();
    const gate = makeDeferred<void>();
    vi.spyOn(s.stream, "updateUplinkVideoFormat").mockReturnValueOnce(gate.promise);
    for (let i = 0; i < 3; i++) await s.sample(5, 5);
    await s.sample(3, 3);
    gate.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    await s.sample(3, 5); await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await s.sample(3, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(1);
    await s.manager.close();
  });

  it("holds neutral/unknown downlink quality and cools down after a failed upgrade probe", async () => {
    const s = setup(); await s.start();
    for (let i = 0; i < 3; i++) await s.sample(1, 5);
    for (let i = 0; i < 6; i++) await s.sample(1, 1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenLastCalledWith(s.manager.currentState.taskID, { width: 1680, height: 896 }, expect.any(Function));
    for (let i = 0; i < 4; i++) await s.sample(1, 5);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 29; i++) await s.sample(1, 1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 4; i++) await s.sample(1, 1);
    for (const quality of [0, 3, 6] as const) {
      await s.sample(1, quality);
      for (let i = 0; i < 4; i++) await s.sample(1, 1);
      expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(3);
    }
    await s.sample(1, 1);
    expect(s.stream.updateDownlinkVideoResolution).toHaveBeenCalledTimes(4);
    await s.manager.close();
  });
});

describe("XmaxRealtimeManager external video", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
  const videoFormat = new RealtimeVideoFormat({ width: 1080, height: 1920, fps: 30 });

  function setup(model = "test-trtc", format = videoFormat) {
    const s = makeManager(model);
    const clone = Object.assign(new EventTarget(), { kind: "video", readyState: "live", stop: vi.fn() });
    const source = { kind: "video", readyState: "live", clone: vi.fn(() => clone), stop: vi.fn() };
    const options = { videoTrack: source as unknown as MediaStreamTrack, videoFormat: format };
    return { ...s, source, clone, options };
  }

  it("reports and clears resolved dimensions for an external-track source", async () => {
    const s = setup();
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await s.manager.createExternalVideoStream(s.options);
    expect(listener).toHaveBeenLastCalledWith({ width: 1080, height: 1920 });
    await s.manager.stopExternalVideoStream();
    expect(listener).toHaveBeenLastCalledWith(undefined);
    expect(s.source.stop).not.toHaveBeenCalled();
    await s.manager.close();
  });

  it.each([
    ["test-trtc", true], [RealtimeModel.x2_1, true], ["test-vertc", true],
    ["test-trtc", false], [RealtimeModel.x2_1, false], ["test-vertc", false],
  ] as const)("binds a frame source for %s, audio=%s, retaining it on disconnect but not replaying queued audio", async (model, hasAudio) => {
    const s = makeManager(model);
    let active = false;
    const track = new RealtimeVideoTrack({ id: "input-frames", videoFormat });
    track.mediaStreamTrack = { kind: "video" } as MediaStreamTrack;
    const audio = { kind: "audio" } as MediaStreamTrack;
    const input: RealtimeExternalVideoSource = { videoFormat, hasAudio, start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    vi.spyOn(ExternalVideoController.prototype, "isActive", "get").mockImplementation(() => active);
    vi.spyOn(ExternalVideoController.prototype, "currentTrack", "get").mockImplementation(() => active ? track : undefined);
    vi.spyOn(ExternalVideoController.prototype, "audioTrack", "get").mockImplementation(() => active && hasAudio ? audio : undefined);
    const create = vi.spyOn(ExternalVideoController.prototype, "create").mockImplementation(async () => {
      active = true;
      await input.start({} as any);
      return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
    });
    const audioPublished = vi.spyOn(ExternalVideoController.prototype, "setAudioPublished").mockImplementation(() => {});
    vi.spyOn(ExternalVideoController.prototype, "invalidate").mockImplementation(() => {});
    vi.spyOn(ExternalVideoController.prototype, "stop").mockImplementation(async () => {
      if (active) { active = false; await input.stop(); }
    });
    const provider = s.manager.configuration.provider;
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "frame-session", connection: { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    const local = await s.manager.createExternalVideoStream({ source: input });
    expect(s.rtc.setExternalMediaTracks).toHaveBeenCalledWith({ videoTrack: track.mediaStreamTrack, audioTrack: hasAudio ? audio : undefined });
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    expect(audioPublished).not.toHaveBeenCalledWith(true);
    await s.manager.connect(local);
    expect(s.stream.connectCalls[0]).toMatchObject({ includeLocalAudio: hasAudio });
    expect(audioPublished).toHaveBeenLastCalledWith(true);
    await expect(s.manager.stopExternalVideoStream()).rejects.toThrow("Disconnect before");
    expect(input.stop).not.toHaveBeenCalled();
    await s.manager.disconnect();
    expect(audioPublished).toHaveBeenLastCalledWith(false);
    expect(input.stop).not.toHaveBeenCalled();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    await s.manager.connect(local);
    expect(create).toHaveBeenCalledOnce();
    expect(input.start).toHaveBeenCalledOnce();
    expect(audioPublished).toHaveBeenLastCalledWith(true);
    await s.manager.disconnect();
    await s.manager.stopExternalVideoStream();
    expect(input.stop).toHaveBeenCalledOnce();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
    await s.manager.close();
    expect(input.stop).toHaveBeenCalledOnce();
  });

  it.each([
    [1280, 720, 1280, 720, 1920, 1080, false],
    [1920, 800, 1920, 800, 1920, 1080, true],
    [600, 600, 600, 600, 1408, 1408, false],
    [3840, 2160, 1920, 1080, 1920, 1080, false],
  ] as const)("keeps %s × %s media separate from the generation canvas through quality changes and reconnects", async (width, height, mediaWidth, mediaHeight, generationWidth, generationHeight, paddingContain) => {
    const s = setup(RealtimeModel.x2_1, new RealtimeVideoFormat({ width, height, fps: 30 }));
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
      id: "external-media", connection: { provider: RtcProvider.agora, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
    }));
    const local = await s.manager.createExternalVideoStream(s.options);
    expect(local.videoTrack?.videoFormat).toMatchObject({ width: mediaWidth, height: mediaHeight });
    const generation = { videoFormat: { width: generationWidth, height: generationHeight }, paddingContain };
    const start = async (restart = false) => {
      const index = s.stream.beginCalls.length;
      const pending = restart
        ? s.manager.restartGeneration({ context: testContext })
        : s.manager.startGeneration({ localStream: local, context: testContext });
      await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(index + 1));
      expect(s.stream.beginCalls[index]).toMatchObject(generation);
      s.stream.confirmationDeferreds[index]!.resolve();
      completeRenderWarmup(await pending);
    };
    try {
      await start();
      const initialEncoding = s.stream.encoderConfigFormats[0]!;
      expect(initialEncoding.width).toBeLessThanOrEqual(mediaWidth);
      expect(initialEncoding.height).toBeLessThanOrEqual(mediaHeight);
      expect(initialEncoding.width * mediaHeight).toBe(initialEncoding.height * mediaWidth);
      await s.manager.adjustUplinkQuality("downgrade");
      await s.manager.adjustDownlinkQuality("downgrade");
      await s.manager.startGeneration({ localStream: local, context: new RealtimeContext({ prompt: "updated" }) });
      expect(s.stream.updateCalls.at(-1)).toMatchObject(generation);
      const target = s.stream.updateCalls.at(-1)!.targetSize!;
      expect(target.width * mediaHeight).toBe(target.height * mediaWidth);
      expect(target.width).toBeLessThanOrEqual(mediaWidth);
      expect(target.height).toBeLessThanOrEqual(mediaHeight);
      await s.manager.updateUplinkVideoFormat(new RealtimeVideoFormat({ width: 640, height: 480, fps: 20 }));
      await start(true);
      await s.manager.disconnect();
      await start();
      expect(s.source.clone).toHaveBeenCalledOnce();
      expect(s.clone.stop).not.toHaveBeenCalled();
    } finally { await s.manager.close(); }
    expect(s.clone.stop).toHaveBeenCalledOnce();
    expect(s.source.stop).not.toHaveBeenCalled();
  });

  it.each(["test-trtc", RealtimeModel.x2_1, "test-vertc"])("publishes video only without preview and preserves caller ownership for %s", async model => {
    const s = setup(model);
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    const provider = s.manager.configuration.provider;
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "external-session", connection: { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    const local = await s.manager.createExternalVideoStream(s.options);
    expect(s.rtc.setExternalMediaTracks).toHaveBeenCalledWith({ videoTrack: s.clone });
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    expect(s.camera.currentTrack).toBeUndefined();
    await s.manager.connect(local);
    expect(s.stream.connectCalls[0]).toMatchObject({ includeLocalAudio: false });
    expect(s.camera.waitForCameraWarmup).not.toHaveBeenCalled();
    expect(s.stream.encoderConfigFormats[0]).toEqual(provider === RtcProvider.trtc
      ? new RealtimeVideoFormat({ ...videoFormat, fps: 24 })
      : new RealtimeVideoFormat({ ...videoFormat, width: 972, height: 1728, fps: 24 }));
    const generating = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    expect(s.stream.beginCalls[0]!.mirror).toBe(false);
    s.stream.confirmationDeferreds[0]!.resolve();
    await generating;
    await expect(s.manager.switchCamera()).rejects.toThrow("managed by the caller");
    await s.manager.stopLocalCameraStream();
    expect(s.camera.stopCalls).toBe(0);
    const format = new RealtimeVideoFormat({ width: 512, height: 960, fps: 20 });
    await s.manager.updateUplinkVideoFormat(format);
    expect(local.videoTrack?.videoFormat).toEqual(format);
    await s.manager.updateUplinkFrameRate(16);
    expect(local.videoTrack?.videoFormat?.fps).toBe(16);
    await s.manager.disconnect();
    expect(s.clone.stop).not.toHaveBeenCalled();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    await s.manager.connect(local);
    expect(s.stream.connectCalls[1]).toMatchObject({ includeLocalAudio: false });
    await s.manager.close();
    expect(s.clone.stop).toHaveBeenCalledOnce();
    expect(s.source.stop).not.toHaveBeenCalled();
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    await expect(s.manager.connect(local)).rejects.toThrow("must be created and started");
  });

  it.each([
    ["test-trtc", 1920, 1080], [RealtimeModel.x2_1, 1920, 1080], ["test-vertc", 1920, 1080],
    ["test-trtc", 1080, 1920], [RealtimeModel.x2_1, 1080, 1920], ["test-vertc", 1080, 1920],
  ] as const)("keeps normalized external-camera tracks for %s at %s × %s across quality changes and restarts", async (model, width, height) => {
    const s = setup(model, new RealtimeVideoFormat({ width, height, fps: 30 }));
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
    const provider = s.manager.configuration.provider;
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "external-interaction", connection: { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    const send = vi.spyOn(s.stream, "sendTracks");
    const local = await s.manager.createExternalVideoStream(s.options);
    try {
      for (const restart of [false, true]) {
        const index = s.stream.beginCalls.length;
        const starting = restart
          ? s.manager.restartGeneration({ context: testContext })
          : s.manager.startGeneration({ localStream: local, context: testContext });
        await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(index + 1));
        s.stream.confirmationDeferreds[index]!.resolve();
        const remote = await starting;
        completeRenderWarmup(remote);
        const binding = TrajectoryRegistry.binding(remote.videoTrack!)!;
        for (const mirrored of [false, true]) {
          binding.submit({
            points: [{ x: width / 8, y: height * 3 / 8 }],
            viewportSize: { width: width / 2, height: height / 2 },
            contentMode: VideoContentMode.fill, mirrored,
          });
          expect(send).toHaveBeenLastCalledWith(s.manager.currentState.taskID, [{ x: mirrored ? 0.75 : 0.25, y: 0.75 }]);
          await Promise.resolve();
        }
        if (!restart && provider !== RtcProvider.vertc) {
          await s.manager.adjustUplinkQuality("downgrade");
          await s.manager.adjustDownlinkQuality("downgrade");
          binding.submit({
            points: [{ x: width / 8, y: height * 3 / 8 }],
            viewportSize: { width: width / 2, height: height / 2 },
            contentMode: VideoContentMode.fill, mirrored: false,
          });
          expect(send).toHaveBeenLastCalledWith(s.manager.currentState.taskID, [{ x: 0.25, y: 0.75 }]);
          await Promise.resolve();
        }
        binding.submit({
          points: [{ x: -10, y: height }], viewportSize: { width: width / 2, height: height / 2 },
          contentMode: VideoContentMode.fill, mirrored: false,
        });
        expect(send).toHaveBeenLastCalledWith(s.manager.currentState.taskID, [{ x: 0, y: 1 }]);
        await Promise.resolve();
      }
    } finally { await s.manager.close(); }
  });

  it("rejects conflicting sources without touching the current input", async () => {
    const s = setup();
    await s.manager.createExternalVideoStream(s.options);
    await expect(s.manager.createExternalVideoStream(s.options)).rejects.toThrow("Close the current local stream");
    await expect(s.manager.createLocalCameraStream({ videoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled })).rejects.toThrow("Close the current local stream");
    expect(s.clone.stop).not.toHaveBeenCalled();
    await s.manager.close();
  });


  it.each(["initialize", "setExternalMediaTracks"] as const)("cleans up only owned resources when %s fails and allows retry", async method => {
    const s = setup();
    s.rtc[method].mockRejectedValueOnce(new Error("external setup failed"));
    await expect(s.manager.createExternalVideoStream(s.options)).rejects.toThrow("external setup failed");
    expect(s.clone.stop).toHaveBeenCalledOnce();
    expect(s.source.stop).not.toHaveBeenCalled();
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
    await s.manager.createExternalVideoStream(s.options);
    await s.manager.close();
  });

  it("cancels in-flight initialization without publishing or stopping the caller's track", async () => {
    const s = setup();
    const deferred = makeDeferred<void>();
    s.rtc.initialize.mockReturnValueOnce(deferred.promise);
    const creating = s.manager.createExternalVideoStream(s.options);
    const rejected = expect(creating).rejects.toThrow();
    await vi.waitFor(() => expect(s.rtc.initialize).toHaveBeenCalledOnce());
    const closing = s.manager.close();
    deferred.resolve();
    await Promise.all([rejected, closing]);
    expect(s.rtc.setExternalMediaTracks).not.toHaveBeenCalled();
    expect(s.clone.stop).toHaveBeenCalledOnce();
    expect(s.source.stop).not.toHaveBeenCalled();
  });

  it("closes the session and releases owned tracks when the source ends", async () => {
    const s = setup();
    const local = await s.manager.createExternalVideoStream(s.options);
    await s.manager.connect(local);
    s.clone.dispatchEvent(new Event("ended"));
    await vi.waitFor(() => expect(s.rtc.destroy).toHaveBeenCalledOnce());
    expect(s.clone.stop).toHaveBeenCalledOnce();
    expect(s.source.stop).not.toHaveBeenCalled();
    expect(s.session.closedSessionIDs).toHaveLength(1);
    await s.manager.close();
  });
});

describe("XmaxRealtimeManager local video", () => {
  afterEach(() => vi.restoreAllMocks());
  const options = {
    file: new Blob(["video fixture"]),
    videoFormat: new RealtimeVideoFormat({ width: 1920, height: 1080, fps: 30 }),
  };

  function setupFile(includeAudio = true, provider = RtcProvider.agora) {
    const video = { kind: "video" } as MediaStreamTrack;
    const audio = { kind: "audio" } as MediaStreamTrack;
    const track = new RealtimeVideoTrack({ id: "local-file", videoFormat: options.videoFormat });
    track.mediaStreamTrack = video;
    let active = false;
    vi.spyOn(VideoController.prototype, "currentTrack", "get").mockImplementation(() => active ? track : undefined);
    vi.spyOn(VideoController.prototype, "isActive", "get").mockImplementation(() => active);
    vi.spyOn(VideoController.prototype, "audioTrack", "get").mockImplementation(() => active && includeAudio ? audio : undefined);
    const create = vi.spyOn(VideoController.prototype, "create").mockImplementation(async () => {
      active = true;
      return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
    });
    const start = vi.spyOn(VideoController.prototype, "start").mockResolvedValue();
    const pause = vi.spyOn(VideoController.prototype, "pause").mockImplementation(() => {});
    const stop = vi.spyOn(VideoController.prototype, "stop").mockImplementation(async () => { active = false; });
    const model = { [RtcProvider.trtc]: "test-trtc", [RtcProvider.agora]: RealtimeModel.x2_1, [RtcProvider.vertc]: "test-vertc" }[provider];
    const s = makeManager(model);
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "session-file", connection: { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    return { ...s, video, audio, track, create, start, pause, stop };
  }

  it("reports the resolved file size rather than requested dimensions or adapted uplink size", async () => {
    const s = setupFile(false);
    s.track.updateVideoFormat(options.videoFormat.resized(1280, 720));
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await s.manager.createLocalVideoStream(options);
    expect(listener).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    await s.manager.updateUplinkVideoFormat(options.videoFormat.resized(640, 360));
    const late = vi.fn();
    s.manager.setResolvedMediaSizeListener(late);
    expect(late).toHaveBeenCalledOnce();
    expect(late).toHaveBeenLastCalledWith({ width: 1280, height: 720 });
    await s.manager.close();
  });

  it("adds contain for a file whose media ratio differs from its generation canvas", async () => {
    const s = setupFile(false);
    s.track.updateVideoFormat(options.videoFormat.resized(1920, 800));
    const local = await s.manager.createLocalVideoStream(options);
    const starting = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    expect(s.stream.beginCalls[0]).toMatchObject({
      videoFormat: { width: 1920, height: 1080 }, paddingContain: true,
      targetSize: { width: 1728, height: 720 },
    });
    expect(s.stream.encoderConfigFormats[0]).toMatchObject({ width: 1728, height: 720 });
    s.stream.confirmationDeferreds[0]!.resolve();
    completeRenderWarmup(await starting);
    await s.manager.close();
  });

  it.each([RtcProvider.trtc, RtcProvider.agora, RtcProvider.vertc])(
    "keeps media, generation and target sizes separate across updates and restarts with %s",
    async provider => {
      const s = setupFile(false, provider);
      const mediaFormat = options.videoFormat.resized(1280, 720);
      s.track.updateVideoFormat(mediaFormat);
      const local = await s.manager.createLocalVideoStream(options);
      const send = vi.spyOn(s.stream, "sendTracks");
      const targetSize = { width: 1152, height: 648 };
      const start = async (restart = false) => {
        const index = s.stream.beginCalls.length;
        const pending = restart
          ? s.manager.restartGeneration({ context: testContext })
          : s.manager.startGeneration({ localStream: local, context: testContext });
        await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(index + 1));
        s.stream.confirmationDeferreds[index]!.resolve();
        const remote = await pending;
        completeRenderWarmup(remote);
        return remote;
      };
      const remote = await start();
      expect(s.stream.beginCalls[0]).toMatchObject({
        videoFormat: options.videoFormat, paddingContain: false, targetSize,
      });
      expect(s.stream.encoderConfigFormats[0]).toMatchObject(provider === RtcProvider.trtc
        ? { width: 1280, height: 720 } : targetSize);

      const binding = TrajectoryRegistry.binding(remote.videoTrack!)!;
      // 用媒体边缘点验证坐标基准，不能用模型画布的比例替代。
      const sample = {
        points: [{ x: 0, y: 180 }], viewportSize: { width: 640, height: 360 },
        contentMode: VideoContentMode.fill, mirrored: false,
      };
      binding.submit(sample);
      expect(send).toHaveBeenLastCalledWith(s.manager.currentState.taskID, [{ x: 0, y: 0.5 }]);
      await Promise.resolve();

      await s.manager.adjustUplinkQuality("downgrade");
      await s.manager.adjustDownlinkQuality("downgrade");
      await s.manager.startGeneration({ localStream: local, context: new RealtimeContext({ prompt: "changed" }) });
      expect(s.stream.updateCalls[0]).toMatchObject({
        videoFormat: options.videoFormat, paddingContain: false,
        targetSize: { width: 960, height: 540 },
      });
      binding.submit(sample);
      expect(send).toHaveBeenLastCalledWith(s.manager.currentState.taskID, [{ x: 0, y: 0.5 }]);
      await Promise.resolve();

      await start(true);
      expect(s.stream.beginCalls[1]).toMatchObject({
        videoFormat: options.videoFormat, paddingContain: false, targetSize,
      });
      expect(s.create).toHaveBeenCalledOnce();
      await s.manager.close();
    },
  );

  it.each([
    [RtcProvider.trtc, true], [RtcProvider.trtc, false],
    [RtcProvider.agora, true], [RtcProvider.agora, false],
    [RtcProvider.vertc, true], [RtcProvider.vertc, false],
  ] as const)("publishes file tracks and plays only after the start signal; provider=%s, includeAudio=%s", async (provider, includeAudio) => {
    const s = setupFile(includeAudio, provider);
    const local = await s.manager.createLocalVideoStream({ ...options, includeAudio });
    expect(s.rtc.setExternalMediaTracks).toHaveBeenCalledWith({ videoTrack: s.video, audioTrack: includeAudio ? s.audio : undefined });
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    expect(s.start).not.toHaveBeenCalled();
    await s.manager.connect(local);
    expect(s.stream.connectCalls[0]).toMatchObject({ includeLocalAudio: includeAudio });
    expect(s.stream.encoderConfigFormats).toEqual([provider === RtcProvider.trtc
      ? new RealtimeVideoFormat({ ...options.videoFormat, fps: 24 })
      : new RealtimeVideoFormat({ ...options.videoFormat, width: 1728, height: 972, fps: 24 })]);
    expect(s.camera.waitForCameraWarmup).not.toHaveBeenCalled();
    expect(s.start).not.toHaveBeenCalled();

    const generating = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    expect(s.stream.beginCalls[0]!.mirror).toBe(false);
    expect(s.start).not.toHaveBeenCalled();
    await s.stream.beginCalls[0]!.onStartSent!();
    expect(s.start).toHaveBeenCalledOnce();
    s.stream.confirmationDeferreds[0]!.resolve();
    await generating;
    await s.manager.startGeneration({ localStream: local, context: new RealtimeContext({ prompt: "updated" }) });
    expect(s.start).toHaveBeenCalledOnce();
    await s.manager.stopLocalCameraStream();
    expect(s.stop).not.toHaveBeenCalled();
    const format = new RealtimeVideoFormat({ width: 960, height: 512, fps: 20 });
    await s.manager.updateUplinkVideoFormat(format);
    expect(s.track.videoFormat).toBe(format);

    await s.manager.disconnect();
    expect(s.pause).toHaveBeenCalled();
    expect(s.stop).not.toHaveBeenCalled();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    await s.manager.close();
    expect(s.stop).toHaveBeenCalledOnce();
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
  });


  it("cleans up file and engine on custom track registration failure", async () => {
    const s = setupFile();
    s.rtc.setExternalMediaTracks.mockRejectedValueOnce(new Error("custom track failed"));
    await expect(s.manager.createLocalVideoStream(options)).rejects.toThrow("custom track failed");
    expect(s.stop).toHaveBeenCalledOnce();
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    await s.manager.createLocalVideoStream(options);
    await s.manager.close();
  });
});

describe("XmaxRealtimeManager local image", () => {
  afterEach(() => vi.restoreAllMocks());
  const options = {
    file: new Blob(["image fixture"]),
    videoFormat: new RealtimeVideoFormat({ width: 1920, height: 1080, fps: 30 }),
  };

  function setupImage(provider = RtcProvider.trtc) {
    const video = { kind: "video" } as MediaStreamTrack;
    const track = new RealtimeVideoTrack({ id: "local-image", videoFormat: options.videoFormat });
    track.mediaStreamTrack = video;
    let active = false;
    vi.spyOn(ImageController.prototype, "currentTrack", "get").mockImplementation(() => active ? track : undefined);
    vi.spyOn(ImageController.prototype, "isActive", "get").mockImplementation(() => active);
    const create = vi.spyOn(ImageController.prototype, "create").mockImplementation(async () => {
      active = true;
      return new RealtimeMediaStream({ id: StreamID.local, videoTrack: track });
    });
    const stop = vi.spyOn(ImageController.prototype, "stop").mockImplementation(() => { active = false; });
    const model = { [RtcProvider.trtc]: "test-trtc", [RtcProvider.agora]: RealtimeModel.x2_1, [RtcProvider.vertc]: "test-vertc" }[provider];
    const s = makeManager(model);
    if (provider !== RtcProvider.trtc) {
      vi.spyOn(s.session, "createSession").mockResolvedValue(new RealtimeSession({
        id: "session-image", connection: { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
      }));
    }
    return { ...s, video, track, create, stop };
  }

  it("reports resolved image dimensions independently of the requested format", async () => {
    const s = setupImage();
    s.track.updateVideoFormat(options.videoFormat.resized(640, 480));
    const listener = vi.fn();
    s.manager.setResolvedMediaSizeListener(listener);
    await s.manager.createLocalImageStream(options);
    expect(listener).toHaveBeenLastCalledWith({ width: 640, height: 480 });
    await s.manager.close();
    expect(listener).toHaveBeenLastCalledWith(undefined);
  });

  it("adds contain for an image whose media ratio differs from its generation canvas", async () => {
    const s = setupImage(RtcProvider.agora);
    s.track.updateVideoFormat(options.videoFormat.resized(1920, 800));
    const local = await s.manager.createLocalImageStream(options);
    const starting = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    expect(s.stream.beginCalls[0]).toMatchObject({
      videoFormat: { width: 1920, height: 1080 }, paddingContain: true,
      targetSize: { width: 1728, height: 720 },
    });
    expect(s.stream.encoderConfigFormats[0]).toMatchObject({ width: 1728, height: 720 });
    s.stream.confirmationDeferreds[0]!.resolve();
    completeRenderWarmup(await starting);
    await s.manager.close();
  });

  it("uses an independent canvas for a square image without padding its local track", async () => {
    const s = setupImage(RtcProvider.vertc);
    const mediaFormat = options.videoFormat.resized(600, 600);
    const expectedEncoderFormat = new RealtimeVideoFormat({ ...mediaFormat, width: 540, height: 540, fps: 24 });
    s.track.updateVideoFormat(mediaFormat);
    const local = await s.manager.createLocalImageStream(options);
    expect(s.track.videoFormat).toBe(mediaFormat);
    const starting = s.manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
    expect(s.stream.encoderConfigFormats[0]).toEqual(expectedEncoderFormat);
    expect(s.stream.beginCalls[0]).toMatchObject({
      videoFormat: { width: 1408, height: 1408 },
      paddingContain: false,
      targetSize: { width: 540, height: 540 },
    });
    s.stream.confirmationDeferreds[0]!.resolve();
    completeRenderWarmup(await starting);
    await s.manager.close();
  });

  it.each([RtcProvider.trtc, RtcProvider.agora, RtcProvider.vertc])(
    "publishes a silent image through %s and retains it across reconnects",
    async provider => {
      const s = setupImage(provider);
      const local = await s.manager.createLocalImageStream(options);
      expect(s.rtc.setExternalMediaTracks).toHaveBeenCalledWith({ videoTrack: s.video, audioTrack: undefined });
      expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
      await s.manager.connect(local);
      expect(s.stream.connectCalls[0]).toMatchObject({ includeLocalAudio: false });
      expect(s.camera.waitForCameraWarmup).not.toHaveBeenCalled();

      const generating = s.manager.startGeneration({ localStream: local, context: testContext });
      await vi.waitFor(() => expect(s.stream.beginCalls).toHaveLength(1));
      expect(s.stream.beginCalls[0]).toMatchObject({ mirror: false, videoFormat: options.videoFormat });
      await s.stream.beginCalls[0]!.onStartSent?.();
      s.stream.confirmationDeferreds[0]!.resolve();
      await generating;
      await s.manager.stopLocalCameraStream();
      expect(s.stop).not.toHaveBeenCalled();
      await expect(s.manager.createLocalImageStream(options)).rejects.toThrow("Close the current local stream");
      const format = new RealtimeVideoFormat({ width: 960, height: 512, fps: 20 });
      await s.manager.updateUplinkVideoFormat(format);
      expect(s.track.videoFormat).toBe(format);

      await s.manager.disconnect();
      expect(s.stop).not.toHaveBeenCalled();
      expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
      await s.manager.connect(local);
      expect(s.create).toHaveBeenCalledOnce();
      await s.manager.close();
      expect(s.stop).toHaveBeenCalledOnce();
      expect(s.rtc.destroy).toHaveBeenCalledOnce();
    },
  );


  it("releases the image when RTC attachment fails, then allows a retry", async () => {
    const s = setupImage();
    s.rtc.setExternalMediaTracks.mockRejectedValueOnce(new Error("image track failed"));
    await expect(s.manager.createLocalImageStream(options)).rejects.toThrow("image track failed");
    expect(s.stop).toHaveBeenCalledOnce();
    expect(s.rtc.destroy).toHaveBeenCalledOnce();
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    await s.manager.createLocalImageStream(options);
    await s.manager.close();
  });

  it("cancels creation during RTC initialization and does not install a stale track", async () => {
    const s = setupImage();
    const initializing = makeDeferred<void>();
    s.rtc.initialize.mockReturnValueOnce(initializing.promise);
    const creating = s.manager.createLocalImageStream(options);
    const rejected = expect(creating).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(s.rtc.initialize).toHaveBeenCalled());
    const closing = s.manager.close();
    initializing.resolve();
    await rejected;
    await closing;
    expect(s.rtc.setExternalMediaTracks).not.toHaveBeenCalled();
    expect(s.stop).toHaveBeenCalledOnce();
  });
});

describe("XmaxRealtimeManager video format updates", () => {
  const updatedFormat = new RealtimeVideoFormat({
    width: 640, height: 360, fps: 20, minimumBitrate: 300, maximumBitrate: 1200,
  });

  it.each(["test-trtc", RealtimeModel.x2_1, "test-vertc"])("aligns explicit uplink dimensions without changing other options for %s", async model => {
    const { manager, camera, stream } = makeManager(model);
    const local = makeLocalStream(camera);
    const requested = new RealtimeVideoFormat({
      width: 1710, height: 912, fps: 23,
      minimumBitrate: 0, maximumBitrate: 4321,
      encoderPreference: RealtimeVideoEncoderPreference.maintainQuality,
    });
    await manager.updateUplinkVideoFormat(requested);
    const applied = stream.encoderConfigFormats.at(-1)!;
    expect(applied).toEqual(requested.resized(1680, 896));
    expect(local.videoTrack!.videoFormat).toBe(applied);
    expect(requested).toMatchObject({ width: 1710, height: 912 });
    expect(stream.connectCalls).toHaveLength(0);
    expect(stream.beginCalls).toHaveLength(0);
    expect(stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await manager.close();
  });

  it("rounds independently when exact aspect ratio cannot fit four-pixel alignment", async () => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    const requested = updatedFormat.resized(642, 362);
    await manager.updateUplinkVideoFormat(requested);
    expect(stream.encoderConfigFormats.at(-1)).toEqual(requested.resized(640, 360));
    expect(local.videoTrack!.videoFormat).toBe(stream.encoderConfigFormats.at(-1));
    await manager.close();
  });

  it("retains aligned dimensions through FPS updates and reconnects without changing the media baseline", async () => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    const requested = updatedFormat.resized(1710, 912);
    await manager.updateUplinkVideoFormat(requested);
    const applied = local.videoTrack!.videoFormat!;
    const remote = await manager.connect(local);
    expect(stream.encoderConfigFormats.at(-1)).toBe(applied);
    expect(remote.videoTrack!.videoFormat).toBe(testVideoFormat);
    await manager.updateUplinkFrameRate(16);
    expect(local.videoTrack!.videoFormat).toMatchObject({ width: 1680, height: 896, fps: 16 });
    await manager.disconnect();
    await manager.connect(local);
    expect(stream.encoderConfigFormats.at(-1)).toMatchObject({ width: 1680, height: 896, fps: 16 });
    await manager.close();
  });

  it("uses the aligned format as the new adaptive baseline and restores it at L1", async () => {
    const { manager, camera, stream, session } = makeManager(RealtimeModel.x2_1);
    vi.spyOn(session, "createSession").mockResolvedValue(new RealtimeSession({
      id: "aligned-session",
      connection: { provider: RtcProvider.agora, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
    }));
    const local = makeLocalStream(camera);
    await manager.updateUplinkVideoFormat(new RealtimeVideoFormat({ width: 1710, height: 912, fps: 30 }));
    const starting = manager.startGeneration({ localStream: local, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    completeRenderWarmup(await starting);

    await manager.setUplinkQualityLevel(RealtimeQualityLevel.l3);
    expect(stream.encoderConfigFormats.at(-1)).toMatchObject({ width: 1260, height: 672, fps: 24 });
    await manager.setUplinkQualityLevel(RealtimeQualityLevel.l1);
    expect(stream.encoderConfigFormats.at(-1)).toMatchObject({ width: 1680, height: 896, fps: 30 });
    expect(stream.beginCalls[0]!.videoFormat).toBe(testVideoFormat);
    expect(stream.updateCalls).toHaveLength(0);
    expect(stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    await manager.close();
  });

  it.each([[2, 2], [2, 4], [4, 2]] as const)("rejects %s×%s before touching RTC or metadata", async (width, height) => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    await expect(manager.updateUplinkVideoFormat(updatedFormat.resized(width, height)))
      .rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(stream.encoderConfigFormats).toHaveLength(0);
    expect(local.videoTrack!.videoFormat).toBe(testVideoFormat);
    await manager.close();
  });

  it("does not commit aligned metadata on encoder failure", async () => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    const requested = updatedFormat.resized(1710, 912);
    const apply = vi.spyOn(stream, "updateUplinkVideoFormat");
    stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "encoder failed");
    await expect(manager.updateUplinkVideoFormat(requested)).rejects.toBe(stream.failEncoderConfig);
    expect(apply).toHaveBeenCalledWith(requested.resized(1680, 896));
    expect(local.videoTrack!.videoFormat).toBe(testVideoFormat);
    stream.failEncoderConfig = undefined;
    await manager.updateUplinkVideoFormat(requested);
    expect(local.videoTrack!.videoFormat).toEqual(requested.resized(1680, 896));
    await manager.close();
  });

  it("requires a local camera stream", async () => {
    const { manager, stream } = makeManager();
    await expect(manager.updateUplinkVideoFormat(updatedFormat)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(stream.encoderConfigFormats).toHaveLength(0);
  });

  it("applies before connection and retains upstream settings across reconnects without resizing the result", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    await manager.updateUplinkVideoFormat(updatedFormat);
    expect(localStream.videoTrack!.videoFormat).toBe(updatedFormat);
    expect(stream.encoderConfigFormats).toEqual([updatedFormat]);
    expect(stream.connectCalls).toHaveLength(0);

    const remote = await manager.connect(localStream);
    expect(remote.videoTrack!.videoFormat).toBe(testVideoFormat);
    await manager.disconnect();
    await manager.connect(localStream);
    expect(stream.encoderConfigFormats).toEqual([updatedFormat, updatedFormat, updatedFormat]);
    await manager.close();
  });

  it("updates during generation without signals, restarts, state changes or altered target size", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const starting = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await starting;
    const state = manager.currentState;

    await manager.updateUplinkVideoFormat(updatedFormat);
    expect(manager.currentState).toBe(state);
    expect(stream.connectCalls).toHaveLength(1);
    expect(stream.beginCalls).toHaveLength(1);
    expect(stream.updateCalls).toHaveLength(0);
    expect(stream.stopGenerationCalls).toHaveLength(0);
    expect(stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();

    // 生成条件保留原始尺寸，下行 L2 与上行手动更新无关。
    await manager.startGeneration({ localStream, context: new RealtimeContext({ prompt: "new prompt" }) });
    expect(stream.updateCalls[0]!.videoFormat).toBe(testVideoFormat);
    expect(stream.updateCalls[0]!.targetSize).toEqual({ width: 1152, height: 648 });
    const view = { isMirrored: false, setMediaStream: vi.fn() };
    VideoRenderRegistry.binding(remote.videoTrack!)!.attachHandler(view, VideoContentMode.fill);
    expect(view.setMediaStream).toHaveBeenCalledOnce();
    await manager.close();
  });

  it("rejects invalid formats before calling RTC", async () => {
    const { manager, camera, stream } = makeManager();
    makeLocalStream(camera);
    await expect(manager.updateUplinkVideoFormat(new RealtimeVideoFormat({ width: 641, height: 360, fps: 20 })))
      .rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(stream.encoderConfigFormats).toHaveLength(0);
    expect(camera.currentTrack!.videoFormat).toBe(testVideoFormat);
  });

  it("keeps metadata and the connection on RTC failure and allows retry", async () => {
    const { manager, camera, stream } = makeManager();
    await manager.connect(makeLocalStream(camera));
    const state = manager.currentState;
    const previousFormat = camera.currentTrack!.videoFormat;
    stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "encoder failure");
    await expect(manager.updateUplinkVideoFormat(updatedFormat)).rejects.toBe(stream.failEncoderConfig);
    expect(camera.currentTrack!.videoFormat).toBe(previousFormat);
    expect(manager.currentState).toBe(state);
    expect(stream.disconnectCalls).toBe(0);

    stream.failEncoderConfig = undefined;
    await manager.updateUplinkVideoFormat(updatedFormat);
    expect(camera.currentTrack!.videoFormat).toBe(updatedFormat);
    await manager.close();
  });

  it("rejects concurrent operations and commits metadata only after RTC succeeds", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const deferred = makeDeferred<void>();
    vi.spyOn(stream, "updateUplinkVideoFormat").mockReturnValueOnce(deferred.promise);
    const updating = manager.updateUplinkVideoFormat(updatedFormat);
    expect(camera.currentTrack!.videoFormat).toBe(testVideoFormat);
    await expect(manager.updateUplinkVideoFormat(testVideoFormat)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    await expect(manager.connect(localStream)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    deferred.resolve();
    await updating;
    expect(camera.currentTrack!.videoFormat).toBe(updatedFormat);
    await manager.close();
  });

  it("rejects an update while connecting", async () => {
    const { manager, camera, stream } = makeManager();
    const deferred = makeDeferred<void>();
    vi.spyOn(stream, "updateUplinkVideoFormat").mockReturnValueOnce(deferred.promise);
    const connecting = manager.connect(makeLocalStream(camera));
    await vi.waitFor(() => expect(stream.updateUplinkVideoFormat).toHaveBeenCalledOnce());
    await expect(manager.updateUplinkVideoFormat(updatedFormat)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    deferred.resolve();
    await connecting;
    await manager.close();
  });

  it.each(["close", "disconnect"] as const)("does not commit a late update after %s", async (method) => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);
    const previousFormat = localStream.videoTrack!.videoFormat;
    const deferred = makeDeferred<void>();
    vi.spyOn(stream, "updateUplinkVideoFormat").mockReturnValueOnce(deferred.promise);
    const updating = manager.updateUplinkVideoFormat(updatedFormat);
    const rejected = expect(updating).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    const stopping = manager[method]();
    deferred.resolve();
    await Promise.all([rejected, stopping]);
    expect(localStream.videoTrack!.videoFormat).toBe(previousFormat);
    await manager.close();
  });

  it.each(["close", "stopLocalCameraStream"] as const)("clears the generation format when a new camera lifecycle starts after %s", async (method) => {
    const { manager, camera } = makeManager();
    makeLocalStream(camera);
    await manager.updateUplinkVideoFormat(updatedFormat);
    await manager[method]();
    const next = makeLocalStream(camera);
    next.videoTrack!.updateVideoFormat(updatedFormat);
    const remote = await manager.connect(next);
    expect(remote.videoTrack!.videoFormat).toBe(updatedFormat);
    await manager.close();
  });
});

describe("XmaxRealtimeManager frame rate updates", () => {
  it("changes FPS during generation without restarting the task or resizing its result", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const starting = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await starting;
    const state = manager.currentState;
    await manager.updateUplinkFrameRate(24);
    expect(manager.currentState).toBe(state);
    expect(stream.connectCalls).toHaveLength(1);
    expect(stream.beginCalls).toHaveLength(1);
    expect(stream.stopGenerationCalls).toHaveLength(0);
    expect(stream.updateCalls).toHaveLength(0);
    expect(stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    expect(remote.videoTrack!.videoFormat).toBe(testVideoFormat);
    expect(localStream.videoTrack!.videoFormat!.fps).toBe(24);
    await manager.close();
  });
  it("requires a connected local stream and validates FPS", async () => {
    const { manager, camera, stream } = makeManager();
    await expect(manager.updateUplinkFrameRate(24)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    const local = makeLocalStream(camera);
    await expect(manager.updateUplinkFrameRate(24)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    await manager.connect(local);
    const apply = vi.spyOn(stream, "updateUplinkFrameRate");
    for (const fps of [0, -1, NaN, Infinity]) {
      await expect(manager.updateUplinkFrameRate(fps)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    }
    expect(apply).not.toHaveBeenCalled();
    await manager.close();
  });

  it("retains resolved bitrate constraints on reconnect without changing generation format", async () => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    const remote = await manager.connect(local);
    const state = manager.currentState;
    await manager.updateUplinkFrameRate(24);
    expect(local.videoTrack!.videoFormat).toMatchObject({ ...testVideoFormat, fps: 24, minimumBitrate: 1000, maximumBitrate: 4000 });
    expect(remote.videoTrack!.videoFormat).toBe(testVideoFormat);
    expect(manager.currentState).toBe(state);
    expect(stream.updateDownlinkVideoResolution).not.toHaveBeenCalled();
    expect(stream.beginCalls).toHaveLength(0);
    await manager.disconnect();
    await manager.connect(local);
    expect(stream.encoderConfigFormats.at(-1)).toMatchObject({ fps: 24, minimumBitrate: 1000, maximumBitrate: 4000 });
    await manager.close();
  });

  it("keeps metadata on failure and allows a retry", async () => {
    const { manager, camera, stream } = makeManager();
    await manager.connect(makeLocalStream(camera));
    const previousFormat = camera.currentTrack!.videoFormat;
    stream.failEncoderConfig = new XmaxError(XmaxErrorCode.rtcError, "failed");
    await expect(manager.updateUplinkFrameRate(24)).rejects.toBe(stream.failEncoderConfig);
    expect(camera.currentTrack!.videoFormat).toBe(previousFormat);
    expect(stream.disconnectCalls).toBe(0);
    stream.failEncoderConfig = undefined;
    await manager.updateUplinkFrameRate(24);
    expect(camera.currentTrack!.videoFormat!.fps).toBe(24);
    await manager.close();
  });

  it.each(["disconnect", "close"] as const)("ignores late updates after %s and blocks concurrent updates", async method => {
    const { manager, camera, stream } = makeManager();
    const local = makeLocalStream(camera);
    await manager.connect(local);
    const previousFormat = local.videoTrack!.videoFormat;
    const pending = makeDeferred<RealtimeVideoFormat>();
    vi.spyOn(stream, "updateUplinkFrameRate").mockReturnValueOnce(pending.promise);
    const updating = manager.updateUplinkFrameRate(24);
    const rejected = expect(updating).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await expect(manager.updateUplinkFrameRate(20)).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    const stopping = manager[method]();
    pending.resolve(new RealtimeVideoFormat({ ...testVideoFormat, fps: 24 }));
    await Promise.all([rejected, stopping]);
    expect(local.videoTrack!.videoFormat).toBe(previousFormat);
    await manager.close();
  });
});


describe("XmaxRealtimeManager network statistics", () => {
  it("replays immutable snapshots and clears on disconnect without accepting late updates", async () => {
    const { manager, camera, stream } = makeManager();
    const listener = vi.fn();
    const stats = { uplink: RealtimeNetworkQualityLevel.excellent, downlink: RealtimeNetworkQualityLevel.good };
    await manager.setNetworkQualityListener(listener);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    stream.networkStatisticsListener?.(stats);
    expect(listener).toHaveBeenCalledOnce();
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);
    stream.networkStatisticsListener?.(stats);
    expect(listener).toHaveBeenLastCalledWith(stats);
    expect(listener.mock.calls.at(-1)![0]).not.toBe(stats);
    expect(Object.isFrozen(listener.mock.calls.at(-1)![0])).toBe(true);
    const replay = vi.fn();
    await manager.setNetworkQualityListener(replay);
    expect(replay).toHaveBeenLastCalledWith(stats);
    stream.networkStatisticsListener?.(undefined);
    expect(replay).toHaveBeenLastCalledWith(undefined);
    stream.networkStatisticsListener?.(stats);
    const disconnecting = manager.disconnect();
    stream.networkStatisticsListener?.(stats);
    await disconnecting;
    expect(replay).toHaveBeenLastCalledWith(undefined);
    expect(replay).toHaveBeenCalledTimes(4);
    await manager.connect(localStream);
    await manager.setNetworkQualityListener(replay);
    expect(replay).toHaveBeenLastCalledWith(undefined);
    stream.networkStatisticsListener?.(stats);
    expect(replay).toHaveBeenLastCalledWith(stats);
    await manager.close();
    expect(replay).toHaveBeenLastCalledWith(undefined);
  });

  it.each([false, true])("isolates network observer failures and supports unsubscribe (async: %s)", async (asyncListener) => {
    const { manager, camera, stream } = makeManager();
    const fail = vi.fn(() => { throw new Error("observer failed"); });
    await manager.setNetworkQualityListener(asyncListener ? async () => fail() : fail);
    await manager.connect(makeLocalStream(camera));
    expect(() => stream.networkStatisticsListener?.({ uplink: RealtimeNetworkQualityLevel.excellent, downlink: RealtimeNetworkQualityLevel.unknown })).not.toThrow();
    expect(fail).toHaveBeenCalledTimes(2);
    await manager.setNetworkQualityListener();
    stream.networkStatisticsListener?.({ uplink: RealtimeNetworkQualityLevel.good, downlink: RealtimeNetworkQualityLevel.unknown });
    await manager.close();
    expect(fail).toHaveBeenCalledTimes(2);
  });
});

describe("XmaxRealtimeManager remote video statistics", () => {
  it("replays snapshots and clears missing or stopped result metrics without accepting late updates", async () => {
    const { manager, camera, stream } = makeManager();
    const listener = vi.fn();
    const stats = { userID: "bot-1", width: 1920, height: 1024, decodeFrameRate: 26, renderFrameRate: 24, bitrateKbps: 6400, packetLossPercent: 2, endToEndDelayMs: 87 };
    await manager.setDownlinkVideoStatisticsListener(listener);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    stream.remoteVideoStatisticsListener?.(stats);
    expect(listener).toHaveBeenCalledTimes(1);
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);
    stream.remoteVideoStatisticsListener?.(stats);
    expect(listener).toHaveBeenLastCalledWith(stats);
    expect(Object.isFrozen(listener.mock.calls.at(-1)![0])).toBe(true);
    const replay = vi.fn();
    await manager.setDownlinkVideoStatisticsListener(replay);
    expect(replay).toHaveBeenLastCalledWith(stats);
    stream.remoteVideoStatisticsListener?.(undefined);
    expect(replay).toHaveBeenLastCalledWith(undefined);
    stream.remoteVideoStatisticsListener?.(stats);

    const disconnecting = manager.disconnect();
    stream.remoteVideoStatisticsListener?.(stats);
    await disconnecting;
    expect(replay).toHaveBeenLastCalledWith(undefined);
    expect(replay).toHaveBeenCalledTimes(4);
    await manager.connect(localStream);
    stream.remoteVideoStatisticsListener?.({ ...stats, endToEndDelayMs: undefined });
    expect(replay).toHaveBeenLastCalledWith({ ...stats, endToEndDelayMs: undefined });
    const closing = manager.close();
    stream.remoteVideoStatisticsListener?.(stats);
    await closing;
    expect(replay).toHaveBeenLastCalledWith(undefined);
    expect(replay).toHaveBeenCalledTimes(6);
  });

  it.each([false, true])("isolates remote metric observer failures and supports unsubscribe (async: %s)", async (asyncListener) => {
    const { manager, camera, stream } = makeManager();
    const fail = vi.fn(() => { throw new Error("observer failed"); });
    await manager.setDownlinkVideoStatisticsListener(asyncListener ? async () => fail() : fail);
    await manager.connect(makeLocalStream(camera));
    expect(() => stream.remoteVideoStatisticsListener?.({ userID: "bot-1", packetLossPercent: 0, endToEndDelayMs: 0 })).not.toThrow();
    expect(fail).toHaveBeenCalledTimes(2);
    await manager.setDownlinkVideoStatisticsListener();
    stream.remoteVideoStatisticsListener?.({ userID: "bot-1", decodeFrameRate: 30 });
    expect(fail).toHaveBeenCalledTimes(2);
    await manager.close();
  });
});

describe("XmaxRealtimeManager local video statistics", () => {
  it("replays immutable snapshots, clears on disconnect, and ignores late callbacks", async () => {
    const { manager, camera, stream } = makeManager();
    const stats = { width: 1920, height: 1024, captureFrameRate: 30, encodeFrameRate: 29, sendFrameRate: 28, bitrateKbps: 6006.51, packetLossPercent: 0 };
    const listener = vi.fn();
    await manager.setUplinkVideoStatisticsListener(listener);
    expect(listener).toHaveBeenLastCalledWith(undefined);
    stream.localVideoStatisticsListener?.(stats);
    expect(listener).toHaveBeenCalledTimes(1);
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);
    stream.localVideoStatisticsListener?.(stats);
    expect(listener).toHaveBeenLastCalledWith(stats);
    expect(Object.isFrozen(listener.mock.calls.at(-1)![0])).toBe(true);
    const replay = vi.fn();
    await manager.setUplinkVideoStatisticsListener(replay);
    expect(replay).toHaveBeenLastCalledWith(stats);

    const disconnecting = manager.disconnect();
    expect(replay).toHaveBeenLastCalledWith(undefined);
    stream.localVideoStatisticsListener?.(stats);
    await disconnecting;
    expect(replay).toHaveBeenCalledTimes(2);

    await manager.connect(localStream);
    stream.localVideoStatisticsListener?.({ ...stats, sendFrameRate: 25 });
    expect(replay).toHaveBeenLastCalledWith({ ...stats, sendFrameRate: 25 });
    const closing = manager.close();
    stream.localVideoStatisticsListener?.(stats);
    await closing;
    expect(replay).toHaveBeenLastCalledWith(undefined);
    expect(replay).toHaveBeenCalledTimes(4);
  });

  it.each([false, true])("isolates throwing observers and supports unsubscribe (async: %s)", async (asyncListener) => {
    const { manager, camera, stream } = makeManager();
    const fail = vi.fn(() => { throw new Error("observer failed"); });
    await manager.setUplinkVideoStatisticsListener(asyncListener ? async () => fail() : fail);
    await manager.connect(makeLocalStream(camera));
    expect(() => stream.localVideoStatisticsListener?.({ sendFrameRate: 0, bitrateKbps: 0 })).not.toThrow();
    expect(fail).toHaveBeenCalledTimes(2);
    await manager.setUplinkVideoStatisticsListener();
    stream.localVideoStatisticsListener?.({ sendFrameRate: 30 });
    expect(fail).toHaveBeenCalledTimes(2);
    await manager.close();
  });
});

describe("XmaxRealtimeManager launch timing", () => {
  afterEach(() => vi.restoreAllMocks());

  const cameraOptions = {
    videoFormat: testVideoFormat,
    camera: RealtimeCamera.position(CameraPosition.front),
    microphone: RealtimeMicrophone.disabled,
    warmupMs: 200,
  };

  it.each([80, 2_000])("并行预热 %s ms 不计入会话和进房，实际等待保留在总耗时中", async (validationMs) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { manager, camera, session, stream } = makeManager();
    const snapshots: RealtimeTiming[] = [];
    await manager.setTimingListener((timing) => snapshots.push(timing));
    const originalCreate = camera.createLocalCameraStream.bind(camera);
    vi.spyOn(camera, "createLocalCameraStream").mockImplementation(async (options) => {
      now = 50;
      return originalCreate(options);
    });
    const sessionReady = makeDeferred<RealtimeSession>();
    const validationReady = makeDeferred<void>();
    const createSession = vi.spyOn(session, "createSession").mockReturnValue(sessionReady.promise);
    camera.waitForCameraWarmup.mockReturnValue(validationReady.promise);
    const originalConnect = stream.connect.bind(stream);
    vi.spyOn(stream, "connect").mockImplementation(async (...args) => {
      await originalConnect(...args);
      now += 25; // 发布本地流的耗时，单独计时。
    });
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(createSession).toHaveBeenCalledOnce());
    if (validationMs < 150) {
      now = 50 + validationMs;
      validationReady.resolve();
      expect(snapshots.at(-1)?.sessionMs).toBeUndefined();
      now = 200;
      sessionReady.resolve(session.session);
      await vi.waitFor(() => expect(snapshots.at(-1)?.sessionMs).toBe(150));
    } else {
      now = 200;
      sessionReady.resolve(session.session);
      // 会话和进房完成，但预热未完成，发布屏障尚未放行。
      await vi.waitFor(() => expect(stream.connectCalls).toHaveLength(1));
      expect(snapshots.at(-1)?.sessionMs).toBe(150);
      expect(snapshots.at(-1)?.rtcJoinMs).toBe(0);
      expect(snapshots.at(-1)?.publishMs).toBeUndefined();
      expect(stream.beginCalls).toHaveLength(0);
      now = 50 + validationMs;
      validationReady.resolve();
    }
    await vi.waitFor(() => expect(snapshots.at(-1)?.publishMs).toBe(25));
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    await stream.beginCalls[0]!.onStartSent?.();
    stream.beginCalls[0]!.onRemoteSubscribed?.();
    now += 100;
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    const completed = snapshots.at(-1);
    expect(completed).toEqual({
      localStreamPreparationMs: Math.max(0, validationMs - 150),
      sessionMs: 150, rtcJoinMs: 0, publishMs: 25, startSignalSubmissionMs: 0, remoteStreamWaitMs: 0,
      firstFrameMs: 100, totalMs: Math.max(150, validationMs) + 25 + 100,
    });
    now += 1000;
    VideoRenderRegistry.binding(remote.videoTrack!)!.renderWarmupCompletedHandler!();
    expect(snapshots.at(-1)).toBe(completed);
    await manager.close();
  });

  it("取消后的迟到预热结果不提交发布和总耗时", async () => {
    const { manager, camera, stream } = makeManager();
    const snapshots: RealtimeTiming[] = [];
    await manager.setTimingListener((timing) => snapshots.push(timing));
    const ready = makeDeferred<void>();
    camera.waitForCameraWarmup.mockReturnValue(ready.promise);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    const pending = manager.startGeneration({ localStream, context: testContext });
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(stream.connectCalls).toHaveLength(1));
    const closing = manager.close();
    ready.resolve();
    await closing;
    await rejected;
    expect(snapshots.at(-1)?.publishMs).toBeUndefined();
    expect(snapshots.at(-1)?.totalMs).toBeUndefined();
  });

  it("excludes preview and app wait and accounts for initialization, encoding, signaling, and first frame", async () => {
    let now = 100;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { manager, camera, session, stream } = makeManager();
    const snapshots: RealtimeTiming[] = [];
    await manager.setTimingListener((timing) => snapshots.push(timing));
    expect(snapshots).toEqual([{}]);

    const createCamera = camera.createLocalCameraStream.bind(camera);
    vi.spyOn(camera, "createLocalCameraStream").mockImplementation(async (options) => {
      now += 250;
      return createCamera(options);
    });
    vi.spyOn(camera, "prepareForConnection").mockImplementation(async (_signal, measureRtcInitialization) => {
      now += 10;
      const completeInitialization = measureRtcInitialization?.();
      now += 70;
      completeInitialization?.();
      now += 20;
    });
    vi.spyOn(session, "createSession").mockImplementation(async () => {
      now += 120;
      return session.session;
    });
    vi.spyOn(stream, "updateUplinkVideoFormat").mockImplementation(async () => { now += 30; });
    vi.spyOn(stream, "connect").mockImplementation(async (_connection, _audio, ensureActive, beforePublish, measureRtcJoin) => {
      const completeRtcJoin = measureRtcJoin?.();
      now += 350;
      ensureActive();
      completeRtcJoin?.();
      now += 15;
      await beforePublish?.();
      ensureActive();
      now += 25;
    });

    const localStream = await manager.createLocalCameraStream(cameraOptions);
    now += 700;
    expect(snapshots).toEqual([{}]);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    now += 40;
    await stream.beginCalls[0]!.onStartSent?.();
    now += 100;
    stream.beginCalls[0]!.onRemoteSubscribed?.();

    const startupStages = {
      localStreamPreparationMs: 75, rtcInitializationMs: 70, sessionMs: 120, rtcJoinMs: 350,
      publishMs: 25, startSignalSubmissionMs: 40, remoteStreamWaitMs: 100,
    };
    expect(snapshots.at(-1)).toEqual(startupStages);
    now += 400;
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    const completed = { ...startupStages, firstFrameMs: 400, totalMs: 1180 };
    expect(snapshots.at(-1)).toEqual(completed);
    expect(Object.isFrozen(snapshots.at(-1))).toBe(true);

    now += 1000;
    VideoRenderRegistry.binding(remote.videoTrack!)!.renderWarmupCompletedHandler!();
    expect(snapshots.at(-1)).toEqual(completed);
    const reportCount = snapshots.length;
    await manager.startGeneration({ localStream, context: new RealtimeContext({ prompt: "updated" }) });
    expect(snapshots).toHaveLength(reportCount);
    const replay = vi.fn();
    await manager.setTimingListener(replay);
    expect(replay).toHaveBeenCalledWith(snapshots.at(-1));
    await manager.setTimingListener();
    await manager.close();
    expect(replay).toHaveBeenCalledTimes(1);
  });

  it("停止后保留部分统计，重启清空，旧轨道的迟到首帧无效", async () => {
    const { manager, stream } = makeManager();
    const listener = vi.fn();
    await manager.setTimingListener(listener);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    const oldFrame = VideoRenderRegistry.binding(remote.videoTrack!)!.frameDisplayHandler;
    const partial = listener.mock.calls.at(-1)![0];
    await manager.close();
    oldFrame?.();
    expect(listener.mock.calls.at(-1)![0]).toBe(partial);
    expect(partial.firstFrameMs).toBeUndefined();

    listener.mockClear();
    await manager.createLocalCameraStream(cameraOptions);
    expect(listener.mock.calls[0]![0]).toEqual({});
    oldFrame?.();
    expect(listener).toHaveBeenCalledOnce();
    await manager.close();
  });

  it("starts no generation timeline when connecting separately", async () => {
    const { manager } = makeManager();
    const listener = vi.fn();
    await manager.setTimingListener(listener);
    const localStream = await manager.createLocalCameraStream({ ...cameraOptions, warmupMs: 0 });
    await manager.connect(localStream);
    expect(listener).toHaveBeenCalledOnce();
    expect(listener).toHaveBeenLastCalledWith({});
    await manager.close();
  });

  it.each(["session", "encoding", "publish"])("records the elapsed time and active stage for a %s failure", async stage => {
    const { manager, session, stream } = makeManager();
    const listener = vi.fn();
    await manager.setTimingListener(listener);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    if (stage === "session") {
      vi.spyOn(session, "createSession").mockRejectedValue(new Error("stage failed"));
    } else if (stage === "encoding") {
      vi.spyOn(stream, "updateUplinkVideoFormat").mockRejectedValue(new Error("stage failed"));
    } else {
      vi.spyOn(stream, "connect").mockImplementation(async (_connection, _audio, ensureActive, beforePublish, measureRtcJoin) => {
        const completeRtcJoin = measureRtcJoin?.();
        ensureActive();
        completeRtcJoin?.();
        await beforePublish?.();
        ensureActive();
        throw new Error("stage failed");
      });
    }

    await expect(manager.startGeneration({ localStream, context: testContext })).rejects.toThrow("stage failed");
    const snapshot = listener.mock.calls.at(-1)![0];
    expect(snapshot).toMatchObject({
      localStreamPreparationMs: expect.any(Number), sessionMs: expect.any(Number), totalMs: expect.any(Number),
    });
    if (stage === "publish") {
      expect(snapshot).toMatchObject({ rtcJoinMs: expect.any(Number), publishMs: expect.any(Number) });
    } else {
      expect(snapshot.rtcJoinMs).toBeUndefined();
      expect(snapshot.publishMs).toBeUndefined();
    }
    expect(snapshot.firstFrameMs).toBeUndefined();
    await manager.close();
  });

  it("includes join time in a failed startup snapshot", async () => {
    const { manager, stream } = makeManager();
    const listener = vi.fn();
    await manager.setTimingListener(listener);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    stream.failConnect = new XmaxError(XmaxErrorCode.rtcError, "join failed");
    await expect(manager.startGeneration({ localStream, context: testContext })).rejects.toThrow("join failed");
    expect(listener).toHaveBeenLastCalledWith({
      localStreamPreparationMs: expect.any(Number), sessionMs: expect.any(Number),
      rtcJoinMs: expect.any(Number), totalMs: expect.any(Number),
    });
    await manager.close();
  });

  it("生成取消后不提交迟到的首帧", async () => {
    const { manager, stream } = makeManager();
    const listener = vi.fn();
    await manager.setTimingListener(listener);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    const remote = await manager.connect(localStream);
    const onFrame = VideoRenderRegistry.binding(remote.videoTrack!)!.frameDisplayHandler!;
    const pending = manager.startGeneration({ localStream, context: testContext });
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    const stopping = manager.disconnect();
    onFrame();
    stream.confirmationDeferreds[0]!.resolve();
    await stopping;
    await rejected;
    const snapshot = listener.mock.calls.at(-1)![0];
    expect(snapshot.sessionMs).toBeUndefined();
    expect(snapshot.firstFrameMs).toBeUndefined();
    expect(snapshot.totalMs).toBeUndefined();
    await manager.close();
  });

  it.each([false, true])("isolates timing listener failures (async: %s)", async (asyncListener) => {
    const { manager, stream } = makeManager();
    const fail = () => { throw new Error("observer failed"); };
    await manager.setTimingListener(asyncListener ? async () => fail() : fail);
    const localStream = await manager.createLocalCameraStream(cameraOptions);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    completeRenderWarmup(remote);
    await vi.waitFor(() => expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating));
    await manager.close();
  });
});

describe("XmaxRealtimeManager first generation heartbeat", () => {
  it.each([
    [RtcProvider.agora, false, false, false],
    [RtcProvider.agora, true, false, false],
    [RtcProvider.agora, true, true, false],
    [RtcProvider.agora, true, true, true],
    [RtcProvider.vertc, true, true, false],
    [RtcProvider.trtc, true, true, false],
  ] as const)("waits for tracks on %s (microphone enabled: %s, audio published: %s, preconnected: %s)", async (
    provider,
    microphoneEnabled,
    audioPublished,
    preconnected
  ) => {
    const { camera, session } = makeManager();
    camera.useMicrophone = microphoneEnabled;
    const startHeartbeat = vi.spyOn(session, "startHeartbeat");
    const remoteTrack = Object.assign(new EventTarget(), { kind: "video", muted: true });
    const observeTrack = vi.spyOn(remoteTrack, "addEventListener");
    const audio = Object.assign(new EventTarget(), { kind: "audio", muted: true });
    let subscribedAudio: MediaStreamTrack | undefined;
    let listener: RtcEventListener | undefined;
    const rtc = {
      isInitialized: true, initialize: async () => {}, destroy: async () => {}, setExternalMediaTracks: async () => {},
      configureVideoEncoding: async () => {}, joinRoom: async () => {}, leaveRoom: async () => {},
      publishLocalVideo: async () => {}, unpublishLocalVideo: async () => {},
      publishLocalAudio: vi.fn(async () => audioPublished), unpublishLocalAudio: async () => {},
      setEventListener: (value: RtcEventListener) => { listener = value; },
      subscribeRemoteVideo: async (_userID: string, enabled: boolean) => enabled ? remoteTrack : undefined,
      subscribeRemoteAudio: vi.fn(async () => {}),
      setRemoteAudioVolume: () => {},
      getRemoteAudioTrack: () => subscribedAudio,
      supportsRemoteAudioVolumeControl: true,
      sendRoomMessage: async (message: string) => {
        const command = JSON.parse(message);
        if (command.xid) {
          listener?.onCustomMessageReceived("bot", JSON.stringify({ event: "xid_ack", xid: command.xid, count: 1 }));
        }
      },
    };
    vi.spyOn(session, "createSession").mockResolvedValue(new RealtimeSession({
      id: "session-1",
      connection: provider === RtcProvider.trtc
        ? new RealtimeSessionConnection({
          provider, roomID: "room", sdkAppID: "app", userID: "user", userSig: "sig", privateMapKey: "key", botID: "bot",
        })
        : { provider, roomID: "room", appID: "app", userID: "user", roomToken: "token", botID: "bot" },
    }));
    const manager = new XmaxRealtimeManager(new RealtimeConfiguration({ model: RealtimeModel.x2_2, provider }), {
      cameraController: camera, sessionService: session, rtcManager: rtc as unknown as RtcManaging,
    });
    const localStream = makeLocalStream(camera);
    try {
      if (preconnected) {
        await manager.connect(localStream);
      }
      const pending = manager.startGeneration({ localStream, context: testContext });
      void pending.catch(() => {});
      await vi.waitFor(() => expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.starting));
      await vi.waitFor(() => expect(rtc.subscribeRemoteAudio).toHaveBeenCalledWith("bot", true));
      listener?.onRemoteVideoPublished("bot", true);
      await vi.waitFor(() => expect(observeTrack).toHaveBeenCalledWith("unmute", expect.any(Function)));
      expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.starting);
      expect(startHeartbeat).not.toHaveBeenCalled();

      remoteTrack.muted = false;
      remoteTrack.dispatchEvent(new Event("unmute"));
      expect(rtc.publishLocalAudio).toHaveBeenCalledTimes(microphoneEnabled ? 1 : 0);
      if (audioPublished) {
        await Promise.resolve();
        expect(startHeartbeat).not.toHaveBeenCalled();

        subscribedAudio = audio as unknown as MediaStreamTrack;
        listener?.onRemoteAudioTrackChanged?.("bot");
        expect(startHeartbeat).not.toHaveBeenCalled();

        audio.muted = false;
        audio.dispatchEvent(new Event("unmute"));
      }
      expect((await pending).videoTrack?.mediaStreamTrack).toBe(remoteTrack);
      expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
      expect(startHeartbeat).toHaveBeenCalledOnce();
    } finally {
      await manager.close();
    }
  });

  it.each([false, true])("uses a single startup deadline with a connected session: %s", async connected => {
    vi.useFakeTimers();
    const { manager, camera, stream, session } = makeManager();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => Date.now());
    const localStream = makeLocalStream(camera);
    try {
      if (connected) {
        await manager.connect(localStream);
        await vi.advanceTimersByTimeAsync(60_000);
      } else {
        const create = session.createSession.bind(session);
        vi.spyOn(session, "createSession").mockImplementation(async () => {
          await new Promise(resolve => setTimeout(resolve, 20_000));
          return create();
        });
      }

      const pending = manager.startGeneration({ localStream, context: testContext });
      let code: XmaxErrorCode | undefined;
      const failure = pending.catch((error: XmaxError) => { code = error.code; });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(stream.beginCalls).toHaveLength(1);
      expect(code).toBeUndefined();

      await vi.advanceTimersByTimeAsync(1);
      await failure;
      expect(code).toBe(XmaxErrorCode.timeout);
      expect(session.heartbeatSessionID).toBeUndefined();
      expect(session.closedSessionIDs).toEqual(["session-1"]);
      expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    } finally {
      await manager.close();
      clock.mockRestore();
      vi.useRealTimers();
    }
  });

  it("rejects startup on the deadline and closes a session returned afterward", async () => {
    vi.useFakeTimers();
    const { manager, camera, stream, session } = makeManager();
    const response = makeDeferred<RealtimeSession>();
    const create = vi.spyOn(session, "createSession").mockReturnValue(response.promise);
    const localStream = makeLocalStream(camera);
    try {
      const pending = manager.startGeneration({ localStream, context: testContext });
      const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.timeout });
      await vi.advanceTimersByTimeAsync(30_000);
      await rejected;
      expect(create).toHaveBeenCalledOnce();
      expect(stream.connectCalls).toHaveLength(0);

      response.resolve(session.session);
      await vi.advanceTimersByTimeAsync(0);
      expect(session.closedSessionIDs).toEqual(["session-1"]);
      expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    } finally {
      await manager.close();
      vi.useRealTimers();
    }
  });

  it("reports connection-to-generating duration only in the first HTTP heartbeat", async () => {
    vi.useFakeTimers();
    let now = 1_000;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const { camera, stream, rtc } = makeManager();
    let manager!: XmaxRealtimeManager;
    const payload = {
      sessionUid: "session-1", status: "ACTIVE", modelExtra: {
        room_id: "room-1", rtc_app_id: "app-1", rtc_user_id: "user-1",
        user_sig: "sig", private_map_key_with_string_room_id: "key",
      },
    };
    const api = {
      post: vi.fn(async () => {
        now = 2_800;
        return payload;
      }),
      put: vi.fn(async () => {
        expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
        return payload;
      }),
      delete: vi.fn(async () => ({})),
    };
    try {
      manager = new XmaxRealtimeManager(new RealtimeConfiguration({
        model: "test-trtc", provider: RtcProvider.trtc,
      }), {
        apiService: api as unknown as ApiServicing,
        cameraController: camera, streamController: stream, rtcManager: rtc as unknown as RtcManaging,
      });
      stream.bindResultTrack(manager);
      const localStream = makeLocalStream(camera);
      await manager.connect(localStream);
      expect(api.post).toHaveBeenCalledWith("/session", { model: "test-trtc", provider: RtcProvider.trtc });
      expect(api.put).not.toHaveBeenCalled();
      now = 5_000;
      const pending = manager.startGeneration({ localStream, context: testContext });
      await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
      expect(api.put).not.toHaveBeenCalled();
      now = 9_400;
      stream.confirmationDeferreds[0]!.resolve();
      await pending;
      expect(api.put).toHaveBeenCalledOnce();
      expect(api.put).toHaveBeenCalledWith("/session/session-1/heartbeat", {
        firstHeartbeatGraceSeconds: 9,
      });
      await vi.advanceTimersByTimeAsync(0);
      await manager.setStateListener(vi.fn());
      await manager.setStateListener(undefined);
      expect(api.put).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(9_999);
      expect(api.put).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      expect(api.put).toHaveBeenCalledTimes(2);
      expect(api.put).toHaveBeenLastCalledWith("/session/session-1/heartbeat", undefined);
    } finally {
      await manager?.close();
      clock.mockRestore();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("starts the heartbeat for static touch generation without a mounted view", async () => {
    const { manager, camera, session, stream } = makeManager();
    const heartbeat = vi.spyOn(session, "startHeartbeat");
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const binding = VideoRenderRegistry.binding(remote.videoTrack!)!;
    binding.frameDisplayHandler?.();
    binding.renderWarmupCompletedHandler?.();
    expect(heartbeat).not.toHaveBeenCalled();

    const pending = manager.startGeneration({
      localStream, context: testContext,
      extraParams: { static_generate: true, static_image_path: "https://example.com/image.jpg" },
    });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    expect(heartbeat).toHaveBeenCalledOnce();
    expect(session.heartbeatSessionID).toBe("session-1");
    binding.frameDisplayHandler?.();
    binding.renderWarmupCompletedHandler?.();
    expect(heartbeat).toHaveBeenCalledOnce();
    await manager.close();
  });

  it("enters generating and starts heartbeats only after confirmation when the view is ready first", async () => {
    const { manager, camera, session, stream } = makeManager();
    const heartbeat = vi.spyOn(session, "startHeartbeat");
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const states: RealtimeConnectionState[] = [];
    await manager.setStateListener(state => { states.push(state.connectionState); });
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));

    completeRenderWarmup(remote);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.starting);
    expect(states).not.toContain(RealtimeConnectionState.generating);
    expect(heartbeat).not.toHaveBeenCalled();
    stream.confirmationDeferreds[0]!.resolve();
    await pending;

    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    expect(heartbeat).toHaveBeenCalledOnce();
    completeRenderWarmup(remote);
    expect(states.filter(state => state === RealtimeConnectionState.generating)).toHaveLength(1);
    expect(heartbeat).toHaveBeenCalledOnce();
    await manager.close();
  });

  it("does not start heartbeats for a failed start even if a frame and warmup callback arrived early", async () => {
    const { manager, camera, session, stream } = makeManager();
    const heartbeat = vi.spyOn(session, "startHeartbeat");
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const pending = manager.startGeneration({ localStream, context: testContext });
    const rejected = expect(pending).rejects.toThrow("start failed");
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    completeRenderWarmup(remote);
    stream.confirmationDeferreds[0]!.reject(new Error("start failed"));
    await rejected;
    expect(heartbeat).not.toHaveBeenCalled();
    await manager.close();
  });

  it("ignores old display callbacks while starting a new session", async () => {
    const { manager, camera, session, stream } = makeManager();
    const heartbeat = vi.spyOn(session, "startHeartbeat");
    const localStream = makeLocalStream(camera);
    const starting = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await starting;
    const oldBinding = VideoRenderRegistry.binding(remote.videoTrack!)!;
    expect(heartbeat).toHaveBeenCalledOnce();

    await manager.disconnect();
    oldBinding.frameDisplayHandler?.();
    oldBinding.renderWarmupCompletedHandler?.();
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);

    const next = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    oldBinding.frameDisplayHandler?.();
    oldBinding.renderWarmupCompletedHandler?.();
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.starting);
    expect(heartbeat).toHaveBeenCalledOnce();

    stream.confirmationDeferreds[1]!.resolve();
    await next;
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    expect(heartbeat).toHaveBeenCalledTimes(2);
    await manager.close();
  });

  it("keeps one heartbeat loop across condition updates and Instant task restarts", async () => {
    const { manager, camera, session, stream } = makeManager();
    const heartbeat = vi.spyOn(session, "startHeartbeat");
    const localStream = makeLocalStream(camera);
    await startDisplayedGeneration(manager, stream, localStream);
    await manager.startGeneration({ localStream, context: testContext });
    expect(heartbeat).toHaveBeenCalledOnce();
    const pending = manager.restartGeneration({ context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    stream.confirmationDeferreds[1]!.resolve();
    completeRenderWarmup(await pending);
    expect(heartbeat).toHaveBeenCalledOnce();
    await manager.close();
  });
});

describe("XmaxRealtimeManager connect", () => {
  it.each([undefined, 200, 0])("相机预热时长 %s 控制生成和重连", async (warmupMs) => {
    const { manager, camera, stream } = makeManager();
    const snapshots: RealtimeTiming[] = [];
    await manager.setTimingListener((timing) => snapshots.push(timing));
    const create = vi.spyOn(camera, "createLocalCameraStream");
    const options = {
      videoFormat: testVideoFormat, camera: RealtimeCamera.position(CameraPosition.front), microphone: RealtimeMicrophone.disabled,
      warmupMs,
    };
    const localStream = await manager.createLocalCameraStream(options);
    expect(create).toHaveBeenCalledWith(options, expect.any(AbortSignal));
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    if (!warmupMs) {
      expect(camera.waitForCameraWarmup).not.toHaveBeenCalled();
    } else {
      expect(camera.waitForCameraWarmup).toHaveBeenCalledOnce();
    }
    expect(snapshots.at(-1)?.rtcJoinMs).toEqual(expect.any(Number));
    await manager.disconnect();
    await manager.connect(localStream);
    expect(camera.waitForCameraWarmup).toHaveBeenCalledTimes(warmupMs ? 2 : 0);
    await manager.close();
  });

  it("亮度检查超时降级完成后继续生成，不关闭会话或重开相机", async () => {
    vi.useFakeTimers();
    try {
      const { manager, camera, stream, session } = makeManager();
      camera.waitForCameraWarmup.mockImplementation(() =>
        new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
      );
      const pending = manager.startGeneration({ localStream: makeLocalStream(camera), context: testContext });
      await vi.advanceTimersByTimeAsync(0);
      expect(stream.connectCalls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1_999);
      expect(stream.beginCalls).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(stream.beginCalls).toHaveLength(1);
      expect(session.closedSessionIDs).toHaveLength(0);
      expect(camera.stopCalls).toBe(0);
      stream.confirmationDeferreds[0]!.resolve();
      completeRenderWarmup(await pending);
      expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
      await manager.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("曝光与会话进房并行，但未就绪时不开始生成", async () => {
    const { manager, camera, stream, session } = makeManager();
    const ready = makeDeferred<void>();
    camera.waitForCameraWarmup.mockImplementation(() => ready.promise);
    const pending = manager.startGeneration({ localStream: makeLocalStream(camera), context: testContext });
    await vi.waitFor(() => expect(stream.connectCalls).toHaveLength(1));
    expect(session.createCalls).toBe(1);
    expect(stream.beginCalls).toHaveLength(0);
    expect(session.heartbeatSessionID).toBeUndefined();
    ready.resolve();
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    await manager.close();
  });

  it("采样失败清理连接而保留相机，重试重新检查", async () => {
    const { manager, camera, stream, session } = makeManager();
    const local = makeLocalStream(camera);
    camera.waitForCameraWarmup.mockRejectedValueOnce(
      new XmaxError(XmaxErrorCode.mediaError, "sampling failed"),
    );
    await expect(manager.startGeneration({ localStream: local, context: testContext }))
      .rejects.toMatchObject({ code: XmaxErrorCode.mediaError });
    expect(stream.beginCalls).toHaveLength(0);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(camera.stopCalls).toBe(0);
    await manager.connect(local);
    expect(camera.waitForCameraWarmup).toHaveBeenCalledTimes(2);
    await manager.close();
  });

  it("关闭立即取消曝光等待，不发送生成信令", async () => {
    const { manager, camera, stream } = makeManager();
    camera.waitForCameraWarmup.mockImplementation((signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new XmaxError(XmaxErrorCode.cancelled, "cancelled")));
    }));
    const pending = manager.startGeneration({ localStream: makeLocalStream(camera), context: testContext });
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(stream.connectCalls).toHaveLength(1));
    await manager.close();
    await rejected;
    expect(camera.waitForCameraWarmup.mock.calls[0]![0].aborted).toBe(true);
    expect(stream.beginCalls).toHaveLength(0);
  });

  it("会话失败取消仍在运行的曝光检查", async () => {
    const { manager, camera, session } = makeManager();
    session.failCreate = new XmaxError(XmaxErrorCode.networkError, "offline");
    camera.waitForCameraWarmup.mockImplementation((signal) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(new XmaxError(XmaxErrorCode.cancelled, "cancelled")));
    }));
    await expect(manager.connect(makeLocalStream(camera))).rejects.toMatchObject({ code: XmaxErrorCode.networkError });
    expect(camera.waitForCameraWarmup.mock.calls[0]![0].aborted).toBe(true);
    await manager.close();
  });

  it("建立连接：创建会话、进房发布并进入 connected，尚不启动 HTTP 心跳", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);

    const states: RealtimeConnectionState[] = [];
    await manager.setStateListener((state) => {
      states.push(state.connectionState);
    });

    const remote = await manager.connect(localStream);

    expect(session.createCalls).toBe(1);
    expect(stream.connectCalls).toHaveLength(1);
    expect(stream.connectCalls[0]!.connection.roomID).toBe("room-1");
    expect(stream.connectCalls[0]!.includeLocalAudio).toBe(true);
    expect(session.heartbeatSessionID).toBeUndefined();
    // 远端音量配置在连接建立后同步给传输层。
    expect(stream.volumes).toContain(0);

    expect(remote.id).toBe(StreamID.remote);
    expect(remote.videoTrack?.id).toBe("bot-1");
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.connected,
    );
    expect(manager.currentState.sessionID).toBe("session-1");
    expect(states).toEqual([
      RealtimeConnectionState.idle,
      RealtimeConnectionState.connecting,
      RealtimeConnectionState.connected,
    ]);
  });

  it("拒绝连接不属于当前 Manager 的本地流", async () => {
    const { manager, camera } = makeManager();
    makeLocalStream(camera);
    const foreignStream = new RealtimeMediaStream({
      id: StreamID.local,
      videoTrack: new RealtimeVideoTrack({ id: "video0" }),
    });

    await expect(manager.connect(foreignStream)).rejects.toMatchObject({
      code: XmaxErrorCode.invalidConfiguration,
    });
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.idle,
    );
  });

  it("已有活动连接时拒绝重复连接", async () => {
    const { manager, camera } = makeManager();
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);

    await expect(manager.connect(localStream)).rejects.toMatchObject({
      code: XmaxErrorCode.invalidConfiguration,
    });
  });

  it("未配置 API 服务时拒绝连接", async () => {
    const camera = new CameraControllingStub();
    const manager = new XmaxRealtimeManager(
      new RealtimeConfiguration({ model: "test-trtc" }),
      { cameraController: camera },
    );
    const localStream = makeLocalStream(camera);

    await expect(manager.connect(localStream)).rejects.toMatchObject({
      code: XmaxErrorCode.invalidConfiguration,
    });
  });

  it("会话创建失败：清理连接资源并恢复本地预览状态", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    session.failCreate = new XmaxError(XmaxErrorCode.sessionError, "boom");

    await expect(manager.connect(localStream)).rejects.toMatchObject({
      code: XmaxErrorCode.sessionError,
    });

    expect(session.stopHeartbeatCalls).toBeGreaterThan(0);
    // 协调器清理可能执行多次，断开调用至少一次。
    expect(stream.disconnectCalls).toBeGreaterThan(0);
    // 会话未创建成功，无需关闭。
    expect(session.closedSessionIDs).toHaveLength(0);
    // 本地媒体仍在，最终状态回到 ready 并携带失败原因。
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.ready,
    );
    expect(manager.currentState.reason?.kind).toBe("failure");
  });
});

describe("XmaxRealtimeManager startGeneration", () => {
  it("rejects duplicate connections and isolates condition-update failure during generation", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    await expect(manager.connect(localStream)).rejects.toThrow("already active");
    vi.spyOn(stream, "updateGeneration").mockRejectedValueOnce(new Error("update failed"));
    await expect(manager.startGeneration({ localStream, context: testContext })).rejects.toThrow("update failed");
    expect(session.createCalls).toBe(1);
    expect(stream.disconnectCalls).toBe(0);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    await manager.close();
  });

  it("resets presentation and stays starting until the new task is confirmed", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    const binding = VideoRenderRegistry.binding(remote.videoTrack!)!;
    const view = { isMirrored: false, setMediaStream: vi.fn(), prepareForGeneration: vi.fn() };
    binding.attachHandler(view, VideoContentMode.fill);
    completeRenderWarmup(remote);
    const oldTask = manager.currentState.taskID;

    const restarted = manager.restartGeneration();
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    expect(stream.beginCalls[1]).toMatchObject({ context: testContext, restart: true });
    expect(view.prepareForGeneration).toHaveBeenCalledOnce();
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.starting);
    stream.confirmationDeferreds[1]!.resolve();
    await restarted;
    expect(manager.currentState.taskID).not.toBe(oldTask);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    await manager.close();
  });

  it("registers frame observation independently of generation and releases it on close", async () => {
    const capture = vi.spyOn(RemoteMediaFrameController.prototype, "setListener").mockResolvedValue();
    const setSource = vi.spyOn(RemoteMediaFrameController.prototype, "setSource").mockImplementation(() => {});
    const s = makeManager();
    const listener = vi.fn();
    await s.manager.setRemoteMediaFrameListener(listener);
    expect(capture).toHaveBeenLastCalledWith(listener);
    expect(s.stream.beginCalls).toHaveLength(0);
    const tracks = { bindingID: "task", userID: "bot", videoTrack: {} as MediaStreamTrack };
    s.stream.remoteMediaListener?.(tracks);
    expect(setSource).toHaveBeenLastCalledWith(tracks);
    await s.manager.close();
    expect(capture).toHaveBeenLastCalledWith(undefined);
    expect(s.stream.remoteMediaListener).toBeUndefined();
    vi.restoreAllMocks();
  });

  it("registers local frame observation independently of generation and removes it on close", async () => {
    const s = makeManager();
    const listener = vi.fn();
    await s.manager.setLocalMediaFrameListener(listener);
    expect(s.camera.setLocalMediaFrameListener).toHaveBeenLastCalledWith(listener);
    expect(s.stream.beginCalls).toHaveLength(0);
    await s.manager.close();
    expect(s.camera.setLocalMediaFrameListener).toHaveBeenLastCalledWith(undefined);
  });

  it("rejects unsupported remote audio observation without changing the session", async () => {
    const s = makeManager();
    Object.assign(s.rtc, { supportsRemoteAudioVolumeControl: false });
    const manager = new XmaxRealtimeManager(new RealtimeConfiguration({ model: "test-trtc", provider: RtcProvider.trtc }), {
      rtcManager: s.rtc as unknown as RtcManaging, streamController: s.stream, cameraController: s.camera,
    });
    await expect(manager.setRemoteMediaFrameListener(vi.fn())).rejects.toThrow("independently of playback");
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    await manager.close();
    await s.manager.close();
  });

  it("accepts result beauty before connecting and rejects invalid strengths without changing state", async () => {
    const s = makeManager();
    const listener = vi.fn();
    s.manager.setRemoteVideoBeautyErrorListener(listener);
    await s.manager.setRemoteVideoBeauty({ smoothness: 0.5 });
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    expect(s.stream.beginCalls).toHaveLength(0);
    await expect(s.manager.setRemoteVideoBeauty({ redness: Infinity }))
      .rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(listener).not.toHaveBeenCalled();
    await s.manager.setRemoteVideoBeauty(undefined);
    await s.manager.close();
    await s.manager.setRemoteVideoBeauty({ sharpness: 0.4 });
    expect(s.manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    await s.manager.close();
  });

  it("observes borrowed tracks without preparing WebCodecs and keeps frame observation independent", async () => {
    const capture = vi.spyOn(RemoteMediaFrameController.prototype, "setListener").mockResolvedValue();
    const setSource = vi.spyOn(RemoteMediaFrameController.prototype, "setSource").mockImplementation(() => {});
    const s = makeManager();
    const listener = vi.fn();
    const videoTrack = { stop: vi.fn() } as unknown as MediaStreamTrack;
    const tracks = { bindingID: "task", userID: "bot", videoTrack };
    s.manager.setRemoteMediaTracksListener(listener);
    s.stream.remoteMediaListener?.(tracks);
    expect(listener).toHaveBeenLastCalledWith(tracks);
    expect(capture).not.toHaveBeenCalled();
    await s.manager.setRemoteMediaFrameListener(vi.fn());
    await s.manager.setRemoteMediaFrameListener(undefined);
    s.stream.remoteMediaListener?.(tracks);
    expect(listener).toHaveBeenLastCalledWith(tracks);
    s.manager.setRemoteMediaTracksListener(undefined);
    expect(s.stream.remoteMediaListener).toBeUndefined();
    await s.manager.setRemoteMediaFrameListener(vi.fn());
    s.manager.setRemoteMediaTracksListener(listener);
    s.manager.setRemoteMediaTracksListener(undefined);
    s.stream.remoteMediaListener?.(tracks);
    expect(setSource).toHaveBeenLastCalledWith(tracks);
    s.manager.setRemoteMediaTracksListener(listener);
    await s.manager.close();
    expect(s.stream.remoteMediaListener).toBeUndefined();
    expect(videoTrack.stop).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("restarts with a new task on the same connection and only uses this call's extraParams", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    const first = manager.startGeneration({ localStream, context: testContext, extraParams: { old: true } });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await first;
    const sessionID = manager.currentState.sessionID;
    const firstTask = manager.currentState.taskID;

    await manager.startGeneration({ localStream });
    expect(stream.updateCalls).toHaveLength(1);
    const nextContext = new RealtimeContext({ prompt: "restart with new conditions" });
    const restarted = manager.restartGeneration({
      context: nextContext,
      faceRestoration: true,
      extraParams: { static_generate: true },
    });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    expect(stream.beginCalls[1]).toMatchObject({
      context: nextContext, faceRestoration: true, restart: true, extraParams: { static_generate: true },
    });
    expect(stream.beginCalls[1]!.taskID).not.toBe(firstTask);
    expect(stream.updateCalls).toHaveLength(1);
    expect(session.createCalls).toBe(1);
    expect(stream.connectCalls).toHaveLength(1);
    expect(stream.disconnectCalls).toBe(0);
    expect(stream.stopGenerationCalls).toHaveLength(0);
    await expect(manager.restartGeneration()).rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    stream.confirmationDeferreds[1]!.resolve();
    await restarted;
    expect(manager.currentState.sessionID).toBe(sessionID);
    expect(manager.currentState.taskID).toBe(stream.beginCalls[1]!.taskID);

    const again = manager.restartGeneration();
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(3));
    expect(stream.beginCalls[2]!.extraParams).toBeUndefined();
    stream.confirmationDeferreds[2]!.resolve();
    await again;
    await manager.startGeneration({ localStream });
    expect(stream.updateCalls).toHaveLength(2);
    expect(stream.beginCalls).toHaveLength(3);
    await manager.close();
  });

  it("requires an active task for restartGeneration", async () => {
    const { manager, camera, stream, session } = makeManager();
    const expectedError = { code: XmaxErrorCode.invalidState, message: "Restarting generation requires an active task" };
    await expect(manager.restartGeneration()).rejects.toMatchObject(expectedError);
    expect(session.createCalls).toBe(0);

    await manager.connect(makeLocalStream(camera));
    await expect(manager.restartGeneration({ context: testContext })).rejects.toMatchObject(expectedError);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.connected);
    expect(stream.beginCalls).toHaveLength(0);
    expect(stream.disconnectCalls).toBe(0);
    await manager.close();
  });

  it("cleans up the connection when a forced restart fails", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    const first = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await first;
    stream.failBegin = new XmaxError(XmaxErrorCode.rtcError, "restart failed");
    await expect(manager.restartGeneration()).rejects.toThrow("restart failed");
    expect(stream.disconnectCalls).toBeGreaterThan(0);
    expect(session.closedSessionIDs).toHaveLength(1);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
    await manager.close();
  });

  it("cancels an in-flight restart when closing without resurrecting it on late confirmation", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const first = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await first;
    const pending = manager.restartGeneration();
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    await manager.close();
    await rejected;
    stream.confirmationDeferreds[1]!.resolve();
    await Promise.resolve();
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.idle);
    expect(stream.disconnectCalls).toBeGreaterThan(0);
  });

  it("forwards extraParams only for the current call, with no reuse on updates or restart", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const extraParams = { static_generate: true, static_image_path: "https://example.com/image.jpg" };
    const pending = manager.startGeneration({ localStream, context: testContext, extraParams });
    extraParams.static_generate = false;
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    expect(stream.beginCalls[0]!.extraParams).toEqual({ ...extraParams, static_generate: true });
    stream.confirmationDeferreds[0]!.resolve();
    await pending;

    await manager.startGeneration({ localStream, extraParams: { custom: [1, false, null] } });
    expect(stream.updateCalls[0]!.extraParams).toEqual({ custom: [1, false, null] });
    await manager.startGeneration({ localStream });
    expect(stream.updateCalls[1]!.extraParams).toBeUndefined();
    expect(stream.beginCalls).toHaveLength(1);

    await manager.disconnect();
    const restarted = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    expect(stream.beginCalls[1]!.extraParams).toBeUndefined();
    stream.confirmationDeferreds[1]!.resolve();
    await restarted;
    await manager.close();
  });

  it("rejects conflicting extraParams before opening a connection", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    await expect(manager.startGeneration({ localStream, context: testContext, extraParams: { mirror: true } }))
      .rejects.toMatchObject({ code: XmaxErrorCode.invalidConfiguration });
    expect(stream.beginCalls).toHaveLength(0);
    expect(session.createCalls).toBe(0);
    await manager.close();
  });

  it.each([
    { environment: XmaxEnvironment.china, safetyCheck: undefined, expected: true },
    { environment: XmaxEnvironment.china, safetyCheck: null, expected: true },
    { environment: XmaxEnvironment.china, safetyCheck: false, expected: false },
    { environment: XmaxEnvironment.global, safetyCheck: undefined, expected: false },
    { environment: XmaxEnvironment.global, safetyCheck: null, expected: false },
    { environment: XmaxEnvironment.global, safetyCheck: true, expected: true },
  ])("resolves safetyCheck=$safetyCheck in $environment for new tasks only", async ({ environment, safetyCheck, expected }) => {
    const { manager, camera, stream } = makeManager("test-trtc", true, environment);
    const localStream = makeLocalStream(camera);
    try {
      const start = manager.startGeneration({ localStream, context: testContext, safetyCheck });
      await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
      expect(stream.beginCalls[0]!.safetyCheck).toBe(expected);
      stream.confirmationDeferreds[0]!.resolve();
      await start;

      await manager.startGeneration({ localStream, safetyCheck: !expected });
      expect(stream.updateCalls[0]).not.toHaveProperty("safetyCheck");
    } finally {
      await manager.close();
    }
  });

  it("uses the environment default again when restarting without a safety check override", async () => {
    const { manager, camera, stream } = makeManager("test-trtc", true, XmaxEnvironment.global);
    const localStream = makeLocalStream(camera);
    try {
      await startDisplayedGeneration(manager, stream, localStream);
      const enabled = manager.restartGeneration({ safetyCheck: true });
      await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
      stream.confirmationDeferreds[1]!.resolve();
      await enabled;

      const reset = manager.restartGeneration();
      await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(3));
      stream.confirmationDeferreds[2]!.resolve();
      await reset;
      expect(stream.beginCalls.map(call => call.safetyCheck)).toEqual([false, true, false]);
    } finally {
      await manager.close();
    }
  });

  it("starts with face restoration enabled, applies condition changes, and defaults to disabled on a new connection", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);

    const pending = manager.startGeneration({ localStream, context: testContext, faceRestoration: true });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    expect(stream.beginCalls[0]!.faceRestoration).toBe(true);
    stream.confirmationDeferreds[0]!.resolve();
    await pending;

    for (const faceRestoration of [false, undefined, true]) {
      await manager.startGeneration({ localStream, faceRestoration });
    }
    expect(stream.updateCalls.map(call => call.faceRestoration)).toEqual([false, false, true]);
    expect(stream.beginCalls).toHaveLength(1);

    await manager.disconnect();
    const restarted = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(2));
    expect(stream.beginCalls[1]!.faceRestoration).toBe(false);
    stream.confirmationDeferreds[1]!.resolve();
    await restarted;
    await manager.close();
  });

  it.each([CameraPosition.front, CameraPosition.back])("leaves backend and result-view mirroring disabled for camera position %s", async (position) => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    localStream.videoTrack!.updatePosition(position);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    expect(stream.beginCalls[0]!.mirror).toBe(false);
    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;
    const view = { isMirrored: true, setMediaStream: vi.fn() };
    VideoRenderRegistry.binding(remote.videoTrack!)!.attachHandler(view, VideoContentMode.fit);
    expect(view.isMirrored).toBe(false);
    await manager.close();
  });

  it("按需连接并开始生成：确认远端流后进入 generating，无需挂载视频视图", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);

    const pending = manager.startGeneration({
      localStream,
      context: testContext,
    });
    await vi.waitFor(() => {
      expect(stream.beginCalls).toHaveLength(1);
    });

    const begin = stream.beginCalls[0]!;
    expect(begin.taskID).toMatch(/^task-.+\?os=web$/);
    expect(begin.videoFormat).toBe(testVideoFormat);
    expect(begin.context).toBe(testContext);

    stream.confirmationDeferreds[0]!.resolve();
    const remote = await pending;

    expect(stream.activateAudioCalls).toBe(1);
    expect(remote.videoTrack?.id).toBe("bot-1");
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.generating,
    );
    expect(manager.currentState.sessionID).toBe("session-1");
    expect(manager.currentState.taskID).toBe(begin.taskID);
  });

  it.each([false, true])("视图已显示首帧=%s 时再次调用仅更新生成条件", async ready => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);

    const pending = manager.startGeneration({
      localStream,
      context: testContext,
    });
    await vi.waitFor(() => {
      expect(stream.beginCalls).toHaveLength(1);
    });
    stream.confirmationDeferreds[0]!.resolve();
    const initialRemote = await pending;
    if (ready) completeRenderWarmup(initialRemote);

    const nextContext = new RealtimeContext({ prompt: "a blue sphere" });
    const remote = await manager.startGeneration({
      localStream,
      context: nextContext,
    });

    expect(stream.beginCalls).toHaveLength(1);
    expect(stream.updateCalls).toHaveLength(1);
    expect(stream.updateCalls[0]!.context).toBe(nextContext);
    expect(stream.updateCalls[0]!.taskID).toBe(manager.currentState.taskID);
    expect(remote.videoTrack?.id).toBe("bot-1");
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.generating,
    );
  });

  it("生成中缺省条件时复用缓存的上下文", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);

    const pending = manager.startGeneration({
      localStream,
      context: testContext,
    });
    await vi.waitFor(() => {
      expect(stream.beginCalls).toHaveLength(1);
    });
    stream.confirmationDeferreds[0]!.resolve();
    await pending;

    await manager.startGeneration({ localStream });
    expect(stream.updateCalls).toHaveLength(1);
    expect(stream.updateCalls[0]!.context).toBe(testContext);
  });

  it("首次生成缺少条件上下文时拒绝", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);

    await expect(manager.startGeneration({ localStream })).rejects.toMatchObject(
      { code: XmaxErrorCode.invalidConfiguration },
    );
    expect(session.createCalls).toBe(0);
    expect(stream.beginCalls).toHaveLength(0);
  });

  it("开始信令发送失败：清理连接资源", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    stream.failBegin = new XmaxError(XmaxErrorCode.rtcError, "send failed");

    await expect(
      manager.startGeneration({ localStream, context: testContext }),
    ).rejects.toMatchObject({ code: XmaxErrorCode.rtcError });

    expect(stream.disconnectCalls).toBeGreaterThan(0);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.ready,
    );
    expect(manager.currentState.reason?.kind).toBe("failure");
  });

  it("生成确认失败：停止生成任务并清理连接", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);

    const pending = manager.startGeneration({
      localStream,
      context: testContext,
    });
    // 拒绝确认 Promise，避免未处理拒绝告警。
    const assertion = expect(pending).rejects.toMatchObject({
      code: XmaxErrorCode.timeout,
    });
    await vi.waitFor(() => {
      expect(stream.beginCalls).toHaveLength(1);
    });
    stream.confirmationDeferreds[0]!.reject(
      new XmaxError(XmaxErrorCode.timeout, "timed out"),
    );
    await assertion;

    const taskID = stream.beginCalls[0]!.taskID;
    expect(stream.stopGenerationCalls).toContain(taskID);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.ready,
    );
  });
});

describe("XmaxRealtimeManager 断连与关闭", () => {
  it("心跳失败：结束连接并释放会话资源", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    await startDisplayedGeneration(manager, stream, localStream);

    session.heartbeatHandlers?.onFailure(
      "session-1",
      new XmaxError(XmaxErrorCode.sessionError, "heartbeat failed"),
    );
    await vi.waitFor(() => {
      expect(manager.currentState.connectionState).toBe(
        RealtimeConnectionState.ready,
      );
    });

    expect(stream.disconnectCalls).toBe(1);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(manager.currentState.reason?.kind).toBe("failure");
  });

  it("心跳凭据刷新：房间绑定不变时覆盖缓存会话", async () => {
    const { manager, camera, session, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    await startDisplayedGeneration(manager, stream, localStream);

    session.heartbeatHandlers?.onRefresh?.(
      new RealtimeSession({
        id: "session-1",
        status: "ACTIVE",
        connection: new RealtimeSessionConnection({
          provider: RtcProvider.trtc,
          roomID: "room-1",
          sdkAppID: "app-1",
          userID: "rtc-user-1",
          userSig: "sig-2",
          privateMapKey: "key-2",
          botID: "bot-1",
        }),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));

    // 仅凭据变化不结束连接。
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.generating,
    );
  });

  it("心跳凭据刷新：房间绑定变化时按失败结束连接", async () => {
    const { manager, camera, session, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    await startDisplayedGeneration(manager, stream, localStream);

    session.heartbeatHandlers?.onRefresh?.(
      new RealtimeSession({
        id: "session-1",
        status: "ACTIVE",
        connection: new RealtimeSessionConnection({
          provider: RtcProvider.trtc,
          roomID: "room-2",
          sdkAppID: "app-1",
          userID: "rtc-user-1",
          userSig: "sig-2",
          privateMapKey: "key-2",
          botID: "bot-1",
        }),
      }),
    );
    await vi.waitFor(() => {
      expect(manager.currentState.connectionState).toBe(
        RealtimeConnectionState.ready,
      );
    });
    expect(manager.currentState.reason?.kind).toBe("failure");
  });

  it("断开连接：离开房间并关闭会话，保留本地预览", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);

    await manager.disconnect();

    expect(stream.disconnectCalls).toBe(1);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(camera.stopCalls).toBe(0);
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.ready,
    );
  });

  it("生成后断开：由生成管理器停止任务，再清理连接并保留预览", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    const pending = manager.startGeneration({ localStream, context: testContext });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    const taskID = manager.currentState.taskID;
    const stop = vi.spyOn(stream, "stopGeneration");
    const disconnect = vi.spyOn(stream, "disconnect");

    await manager.disconnect();

    expect(stream.stopGenerationCalls).toEqual([taskID]);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(disconnect.mock.invocationCallOrder[0]!);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(camera.stopCalls).toBe(0);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
  });

  it("静态触控在任务确认后即可发送轨迹，不等待远端首帧", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const mediaTrack = Object.assign(new EventTarget(), { muted: true }) as MediaStreamTrack;
    remote.videoTrack!.mediaStreamTrack = mediaTrack;
    const listen = vi.spyOn(mediaTrack, "addEventListener");
    const send = vi.spyOn(stream, "sendTracks");
    const pending = manager.startGeneration({
      localStream,
      context: new RealtimeContext({ prompt: "", referencePath: "https://example.com/input.jpg" }),
      extraParams: { static_generate: true, static_image_path: "https://example.com/input.jpg" },
    });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await pending;
    expect(listen).not.toHaveBeenCalledWith("unmute", expect.any(Function));
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.generating);
    expect(manager.currentState.taskID).toBeTruthy();
    TrajectoryRegistry.binding(remote.videoTrack!)!.submit({
      points: [{ x: 50, y: 50 }], viewportSize: { width: 100, height: 100 },
      contentMode: VideoContentMode.fit, mirrored: false,
    });
    await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
    await manager.close();
  });

  it("等待远端轨就绪时断开：立即取消等待，只停止一次任务", async () => {
    const { manager, camera, stream } = makeManager();
    const localStream = makeLocalStream(camera);
    const remote = await manager.connect(localStream);
    const mediaTrack = Object.assign(new EventTarget(), { muted: true }) as MediaStreamTrack;
    remote.videoTrack!.mediaStreamTrack = mediaTrack;
    const listen = vi.spyOn(mediaTrack, "addEventListener");
    const remove = vi.spyOn(mediaTrack, "removeEventListener");
    const pending = manager.startGeneration({ localStream, context: testContext });
    const rejected = expect(pending).rejects.toMatchObject({ code: XmaxErrorCode.cancelled });
    await vi.waitFor(() => expect(stream.beginCalls).toHaveLength(1));
    stream.confirmationDeferreds[0]!.resolve();
    await vi.waitFor(() => expect(listen).toHaveBeenCalledWith("unmute", expect.any(Function)));

    await manager.disconnect();
    await rejected;

    expect(remove).toHaveBeenCalledWith("unmute", expect.any(Function));
    expect(stream.stopGenerationCalls).toEqual([stream.beginCalls[0]!.taskID]);
    expect(stream.activateAudioCalls).toBe(1);
    expect(manager.currentState.connectionState).toBe(RealtimeConnectionState.ready);
  });

  it("关闭：释放连接并停止本地相机流", async () => {
    const { manager, camera, stream, session } = makeManager();
    const localStream = makeLocalStream(camera);
    await manager.connect(localStream);

    await manager.close();

    expect(stream.disconnectCalls).toBe(1);
    expect(session.closedSessionIDs).toEqual(["session-1"]);
    expect(camera.stopCalls).toBe(1);
    expect(manager.currentState.connectionState).toBe(
      RealtimeConnectionState.idle,
    );
  });
});
