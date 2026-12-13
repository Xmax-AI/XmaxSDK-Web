//
//  XmaxRealtimeLifecycleManager.ts
//  XmaxSDK
//
//  Author: 翁跃庭 (Yueting Weng)
//  GitHub: https://github.com/Xmax-AI/XmaxSDK-Web
//
//  Copyright (c) 2026 XMAX.AI PTE. LTD.
//

import { XmaxError, XmaxErrorCode } from "../../Foundation/Errors/XmaxError";
import {
  RealtimeConnectionState,
  RealtimeReason,
  RealtimeState,
  type RealtimeStateListener,
} from "../../Service/Realtime/RealtimeState";
import type { RealtimeTiming } from "../../Service/Realtime/RealtimeTiming";
import type { XmaxRealtimeErrorManager } from "./XmaxRealtimeErrorManager";

/**
 * Realtime operation kinds; only one operation is admitted at a time.
 */
export enum RealtimeOperationKind {

  /**
   * Prepares or releases a local media source.
   */
  media = "media",

  /**
   * Creates a session and RTC connection.
   */
  connection = "connection",

  /**
   * Starts a generation task or updates its conditions.
   */
  generation = "generation",

  /**
   * Replaces a generation task while retaining the connection, with generation-lifecycle failure
   * cleanup.
   */
  generationRestart = "generationRestart",

  /**
   * Switches the active camera.
   */
  cameraSwitch = "cameraSwitch",

  /**
   * Updates conditions or returned dimensions without changing the generation lifecycle.
   */
  configuration = "configuration",
}

/**
 * Cleanup scopes ordered from narrower to broader; concurrent termination requests use the broadest
 * scope.
 */
export enum RealtimeTerminationScope {

  /**
   * Stops generation and disconnects while retaining local media.
   */
  connection = 0,

  /**
   * Stops generation, disconnects, and releases local media.
   */
  all = 1,
}

/**
 * The time budget for a new generation task, in milliseconds.
 */
const GENERATION_STARTUP_TIMEOUT_MS = 30_000;

/**
 * Determines whether a termination scope affects an operation kind.
 */
function scopeAffects(
  scope: RealtimeTerminationScope,
  kind: RealtimeOperationKind,
): boolean {
  if (scope === RealtimeTerminationScope.all) {
    return true;
  }
  return kind !== RealtimeOperationKind.media;
}

/**
 * Resources remaining after cleanup.
 */
export interface RealtimeCleanupResult {

  /**
   * The business session ID.
   */
  sessionID?: string;

  /**
   * Whether usable local media remains after cleanup.
   */
  hasLocalMedia: boolean;
}

/**
 * The manager-provided cleanup operation for a termination scope.
 */
export type RealtimeCleanupHandler = (
  scope: RealtimeTerminationScope,
  taskID: string,
) => Promise<RealtimeCleanupResult>;

/**
 * A lifecycle lease for validating operations and selecting failure cleanup.
 */
export interface RealtimeOperationToken {

  /**
   * Whether the lease remains valid, for synchronous lower-level validity callbacks.
   */
  readonly isCurrent: boolean;

  /**
   * The cancellation signal for interruptible work such as fetch.
   */
  readonly signal: AbortSignal;

  /**
   * Sets the resources to release if the operation fails or its caller cancels it.
   */
  setFailureScope(
    scope: RealtimeTerminationScope
  ): void;

  /**
   * Verifies lifecycle ownership after an asynchronous boundary.
   */
  ensureCurrent(): void;
}

/**
 * An operation lease that tracks cleanup scope and propagates cancellation to asynchronous work.
 */
class OperationLease implements RealtimeOperationToken {

  /**
   * Whether this lease still owns its operation.
   */
  private valid = true;

  /**
   * The error that terminated the operation.
   */
  private terminalError?: XmaxError;

  /**
   * The absolute startup deadline and its error, when this lease starts a new task.
   */
  private startupDeadline?: {
    expiresAt: number;
    error: XmaxError;
  };

  /**
   * The resources to clean up if this operation fails.
   */
  private storedFailureScope?: RealtimeTerminationScope;

  /**
   * The cancellation controller shared by this operation's asynchronous waits.
   */
  private readonly abortController = new AbortController();

  /**
   * Creates an operation lease without expanding cleanup when no failure scope is supplied.
   */
  constructor(
    failureScope?: RealtimeTerminationScope
  ) {
    this.storedFailureScope = failureScope;
  }

  /**
   * Whether the lease remains valid for committing asynchronous results.
   */
  get isCurrent(): boolean {
    return this.valid;
  }

