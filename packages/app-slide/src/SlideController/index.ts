// this controller does these things:
// 1. map slide events to ui
// 2. make sure to init correctly
//    - the one with (context.isAddApp === true) should call renderSlide(1)
//    - others restore from sync state, or render page 1 locally if no state exists
// 3. send/receive slide sync events
// 4. automatically re-create scenes to sync strokes, a view must be existing
// 5. pages information are loaded dynamically by the slide package

import type { AppContext, Player, Room } from "@netless/window-manager";
import type { ISlideConfig, SyncEvent } from "@netless/slide";
import type { Attributes, MagixEvents, MagixPayload, SlideState } from "../typings";
import { isMediaVolume, readSharedMediaVolume } from "../typings";
import type { AppOptions, SlideRenderError, SlideRenderErrorInfo } from "..";

import { SideEffectManager } from "side-effect-manager";
import { Slide, SLIDE_EVENTS } from "@netless/slide";
import type { GifStateChangeEvent, GifLoopEvent } from "@netless/slide";
import { clamp } from "../utils/helpers";
import { cachedGetBgColor } from "../utils/bgcolor";
import { log, verbose, setRoomLogger, logger } from "../utils/logger";
import { getRoomTracker } from "../utils/tracker";
import { createFocusTransitionQueue, shouldSlideRuntimeBeActive } from "../utils/focus-transition";
import { SceneSync, isOwnWritableEvent, withTransportAuthor } from "./SceneSync";
import type { EventOrigin } from "./SceneSync";
export { syncSceneWithSlide, createDocsViewerPages } from "./helpers";

export const DefaultUrl = "https://convertcdn.netless.link/dynamicConvert";
export const MaxPollCount = 40; // 500ms * 40 times = 20s
export const EmptyAttributes: Attributes = {
  taskId: "",
  url: "",
  state: null,
  resourceList: [],
  previewList: [],
  customLinks: [],
  slideScale: 1,
  translateX: 0.5,
  translateY: 0.5,
  originSize: null,
};

export interface SlideControllerOptions {
  context: AppContext<Attributes, MagixEvents, AppOptions>;
  anchor: HTMLDivElement;
  onRenderStart: () => void;
  onRenderEnd: () => void;
  onPageChanged: (page: number) => void;
  onTransitionStart: () => void;
  onTransitionEnd: () => void;
  onError: (args: { error: SlideRenderError; index: number; isPreload?: boolean }) => void;
  onRenderError?: (error: SlideRenderError, pageIndex: number, info?: SlideRenderErrorInfo) => void;
  onNavigate?: (index: number, origin?: string) => void;
  showRenderError?: boolean;
  invisibleBehavior?: "frozen" | "pause";
}

const noop = function noop() {
  // do nothing
};

type SlideWebGLTask = {
  label: string;
  run: () => void | Promise<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
};

const slideWebGLTasks: SlideWebGLTask[] = [];
let slideWebGLRunning = false;

function runNextSlideWebGLTask(): void {
  if (slideWebGLRunning) return;
  const task = slideWebGLTasks.shift();
  if (!task) return;
  slideWebGLRunning = true;
  const startedAt = performance.now();
  log("[Slide][player-queue] start", task.label, "pending", slideWebGLTasks.length);
  void Promise.resolve()
    .then(task.run)
    .then(
      () => {
        log(
          "[Slide][player-queue] done",
          task.label,
          "ms",
          Math.round(performance.now() - startedAt)
        );
        task.resolve();
      },
      error => {
        log("[Slide][player-queue] failed", task.label, error);
        task.reject(error);
      }
    )
    .finally(() => {
      slideWebGLRunning = false;
      runNextSlideWebGLTask();
    });
}

export function enqueueSlideWebGLTransition(
  run: () => void | Promise<void>,
  priority = false,
  label = "unspecified"
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const task = { label, run, resolve, reject };
    if (priority) slideWebGLTasks.unshift(task);
    else slideWebGLTasks.push(task);
    runNextSlideWebGLTask();
  });
}

type MagixEventListener = Parameters<
  AppContext<Attributes, MagixEvents>["addMagixEventListener"]
>[1];

export class SlideControllerBase {
  public readonly context: SlideControllerOptions["context"];
  public slide!: Slide;
  public readonly showRenderError: boolean;
  public readonly onRenderError?: (
    error: SlideRenderError,
    pageIndex: number,
    info?: SlideRenderErrorInfo
  ) => void;
  public readonly onNavigate!: (index: number, origin?: string) => void;

  protected readonly room?: Room;
  protected readonly player?: Player;
  protected readonly sideEffect = new SideEffectManager();

  protected readonly onRenderStart: SlideControllerOptions["onRenderStart"];
  protected readonly onRenderEnd: SlideControllerOptions["onRenderEnd"];
  protected readonly onPageChanged: SlideControllerOptions["onPageChanged"];
  protected readonly onTransitionStart: SlideControllerOptions["onTransitionStart"];
  protected readonly onTransitionEnd: SlideControllerOptions["onTransitionEnd"];
  protected readonly onError: SlideControllerOptions["onError"];
  private renderCallbacksInstalled = false;

