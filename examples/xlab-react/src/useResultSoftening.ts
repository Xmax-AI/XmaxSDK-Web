/// <reference types="@webgpu/types" />

import { useEffect, type RefObject } from "react";

const softeningShader = /* wgsl */ `
struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@group(0) @binding(0) var video: texture_external;
@group(0) @binding(1) var videoSampler: sampler;

@vertex
fn vertexMain(@builtin(vertex_index) index: u32) -> VertexOutput {
  let uv = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
  return VertexOutput(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}

fn sampleVideo(uv: vec2f) -> vec3f {
  return textureSampleBaseClampToEdge(video, videoSampler, uv).rgb;
}

fn luma(color: vec3f) -> f32 {
  return dot(color, vec3f(0.2126, 0.7152, 0.0722));
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let diagonal = vec2f(1.5) / vec2f(textureDimensions(video));
  let opposite = vec2f(diagonal.x, -diagonal.y);
  let color = sampleVideo(input.uv);
  let center = luma(color);
  let neighbors = (luma(sampleVideo(input.uv + diagonal)) + luma(sampleVideo(input.uv - diagonal)) +
    luma(sampleVideo(input.uv + opposite)) + luma(sampleVideo(input.uv - opposite))) * 0.25;

  let softened = mix(center, neighbors, 0.28);
  let tone = softened + 0.92 * softened * (1.0 - softened) * (1.0 - 2.0 * softened);
  return vec4f(clamp(color + vec3f(tone - center), vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

export function useResultSoftening(
  container: RefObject<HTMLDivElement>,
  enabled: boolean,
  streamId: string | undefined,
  largeScreen: boolean,
  onError: (message: string) => void,
) {
  useEffect(() => {
    if (!enabled || streamId === undefined) return;

    // The dual view mounts the remote player after the local preview.
    const videos = container.current?.querySelectorAll("video");
    const video = videos?.[videos.length - 1];
    if (!video) return;
    if (!navigator.gpu || typeof video.requestVideoFrameCallback !== "function") {
      onError("当前浏览器不支持视频柔化所需的 WebGPU 或视频帧回调。");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.className = "resultSofteningCanvas";
    canvas.setAttribute("aria-hidden", "true");
    canvas.hidden = true;
    let disposed = false;
    let failed = false;
    let device: GPUDevice | undefined;
    let context: GPUCanvasContext | undefined;
    let frameCallback: number | undefined;

    const hideCanvas = () => {
      canvas.hidden = true;
    };
    const reportError = (error: unknown) => {
      if (disposed || failed) return;
      failed = true;
      hideCanvas();
      onError(error instanceof Error ? `无法启用柔化：${error.message}` : "柔化渲染失败。");
    };

    const start = async () => {
      const adapter = await navigator.gpu.requestAdapter();
      if (disposed || failed) return;
      if (!adapter) throw new Error("未找到可用的 WebGPU 适配器。");

      const gpuDevice = await adapter.requestDevice();
      if (disposed) {
        gpuDevice.destroy();
        return;
      }
      device = gpuDevice;
      void gpuDevice.lost.then(({ message }) => reportError(new Error(message || "WebGPU 设备不可用。")));
      gpuDevice.addEventListener("uncapturederror", event => reportError(new Error(event.error.message)));

      const format = navigator.gpu.getPreferredCanvasFormat();
      const module = gpuDevice.createShaderModule({ code: softeningShader });
      const pipeline = await gpuDevice.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "vertexMain" },
        fragment: { module, entryPoint: "fragmentMain", targets: [{ format }] },
      });
      if (disposed || failed) return;

      const gpuContext = canvas.getContext("webgpu");
      if (!gpuContext) throw new Error("无法创建 WebGPU 画布。");
      context = gpuContext;
      gpuContext.configure({ device: gpuDevice, format, alphaMode: "opaque" });
      const sampler = gpuDevice.createSampler({ minFilter: "linear", magFilter: "linear" });
      const layout = pipeline.getBindGroupLayout(0);

      // Use the video layer so warmup, clipping and pointer interactions still apply.
      canvas.style.objectFit = video.style.objectFit;
      canvas.style.transform = video.style.transform;
      video.after(canvas);

      const renderFrame = () => {
        if (disposed || failed) return;
        try {
          const { videoWidth: width, videoHeight: height } = video;
          if (width && height && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            if (canvas.width !== width) canvas.width = width;
            if (canvas.height !== height) canvas.height = height;

            const texture = gpuDevice.importExternalTexture({ source: video });
            const bindGroup = gpuDevice.createBindGroup({
              layout,
              entries: [{ binding: 0, resource: texture }, { binding: 1, resource: sampler }],
            });
            const encoder = gpuDevice.createCommandEncoder();
            const pass = encoder.beginRenderPass({
              colorAttachments: [{
                view: gpuContext.getCurrentTexture().createView(),
                loadOp: "clear",
                storeOp: "store",
                clearValue: [0, 0, 0, 1],
              }],
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, bindGroup);
            pass.draw(3);
            pass.end();
            gpuDevice.queue.submit([encoder.finish()]);
            canvas.hidden = false;
          }
          frameCallback = video.requestVideoFrameCallback(renderFrame);
        } catch (error) {
          reportError(error);
        }
      };

      frameCallback = video.requestVideoFrameCallback(renderFrame);
    };

    video.addEventListener("emptied", hideCanvas);
    void start().catch(reportError);
    return () => {
      disposed = true;
      if (frameCallback !== undefined) video.cancelVideoFrameCallback(frameCallback);
      video.removeEventListener("emptied", hideCanvas);
      canvas.remove();
      context?.unconfigure();
      device?.destroy();
    };
  }, [container, enabled, streamId, largeScreen, onError]);
}
