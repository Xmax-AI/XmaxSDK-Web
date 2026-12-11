import {
  RealtimeCamera,
  RealtimeCameraFormat,
  RealtimeConfiguration,
  RealtimeConnectionState,
  RealtimeContext,
  RealtimeModel,
  RealtimeMicrophone,
  RtcProvider,
  modelDisplayName,
  XmaxClient,
  XmaxConfiguration,
  XmaxEnvironment,
  XmaxLoggerOption,
  type CameraRotation,
  type RealtimeMediaStream,
  type RealtimeTiming,
  type UplinkVideoStatistics,
  type RealtimeNetworkQuality,
  type DownlinkVideoStatistics,
  type RealtimeState,
  type XmaxRealtimeManaging,
  type RealtimeVideoBeautyOptions,
} from "@xmaxai/web-sdk";
import { XmaxRealtimeDualVideo, XmaxRealtimeVideo } from "@xmaxai/web-sdk/react";
import { formatNetworkQuality } from "./formatNetworkQuality";
import { createRef, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { EXAMPLE_MODES, faceRestorationForMode, type ExampleModeKey } from "./presets";
import { ReferenceLibrary, type ReferenceItem } from "./ReferenceLibrary";
import { ReferenceList } from "./ReferenceList";
import { RemoteVolumeControl } from "./RemoteVolumeControl";
import { StatisticsToggle } from "./StatisticsToggle";
import { statisticsLabels } from "./statisticsLabels";
import { ResultBeautyControl, ResultBeautyPanel } from "./ResultBeautyControl";
import { useResultSoftening } from "./useResultSoftening";
import { StatisticsPanel } from "./StatisticsPanel";
import { compressReferenceImage } from "./compressReferenceImage";
import { CameraPresetPicker } from "./CameraPresetPicker";
import { CaptureDevicePicker, useCaptureDevices, type CaptureInputKind } from "./CaptureDevicePicker";
import { resolveCameraConfiguration } from "./cameraConfiguration";
import { RemoteRecorder } from "./recording/RemoteRecorder";
import { RecordingControl, type RecordingStatus } from "./recording/RecordingControl";
import { RecordingSaveDialog } from "./recording/RecordingSaveDialog";
import type { RecordingResult } from "./recording/recordingMessages";

const API_KEY_STORAGE = "xmax.xlab.apiKey";
const CAMERA_ROTATIONS = [0, 90, 180, 270] as const satisfies readonly CameraRotation[];

function useStoredValue<T extends string>(
  key: string,
  restore: (stored: string | null) => T,
) {
  const [value, setValue] = useState(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      // Use the default when browser storage is unavailable.
    }
    return restore(stored);
  });

  useEffect(() => {
    try {
      localStorage.setItem(key, value);
    } catch {
      // The current selection still works for this page.
    }
  }, [key, value]);

  return [value, setValue] as const;
}