  protected storageSyncActive: boolean;
  private storageSnapshotKey?: string;
  private pendingStorageState?: SlideState;
  private restoringStorage = false;
  private storageRestoreTask?: Promise<void>;
  private storageBlocked = false;
  private lifecycleTask: Promise<void> = Promise.resolve();
  private lifecyclePending = 0;
  private pendingSyncEvents: SyncEvent[] = [];
  private pendingFrozenSyncBatch = false;
  private flushingSyncEvents = false;
  private readonly sharedMediaVolumeEnabled: boolean;
  private volumeRequestId = 0;
  private appliedSharedVolumeKey?: string;

  protected visible: boolean;
  protected savedIsFrozen: boolean;
  protected focused = true;

  protected invisibleBehavior: "frozen" | "pause";

  // 签名后的预览图
  public previewList: string[] = [];

  public constructor(props: SlideControllerOptions) {
    const {
      context,
      onRenderStart,
      onRenderEnd,
      onPageChanged,
      onTransitionStart,
      onTransitionEnd,
      onNavigate,
      onError,
      onRenderError,
      showRenderError,
      invisibleBehavior,
    } = props;
    this.invisibleBehavior = invisibleBehavior ?? "frozen";
    this.onRenderStart = onRenderStart;
    this.onRenderEnd = onRenderEnd;
    this.onPageChanged = onPageChanged;
    this.onTransitionStart = onTransitionStart;
    this.onTransitionEnd = onTransitionEnd;
    this.onNavigate = onNavigate || noop;
    this.onError = onError;
    this.onRenderError = onRenderError;
    this.showRenderError = showRenderError ?? true;

    this.context = context;
    this.sharedMediaVolumeEnabled = context.getAppOptions()?.enableSharedMediaVolume === true;
    this.room = context.getRoom();
    this.player = this.room ? undefined : (context.getDisplayer() as Player);
    setRoomLogger(context);
    // this.slide = this.createSlide(anchor, {
    //   whiteTracker: getRoomTracker(context.getDisplayer()),
    // });

    // the adder does not need to sync state
    this.storageSyncActive = !this.context.isAddApp;
    this.visible = document.visibilityState === "visible";
    this.savedIsFrozen = false;
    // this.initialize();
  }

  public initializationReadyTime?: { sourceEpochMs: number; sourceMonoMs: number };
  public ready = false;
  protected resolveReady!: (index: number) => void;
  public readonly readyPromise = new Promise<void>(resolve => {
    this.resolveReady = slideIndex => {
      if (this.ready) {
        log("[Slide] render end", slideIndex);
      } else {
        setTimeout(() => {
          if (this.destroyed || this.ready) return;
          this.initializationReadyTime = {
            sourceEpochMs: Date.now(),
            sourceMonoMs: performance.now(),
          };
          this.ready = true;
          if (this.isLazySetupMode()) void this.reconcileActivity(true).catch(() => undefined);
          resolve();
        }, 1000);
      }
    };
  });

  // origin = why it happens
  // - undefined: via fastboard dispatchDocsEvent()
  // - input: via bottom-right page number input box
  // - preview: via the left preview menu's item
  // - navigation: via the footer's back/next button
  // - keydown: via global arrow left/right keydown
  public jumpToPage(page: number, origin?: string) {
    if (this.ready) {
      page = clamp(page, 1, this.pageCount);
      this.onNavigate(page, origin);
      this.slide.renderSlide(page);
    }
  }

  protected initialize() {
    this.registerEventListeners();
    this.kickStart();
  }

  protected kickStart() {
    const { context, slide } = this;
    if (context.getIsWritable()) {
      context.storage.ensureState(EmptyAttributes);
    }
    const { taskId, url, resourceList, previewList, state } = context.storage.state;
    this.previewList = previewList;
    if (resourceList && resourceList.length > 0) {
      slide.setResourceList(taskId, resourceList);
    } else {
      slide.setResource(taskId, url || DefaultUrl);
    }
    this.applyInitialSharedMediaVolume(true);
    if (state) {
      // if we already have state, try restore from it
      log("[Slide] init with state", JSON.stringify(state));
      this.queueStorageState(state);
    } else if (context.isAddApp) {
      // otherwise, maybe this slide is just added, let the adder kick start first render
      log("[Slide] init by renderSlide", 1);
      slide.renderSlide(1);
    } else if (taskId) {
      // A previous add may have persisted the App before its first render.
      // Render locally so a restored or read-only client can recover it.
      void slide.doRenderSlide(1).catch(error => {
        logger.error("[Slide] initial local render failed", context.appId, error);
      });
    }
    // Keep tracking the first render for setup diagnostics.
    this.pollReadyState();
  }

