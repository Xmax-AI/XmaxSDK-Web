//
//  AgoraVideoContentMarking.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import type { ILocalVideoTrack, IRemoteVideoTrack } from "agora-rtc-sdk-ng";

/**
 * A pending or active video subscription and the last marking received on it.
 */
interface RemoteMarking {

  /**
   * The unmodified text for the current generation task.
   */
  text?: string;

  /**
   * Removes only this subscription's SEI listener.
   */
  detach?: () => void;
}

/**
 * Exchanges task-level content markings over Agora video SEI.
 */
export class AgoraVideoContentMarking {

  /**
   * The current generation ID as used by the result stream binding.
   */
  private taskID?: string;

  /**
   * The encoded marking reused across video packets for the active task.
   */
  private payload?: Uint8Array;

  /**
   * The previous outgoing video byte count, used to avoid queuing SEI on a stalled track.
   */
  private sentBytes = 0;

  /**
   * The current subscription for each remote publisher.
   */
  private readonly subscriptions = new Map<string, RemoteMarking>();

  /**
   * Decodes text without replacing invalid bytes or stripping an initial byte order mark.
   */
  private readonly decoder = new TextDecoder(
    "utf-8",
    { fatal: true, ignoreBOM: true }
  );

  /**
   * Changes the task without replacing subscriptions retained across generations.
   */
  setTask(
    taskID?: string
  ): void {
    this.taskID = taskID;
    this.payload = taskID
      ? new TextEncoder().encode(`${taskID.split("?")[0]}?os=web&ai_generated=true&provider=xmax`)
      : undefined;
    this.sentBytes = 0;
    for (const subscription of this.subscriptions.values()) {
      subscription.text = undefined;
    }
  }

  /**
   * Submits a marking on task start or republication, then only as outgoing video advances.
   *
   * @param track - The published local Agora video track.
   * @param sentBytes - Cumulative video bytes for a periodic refresh.
   */
  send(
    track: ILocalVideoTrack,
    sentBytes?: number
  ): void {
    if (!this.payload) {
      return;
    }
    if (sentBytes !== undefined) {
      const previous = this.sentBytes;
      this.sentBytes = sentBytes;
      if (sentBytes <= previous) {
        return;
      }
    }
    try {
      track.sendSeiData?.(this.payload);
    } catch {
      // SEI support is optional. Video publication and generation must continue.
    }
  }

  /**
   * Reserves the publisher binding before subscribing so late completions cannot replace a newer track.
   */
  prepareSubscription(
    userID: string
  ): (
    track: IRemoteVideoTrack
  ) => void {
    this.unsubscribe(userID);
    const subscription: RemoteMarking = {};
    this.subscriptions.set(
      userID,
      subscription
    );
    return track => {
      if (this.subscriptions.get(userID) !== subscription) {
        return;
      }
      const receive = (
        data: Uint8Array
      ) => this.receive(
        userID,
        subscription,
        data
      );
      subscription.detach = () => track.off?.(
        "sei-received",
        receive
      );
      try {
        track.on?.(
          "sei-received",
          receive
        );
      } catch {
        // An unavailable SEI listener must not prevent the video subscription.
        this.unsubscribe(userID);
      }
    };
  }

  /**
   * Reads the most recent SEI text for a result binding without synthesizing a local fallback.
   */
  read(
    userID: string,
    taskID: string
  ): string | undefined {
    return taskID === this.taskID ? this.subscriptions.get(userID)?.text : undefined;
  }

  /**
   * Invalidates the publisher's pending subscription and any previously received text.
   */
  unsubscribe(
    userID: string
  ): void {
    const subscription = this.subscriptions.get(userID);
    this.subscriptions.delete(userID);
    try {
      subscription?.detach?.();
    } catch {
      // The binding is already invalid even if Agora has disposed of the track.
    }
  }

  /**
   * Discards remote bindings when leaving or rejoining the RTC room.
   */
  clearSubscriptions(): void {
    for (const userID of this.subscriptions.keys()) {
      this.unsubscribe(userID);
    }
  }

  /**
   * Retains the original text while ignoring stale subscriptions and identifiable prior tasks.
   */
  private receive(
    userID: string,
    subscription: RemoteMarking,
    data: Uint8Array
  ): void {
    if (!this.taskID || this.subscriptions.get(userID) !== subscription) {
      return;
    }
    let text: string;
    try {
      text = this.decoder.decode(data);
    } catch {
      // A video stream may carry unrelated binary SEI.
      return;
    }
    if (!text || (text.startsWith("task-") && text.split("?")[0] !== this.taskID.split("?")[0])) {
      return;
    }
    subscription.text = text;
  }
}