  /**
   * The first invalidation error; undefined for cancellation without an explicit reason.
   */
  get failure(): XmaxError | undefined {
    return this.terminalError;
  }

  /**
   * The resources to release on operation failure or cancellation.
   */
  get failureScope(): RealtimeTerminationScope | undefined {
    return this.storedFailureScope;
  }

  /**
   * The signal aborted synchronously when the lease is invalidated.
   */
  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  /**
   * Sets the resources to release if the operation fails or its caller cancels it.
   */
  setFailureScope(
    scope: RealtimeTerminationScope
  ): void {
    this.storedFailureScope = scope;
  }

  /**
   * Sets the startup deadline so a delayed timer cannot allow a stale operation to commit.
   */
  setStartupDeadline(
    expiresAt: number,
    error: XmaxError
  ): void {
    this.startupDeadline = { expiresAt, error };
  }

  /**
   * Invalidates the lease and aborts pending work, preserving the first termination reason.
   */
  invalidate(
    error?: XmaxError
  ): void {
    this.valid = false;
    if (!this.terminalError) {
      this.terminalError = error;
    }
    this.abortController.abort();
  }

  /**
   * Verifies lifecycle ownership after an asynchronous boundary.
   */
  ensureCurrent(): void {
    if (this.valid && this.startupDeadline && performance.now() >= this.startupDeadline.expiresAt) {
      this.invalidate(this.startupDeadline.error);
    }
    if (!this.valid) {
      throw this.terminalError ?? XmaxRealtimeLifecycleManager.cancelledError();
    }
  }
}

/**
 * An active operation and its cancellation and cleanup progress.
 */
interface Operation {

  /**
   * The operation's unique ID.
   */
  id: string;

  /**
   * The operation kind.
   */
  kind: RealtimeOperationKind;

  /**
   * The lifecycle lease owned by this operation.
   */
  lease: OperationLease;

  /**
   * The promise resolved after the operation or its cleanup finishes.
   */
  completion: Promise<void>;

  /**
   * The termination task waiting for this operation to finish.
   */
  terminationTask?: Promise<void>;
}

/**
 * A termination request's cleanup scope and pending work.
 */
interface Termination {

  /**
   * The unique termination ID.
   */
  id: string;

  /**
   * The requested cleanup scope.
   */
  target: RealtimeTerminationScope;

  /**
   * The reason for the operation's completion or transition.
   */
  reason: RealtimeReason;

  /**
   * The SDK error responsible for the failure.
   */
  error?: XmaxError;

  /**
   * The business session ID.
   */
  sessionID?: string;

  /**
   * Pending operations that must settle before cleanup.
   */
  waitForOperations: Array<() => Promise<void>>;

  /**
   * The shared promise for this termination.
   */
  task: Promise<void>;
}

/**
 * The increasing ID source for operations and termination requests.
 */
let operationSequence = 0;

/**
 * Coordinates operation admission, state commits, and scoped cleanup. Promise chains and operation
 * leases serialize work within the JavaScript event loop.
 */
export class XmaxRealtimeLifecycleManager {

  /**
   * The handler that reports lifecycle failures.
   */
  private readonly errorManager: XmaxRealtimeErrorManager;

  /**
   * The timing observer for admitted generation starts.
   */
  private readonly timing?: RealtimeTiming;

  /**
   * The callback that releases resources for a termination scope.
   */
  private readonly cleanup: RealtimeCleanupHandler;

  /**
   * The latest committed lifecycle state.
   */
  private state = new RealtimeState({
    connectionState: RealtimeConnectionState.idle,
  });

  /**
   * The app's realtime state listener.
   */
  private stateListener?: RealtimeStateListener;

  /**
   * Receives committed state changes before application observers, independently of listener replay.
   */
  private readonly onStateChanged?: (
    state: RealtimeState
  ) => void;

  /**
   * The operation currently admitted to the lifecycle.
   */
  private activeOperation?: Operation;

  /**
   * The active termination request.
   */
  private termination?: Termination;

  /**
   * Creates a coordinator with error reporting and scoped cleanup.
   */
  constructor(
    options: {
      errorManager: XmaxRealtimeErrorManager;
      timing?: RealtimeTiming;
      cleanup: RealtimeCleanupHandler;
      onStateChanged?: (
        state: RealtimeState
      ) => void;
    }
  ) {
    this.errorManager = options.errorManager;
    this.timing = options.timing;
    this.cleanup = options.cleanup;
    this.onStateChanged = options.onStateChanged;
  }

  /**
   * The latest realtime state snapshot.
   */
  get currentState(): RealtimeState {
    return this.state;
  }