  protected registerEventListeners() {
    const { context, slide } = this;
    if (this.sharedMediaVolumeEnabled) {
      // Separate from bootstrap-storage: volume remains authoritative after
      // live Magix starts and while the Player is frozen/recreated.
      this.sideEffect.addDisposer(
        context.storage.addStateChangedListener(changes => {
          if (!this.destroyed && "sharedMediaVolume" in changes) {
            this.applyInitialSharedMediaVolume();
          }
        })
      );
    }
    const sceneSync = new SceneSync(
      context,
      () => slide,
      error => logger.warn("[Slide] scene sync failed", error)
    );
    this.sideEffect.addDisposer(sceneSync.destroy);

    // Magix does not replay events received before App setup. Follow snapshots
    // until the first live Slide event takes over, even after the initial render.
    if (this.storageSyncActive) {
      this.sideEffect.addDisposer(
        context.storage.addStateChangedListener(() => this.syncStorageState()),
        "bootstrap-storage"
      );
    }

    this.sideEffect.add(() =>
      context.addMagixEventListener(SLIDE_EVENTS.syncDispatch, this.magixEventListener, {
        fireSelfEventAfterCommit: true,
      })
    );

    slide.on(SLIDE_EVENTS.renderStart, this.onRenderStart);
    slide.on(SLIDE_EVENTS.renderEnd, sceneSync.renderEnd);
    slide.on(SLIDE_EVENTS.renderEnd, this.onRenderEnd);
    slide.on(SLIDE_EVENTS.slideChange, this.onPageChanged);
    slide.on(SLIDE_EVENTS.renderEnd, this.onTransitionEnd);
    slide.on(SLIDE_EVENTS.mainSeqStepStart, this.onTransitionStart);
    slide.on(SLIDE_EVENTS.mainSeqStepEnd, this.onTransitionEnd);
    slide.on(SLIDE_EVENTS.renderError, this.onError);
    slide.on(SLIDE_EVENTS.stateChange, this.onStateChange);
    slide.on(SLIDE_EVENTS.syncDispatch, this.onSyncDispatch);

    slide.on(SLIDE_EVENTS.renderEnd, this.resolveReady);
    this.registerRenderCallbacks();

    this.sideEffect.add(() => {
      document.addEventListener("visibilitychange", this.onVisibilityChange);
      this.bindAppStateChangeEvent();
      return () => {
        document.removeEventListener("visibilitychange", this.onVisibilityChange);
        try {
          this.context.emitter.off("boxStatusChange", this.onAppStatusChangeHandler);
          this.context
            .getWindowManager()
            .emitter.off("boxStateChange", this.onAppStateChangeHandler);
        } catch (error) {
          log(
            "[Slide] unbind app state change event failed, because should update window manager to latest version"
          );
        }
      };
    });
  }

  private registerRenderCallbacks(): void {
    if (this.renderCallbacksInstalled) return;
    const { context, slide } = this;
    const { onRenderStart, onRenderEnd, onGifStateChange, onGifLoopEnd } =
      context.getAppOptions() || {};
    this.renderCallbacksInstalled = true;

    const observe = (
      event: typeof SLIDE_EVENTS.renderStart | typeof SLIDE_EVENTS.renderEnd,
      callback: AppOptions["onRenderStart"]
    ) => {
      if (!callback) return;
      const listener = (pageIndex: number) => {
        if (this.destroyed) return;
        try {
          callback(pageIndex, context.appId);
        } catch (error) {
          logger.error(`[Slide] ${event} callback failed`, context.appId, error);
        }
      };
      if (event === SLIDE_EVENTS.renderStart) {
        slide.on(SLIDE_EVENTS.renderStart, listener);
      } else {
        slide.on(SLIDE_EVENTS.renderEnd, listener);
      }
      this.sideEffect.addDisposer(() => slide.removeListener(event, listener));
    };
    observe(SLIDE_EVENTS.renderStart, onRenderStart);
    observe(SLIDE_EVENTS.renderEnd, onRenderEnd);
    if (onGifStateChange) {
      const listener = (event: GifStateChangeEvent) => {
        if (this.destroyed || this.gifCallbacksStopped) return;
        try {
          onGifStateChange(event, context.appId);
        } catch (error) {
          logger.error("[Slide] gifStateChange callback failed", context.appId, error);
        }
      };
      slide.on(SLIDE_EVENTS.gifStateChange, listener);
      this.sideEffect.addDisposer(() =>
        slide.removeListener(SLIDE_EVENTS.gifStateChange, listener)
      );
    }
    if (onGifLoopEnd) {
      const listener = (event: GifLoopEvent) => {
        if (this.destroyed || this.gifCallbacksStopped) return;
        try {
          onGifLoopEnd(event, context.appId);
        } catch (error) {
          logger.error("[Slide] gifLoopEnd callback failed", context.appId, error);
        }
      };
      slide.on(SLIDE_EVENTS.gifLoopEnd, listener);
      this.sideEffect.addDisposer(() => slide.removeListener(SLIDE_EVENTS.gifLoopEnd, listener));
    }
  }

  protected onSyncDispatch = (event: SyncEvent) => {
    if (event.type === "mediaVolumeChange") {
      if (
        this.sharedMediaVolumeEnabled &&
        this.context.getIsWritable() &&
        this.room &&
        !this.destroyed &&
        isMediaVolume(event.volume)
      ) {
        const resource = this.slide.slideState;
        if (event.taskId === resource.taskId && event.url === resource.url) {
          this.context.storage.setState({
            sharedMediaVolume: {
              value: event.volume,
              // Same-value commands must still override a follower's local volume.
              changeId:
                event.uuid || `${this.room.observerId}:${Date.now()}:${++this.volumeRequestId}`,
              taskId: event.taskId,
              url: event.url,
            },
          });
        }
      }
      return;
    }
    if (this.context.getIsWritable() && this.room) {
      const payload: MagixPayload = {
        type: SLIDE_EVENTS.syncDispatch,
        payload: event,
      };
      verbose("[Slide] dispatch", JSON.stringify(event));
      this.context.dispatchMagixEvent(SLIDE_EVENTS.syncDispatch, payload);
    }
  };

