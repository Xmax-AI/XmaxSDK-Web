import { describe, expect, it } from "vitest";
import { RealtimeConfiguration } from "../src/Core/Realtime/RealtimeConfiguration";
import { createRtcManager } from "../src/Foundation/RTC/RtcFactory";
import { RtcProvider } from "../src/Foundation/RTC/RtcProvider";
import { TrtcRtcManager } from "../src/Foundation/RTC/TRTC/TrtcRtcManager";
import { VeRtcManager } from "../src/Foundation/RTC/VeRTC/VeRtcManager";
import { AgoraRtcManager } from "../src/Foundation/RTC/Agora/AgoraRtcManager";
import { XmaxEnvironment } from "../src/Core/XmaxEnvironment";
import { RealtimeModel, supportedRtcProviders } from "../src/Service/Realtime/RealtimeModel";
import { XmaxErrorCode } from "../src/Foundation/Errors/XmaxError";

describe("RTC provider selection", () => {
  it.each([...Object.values(RealtimeModel), "future-model", "toString", "__proto__", "constructor"])("accepts every RTC provider for %s", model => {
    const configuration = new RealtimeConfiguration({ model });
    expect(configuration.model).toBe(model);
    expect(configuration.provider).toBe(model === RealtimeModel.x2_0 ? RtcProvider.vertc : RtcProvider.agora);
    const providers = supportedRtcProviders(model);
    expect(Object.isFrozen(providers)).toBe(true);
    expect(providers).toHaveLength(Object.values(RtcProvider).length);
    for (const provider of Object.values(RtcProvider)) {
      expect(providers).toContain(provider);
      expect(new RealtimeConfiguration({ model, provider }).provider).toBe(provider);
    }
  });

  it.each(["", "   ", null, undefined, 123, {}])("rejects malformed model identifiers (%j)", (model) => {
    expect(() => new RealtimeConfiguration({ model: model as string })).toThrow(
      expect.objectContaining({ code: XmaxErrorCode.invalidConfiguration }),
    );
  });

  it("rejects unknown providers", () => {
    expect(() => new RealtimeConfiguration({ model: RealtimeModel.x2_1, provider: "unknown" as RtcProvider })).toThrow("Unsupported RTC provider");
    expect(() => createRtcManager("unknown" as RtcProvider, XmaxEnvironment.china)).toThrow(
      expect.objectContaining({ code: XmaxErrorCode.invalidConfiguration }),
    );
  });

  it("constructs all adapters without eagerly loading browser-only RTC dependencies", () => {
    const trtc = createRtcManager(RtcProvider.trtc, XmaxEnvironment.china);
    const agora = createRtcManager(RtcProvider.agora, XmaxEnvironment.global);
    const vertc = createRtcManager(RtcProvider.vertc, XmaxEnvironment.china);
    expect(vertc).toBeInstanceOf(VeRtcManager);
    expect(vertc.isInitialized).toBe(false);
    expect(trtc).toBeInstanceOf(TrtcRtcManager);
    expect(agora).toBeInstanceOf(AgoraRtcManager);
    expect(trtc.isInitialized).toBe(false);
    expect(agora.isInitialized).toBe(false);
  });
});