  /**
   * Whether foreground work or cleanup prevents automatic quality adaptation from acquiring a lease.
   */
  get isBusy(): boolean {
    return this.activeOperation !== undefined || this.termination !== undefined;
  }

  /**
   * Sets the state listener and immediately replays the current state.
   *
   * @param listener - The callback; undefined removes it.
   */
  async setStateListener(
    listener?: RealtimeStateListener
  ): Promise<void> {
    this.stateListener = listener;
    if (listener) {
      listener(this.state);
    }
  }

  /**
   * Admits and executes one realtime operation. Cancelling a lifecycle operation completes scoped
   * cleanup first. Cancelling only a configuration update does not stop generation.
   *
   * @param kind - The operation kind.
   * @param failureScope - The automatic failure cleanup scope; omission only reports failures.
   * @param body - The operation body, which validates its lease across asynchronous boundaries.
   * @param startupStartedAt - The time the app requested generation, captured on the monotonic clock.
   * @returns The operation result.
   * @throws Rejects with invalidConfiguration if another operation or termination is active.
   */
  async run<Value>(
    kind: RealtimeOperationKind,
    failureScope: RealtimeTerminationScope | undefined,
    body: (
      token: RealtimeOperationToken
    ) => Promise<Value>,
    startupStartedAt?: number
  ): Promise<Value> {
    if (this.termination || this.activeOperation) {
      const error = new XmaxError(
        XmaxErrorCode.invalidConfiguration,
        "Another realtime operation is in progress; wait for it to finish",
      );
      await this.errorManager.report(error);
      throw error;
    }

    // Ordinary calls update active generation; explicit restarts retain a separate lifecycle kind.
    const operationKind =
      kind === RealtimeOperationKind.generation &&
        (this.state.connectionState === RealtimeConnectionState.generating ||
          (this.state.connectionState === RealtimeConnectionState.starting && !!this.state.taskID))
        ? RealtimeOperationKind.configuration
        : kind;

    const lease = new OperationLease(failureScope);
    const startsGeneration = startupStartedAt !== undefined &&
      (operationKind === RealtimeOperationKind.generation || operationKind === RealtimeOperationKind.generationRestart);
    const timing = startsGeneration ? this.timing : undefined;
    const resultPromise = startsGeneration
      ? this.runStartup(
        lease,
        startupStartedAt,
        body
      )
      : (async () => body(lease))();
    const operation: Operation = {
      id: `op-${(operationSequence += 1)}`,
      kind: operationKind,
      lease,
      completion: resultPromise.then(
        () => undefined,
        () => undefined,
      ),
    };
    this.activeOperation = operation;

    try {
      const value = await resultPromise;
      lease.ensureCurrent();
      this.finish(operation);
      return value;
    } catch (error) {
      if (timing && (lease.isCurrent || lease.failure?.code === XmaxErrorCode.timeout)) {
        if (error instanceof DOMException && error.name === "AbortError") {
          timing.cancel();
        } else {
          timing.fail(XmaxError.from(error));
        }
      }
      if (lease.failure?.code === XmaxErrorCode.timeout && !operation.terminationTask) {
        const failure = lease.failure;
        void this.handleFailure(
          failure,
          operation
        ).catch(() => { });
        throw failure;
      }
      return this.handleFailure(
        error,
        operation
      );
    }
  }