  protected magixEventListener: MagixEventListener = ev => {
    const { type, payload } = ev.payload;
    // Legacy volume Magix must not create a second writer of the authority.
    // Disabled clients ignore it as well. Mixed app versions must be upgraded.
    if (type === SLIDE_EVENTS.syncDispatch && payload?.type === "mediaVolumeChange") return;
    if (
      type === SLIDE_EVENTS.syncDispatch &&
      payload &&
      typeof payload.type === "string" &&
      !this.destroyed
    ) {
      // Close snapshot intake immediately. Already accepted restores must finish
      // before live events, otherwise their async tail can overwrite those events.
      this.stopStorageSync();
      verbose("[Slide] receive", JSON.stringify(payload));
      this.pendingSyncEvents.push(withTransportAuthor(payload, ev.authorId));
      this.flushSyncEvents();
    }
  };

  protected syncStorageState() {
    if (!this.storageSyncActive || this.destroyed) return;
    const { state } = this.context.storage.state;
    if (state) this.queueStorageState(state);
  }

  private stopStorageSync() {
    this.storageSyncActive = false;
    this.sideEffect.flush("bootstrap-storage");
  }

  private queueStorageState(state: SlideState, force = false) {
    if (this.destroyed) return;
    const key = JSON.stringify(state);
    // Unrelated storage fields must not reset animation or media state.
    if (!force && key === this.storageSnapshotKey) return;
    this.storageSnapshotKey = key;
    // Slide and storage must not share nested, mutable state objects.
    this.pendingStorageState = JSON.parse(key) as SlideState;
    this.startStorageRestore();
  }

  private startStorageRestore(requireSuccess = false) {
    if (!this.restoringStorage && !this.storageBlocked && !this.destroyed) {
      this.storageRestoreTask = this.restoreStorageStates(requireSuccess);
    }
  }

  private async restoreStorageStates(requireSuccess: boolean) {
    this.restoringStorage = true;
    try {
      while (this.pendingStorageState && !this.storageBlocked && !this.destroyed) {
        const state = this.pendingStorageState;
        this.pendingStorageState = undefined;
        try {
          log("[Slide] sync bootstrap storage", JSON.stringify(state));
          await this.slide.setSlideState(state);
        } catch (error) {
          // Permit the same snapshot to be retried on a later storage update.
          if (!this.pendingStorageState) this.storageSnapshotKey = undefined;
          logger.error("[Slide] bootstrap storage sync failed", this.context.appId, error);
          // Activation must fail if the recreated Player cannot apply the
          // latest snapshot. Startup still allows a later live signal to heal it.
          if (requireSuccess) throw error;
        }
      }
    } finally {
      this.restoringStorage = false;
      this.flushSyncEvents();
    }
  }

  private flushSyncEvents() {
    if (
      this.restoringStorage ||
      this.storageBlocked ||
      this.lifecyclePending ||
      this.flushingSyncEvents ||
      this.destroyed
    )
      return;
    this.flushingSyncEvents = true;
    try {
      if (this.pendingFrozenSyncBatch) {
        this.pendingFrozenSyncBatch = false;
        const receiveBatch = (
          this.slide as Slide & {
            receiveSyncEvents?: (events: SyncEvent[], options: { coalesceMedia: boolean }) => void;
          }
        ).receiveSyncEvents;
        if (typeof receiveBatch === "function" && this.pendingSyncEvents.length) {
          const events = this.pendingSyncEvents.splice(0);
          try {
            receiveBatch.call(this.slide, events, { coalesceMedia: true });
          } catch (error) {
            logger.error("[Slide] recovery sync receive failed", this.context.appId, error);
          }
        }
      }
      while (
        this.pendingSyncEvents.length &&
        !this.storageBlocked &&
        !this.lifecyclePending &&
        !this.destroyed
      ) {
        const event = this.pendingSyncEvents.shift();
        if (!event) break;
        try {
          this.slide.emit(SLIDE_EVENTS.syncReceive, event);
        } catch (error) {
          logger.error("[Slide] sync receive failed", this.context.appId, error);
        }
      }
    } finally {
      this.flushingSyncEvents = false;
    }
  }

  protected onStateChange = (state: SlideState, origin?: EventOrigin) => {
    if (isOwnWritableEvent(this.context, origin)) {
      verbose("[Slide] state change", JSON.stringify(state, null, 2));
      this.context.storage.setState({ state });
    }
  };

  private applyInitialSharedMediaVolume(force = false): void {
    if (!this.sharedMediaVolumeEnabled || !this.slide || this.destroyed) return;
    const { taskId, url } = this.slide.slideState;
    const attributes = this.context.storage.state;
    const current = readSharedMediaVolume(attributes.sharedMediaVolume, taskId, url);
    const key =
      current === undefined
        ? undefined
        : JSON.stringify([taskId, url, attributes.sharedMediaVolume?.changeId, current]);
    if (!force && (key === undefined || key === this.appliedSharedVolumeKey)) return;
    this.appliedSharedVolumeKey = key;
    const legacy = attributes.state;
    const fallback =
      legacy && legacy.taskId === taskId && legacy.url === url && isMediaVolume(legacy.mediaVolume)
        ? legacy.mediaVolume
        : 0.5;
    // No stateChange/broadcast: applying the room authority never writes a snapshot.
    this.slide.applySharedMediaVolume(current ?? fallback);
  }