/** 会话计时的显示文案（mm:ss）。 */
function formatElapsed(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function formatLaunchTiming(milliseconds?: number): string {
  return milliseconds === undefined ? "—" : `${Math.round(milliseconds)} ms`;
}

function formatVideoMetric(value: number | undefined, unit: string): string {
  return value === undefined ? "—" : `${Number(value.toFixed(1))} ${unit}`;
}

function formatVideoResolution(statistics?: UplinkVideoStatistics): string {
  return statistics?.width !== undefined && statistics.height !== undefined
    ? `${statistics.width} × ${statistics.height}`
    : "—";
}

export function App() {
  const [apiKey, setApiKey] = useStoredValue(API_KEY_STORAGE, stored => stored ?? "");
  const [environment, setEnvironment] = useStoredValue(
    "xmax.xlab.environment",
    stored => Object.values(XmaxEnvironment).find(option => option === stored) ?? XmaxEnvironment.china,
  );
  const [model, setModel] = useStoredValue(
    "xmax.xlab.model",
    stored => Object.values(RealtimeModel).find(option => option === stored) ?? RealtimeModel.x2_2,
  );
  const [provider, setProvider] = useStoredValue(
    "xmax.xlab.provider",
    stored => Object.values(RtcProvider).find(option => option === stored) ?? RtcProvider.agora,
  );
  const [cameraPreset, setCameraPreset] = useState<RealtimeCameraFormat>(() =>
    window.matchMedia("(max-width: 720px)").matches
      ? RealtimeCameraFormat.resolution1080x1920
      : RealtimeCameraFormat.resolution1920x1080,
  );
  const [cameraRotation, setCameraRotation] = useState<CameraRotation>(0);
  const [wechatOpen, setWechatOpen] = useState(false);
  const [keyEditorOpen, setKeyEditorOpen] = useState(false);
  const [cameraDeviceId, setCameraDeviceId] = useState<string>();
  const [microphoneDeviceId, setMicrophoneDeviceId] = useState<string | null | undefined>(null);
  const [prompt, setPrompt] = useState("");
  const [activeModeKey, setActiveModeKey] = useState<ExampleModeKey>("charx");
  const [localStream, setLocalStream] = useState<RealtimeMediaStream | undefined>();
  const { devices, requestingAccess, requestAccess } = useCaptureDevices(!localStream);
  const [remoteStream, setRemoteStream] = useState<RealtimeMediaStream | undefined>();
  const [stateText, setStateText] = useState<RealtimeConnectionState>(
    RealtimeConnectionState.idle,
  );
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [launchTiming, setLaunchTiming] = useState<RealtimeTiming>({});
  const [localVideoStatistics, setLocalVideoStatistics] = useState<UplinkVideoStatistics>();
  const [remoteVideoStatistics, setRemoteVideoStatistics] = useState<DownlinkVideoStatistics>();
  const [networkStatistics, setNetworkStatistics] = useState<RealtimeNetworkQuality>();
  const [errorText, setErrorText] = useState("");
  const [busy, setBusy] = useState(false);
  const [remoteAudioVolume, setRemoteAudioVolume] = useState(0);
  const [beautyEnabled, setBeautyEnabled] = useState(false);
  const [softeningEnabled, setSofteningEnabled] = useState(false);
  const [beautySettings, setBeautySettings] = useState<Required<RealtimeVideoBeautyOptions>>({
    smoothness: 0.3,
    lightening: 0.2,
    sharpness: 0.2,
    redness: 0.1,
  });
  const beautyOptions = useMemo<RealtimeVideoBeautyOptions | undefined>(
    () => beautyEnabled ? beautySettings : undefined,
    [beautyEnabled, beautySettings],
  );
  const [recordingStatus, setRecordingStatus] = useState<RecordingStatus>("idle");
  const [recordingResult, setRecordingResult] = useState<RecordingResult>();
  const recorderRef = useRef<RemoteRecorder>();
  const recordingStartingRef = useRef(false);
  const finishRecordingRef = useRef<() => void>(() => {});
  const mountedRef = useRef(true);
  const [statisticsVisible, setStatisticsVisible] = useState(
    () => !window.matchMedia("(max-width: 720px)").matches,
  );
  const [largeScreen, setLargeScreen] = useState(false);
  // 窄屏（移动端）会话页为画中画布局，上行统计并入大画面左上角。
  const [isMobileLayout, setIsMobileLayout] = useState(
    () => window.matchMedia("(max-width: 720px)").matches,
  );

  const realtimeRef = useRef<XmaxRealtimeManaging | undefined>(undefined);
  const generationBusyRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wechatRef = useRef<HTMLDivElement>(null);
  const keyFieldRef = useRef<HTMLDivElement>(null);
  const resultVideoRef = useRef<HTMLDivElement>(null);
  const handleSofteningError = useCallback((message: string) => {
    setSofteningEnabled(false);
    setErrorText(message);
  }, []);
  useResultSoftening(resultVideoRef, softeningEnabled, remoteStream?.id, largeScreen, handleSofteningError);
  // 各分类拥有独立且常驻的列表节点，原生滚动位置不会随切换互相覆盖。
  const [presetRowRefs] = useState(() => ({
    charx: createRef<HTMLDivElement>(),
    clothx: createRef<HTMLDivElement>(),
    vibex: createRef<HTMLDivElement>(),
    dimx: createRef<HTMLDivElement>(),
    free: createRef<HTMLDivElement>(),
  }));

  // 错误提示以 toast 展示，6 秒后自动消失；新错误会重置计时。
  useEffect(() => {
    if (!errorText) return;
    const timer = setTimeout(() => setErrorText(""), 6000);
    return () => clearTimeout(timer);
  }, [errorText]);

  // 监听窄屏断点，切换会话页统计面板的归属位置。
  useEffect(() => {
    const query = window.matchMedia("(max-width: 720px)");
    const update = () => setIsMobileLayout(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  // 点击微信图标外部时收起二维码弹层。
  useEffect(() => {
    if (!wechatOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (!wechatRef.current?.contains(event.target as Node)) {
        setWechatOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [wechatOpen]);

  // 点击 Key 编辑器外部时收起弹层。
  useEffect(() => {
    if (!keyEditorOpen) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (!keyFieldRef.current?.contains(event.target as Node)) {
        setKeyEditorOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, [keyEditorOpen]);

  // 会话计时：本地流建立后从 00:00 开始，停止时清零。
  useEffect(() => {
    if (!localStream) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    setElapsedSeconds(0);
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [localStream]);

  const client = useMemo(
    () =>
      new XmaxClient(
        new XmaxConfiguration({
          apiKey: apiKey || "xlab-local-preview",
          environment,
          loggerOptions: XmaxLoggerOption.all,
        }),
      ),
    [apiKey, environment],
  );

  const clientRef = useRef(client);
  clientRef.current = client;
  const [references] = useState(() => new ReferenceLibrary(async (file, onProgress) => {
    // 仅上传用户选择的本地文件；预置图直接使用已有的 reference_path。
    const compressed = await compressReferenceImage(file);
    const stored = await clientRef.current.createStorageService().uploadImage({
      data: compressed,
      fileName: compressed.name,
      contentType: compressed.type,
      onProgress,
    });
    return stored.url;
  }));
  const [referenceItems, setReferenceItems] = useState(references.snapshot);
  useEffect(() => {
    const unsubscribe = references.subscribe(setReferenceItems);
    return () => { unsubscribe(); references.dispose(); };
  }, [references]);
  const activeReferences = referenceItems.filter((item) => item.mode === activeModeKey);
  const selectedReference = activeReferences.find((item) => item.is_selected);
  const referencePath = selectedReference?.reference_path;
  const referenceUploading = activeReferences.some((item) => item.upload_status === "uploading");
  // 自由模式输入条内展示的本地上传参考图，取最新一张。
  const uploadedReference = referenceItems.find((item) => item.mode === "free" && item.file);

  // 卸载时释放实时生命周期。
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void recorderRef.current?.dispose();
      const realtime = realtimeRef.current;
      realtimeRef.current = undefined;
      void realtime?.close();
    };
  }, []);

  // 页面刷新或关闭页签时尽力清理会话；关闭请求带 keepalive，卸载后仍能发出。
  useEffect(() => {
    const handlePageHide = () => {
      void recorderRef.current?.dispose();
      void realtimeRef.current?.close().catch(() => {});
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => window.removeEventListener("pagehide", handlePageHide);
  }, []);

  const sessionActive = localStream !== undefined;
  const cameraConfiguration = resolveCameraConfiguration(model, cameraPreset, isMobileLayout);

  useEffect(() => {
    const realtime = realtimeRef.current;
    if (!realtime) return;
    void realtime.setRemoteVideoBeauty(beautyOptions).catch(error => {
      if (realtimeRef.current === realtime && error?.code !== "CANCELLED") {
        setBeautyEnabled(false);
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    });
  }, [beautyOptions]);

  // 会话中沿用实际采集规格，窗口跨越移动端断点时只切换布局，不改变画面比例。
  const stageFormat = (sessionActive && realtimeRef.current?.currentCameraFormat) || cameraConfiguration.videoFormat;
  const stageStyle = { "--camera-aspect-ratio": stageFormat.width / stageFormat.height } as CSSProperties;

  /** 当前页签模式与提交生成时使用的文本条件。 */
  const activeMode =
    EXAMPLE_MODES.find((mode) => mode.key === activeModeKey) ??
    EXAMPLE_MODES[0]!;
  const submitPrompt = activeMode.key === "free" ? prompt : selectedReference?.prompt ?? activeMode.prompt;

  const isConnected =
    stateText === RealtimeConnectionState.connected ||
    stateText === RealtimeConnectionState.starting ||
    stateText === RealtimeConnectionState.generating;

  function attachStateListener(
    realtime: XmaxRealtimeManaging,
    onConnected?: () => void,
  ) {
    // 会话建立成功的回调只触发一次，generating 等后续状态不再重复调用。
    let connectedNotified = false;
    return realtime.setStateListener((state: RealtimeState) => {
      if (realtimeRef.current !== realtime) return;
      setStateText(state.connectionState);
      if (
        state.connectionState === RealtimeConnectionState.connected ||
        state.connectionState === RealtimeConnectionState.starting ||
        state.connectionState === RealtimeConnectionState.generating
      ) {
        // 会话建立成功后立刻切换到生成页面，不等待首帧。
        if (!connectedNotified) {
          connectedNotified = true;
          onConnected?.();
        }
      } else {
        // 连接释放后清空远端流，视图回到本地预览。
        setRemoteStream(undefined);
        if (recorderRef.current && !recordingStartingRef.current) finishRecordingRef.current();
      }
      if (state.reason?.kind === "failure") {
        setErrorText(`${state.reason.error.code}: ${state.reason.error.message}`);
      }
    });
  }

  function handleCaptureAccess(kind: CaptureInputKind) {
    setErrorText("");
    void requestAccess(kind).catch(error => setErrorText(error instanceof Error ? error.message : String(error)));
  }

  /**
   * 一键完成开启摄像头到开始生成的完整流程。
   *
   * 先校验 API Key，再打开摄像头；会话建立成功即切换到生成页面，
   * 首帧等待等后续过程在生成页面内完成。
   */
  async function handleStart() {
    if (generationBusyRef.current || requestingAccess) return;
    if (!apiKey) {
      setErrorText("API Key is required — click the key button in the top-right corner to enter it");
      return;
    }
    generationBusyRef.current = true;
    setBusy(true);
    setErrorText("");
    const realtime = client.createRealtimeManager(
      new RealtimeConfiguration({
        model,
        provider,
      }),
    );
    realtimeRef.current = realtime;
    realtime.setRemoteVideoBeautyErrorListener(error => {
      if (realtimeRef.current === realtime) {
        setBeautyEnabled(false);
        setErrorText(error.message);
      }
    });
    // 会话建立成功后是否已切换到生成页面。
    let switchedToSession = false;
    try {
      setActiveModeKey("charx");
      await realtime.setRemoteVideoBeauty(beautyOptions);
      await realtime.setRemoteAudioVolume(remoteAudioVolume);
      await realtime.setTimingListener((timing) => {
        if (realtimeRef.current === realtime) {
          setLaunchTiming(timing);
        }
      });
      await realtime.setUplinkVideoStatisticsListener((statistics) => {
        if (realtimeRef.current === realtime) {
          setLocalVideoStatistics(statistics);
        }
      });
      await realtime.setDownlinkVideoStatisticsListener((statistics) => {
        if (realtimeRef.current === realtime) {
          setRemoteVideoStatistics(statistics);
        }
      });
      await realtime.setNetworkQualityListener((statistics) => {
        if (realtimeRef.current === realtime) {
          setNetworkStatistics(statistics);
        }
      });
      const stream = await realtime.createLocalCameraStream({
        videoFormat: cameraConfiguration.isPresetLocked
          ? cameraConfiguration.videoFormat
          : cameraConfiguration.preset,
        camera: cameraDeviceId === undefined ? undefined : RealtimeCamera.device(cameraDeviceId),
        microphone: microphoneDeviceId === null ? RealtimeMicrophone.disabled
          : microphoneDeviceId === undefined ? RealtimeMicrophone.systemDefault
          : RealtimeMicrophone.device(microphoneDeviceId),
        rotation: cameraRotation,
        warmupMs: 0
      });
      await attachStateListener(realtime, () => {
        switchedToSession = true;
        setLocalStream(stream);
      });
      // 与点击预置图复用选中逻辑，首次请求直接携带该条目的生成条件。
      await references.selectInitialReference(async (reference) => {
        const remote = await realtime.startGeneration({
          localStream: stream,
          faceRestoration: faceRestorationForMode(reference.mode),
          context: new RealtimeContext({
            prompt: reference.prompt,
            referencePath: reference.reference_path,
          }),
        });
        if (realtimeRef.current === realtime) setRemoteStream(remote);
      });
    } catch (error) {
      if (!switchedToSession) {
        // 会话尚未建立时释放本次会话，停留在初始界面。
        if (realtimeRef.current === realtime) {
          realtimeRef.current = undefined;
        }
        void realtime.close();
      }
      setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      generationBusyRef.current = false;
      setBusy(false);
    }
  }

  /** 提交生成条件：未生成时开始生成，生成中更新条件。 */
  async function handleSubmitPrompt() {
    if (referenceUploading) return;
    // 自由输入的生成条件与其他分类无关，清除原参考图的选中态。
    references.clearOtherModes("free");
    await submitContext(new RealtimeContext({ prompt: submitPrompt, referencePath }), "free");
  }

  /** 所有选图和文本提交共用生成入口，条件显式传入，避免读取旧的 React state。 */
  async function submitContext(context: RealtimeContext, mode: ExampleModeKey) {
    const realtime = realtimeRef.current;
    if (!realtime || !localStream || !apiKey || generationBusyRef.current) {
      return;
    }
    // 条件更新不锁定整个界面；连续选图由 ReferenceLibrary 的选择队列处理。
    setErrorText("");
    try {
      const remote = await realtime.startGeneration({
        localStream,
        context,
        faceRestoration: faceRestorationForMode(mode),
      });
      if (realtimeRef.current === realtime) setRemoteStream(remote);
    } catch (error) {
      if (realtimeRef.current === realtime) {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** 上传完成和普通点击均走同一条选中、生成逻辑。 */
  async function applyReference(item: ReferenceItem) {
    if (item.mode === "free") setPrompt(item.prompt);
    await submitContext(new RealtimeContext({ prompt: item.prompt, referencePath: item.reference_path }), item.mode);
  }

  async function handleSelectReference(item: ReferenceItem) {
    if (!apiKey || generationBusyRef.current) return;
    setErrorText("");
    try {
      await references.select(item.id, applyReference);
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  /** 本地文件立即插入列表首位预览，上传期间显示条目 loading，成功后自动选中。 */
  async function handleReferenceChange(
    event: React.ChangeEvent<HTMLInputElement>,
  ) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !apiKey || generationBusyRef.current) {
      return;
    }
    setErrorText("");
    try {
      const uploadPrompt = activeMode.key === "free" ? prompt : activeMode.prompt;
      const uploading = references.addFile(file, uploadPrompt, applyReference);
      const row = presetRowRefs[activeModeKey].current;
      if (row) {
        row.scrollTop = 0;
        row.scrollLeft = 0;
      }
      await uploading;
    } catch (error) {
      setErrorText(error instanceof Error ? error.message : String(error));
    }
  }

  function handleModeChange(mode: ExampleModeKey) {
    // 只切换分类可见性，不改变全局选择，也不自动重新生成。
    references.setMode(mode);
    setActiveModeKey(mode);
    setErrorText("");
  }

  async function handleRemoteVolumeChange(volume: number) {
    const realtime = realtimeRef.current;
    if (!realtime) return;
    try {
      await realtime.setRemoteAudioVolume(volume);
      if (realtimeRef.current === realtime) setRemoteAudioVolume(volume);
    } catch (error) {
      if (realtimeRef.current === realtime) {
        setErrorText(error instanceof Error ? error.message : String(error));
      }
    }
  }

  /** 完成应用层录制，交给保存弹窗；不改变当前生成状态。 */
  async function finishRecording() {
    const recorder = recorderRef.current;
    if (!recorder) return;
    setRecordingStatus("stopping");
    try {
      const result = await recorder.stop();
      if (mountedRef.current) setRecordingResult(result);
    } catch (error) {
      if (mountedRef.current) setErrorText(error instanceof Error ? error.message : String(error));
    } finally {
      if (recorderRef.current === recorder) {
        recorderRef.current = undefined;
        if (mountedRef.current) setRecordingStatus("idle");
      }
    }
  }
  finishRecordingRef.current = () => { void finishRecording(); };

  async function handleToggleRecording() {
    if (recorderRef.current) {
      if (!recordingStartingRef.current) await finishRecording();
      return;
    }
    const realtime = realtimeRef.current;
    if (!realtime || stateText !== RealtimeConnectionState.generating) return;
    setRecordingResult(undefined);
    setRecordingStatus("starting");
    recordingStartingRef.current = true;
    const recorder = new RemoteRecorder(realtime, error => {
      if (recorderRef.current !== recorder) return;
      recorderRef.current = undefined;
      if (mountedRef.current) {
        setErrorText(error.message);
        setRecordingStatus("idle");
      }
    }, () => finishRecordingRef.current());
    recorderRef.current = recorder;
    try {
      await recorder.start();
      if (realtimeRef.current !== realtime || realtime.currentState.connectionState !== RealtimeConnectionState.generating) {
        await recorder.dispose();
        throw new Error("当前生成已结束，请重新生成后再录制");
      }
      if (mountedRef.current && recorderRef.current === recorder) setRecordingStatus("recording");
    } catch (error) {
      if (recorderRef.current === recorder) {
        recorderRef.current = undefined;
        if (mountedRef.current) {
          setRecordingStatus("idle");
          setErrorText(error instanceof Error ? error.message : String(error));
        }
      }
    } finally {
      recordingStartingRef.current = false;
    }
  }

  /** 先保留已经录下的内容，再停止会话并回到初始界面。 */
  async function handleStop() {
    if (recordingStartingRef.current) return;
    // 结束会话也保留已经录下的内容；先取消取帧，再关闭 RTC。
    if (recorderRef.current) await finishRecording();
    references.clearSelection();
    const realtime = realtimeRef.current;
    realtimeRef.current = undefined;
    setLocalStream(undefined);
    setRemoteStream(undefined);
    setLocalVideoStatistics(undefined);
    setRemoteVideoStatistics(undefined);
    setNetworkStatistics(undefined);
    setStateText(RealtimeConnectionState.idle);
    setBeautyEnabled(false);
    setErrorText("");
    void realtime?.close();
  }

  /** 页脚：左侧社交入口，右侧法务与平台链接。 */
  const footer = (
    <footer className="siteFooter">
      <div className="footerSocial">
        <div className="wechat" ref={wechatRef}>
          <button
            type="button"
            aria-label="WeChat"
            onClick={() => setWechatOpen((open) => !open)}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <g transform="translate(-1.8 -1.8) scale(1.15)">
                <path d="M9.3 4C5.6 4 2.6 6.6 2.6 9.9c0 1.9 1 3.5 2.6 4.6l-.7 2.2 2.4-1.2c.7.2 1.5.3 2.4.3h.5c-.1-.4-.2-.9-.2-1.3 0-3.1 2.9-5.6 6.4-5.6h.3C15.7 6.2 12.8 4 9.3 4Zm-2 3.2a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Zm4.4 0a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8Z" />
                <path d="M15.8 9.9c-3.1 0-5.6 2-5.6 4.6 0 2.5 2.5 4.6 5.6 4.6.6 0 1.3-.1 1.9-.3l2 1-.5-1.8c1.3-.8 2.2-2.1 2.2-3.5 0-2.5-2.5-4.6-5.6-4.6Zm-1.6 2.5a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Zm3.2 0a.8.8 0 1 1 0 1.6.8.8 0 0 1 0-1.6Z" />
              </g>
            </svg>
          </button>
          {wechatOpen && (
            <div className="wechatPopover">
              <img
                src="https://assets.22duck.fun/image/wechatAccount.jpg"
                alt="WeChat Official Account"
              />
              <span>扫码关注微信公众号</span>
            </div>
          )}
        </div>
        <a
          href="https://x.com/XmaxAIOfficial"
          target="_blank"
          rel="noreferrer"
          aria-label="X"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231 5.451-6.231Zm-1.161 17.52h1.833L7.084 4.126H5.117l11.966 15.644Z" />
          </svg>
        </a>
        <a
          href="https://www.xmaxai.com"
          target="_blank"
          rel="noreferrer"
          aria-label="Website"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="10" />
            <path d="M2 12h20" />
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
          </svg>
        </a>
      </div>
      <nav className="footerLinks">
        <a href="mailto:contact@xmax.ai">Contact Us</a>
        <a href="https://platform.xmaxai.com" target="_blank" rel="noreferrer">
          API Platform
        </a>
      </nav>
    </footer>
  );

  // 移动端和大屏模式的上行统计并入主画面的统计面板。
  const showStatisticsOnMainStage = isMobileLayout || largeScreen;
  const statisticsLanguage = environment === XmaxEnvironment.global ? "en" : "zh-CN";
  const stats = statisticsLabels[statisticsLanguage];
  const cameraFrameGeometry = localStream?.videoTrack?.cameraFrameGeometry;
  const initialCaptureSize = formatVideoResolution(cameraFrameGeometry?.initialRequest);
  const firstFrameCaptureConstraints = formatVideoResolution(cameraFrameGeometry?.requested);
  const localStatisticsPanels = (
    <>
      {cameraFrameGeometry && (
        <StatisticsPanel label={stats.cameraFirstFrame} rows={[
          { label: stats.captureRequest, value: initialCaptureSize },
          ...(cameraFrameGeometry.requested && firstFrameCaptureConstraints !== initialCaptureSize
            ? [{ label: stats.firstFrameConstraints, value: firstFrameCaptureConstraints }]
            : []),
          { label: stats.capturedSize, value: formatVideoResolution(cameraFrameGeometry.source) },
          { label: stats.croppedSize, value: formatVideoResolution(cameraFrameGeometry.crop) },
          { label: stats.processedSize, value: formatVideoResolution(cameraFrameGeometry.output) },
        ]} />
      )}
      <StatisticsPanel className="launchTiming" label={stats.startupTiming} rows={[
        { label: stats.cameraStartup, value: formatLaunchTiming(launchTiming.cameraMs), title: stats.cameraStartupHint },
        { label: stats.createSession, value: formatLaunchTiming(launchTiming.sessionMs) },
        { label: stats.joinRtc, value: formatLaunchTiming(launchTiming.rtcJoinMs), title: stats.joinRtcHint },
        { label: stats.publishLocalStream, value: formatLaunchTiming(launchTiming.publishMs) },
        { label: stats.firstFrame, value: formatLaunchTiming(launchTiming.firstFrameMs) },
        { label: stats.renderWarmup, value: formatLaunchTiming(launchTiming.renderWarmupMs), title: stats.renderWarmupHint },
        { label: stats.totalStartup, value: formatLaunchTiming(launchTiming.totalMs), className: "launchTimingTotal" },
      ]} />
      <StatisticsPanel label={stats.uplinkVideo} rows={[
        { label: stats.uplinkResolution, value: formatVideoResolution(localVideoStatistics) },
        { label: stats.encodeFrameRate, value: formatVideoMetric(localVideoStatistics?.encodeFrameRate, "fps") },
        { label: stats.sendFrameRate, value: formatVideoMetric(localVideoStatistics?.sendFrameRate, "fps") },
        { label: stats.uplinkBitrate, value: formatVideoMetric(localVideoStatistics?.bitrateKbps, "kbps") },
      ]} />
      <StatisticsPanel label={stats.uplinkNetwork} rows={[
        { label: stats.uplinkPacketLoss, value: formatVideoMetric(localVideoStatistics?.packetLossPercent, "%"), title: stats.uplinkPacketLossHint },
        { label: stats.uplinkQuality, value: formatNetworkQuality(networkStatistics?.uplink, statisticsLanguage) },
      ]} />
    </>
  );

  return (
    <div className="pageStack">
      <div
        className={sessionActive ? "pageView" : "pageView active"}
        aria-hidden={sessionActive}
      >
        <div className="page">
        <header className="topbar">
          <div className="brand">
            <img className="brandLogo" src="/xmax-wordmark.png" alt="Xmax" />
          </div>
          <div className="topbarRight">
            <div className="rtcModelPicker">
              <select className="rtcModelSelect" aria-label="Model" value={model} disabled={busy || sessionActive}
                onChange={(event) => setModel(event.target.value as RealtimeModel)}>
                {Object.values(RealtimeModel).map((option) => (
                  <option key={option} value={option}>{modelDisplayName(option)}</option>
                ))}
              </select>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </div>
            <div className="rtcModelPicker">
              <select className="rtcModelSelect" aria-label="RTC provider" value={provider}
                disabled={busy || sessionActive}
                onChange={(event) => setProvider(event.target.value as RtcProvider)}>
                <option value={RtcProvider.agora}>Agora</option>
                <option value={RtcProvider.trtc}>TRTC</option>
                <option value={RtcProvider.vertc}>VeRTC</option>
              </select>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </div>
            <div className="environmentPicker" role="group" aria-label="Service region">
              <button type="button" aria-pressed={environment === XmaxEnvironment.china}
                disabled={busy || sessionActive} onClick={() => setEnvironment(XmaxEnvironment.china)}>
                China
              </button>
              <button type="button" aria-pressed={environment === XmaxEnvironment.global}
                disabled={busy || sessionActive} onClick={() => setEnvironment(XmaxEnvironment.global)}>
                Overseas
              </button>
            </div>
            <div className="keyEntry" ref={keyFieldRef}>
              <button
                type="button"
                className={apiKey ? "keyButton filled" : "keyButton"}
                onClick={() => {
                  setKeyEditorOpen((open) => !open);
                }}
                title="API Key"
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4" />
                </svg>
                {apiKey && <span className="keyValue">{apiKey}</span>}
              </button>
              {keyEditorOpen && (
                <div className="keyPopover">
                  <input
                    autoFocus
                    type="text"
                    placeholder="API Key"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === "Escape") {
                        setKeyEditorOpen(false);
                      }
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        </header>

        <main className="hero">
          <h1>Reimagining Live Video with Xmax</h1>
          <div className="heroStage">
            <div className="heroActions">
              <button
                className="startButton"
                onClick={handleStart}
                disabled={busy || requestingAccess}
              >
                {busy ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    Starting…
                  </>
                ) : (
                  <>
                    <svg
                      width="20"
                      height="20"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="m16 10 6-3.5v11L16 14" />
                      <rect x="2" y="6" width="14" height="12" rx="3" />
                    </svg>
                    Start Camera
                  </>
                )}
              </button>
              <div className="heroInputPickers">
                <CaptureDevicePicker kind="videoinput" devices={devices} selected={cameraDeviceId}
                  disabled={busy || requestingAccess} onSelect={deviceId => setCameraDeviceId(deviceId ?? undefined)}
                  onRequestAccess={handleCaptureAccess} />
                <CaptureDevicePicker kind="audioinput" devices={devices} selected={microphoneDeviceId}
                  disabled={busy || requestingAccess} onSelect={setMicrophoneDeviceId}
                  onRequestAccess={handleCaptureAccess} />
              </div>
              <CameraPresetPicker value={cameraConfiguration.preset} presets={cameraConfiguration.presets}
                disabled={busy || cameraConfiguration.isPresetLocked} onChange={setCameraPreset} />
              <div className="heroDisplayControls">
                <button
                  type="button"
                  className={`largeScreenToggle${largeScreen ? " active" : ""}`}
                  aria-pressed={largeScreen}
                  aria-controls="session-stage"
                  title={largeScreen ? "退出大屏" : "大屏"}
                  onClick={() => setLargeScreen(enabled => !enabled)}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5" />
                  </svg>
                  大屏
                </button>
                <select
                  className="heroDisplayPicker heroRotationPicker"
                  aria-label="Camera rotation"
                  title="Camera rotation (clockwise)"
                  value={cameraRotation}
                  disabled={busy}
                  onChange={(event) => setCameraRotation(Number(event.currentTarget.value) as CameraRotation)}
                >
                  {CAMERA_ROTATIONS.map((angle) => <option key={angle} value={angle}>{angle}°</option>)}
                </select>
              </div>
            </div>
            <p className="agreement">
              By clicking Start, you agree to our{" "}
              <a
                className="agreementLink"
                href="https://platform.xmaxai.com/docs/resources/terms"
                target="_blank"
                rel="noreferrer"
              >
                Terms of Use
              </a>{" "}
              and{" "}
              <a
                className="agreementLink"
                href="https://platform.xmaxai.com/docs/resources/privacy"
                target="_blank"
                rel="noreferrer"
              >
                Privacy Policy
              </a>
              .
            </p>
          </div>
          <p className="copyright">
            Copyright © 2026 XMAX.AI PTE.LTD. All rights reserved.
          </p>
        </main>
        {footer}
        </div>
      </div>

      <div
        className={sessionActive ? "pageView active" : "pageView"}
        aria-hidden={!sessionActive}
      >
    <div className={`page sessionPage${largeScreen ? " largeScreen" : ""}`}>
      <header className="topbar">
        <div className="brand">
          <img className="brandLogo" src="/xmax-wordmark.png" alt="Xmax" />
        </div>
        <div className="sessionControls">
          {!isMobileLayout && (
            <span className="sessionModel" aria-label="当前模型">{modelDisplayName(model)}</span>
          )}
          <StatisticsToggle visible={statisticsVisible} onChange={setStatisticsVisible} language={statisticsLanguage} />
          <RemoteVolumeControl volume={remoteAudioVolume} disabled={!sessionActive || !realtimeRef.current}
            onChange={handleRemoteVolumeChange} />
          <ResultBeautyControl enabled={beautyEnabled}
            disabled={!remoteStream || busy} onEnabledChange={setBeautyEnabled} />
          <button
            type="button"
            className="softeningButton"
            aria-pressed={softeningEnabled}
            disabled={!remoteStream}
            onClick={() => setSofteningEnabled(enabled => !enabled)}
          >
            柔化
          </button>
          <RecordingControl status={recordingStatus} disabled={stateText !== RealtimeConnectionState.generating}
            onToggle={() => void handleToggleRecording()} />
          <span className="sessionTimer">{formatElapsed(elapsedSeconds)}</span>
          <button
            className="stopButton"
            onClick={handleStop}
            disabled={busy || recordingStatus === "starting" || recordingStatus === "stopping"}
          >
            ■ <span className="stopLabelFull">Stop Session</span><span className="stopLabelShort">Stop</span>
          </button>
        </div>
      </header>

      <div id="session-stage" className={`stageViewport${beautyEnabled ? " beautyVisible" : ""}`} style={stageStyle}>
        <div className="stageRow">
          {!largeScreen && (
            <div className="stageSlot localStageSlot">
              <div className="stage">
                <XmaxRealtimeVideo
                  track={localStream?.videoTrack}
                  style={{ width: "100%", height: "100%" }}
                />
                <span className="stageLabel">Local</span>
                {!isMobileLayout && (
                  <div className="localStatistics" id="local-statistics" lang={statisticsLanguage} hidden={!statisticsVisible}>
                    {localStatisticsPanels}
                  </div>
                )}
              </div>
            </div>
          )}
          <div className="stageSlot resultStageSlot">
            <div className="stage">
              <div className="remoteVideo" ref={resultVideoRef}>
                {largeScreen ? (
                  <XmaxRealtimeDualVideo
                    localTrack={localStream?.videoTrack}
                    remoteTrack={remoteStream?.videoTrack}
                    isInteractionEnabled
                    style={{ width: "100%", height: "100%" }}
                  />
                ) : remoteStream && (
                  <XmaxRealtimeVideo
                    key={remoteStream.id}
                    track={remoteStream.videoTrack}
                    isInteractionEnabled
                    style={{ width: "100%", height: "100%" }}
                  />
                )}
              </div>
              {!largeScreen && <span className="stageLabel">Result</span>}
              <div className="remoteStatistics" id="remote-statistics" lang={statisticsLanguage} hidden={!statisticsVisible}>
                {showStatisticsOnMainStage && localStatisticsPanels}
                <StatisticsPanel label={stats.downlinkVideo} rows={[
                  { label: stats.downlinkResolution, value: formatVideoResolution(remoteVideoStatistics) },
                  { label: stats.decodeFrameRate, value: formatVideoMetric(remoteVideoStatistics?.decodeFrameRate, "fps") },
                  { label: stats.downlinkBitrate, value: formatVideoMetric(remoteVideoStatistics?.bitrateKbps, "kbps") },
                ]} />
                <StatisticsPanel label={stats.downlinkNetwork} rows={[
                  { label: stats.downlinkPacketLoss, value: formatVideoMetric(remoteVideoStatistics?.packetLossPercent, "%") },
                  { label: stats.downlinkQuality, value: formatNetworkQuality(networkStatistics?.downlink, statisticsLanguage), title: stats.downlinkQualityHint },
                  { label: stats.endToEndDelay, value: formatVideoMetric(remoteVideoStatistics?.endToEndDelayMs, "ms") },
                ]} />
              </div>
              <span className="watermark">✦ Xmax</span>
              <ResultBeautyPanel enabled={beautyEnabled} options={beautySettings}
                disabled={!remoteStream || busy} onOptionsChange={setBeautySettings} />
              {(!remoteStream || stateText !== RealtimeConnectionState.generating) && (
                <span className="stageHint">
                  {isConnected ? "Generating…" : "Waiting for connection…"}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="modeSection">
        <div className="modeTabs">
          <div className="modeTabsInner">
            {EXAMPLE_MODES.map((mode) => (
              <button
                key={mode.key}
                className={
                  mode.key === activeModeKey ? "modeTab active" : "modeTab"
                }
                onClick={() => handleModeChange(mode.key)}
                disabled={busy}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={handleReferenceChange}
        />

        {/* 隐形等高容器：高度对齐两行参考图列表，切换页签时下方布局不跳动。 */}
        <div className="modeBody">
            <div className="promptBar" hidden={activeMode.key !== "free"}>
              {isMobileLayout ? (
                <input
                  type="text"
                  className="promptInput"
                  aria-label="Describe how you want the video to change"
                  placeholder="Describe how you want the video to change"
                  value={prompt}
                  enterKeyHint="send"
                  onChange={(event) => setPrompt(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleSubmitPrompt();
                  }}
                />
              ) : (
                <textarea
                  rows={3}
                  aria-label="Describe how you want the video to change"
                  placeholder="Describe how you want the video to change"
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                />
              )}
              <div className="promptActions">
                {uploadedReference ? (
                  <span
                    className="uploadedThumb"
                    title={uploadedReference.error ?? uploadedReference.name}
                  >
                    <img src={uploadedReference.thumbnail} alt={uploadedReference.name} />
                    {uploadedReference.upload_status === "uploading" && (
                      <span className="uploadedThumbOverlay">
                        <span className="presetSpinner" />
                      </span>
                    )}
                    <button
                      className="uploadedRemove"
                      onClick={() => references.remove(uploadedReference.id)}
                      disabled={busy}
                      title="Remove reference"
                    >
                      ×
                    </button>
                  </span>
                ) : (
                  <button
                    className="uploadButton"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={busy || !apiKey}
                    title="Upload your own reference image"
                    aria-label="Upload reference image"
                  >
                    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 4v16M4 12h16" />
                    </svg>
                  </button>
                )}
                <button
                  className="submitButton"
                  onClick={handleSubmitPrompt}
                  disabled={busy || !apiKey || referenceUploading}
                  title={apiKey ? "" : "Generation requires an API Key"}
                  aria-label="Submit prompt"
                >
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 12h16m-6-6 6 6-6 6" />
                  </svg>
                </button>
              </div>
            </div>
          {EXAMPLE_MODES.filter((mode) => mode.key !== "free").map((mode) => (
            <ReferenceList
              key={mode.key}
              hidden={mode.key !== activeModeKey}
              items={referenceItems.filter((item) => item.mode === mode.key)}
              rowRef={presetRowRefs[mode.key]}
              disabled={busy || !apiKey}
              onUpload={() => fileInputRef.current?.click()}
              onSelect={(item) => void handleSelectReference(item)}
            />
          ))}
        </div>
      </div>
    </div>
      </div>

      {recordingResult && <RecordingSaveDialog result={recordingResult} onClose={() => setRecordingResult(undefined)} />}

      {errorText && (
        <div className="toast" role="alert" key={errorText}>
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            <line x1="12" x2="12" y1="9" y2="13" />
            <line x1="12" x2="12.01" y1="17" y2="17" />
          </svg>
          <span className="toastText">{errorText}</span>
          <button
            type="button"
            className="toastClose"
            aria-label="Dismiss"
            onClick={() => setErrorText("")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <line x1="5" x2="19" y1="5" y2="19" />
              <line x1="19" x2="5" y1="5" y2="19" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}
