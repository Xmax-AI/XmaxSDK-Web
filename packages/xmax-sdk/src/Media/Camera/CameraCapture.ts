//
//  CameraCapture.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import { XmaxError, XmaxErrorCode, type XmaxErrorListener } from "../../Foundation/Errors/XmaxError";
import { CameraPosition } from "../../Foundation/Media/Camera/CameraPosition";
import type { CameraRotation } from "../../Foundation/Media/Camera/CameraRotation";
import { CameraRotationProcessor } from "../../Foundation/Media/Camera/CameraRotationProcessor";
import { waitForMediaOperation } from "../../Foundation/Media/MediaOperation";
import type { RealtimeCamera } from "../../Service/Realtime/RealtimeCamera";
import type { ModelSize } from "../../Service/Realtime/RealtimeModel";
import type { RealtimeVideoFormat } from "../../Service/Realtime/RealtimeVideoFormat";
import { captureDeviceTrack } from "../CaptureDeviceTrack";

/**
 * The time allowed to identify the system default before using the unknown-facing behavior.
 */
const DEFAULT_CAMERA_LOOKUP_TIMEOUT_MS = 1_000;

/**
 * Bounds the wait for a frame in the requested orientation after trying alternate dimensions.
 */
const CAPTURE_ORIENTATION_RETRY_TIMEOUT_MS = 1_000;

/**
 * Owns a browser camera track and its shared output after any crop, rotation, and mirroring.
 */
export class CameraCapture {

  /**
   * The owned processor and output track reused across format updates.
   */
  private processed?: { processor: CameraRotationProcessor; track: MediaStreamTrack };

  /**
   * Creates a capture that owns the supplied camera track.
   */
  private constructor(
    private readonly source: MediaStreamTrack,
    readonly position: CameraPosition | undefined,
    private readonly rotation: CameraRotation,
    private readonly mirrored: boolean,
    private readonly onError: XmaxErrorListener,
  ) { }

  /**
   * Opens the requested camera and prepares the track shared by preview and RTC.
   *
   * @param format - The processed track's dimensions and frame rate.
   * @param captureSize - The requested camera dimensions in the output orientation.
   */
  static async open(
    format: RealtimeVideoFormat,
    captureSize: ModelSize,
    camera: RealtimeCamera,
    rotation: CameraRotation,
    mirror: boolean | undefined,
    onError: XmaxErrorListener,
    signal: AbortSignal
  ): Promise<{ capture: CameraCapture; track: MediaStreamTrack }> {
    const constraints = CameraCapture.constraints(
      captureSize,
      format.fps,
      rotation
    );
    const deviceConstraints: MediaTrackConstraints = camera.kind === "position"
      ? { facingMode: { ideal: camera.position === CameraPosition.front ? "user" : "environment" } }
      : { deviceId: { exact: camera.id } };
    const orientationMismatch = new XmaxError(XmaxErrorCode.mediaError, "Camera first frame has the opposite orientation");
    let retryDeviceId: string | undefined;
    const openDevice = async (request: MediaTrackConstraints, checkOrientation: boolean) => {
      const source = await captureDeviceTrack("video", request, signal);
      try {
        const { facingMode, deviceId } = source.getSettings();
        const resolvedPosition = facingMode === "user" ? CameraPosition.front
          : facingMode === "environment" ? CameraPosition.back
          : camera.kind === "position" ? camera.position : undefined;
        let mirrored = mirror ?? (resolvedPosition === CameraPosition.front);
        if (mirror === undefined && resolvedPosition === undefined && camera.kind === "device") {
          mirrored = await CameraCapture.isSystemDefaultCamera(camera.id, signal);
        }

        const capture = new CameraCapture(source, resolvedPosition, rotation, mirrored, onError);
        const track = await capture.output(format, constraints, signal, checkOrientation ? () => {
          retryDeviceId = deviceId;
          throw orientationMismatch;
        } : undefined);
        return { capture, track };
      } catch (error) {
        source.stop();
        throw error;
      }
    };

    try {
      return await openDevice({ ...deviceConstraints, ...constraints }, true);
    } catch (error) {
      if (error !== orientationMismatch) {
        throw error;
      }
    }
    return openDevice({
      ...deviceConstraints,
      ...(retryDeviceId ? { deviceId: { exact: retryDeviceId } } : {}),
      ...constraints,
      width: constraints.height,
      height: constraints.width,
    }, false);
  }

  /**
   * Checks the first video input in the browser's list of available devices after capture starts.
   */
  private static async isSystemDefaultCamera(
    deviceId: string,
    signal: AbortSignal
  ): Promise<boolean> {
    const devices = globalThis.navigator?.mediaDevices;
    if (!deviceId || !devices?.enumerateDevices) {
      return false;
    }

    try {
      const inputs = await waitForMediaOperation(
        devices.enumerateDevices(),
        signal,
        DEFAULT_CAMERA_LOOKUP_TIMEOUT_MS,
        "Camera default-device lookup"
      );
      return inputs.find(input => input.kind === "videoinput")?.deviceId === deviceId;
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      return false;
    }
  }