  protected pollCount = 0;
  protected pollReadyState = () => {
    if (this.ready) {
      if (this.isLazySetupMode()) {
        void this.reconcileActivity().catch(() => undefined);
        return;
      }
      if (this._toFreeze === 1) {
        void this.freeze().catch(error =>
          logger.error("[Slide] deferred freeze failed", this.context.appId, error)
        );
      } else if (this._toFreeze === -1) {
        void this.unfreeze().catch(error =>
          logger.error("[Slide] deferred unfreeze failed", this.context.appId, error)
        );
      }
    } else if (this.pollCount < MaxPollCount) {
      this.pollCount++;
      setTimeout(this.pollReadyState, 500);
    } else {
      this.pollCount = 0;
      log("[Slide] init timeout");
    }
  };

  // cache `slideCount`, because once the slide is frozen,
  // the `slideCount` will be 0
  protected _pageCount = 0;
  public get pageCount() {
    if (this._pageCount > 0) return this._pageCount;
    this._pageCount = this.slide.slideCount;
    return this._pageCount;
  }

  public get page() {
    return this.slide.slideState.currentSlideIndex;
  }

  protected createSlide(anchor: HTMLDivElement, defaults: Partial<ISlideConfig> = {}) {
    const options = (this.context.getAppOptions() || {}) as AppOptions;
    const attribute = this.context.storage.state;
    const { onResourceMaxRetries } = options;
    const slide = new Slide({
      anchor,
      interactive: true,
      mode: "interactive",
      // WhiteLogger records joinRoom's uid as suid. Keep the customer's exact value.
      clientId: this.room?.uid,
      syncEventQueuePolicy: options.syncEventQueuePolicy ?? "fifo",
      enableSharedMediaVolume: this.sharedMediaVolumeEnabled,
      getSharedMediaVolume: this.sharedMediaVolumeEnabled
        ? (taskId, url) =>
            readSharedMediaVolume(this.context.storage.state.sharedMediaVolume, taskId, url)
        : undefined,
      controller: false,
      enableGlobalClick: options.enableGlobalClick ?? true,
      disableClickDebounce: options.disableClickDebounce,
      renderOptions: {
        minFPS: options.minFPS || 25,
        maxFPS: options.maxFPS || 30,
        autoFPS: options.autoFPS ?? true,
        autoResolution: options.autoResolution ?? true,
        resolution: options.resolution,
        transactionBgColor: options.bgColor || cachedGetBgColor(anchor),
        maxResolutionLevel: options.maxResolutionLevel,
        forceCanvas: options.forceCanvas,
        enableNvidiaDetect: options.enableNvidiaDetect,
        transitionResolutionLevel: options.transitionResolutionLevel,
        antialias: options.antialias,
        onDemandRendering: options.onDemandRendering,
        onDemandAnimationWaiting: options.onDemandAnimationWaiting,
        onDemandMediaWaiting: options.onDemandMediaWaiting,
        localGifMaxCompressedBytes: options.localGifMaxCompressedBytes,
        localGifMaxWorkingSetBytes: options.localGifMaxWorkingSetBytes,
        playGifOnlyWhenVisible: options.playGifOnlyWhenVisible,
      },
      fixedFrameSize: options.fixedFrameSize,
      resize: options.resize,
      loaderDelegate: options.loaderDelegate,
      navigatorDelegate: options.navigatorDelegate,
      urlInterrupter: options.urlInterrupter,
      resourceTimeout: options.resourceTimeout,
      rtcAudio: options.rtcAudio,
      enableWebAudio: options.enableWebAudio,
      enableAutoForward: options.enableAutoForward,
      useLocalCache: options.useLocalCache,
      logger: {
        ...options.logger,
        error: (message, ...details) => {
          logger.error(message, ...details);
          if (options.logger !== logger.roomLogger) {
            try {
              options.logger?.error?.(message, ...details);
            } catch {
              // Keep the App error even if a custom logger fails.
            }
          }
        },
        warn: (message, ...details) => {
          logger.warn(message, ...details);
          if (options.logger !== logger.roomLogger) {
            try {
              options.logger?.warn?.(message, ...details);
            } catch {
              // Keep the App warning even if a custom logger fails.
            }
          }
        },
      },
      enableTracking: options.enableTracking,
      whiteTracker: defaults.whiteTracker,
      timestamp: this.timestamp,
      customLinks: attribute.customLinks,
      skipActionWhenFrozen: options.skipActionWhenFrozen ?? true,
      resourceMaxRetries: options.resourceMaxRetries,
      onResourceMaxRetries: onResourceMaxRetries
        ? (url, error, info) => {
            onResourceMaxRetries(url, error, { ...info, appId: this.context.appId });
          }
        : undefined,
      // Slide 内部 ResizeObserver 关掉，改由 app-slide 的 observer + boxSizeChange 一起驱动
      disableFrameResizeObserver: true,
    });
    if (import.meta.env.DEV) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).slide = slide;
    }
    return slide;
  }

  private gifCallbacksStopped = false;
  /** Fence notifications synchronously; existing queued resource cleanup is unchanged. */
  public stopGifCallbacks(): void {
    this.gifCallbacksStopped = true;
  }

  protected destroyed = false;
  protected destroyPromise?: Promise<void>;
  private resolveDestroyedSignal!: () => void;
  private readonly destroyedSignal = new Promise<void>(resolve => {
    this.resolveDestroyedSignal = resolve;
  });

  public destroy(): Promise<void> {
    this.stopStorageSync();
    this.pendingStorageState = undefined;
    this.pendingSyncEvents = [];
    this.sideEffect.flushAll();
    if (!this.destroyed) {
      log("[Slide] destroy slide (once)");
      this.destroyed = true;
      this.destroyPromise = enqueueSlideWebGLTransition(
        () =>
          new Promise<void>((resolve, reject) => {
            try {
              const result = (
                this.slide.destroy as (
                  onPlayerDestroyed?: () => void,
                  onError?: (error: unknown) => void
                ) => void | Promise<void>
              ).call(
                this.slide,
                () => {
                  resolve();
                },
                reject
              );
              if (result) void result.then(resolve, reject);
            } catch (error) {
              reject(error);
            }
          }),
        true,
        `destroy:${this.context.appId}`
      );
      this.resolveDestroyedSignal();
    }
    return this.destroyPromise ?? Promise.resolve();
  }

  public timestamp = () => {
    if (this.room && this.room.calibrationTimestamp) {
      return this.room.calibrationTimestamp;
    } else if (this.player) {
      return this.player.beginTimestamp + this.player.progressTime;
    } else {
      return Date.now();
    }
  };

  public isFrozen = false;
  private resourceStateUnknown = false;
  private unfreezeResourceFailed = false;
  private unfreezeRecovery?: { promise: Promise<void>; cancel: () => void };
  private managedActivity = false;
  protected _toFreeze: -1 | 0 | 1 = 0; // -1: unfreeze, 0: no change, 1: freeze

  public setFocusedState = (focused: boolean): Promise<void> => {
    this.focused = focused;
    return this.reconcileActivity();
  };

  private resourceTransition = createFocusTransitionQueue(
    undefined,
    async active => {
      if (this.destroyed) return;
      // A queued release can become stale before the engine starts it.
      if (active && this.shouldBeActive()) await this.unfreeze();
      else await this.freeze();
    },
    error => logger.error("[Slide] resource transition failed", this.context.appId, error)
  );

  private shouldBeActive = (): boolean => {
    const wm = this.context.getWindowManager() as any;
    const host = (this.context as any).getRuntimeActivity?.();
    const lazy = this.isLazySetupMode();
    // New hosts own one activity snapshot. Mixing it with the delayed UI
    // boxState can acknowledge "frozen" while the host expects activation.
    // Old hosts retain the original local/Attribute checks.
    const minimized =
      lazy && host
        ? !host.active
        : wm?.boxState === "minimized" ||
          wm?.attributes?.minimized === true ||
          this.context.getBoxStatus() === "minimized";
    return (
      shouldSlideRuntimeBeActive(
        !lazy || this.focused,
        document.visibilityState !== "hidden",
        minimized
      ) &&
      (!lazy || host?.active !== false)
    );
  };

  public reconcileActivity = (force = false): Promise<void> => {
    if (this.destroyed) return Promise.resolve();
    if (this.isLazySetupMode()) this.managedActivity = true;
    if (!this.managedActivity) return Promise.resolve();
    this.visible = document.visibilityState !== "hidden";
    return this.resourceTransition(this.shouldBeActive(), force);
  };

  // Direct callers and host activity notifications share the same lifecycle queue.
  // Block snapshot/event delivery immediately, including while waiting for WebGL.
  private enqueueLifecycle(run: () => Promise<void>): Promise<void> {
    this.lifecyclePending++;
    if (this.ready && this.invisibleBehavior === "frozen") this.storageBlocked = true;
    const task = this.lifecycleTask.then(async () => {
      if (this.destroyed) return;
      if (this.ready && this.invisibleBehavior === "frozen") {
        this.storageBlocked = true;
        // Wait for settlement without inheriting a previous activation failure;
        // the next lifecycle operation is how the host retries that failure.
        await Promise.race([this.storageRestoreTask?.catch(noop), this.destroyedSignal]);
        if (this.destroyed) return;
      }
      await run();
    });
    this.lifecycleTask = task.catch(noop);
    return task.finally(() => {
      this.lifecyclePending--;
      if (
        !this.lifecyclePending &&
        !this.destroyed &&
        !this.resourceStateUnknown &&
        (this.invisibleBehavior !== "frozen" || !this.isFrozen) &&
        (!this.isLazySetupMode() || this.shouldBeActive())
      ) {
        this.storageBlocked = false;
        this.startStorageRestore();
        this.flushSyncEvents();
      }
    });
  }

  public freeze = (): Promise<void> => this.enqueueLifecycle(this.freezeRuntime);

  private freezeRuntime = async (): Promise<void> => {
    const previousIsFrozen = this.isFrozen;
    const previousToFreeze = this._toFreeze;
    this.isFrozen = true;
    try {
      if (this.ready) {
        log("[Slide] freeze", this.context.appId);
        if (this.invisibleBehavior === "frozen") {
          await enqueueSlideWebGLTransition(
            () => {
              if (this.destroyed) return Promise.resolve();
              const destroyed = new Promise<void>((resolve, reject) => {
                const result = (
                  this.slide.frozen as (
                    onPlayerDestroyed?: () => void,
                    onError?: (error: unknown) => void
                  ) => void | Promise<void>
                ).call(
                  this.slide,
                  () => {
                    resolve();
                  },
                  reject
                );
                if (result) void result.then(resolve, reject);
              });
              return Promise.race([destroyed, this.destroyedSignal]);
            },
            false,
            `freeze:${this.context.appId}`
          );
        } else {
          this.slide.pause();
        }
      } else {
        this._toFreeze = 1;
      }
      this.resourceStateUnknown = false;
      this.unfreezeResourceFailed = false;
    } catch (error) {
      this.resourceStateUnknown = true;
      this.isFrozen = previousIsFrozen;
      this._toFreeze = previousToFreeze;
      throw error;
    }
  };

  public unfreeze = (): Promise<void> => this.enqueueLifecycle(this.unfreezeRuntime);

  public invalidateSyncRecovery(): void {
    this.unfreezeRecovery?.cancel();
    this.slide.invalidateSyncRecovery();
  }

  public recoverSlideSync(): Promise<void> {
    if (this.unfreezeRecovery) return this.unfreezeRecovery.promise;
    if (!this.unfreezeResourceFailed) return this.slide.recoverSlideSync();

    let cancelled = false;
    const assertActive = () => {
      if (
        cancelled ||
        this.destroyed ||
        !this.visible ||
        !this.shouldBeActive() ||
        (this.room && this.room.phase !== "connected")
      ) {
        throw Object.assign(new Error("[Slide] unfreeze recovery cancelled"), {
          code: "SLIDE_SYNC_RECOVERY_CANCELLED",
        });
      }
    };
    const promise = this.enqueueLifecycle(async () => {
      assertActive();
      await this.unfreezeRuntime(assertActive);
    })
      .then(assertActive)
      .finally(() => {
        this.unfreezeRecovery = undefined;
      });
    this.unfreezeRecovery = {
      promise,
      cancel: () => {
        cancelled = true;
      },
    };
    return promise;
  }

  private unfreezeRuntime = async (assertRecoveryActive: () => void = noop): Promise<void> => {
    if (!this.visible) return;
    if (!this.isFrozen && this.ready && !this.resourceStateUnknown) return;
    const previousIsFrozen = this.isFrozen;
    const previousToFreeze = this._toFreeze;
    this.isFrozen = false;
    try {
      if (this.ready) {
        log("[Slide] unfreeze", this.context.appId);
        if (this.invisibleBehavior === "frozen") {
          let resolveRestored!: () => void;
          let rejectRestored!: (error: unknown) => void;
          const restored = new Promise<void>((resolve, reject) => {
            resolveRestored = resolve;
            rejectRestored = reject;
          });
          const created = enqueueSlideWebGLTransition(
            () => {
              if (this.destroyed) return Promise.resolve();
              const created = new Promise<void>((resolve, reject) => {
                const result = (
                  this.slide.release as (
                    onRestored?: () => void,
                    onPlayerCreated?: () => void,
                    onError?: (error: unknown) => void,
                    getCurrentState?: () => SlideState | undefined
                  ) => void | Promise<void>
                ).call(
                  this.slide,
                  resolveRestored,
                  () => {
                    resolve();
                  },
                  error => {
                    rejectRestored(error);
                    reject(error);
                  },
                  () => (this.destroyed ? undefined : this.context.storage.state.state || undefined)
                );
                // Published alpha returns a full-restoration Promise; newer
                // engines report player creation and restoration separately.
                if (result)
                  void result.then(
                    () => {
                      resolve();
                      resolveRestored();
                    },
                    error => {
                      reject(error);
                      rejectRestored(error);
                    }
                  );
              });
              return Promise.race([created, this.destroyedSignal]);
            },
            false,
            `release:${this.context.appId}`
          );
          // Only player creation holds the global WebGL queue. Full restoration
          // holds this controller's state queue, not other Apps' resource work.
          await Promise.all([created, Promise.race([restored, this.destroyedSignal])]);
          assertRecoveryActive();
          if (this.destroyed) return;
          if (this.isLazySetupMode() && !this.shouldBeActive()) {
            // The Player exists, but activation did not apply the latest snapshot.
            // A later activation must retry even without an intervening freeze.
            this.resourceStateUnknown = true;
            return;
          }
          this.slide.notifyFrameResize();
          const state = this.context.storage.state.state;
          // Recreated Players need the latest snapshot even if its JSON is unchanged.
          if (state) this.queueStorageState(state, true);
          if (!state && this.unfreezeResourceFailed) {
            // Keep incoming room snapshots queued while retrying the local frozen state.
            try {
              await this.slide.recoverSlideSync();
            } catch (error) {
              // A queued room snapshot can supersede the failed local retry.
              if (!this.pendingStorageState) throw error;
            }
            assertRecoveryActive();
            if (this.destroyed) return;
          }
          this.storageBlocked = false;
          this.startStorageRestore(true);
          await Promise.race([this.storageRestoreTask, this.destroyedSignal]);
          assertRecoveryActive();
          // Only a completed recovery enables batching. A deferred freeze
          // before ready must keep ordinary live delivery on its FIFO path.
          this.pendingFrozenSyncBatch = true;
        } else {
          this.slide.resume();
          this.slide.notifyFrameResize();
        }
      } else {
        this._toFreeze = -1;
      }
      this.resourceStateUnknown = false;
      this.unfreezeResourceFailed = false;
    } catch (error) {
      this.resourceStateUnknown = true;
      if (this.invisibleBehavior === "frozen") {
        this.storageBlocked = true;
        if ((error as { errorType?: string } | null)?.errorType === "RESOURCE_ERROR") {
          this.unfreezeResourceFailed = true;
        }
      }
      this.isFrozen = previousIsFrozen;
      this._toFreeze = previousToFreeze;
      throw error;
    }
  };

  protected bindAppStateChangeEvent = () => {
    try {
      const boxStatus = this.context.getBoxStatus();
      if (boxStatus) {
        const appProxy = this.context.getAppProxy();
        if (appProxy) {
          this.context.emitter.on("boxStatusChange", this.onAppStatusChangeHandler);
        }
      } else {
        const windowManager = this.context.getWindowManager();
        if (windowManager) {
          windowManager.emitter.on("boxStateChange", this.onAppStateChangeHandler);
        }
      }
    } catch (error) {
      log(
        "[Slide] bind app state change event failed, because should update window manager to latest version"
      );
    }
  };

  protected onAppStateChangeHandler = (state: "normal" | "minimized" | "maximized") => {
    if (this.isLazySetupMode() || this.managedActivity) {
      void this.reconcileActivity().catch(() => undefined);
      return;
    }
    if (state === "minimized") {
      log("[Slide] freeze because app state is minimized");
      void this.freeze().catch(error =>
        logger.error("[Slide] minimized freeze failed", this.context.appId, error)
      );
    }
  };

  protected onAppStatusChangeHandler = (payload: {
    appId: string;
    status: "normal" | "minimized" | "maximized";
  }) => {
    const { appId, status } = payload;
    if (appId === this.context.appId && (this.isLazySetupMode() || this.managedActivity)) {
      void this.reconcileActivity().catch(() => undefined);
      return;
    }
    if (appId === this.context.appId && status === "minimized") {
      log("[Slide] freeze because app status is minimized");
      void this.freeze().catch(error =>
        logger.error("[Slide] minimized freeze failed", this.context.appId, error)
      );
    }
  };

  protected getAppStatus = (): "normal" | "minimized" | "maximized" | undefined => {
    try {
      const boxStatus = this.context.getBoxStatus();
      // 如果boxStatus存在, 则使用boxStatus(单独窗口状态)
      if (boxStatus) {
        return boxStatus;
      }
      // 如果boxStatus不存在，则检查boxState是否存在(所有窗口统一状态)
      const windowManager = this.context.getWindowManager();
      const boxstate = windowManager.boxState;
      return boxstate;
    } catch (error) {
      return undefined;
    }
  };

  protected isLazySetupMode = (): boolean => {
    try {
      return (this.context.getWindowManager() as any)?.lazySetupInMaximizedMode === true;
    } catch {
      return false;
    }
  };

  protected onVisibilityChange = async () => {
    try {
      this.visible = document.visibilityState === "visible";
      if (this.isLazySetupMode() || this.managedActivity) {
        await this.reconcileActivity().catch(() => undefined);
        return;
      }
      const appStatus = this.getAppStatus();
      if (!this.visible) {
        this.savedIsFrozen = this.isFrozen;
        log("[Slide] freeze because tab becomes invisible");
        if (!this.isFrozen) await this.freeze();
        return;
      }

      if (appStatus === "minimized") {
        log("[Slide] do nothing because app state is minimized");
        return;
      }
      if (!this.savedIsFrozen) {
        log("[Slide] unfreeze because tab becomes visible", { savedIsFrozen: this.savedIsFrozen });
        await this.unfreeze();
      }
    } catch (error) {
      logger.error("[Slide] visibility transition failed", this.context.appId, error);
    }
  };
}

export class SlideController extends SlideControllerBase {
  public constructor(props: SlideControllerOptions) {
    super(props);
    this.slide = this.createSlide(props.anchor, {
      whiteTracker: getRoomTracker(props.context.getDisplayer()),
    });
    try {
      const { context } = props;
      const registerSlideInstance = context.getAppOptions()?.registerSlideInstance;
      if (registerSlideInstance) {
        this.sideEffect.addDisposer(registerSlideInstance(this.slide.slideId, context.appId));
      }
      this.initialize();
    } catch (error) {
      void this.destroy().catch(cleanupError => {
        logger.error(
          "[Slide] cleanup after initialization failed",
          props.context.appId,
          cleanupError
        );
      });
      throw error;
    }
  }
}