  /**
   * Bounds generation startup and releases the caller from pending RTC or HTTP operations on abort.
   */
  private runStartup<Value>(
    lease: OperationLease,
    startedAt: number,
    body: (
      token: RealtimeOperationToken
    ) => Promise<Value>
  ): Promise<Value> {
    const timeout = new XmaxError(
      XmaxErrorCode.timeout,
      "Realtime generation startup timed out"
    );
    const expiresAt = startedAt + GENERATION_STARTUP_TIMEOUT_MS;
    const remaining = expiresAt - performance.now();
    lease.setStartupDeadline(
      expiresAt,
      timeout
    );
    return new Promise<Value>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        lease.signal.removeEventListener(
          "abort",
          abort
        );
      };
      const abort = () => {
        cleanup();
        reject(lease.failure ?? XmaxRealtimeLifecycleManager.cancelledError());
      };
      const timer = setTimeout(
        () => lease.invalidate(timeout),
        Math.max(remaining, 0)
      );
      lease.signal.addEventListener(
        "abort",
        abort,
        { once: true }
      );
      void Promise.resolve().then(() => {
        if (lease.isCurrent) {
          this.timing?.start(startedAt);
        }
        lease.ensureCurrent();
        return body(lease);
      }).then(
        value => {
          cleanup();
          resolve(value);
        },
        error => {
          cleanup();
          reject(error);
        }
      );
    });
  }

  /**
   * Commits public state only for the current operation.
   */
  async commit(
    nextState: RealtimeState,
    token: RealtimeOperationToken,
  ): Promise<void> {
    token.ensureCurrent();
    await this.setState(nextState);
  }

  /**
   * Completes media preparation when the current local preview is ready.
   */
  async localPreviewDidBecomeReady(
    isCurrent: () => boolean
  ): Promise<void> {
    if (
      this.state.connectionState !== RealtimeConnectionState.preparing ||
      !isCurrent()
    ) {
      return;
    }
    await this.setState(
      new RealtimeState({ connectionState: RealtimeConnectionState.ready }),
    );
  }

  /**
   * Disconnects and cancels active work, including work that has not committed a connection state.
   */
  async disconnect(
    reason: RealtimeReason = RealtimeReason.normal
  ): Promise<void> {
    const task = await this.beginDisconnect(reason);
    await task;
  }

  /**
   * Begins disconnecting and returns its cleanup task without requiring local-media changes to await
   * network teardown.
   */
  async beginDisconnect(
    reason: RealtimeReason,
  ): Promise<Promise<void> | undefined> {
    const hasConnectionOperation = this.activeOperation
      ? scopeAffects(
        RealtimeTerminationScope.connection,
        this.activeOperation.kind
      )
      : false;
    const state = this.state.connectionState;
    const needsDisconnect =
      hasConnectionOperation ||
      this.termination !== undefined ||
      (state !== RealtimeConnectionState.idle &&
        state !== RealtimeConnectionState.preparing &&
        state !== RealtimeConnectionState.ready);
    if (!needsDisconnect) {
      return undefined;
    }

    return this.requestTermination(
      RealtimeTerminationScope.connection,
      undefined,
      reason,
    );
  }

  /**
   * Terminates a scope and awaits cleanup, merging concurrent requests into the broadest scope.
   */
  async terminate(
    target: RealtimeTerminationScope,
    reason: RealtimeReason = RealtimeReason.normal,
  ): Promise<void> {
    const task = await this.requestTermination(
      target,
      undefined,
      reason
    );
    await task;
  }

  /**
   * Cleans up a current-lifecycle background failure and exposes its reason in the final state.
   */
  async terminateWithError(
    error: XmaxError,
    target: RealtimeTerminationScope,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    if (!isCurrent()) {
      return;
    }
    // Late remote failures must not replace an intentional termination; local-media failures may still broaden cleanup.
    if (this.termination && target !== RealtimeTerminationScope.all) {
      return;
    }
    const task = await this.requestTermination(
      target,
      error,
      RealtimeReason.failure(error),
    );
    await task;
  }

  /**
   * Routes cancellation through termination and other failures through scoped cleanup or reporting.
   */
  private async handleFailure<Value>(
    error: unknown,
    operation: Operation,
  ): Promise<Value> {
    const operationWasCancelled =
      (error instanceof XmaxError && error.code === XmaxErrorCode.cancelled) ||
      (error instanceof DOMException && error.name === "AbortError") ||
      !operation.lease.isCurrent;

    if (operationWasCancelled) {
      // Cancelling a configuration request alone must not stop generation; disconnect and close still await cleanup.
      if (
        (operation.kind === RealtimeOperationKind.configuration ||
          (operation.lease.failureScope === undefined && !operation.lease.failure)) &&
        operation.terminationTask === undefined &&
        this.termination === undefined
      ) {
        this.finish(operation);
        if (
          operation.kind === RealtimeOperationKind.media &&
          this.state.connectionState === RealtimeConnectionState.preparing
        ) {
          await this.setState(
            new RealtimeState({ connectionState: RealtimeConnectionState.idle }),
          );
        }
        throw XmaxRealtimeLifecycleManager.cancelledError();
      }
      const terminationTask =
        operation.terminationTask ??
        this.termination?.task ??
        (await this.requestTermination(
          operation.lease.failureScope ?? RealtimeTerminationScope.connection,
          operation.lease.failure,
          operation.lease.failure ? RealtimeReason.failure(operation.lease.failure) : RealtimeReason.normal,
          operation,
        ));
      await terminationTask;
      this.finish(operation);
      throw operation.lease.failure ?? XmaxRealtimeLifecycleManager.cancelledError();
    }

    const resolvedError = XmaxError.from(error);
    if (
      operation.kind !== RealtimeOperationKind.configuration &&
      operation.lease.failureScope !== undefined
    ) {
      const terminationTask = await this.requestTermination(
        operation.lease.failureScope,
        resolvedError,
        RealtimeReason.failure(resolvedError),
        operation,
      );
      await terminationTask;
    } else {
      this.finish(operation);
      if (
        operation.kind === RealtimeOperationKind.media &&
        this.state.connectionState === RealtimeConnectionState.preparing
      ) {
        await this.setState(
          new RealtimeState({ connectionState: RealtimeConnectionState.idle }),
        );
      }
      await this.errorManager.report(resolvedError);
      throw resolvedError;
    }

    this.finish(operation);
    throw resolvedError;
  }

  /**
   * Begins or merges termination, invalidates obsolete operations, and enters disconnecting.
   */
  private async requestTermination(
    target: RealtimeTerminationScope,
    error: XmaxError | undefined,
    reason: RealtimeReason,
    origin?: Operation,
  ): Promise<Promise<void>> {
    let pending = this.termination;
    if (pending) {
      if (target > pending.target) {
        pending.target = target;
      }
      if (!pending.error) {
        pending.error = error;
      }
      if (error && pending.error === error) {
        pending.reason = RealtimeReason.failure(error);
      }
    } else {
      pending = {
        id: `term-${(operationSequence += 1)}`,
        target,
        reason,
        error,
        waitForOperations: [],
        task: Promise.resolve(),
      };
      this.termination = pending;
      pending.task = this.performTermination(pending.id);
    }

    const active = this.activeOperation;
    if (active && active !== origin && scopeAffects(
      pending.target,
      active.kind
    )) {
      active.lease.invalidate(pending.error);
      active.terminationTask = pending.task;
      pending.waitForOperations.push(() => active.completion);
    } else if (origin) {
      origin.lease.invalidate(error);
      origin.terminationTask = pending.task;
      pending.waitForOperations.push(() => origin.completion);
    }

    if (pending.error) {
      this.timing?.fail(pending.error);
    } else {
      this.timing?.cancel();
    }

    await this.setState(
      new RealtimeState({
        connectionState: RealtimeConnectionState.disconnecting,
        sessionID: this.state.sessionID,
      }),
    );

    return pending.task;
  }

  /**
   * Awaits obsolete operations, releases scoped resources, and commits the final state.
   */
  private async performTermination(
    id: string
  ): Promise<void> {
    const pending = this.termination;
    if (!pending || pending.id !== id) {
      return;
    }

    for (; ;) {
      const waiters = pending.waitForOperations;
      pending.waitForOperations = [];
      for (const waiter of waiters) {
        await waiter();
      }

      const requestedTarget = pending.target;
      const result = await this.cleanup(
        requestedTarget,
        this.state.taskID ?? "",
      );
      if (result.sessionID) {
        pending.sessionID = result.sessionID;
      }

      if (pending.target !== requestedTarget || pending.waitForOperations.length > 0) {
        continue;
      }

      const connectionState =
        requestedTarget === RealtimeTerminationScope.all
          ? RealtimeConnectionState.idle
          : result.hasLocalMedia
            ? RealtimeConnectionState.ready
            : RealtimeConnectionState.idle;
      const finalState = new RealtimeState({
        connectionState,
        sessionID: pending.sessionID ?? this.state.sessionID,
        reason: pending.reason,
      });
      // Finish internal bookkeeping before notifying observers so obsolete work cannot overwrite a reentrant close.
      const active = this.activeOperation;
      if (active && scopeAffects(
        requestedTarget,
        active.kind
      )) {
        this.finish(active);
      }
      const listener = !this.state.equals(finalState)
        ? this.stateListener
        : undefined;
      this.state = finalState;
      this.termination = undefined;
      this.errorManager.invalidatePendingFailures(requestedTarget);
      if (listener) {
        listener(finalState);
      }
      if (pending.error) {
        await this.errorManager.report(pending.error);
      }
      return;
    }
  }

  /**
   * Completes an operation and releases its admission slot.
   */
  private finish(
    operation: Operation
  ): void {
    if (this.activeOperation?.id === operation.id) {
      this.activeOperation = undefined;
    }
  }

  /**
   * Commits and notifies a changed state, suppressing equivalent snapshots.
   */
  private async setState(
    nextState: RealtimeState
  ): Promise<void> {
    if (this.state.equals(nextState)) {
      return;
    }
    this.state = nextState;
    this.onStateChanged?.(nextState);
    this.stateListener?.(nextState);
  }

  /**
   * Creates the standard operation-cancellation error.
   */
  static cancelledError(): XmaxError {
    return new XmaxError(
      XmaxErrorCode.cancelled,
      "Realtime operation was cancelled",
    );
  }
}