  /**
   * Updates the active device without reacquiring it.
   *
   * If output preparation fails while the camera is live, attempts to restore its previous constraints.
   *
   * @param format - The processed track's dimensions and frame rate.
   * @param captureSize - The requested camera dimensions in the output orientation.
   */
  async updateFormat(
    format: RealtimeVideoFormat,
    captureSize: ModelSize,
    signal: AbortSignal
  ): Promise<MediaStreamTrack> {
    const previous = this.source.getConstraints();
    const constraints = CameraCapture.constraints(
      captureSize,
      format.fps,
      this.rotation
    );
    await this.source.applyConstraints({
      ...previous,
      ...constraints,
    });
    try {
      return await this.output(format, constraints, signal, video =>
        this.retryCaptureOrientation(video, constraints.width.ideal, constraints.height.ideal, signal)
      );
    } catch (error) {
      if (this.source.readyState === "live") {
        await this.source.applyConstraints(previous).catch(() => { });
      }
      throw error;
    }
  }

  /**
   * Releases the processed track and the physical camera.
   */
  stop(): void {
    this.processed?.processor.stop();
    this.processed = undefined;
    this.source.stop();
  }

  /**
   * Returns the camera track directly when it meets the output requirements, or prepares a processed track.
   *
   * @param format - The target output dimensions and frame rate.
   * @param constraints - The requested camera dimensions and frame rate.
   * @param signal - Cancels preparation of a new processed track.
   * @param onOppositeOrientation - Handles an opposite first-frame orientation when no rotation is requested.
   */
  private async output(
    format: RealtimeVideoFormat,
    constraints: ReturnType<typeof CameraCapture.constraints>,
    signal: AbortSignal,
    onOppositeOrientation?: (video: HTMLVideoElement) => Promise<void>
  ): Promise<MediaStreamTrack> {
    if (signal.aborted || this.source.readyState !== "live") {
      throw new XmaxError(XmaxErrorCode.cancelled, "Camera capture is no longer active");
    }
    const { width, height, fps } = format;
    const { width: sourceWidth, height: sourceHeight } = this.source.getSettings();
    const matchesAspect = this.rotation === 0 && sourceWidth && sourceHeight &&
      sourceWidth * height === sourceHeight * width;
    const separateCaptureSize = constraints.width.ideal !== width || constraints.height.ideal !== height;
    const matchesOutput = sourceWidth === width && sourceHeight === height;
    const canKeepSourceSize = matchesAspect && (!separateCaptureSize || matchesOutput);
    const outputWidth = this.mirrored && canKeepSourceSize ? sourceWidth : width;
    const outputHeight = this.mirrored && canKeepSourceSize ? sourceHeight : height;
    if (this.processed) {
      const { processor, track } = this.processed;
      await processor.updateFormat(
        outputWidth,
        outputHeight,
        fps
      );
      return track;
    }
    if (!this.mirrored && canKeepSourceSize) {
      return this.source;
    }

    const requestedWidth = constraints.width.ideal;
    const requestedHeight = constraints.height.ideal;
    const processor = new CameraRotationProcessor({
      width: outputWidth,
      height: outputHeight,
      frameRate: fps,
      rotation: this.rotation,
      mirrored: this.mirrored,
      initialRequest: { width: requestedWidth, height: requestedHeight },
      onError: this.onError
    });
    const abort = () => processor.stop();
    signal.addEventListener("abort", abort, { once: true });
    try {
      const track = await processor.setSource(
        this.source,
        onOppositeOrientation && (video => {
          const targetOrientation = Math.sign(width - height);
          const sourceOrientation = Math.sign(video.videoWidth - video.videoHeight);
          if (this.rotation === 0 && targetOrientation !== 0 && sourceOrientation === -targetOrientation) {
            return onOppositeOrientation(video);
          }
        })
      );
      this.processed = { processor, track };
      return track;
    } catch (error) {
      processor.stop();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  /**
   * Tries a transposed capture request and waits for the requested frame orientation.
   */
  private async retryCaptureOrientation(
    video: HTMLVideoElement,
    width: number,
    height: number,
    signal: AbortSignal
  ): Promise<void> {
    const targetOrientation = Math.sign(width - height);
    let onResize!: () => void;
    const orientedFrame = new Promise<void>(resolve => {
      onResize = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0 &&
          Math.sign(video.videoWidth - video.videoHeight) === targetOrientation) {
          resolve();
        }
      };
      video.addEventListener("resize", onResize);
    });
    try {
      const applied = this.source.applyConstraints({
        ...this.source.getConstraints(),
        width: { ideal: height },
        height: { ideal: width },
      });
      await waitForMediaOperation(
        applied.then(() => {
          onResize();
          return orientedFrame;
        }),
        signal,
        CAPTURE_ORIENTATION_RETRY_TIMEOUT_MS,
        "Camera orientation retry"
      );
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
    } finally {
      video.removeEventListener("resize", onResize);
    }
  }

  /**
   * Builds ideal browser capture constraints from the capture size and rotation.
   */
  private static constraints(
    size: ModelSize,
    frameRate: number,
    rotation: CameraRotation
  ) {
    const quarterTurn = rotation === 90 || rotation === 270;
    return {
      width: { ideal: quarterTurn ? size.height : size.width },
      height: { ideal: quarterTurn ? size.width : size.height },
      frameRate: { ideal: frameRate },
    };
  }
}
