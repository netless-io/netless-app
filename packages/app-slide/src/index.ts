import type { NetlessApp } from "@netless/window-manager";
import type { RoomPhase, RoomState } from "white-web-sdk";
import type {
  GifStateChangeEvent,
  GifLoopEvent,
  ISlideConfig,
  ISlideRenderOptions,
} from "@netless/slide";
import type { MountSlideOptions } from "./SlideDocsViewer";
import type { Attributes, MagixEvents } from "./typings";
import type { AddHooks, FreezableSlide } from "./utils/freezer";

import { Slide } from "@netless/slide";
import { SideEffectManager } from "side-effect-manager";
import {
  DefaultUrl,
  EmptyAttributes,
  syncSceneWithSlide,
  SlideController,
  SlideControllerBase,
  enqueueSlideWebGLTransition,
} from "./SlideController";
import { SlideDocsViewer } from "./SlideDocsViewer";
import { apps, FreezerLength, addHooks, useFreezer } from "./utils/freezer";
import { log, logger, setRoomLogger } from "./utils/logger";
import styles from "./style.scss?inline";

export type { PreviewParams } from "./SlidePreviewer";
export { SlidePreviewer, default as previewSlide } from "./SlidePreviewer";
export { DocsViewer } from "./DocsViewer";

export type { Attributes, AddHooks, FreezableSlide };
export type {
  GifEvent,
  GifStateChangeEvent,
  GifLoopEvent,
  GifStateChangeReason,
  GifPlaybackState,
  GifSnapshotItem,
  GifPlaybackSnapshot,
  GifStepContext,
  GifStepIssue,
} from "@netless/slide";
export {
  Slide,
  SlideController,
  SlideDocsViewer,
  syncSceneWithSlide,
  SideEffectManager,
  SlideControllerBase,
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const usePlugin: (plugin: any) => any = /* @__PURE__ */ Slide.usePlugin.bind(Slide);

export const version = __APP_VERSION__;

const DEFAULT_SLIDE_SETUP_READY_TIMEOUT = 5_000;

export { DefaultUrl, apps, FreezerLength, addHooks, useFreezer, log, logger };

export { setFreezerLength, getFreezerLength, onCreated, onDestroyed } from "./utils/freezer";

export type NavigationButtonMode = "page" | "step";

export interface ResourceRetryInfo {
  /** One-based target page. Null means the failing resource is not tied to a page. */
  pageIndex: number | null;
  /** True when the resource failure did not block an active page render. */
  isPreload: boolean;
  /** Slide instance identifier supplied by the underlying Slide runtime. */
  slideId: string;
  /** WindowManager app identifier for the affected presentation. */
  appId: string;
}

export type SlideRenderError = Error & { errorType?: string };
export type SlideRenderErrorInfo = { isPreload: boolean };

export interface AppOptions
  extends Pick<
      ISlideConfig,
      | "rtcAudio"
      | "enableWebAudio"
      | "enableAutoForward"
      | "useLocalCache"
      | "resourceTimeout"
      | "loaderDelegate"
      | "urlInterrupter"
      | "navigatorDelegate"
      | "fixedFrameSize"
      | "resize"
      | "logger"
      | "enableTracking"
      | "enableGlobalClick"
      | "disableClickDebounce"
      | "skipActionWhenFrozen"
      | "syncEventQueuePolicy"
      | "enableSharedMediaVolume"
    >,
    Pick<
      ISlideRenderOptions,
      | "transitionResolutionLevel"
      | "antialias"
      | "onDemandRendering"
      | "onDemandAnimationWaiting"
      | "onDemandMediaWaiting"
      | "localGifMaxCompressedBytes"
      | "localGifMaxWorkingSetBytes"
      | "playGifOnlyWhenVisible"
    > {
  /** show debug controller */
  debug?: boolean;
  /** scale */
  resolution?: number;
  /** background color for slide animations */
  bgColor?: string;
  /** minimal fps @default 25 */
  minFPS?: number;
  /** maximal fps @default 30 */
  maxFPS?: number;
  /** automatically decrease fps @default true */
  autoFPS?: boolean;
  /** whether to re-scale automatically @default true */
  autoResolution?: boolean;
  /** 0~4, default: 3 */
  maxResolutionLevel?: number;
  /** use canvas2d mode, downside: some 3d effects are lost */
  forceCanvas?: boolean;
  /** fix windows 11 nvidia rendering bug, downside: render next page slows down */
  enableNvidiaDetect?: boolean;
  /** Notifies when this client begins rendering a one-based page. */
  onRenderStart?: (pageIndex: number, appId: string) => void;
  /** Notifies when this client successfully renders a one-based page. */
  onRenderEnd?: (pageIndex: number, appId: string) => void;
  /** Actual GIF lifecycle changes; always available. */
  onGifStateChange?: (event: GifStateChangeEvent, appId: string) => void;
  /** Every completed loop of this GIF cycle; always available. */
  onGifLoopEnd?: (event: GifLoopEvent, appId: string) => void;
  /** @internal Registers the Slide instance with the host before its first render. */
  registerSlideInstance?: (slideId: string, appId: string) => () => void;
  /** custom error handler */
  onRenderError?: (error: SlideRenderError, pageIndex: number, info?: SlideRenderErrorInfo) => void;
  /** whether to show an overlay of error message @default: true */
  showRenderError?: boolean;
  /** Specify the behavior after hiding the slide; Freeze will destroy the slide and replace it with a snapshot, while Pause simply pauses the slide @default: 'frozen' */
  invisibleBehavior?: "frozen" | "pause";
  /** just readonly, no operate silder */
  justSildeReadonly?: boolean;
  /** enable arrow-key navigation @default true */
  enableHotKey?: boolean;
  /** footer navigation button behavior @default 'page' */
  navigationButtonMode?: NavigationButtonMode;
  enableScale?: boolean;
  resourceMaxRetries?: number;
  onResourceMaxRetries?: (url: string, error: Error, info: ResourceRetryInfo) => void;
  /**
   * First-render warning threshold in ms. Default: 5_000. New lazy hosts
   * continue awaiting real readiness; legacy/eager hosts resolve on timeout.
   */
  setupReadyTimeout?: number;
}

export interface ILogger {
  info?(msg: string): void;
  error?(msg: string): void;
  warn?(msg: string): void;
}

export interface AppResult {
  viewer: () => SlideDocsViewer | null;
  controller: () => SlideController | null | undefined;
  slide: () => Slide | undefined;
  /** Restore this presentation to the current synchronized page and replay pending operations. */
  recoverSlideSync: () => Promise<void>;
  position: () => [page: number, pageCount: number] | undefined;
  nextStep: () => boolean;
  prevStep: () => boolean;
  nextPage: () => boolean;
  prevPage: () => boolean;
  jumpToPage: (page: number) => boolean;
  setSildeReadonly: (bol: boolean) => void;
  setSyncEventQueuePolicy: (policy: NonNullable<ISlideConfig["syncEventQueuePolicy"]>) => void;
  onScaleChanged: (cb: (scale: number) => void) => () => void;
  scaleView: (to: number) => void;
  getViewScale: () => number | undefined;
  translateView: (offsetX: number, offsetY: number) => void;
  onPptMediaPermissionRequest: (callback: () => void) => () => void;
  playPptMedia: () => void;
}

const SlideApp: NetlessApp<Attributes, MagixEvents, AppOptions, AppResult> = {
  kind: "Slide",
  setup(context) {
    setRoomLogger(context);
    console.log("[Slide] setup @ " + version);

    if (context.getIsWritable()) {
      context.storage.ensureState(EmptyAttributes);
    }

    if (!context.storage.state.taskId) {
      throw new Error("[Slide] no taskId");
    }

    const view = context.getView();
    if (!view) {
      throw new Error("[Slide] no view, please set scenePath on addApp()");
    }
    view.disableCameraTransform = true;
    const isLazySetupMode = (): boolean =>
      (context.getWindowManager() as any)?.lazySetupInMaximizedMode === true;

    const box = context.getBox();
    box.mountStyles(styles);
    try {
      box.$content.dataset.appSlideVersion = version;
    } catch {
      // ignore
    }

    // must exist because of view
    const baseScenePath = context.getInitScenePath() as string;

    let docsViewer: SlideDocsViewer | null = null;
    // Serial setup queue support: capture the controller so setup() can await
    // its first render before WindowManager starts the next app's setup.
    let slideControllerRef: SlideController | null | undefined;
    let firstRenderFailed = false;
    let firstRenderResourceFailed = false;

    const onPageChanged = (page: number) => {
      if (docsViewer && docsViewer.slideController) {
        log("[Slide] page to", page);
        docsViewer.viewer.setPageIndex(page - 1);
        docsViewer.viewer.setPaused();
        docsViewer.onPageChanged();
        const length = docsViewer.viewer.pages.length;
        if (length > 0) {
          context.dispatchAppEvent("pageStateChange", { index: page - 1, length });
        }
      }
    };

    const mountSlideController = (options: MountSlideOptions): SlideController => {
      const appOptions = (context.getAppOptions() || {}) as AppOptions;

      const slideController = new SlideController({
        context,
        ...options,
        onPageChanged,
        onNavigate: options.onNavigate,
        onRenderError: (error, pageIndex, info) => {
          if (info?.isPreload) {
            appOptions.onRenderError?.(error, pageIndex, info);
            return;
          }
          if (!slideControllerRef?.ready) {
            if (
              error.errorType === "RESOURCE_ERROR" &&
              Number.isInteger(pageIndex) &&
              pageIndex > 0
            ) {
              // Return the existing AppResult so the client can retry on the same Slide.
              firstRenderResourceFailed = true;
            } else {
              firstRenderFailed = true;
            }
          }
          appOptions.onRenderError?.(error, pageIndex);
        },
        showRenderError: appOptions.showRenderError,
        invisibleBehavior: appOptions.invisibleBehavior,
      });
      slideControllerRef = slideController;
      // The legacy addHooks freezer is not awaitable across App instances.
      // Lazy WindowManager mode owns freeze/release ordering through the
      // per-App focus lifecycle instead.
      if (useFreezer && !isLazySetupMode()) apps.set(context.appId, slideController, box);
      logger.setAppController(context.appId, slideController);
      if (import.meta.env.DEV) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as any).slideController = slideController;
      }
      const initializationGeneration = (context as any).initializationGeneration;
      slideController.readyPromise
        .then(() => {
          if (disposed) return;
          context.dispatchAppEvent("roomInitializationProgress", {
            status: "success",
            appGeneration: initializationGeneration,
            ...slideController.initializationReadyTime,
          });
          options.onReady();
        })
        .catch(error => {
          if (!disposed) logger.warn("[Slide] ready callback failed", context.appId, error);
        });
      return slideController;
    };

    docsViewer = new SlideDocsViewer({
      context,
      box,
      view,
      mountSlideController,
      mountWhiteboard: context.mountView.bind(context),
      baseScenePath,
      appId: context.appId,
      urlInterrupter: context.getAppOptions()?.urlInterrupter,
      enableHotKey: context.getAppOptions()?.enableHotKey,
      enableScale: context.getAppOptions()?.enableScale ?? false,
      navigationButtonMode: context.getAppOptions()?.navigationButtonMode,
      onPagesReady: ({ length }) => {
        const index = docsViewer?.viewer.pageIndex || 0;
        context.dispatchAppEvent("pageStateChange", { index, length });
      },
      onNavigate: (page, origin) => {
        log("[Slide] user navigate to", page, origin ? `(${origin})` : "");
      },
    });

    const appOptions = context.getAppOptions();
    docsViewer.setSyncEventQueuePolicy(appOptions?.syncEventQueuePolicy ?? "fifo");
    docsViewer.setJustSildeReadonly(appOptions?.justSildeReadonly ?? false);

    if (import.meta.env.DEV) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as any).slideDoc = docsViewer;
    }

    const room = context.getRoom();
    const sideEffect = new SideEffectManager();

    sideEffect.add(() => {
      logger.setAppContext(context.appId, context);
      logger.enable = context.getAppOptions()?.debug || import.meta.env.DEV;
      logger.level = import.meta.env.DEV ? "verbose" : "debug";
      return () => logger.deleteApp(context.appId);
    });

    if (room) {
      docsViewer.toggleClickThrough(room.state.memberState.currentApplianceName);
      sideEffect.add(() => {
        const onRoomStateChanged = (e: Partial<RoomState>) => {
          if (e.memberState && docsViewer) {
            docsViewer.toggleClickThrough(e.memberState.currentApplianceName);
          }
        };
        const onPhaseChanged = (phase: RoomPhase) => {
          if (phase !== "connected") {
            docsViewer?.slideController?.invalidateSyncRecovery();
          }
        };
        room.callbacks.on("onRoomStateChanged", onRoomStateChanged);
        room.callbacks.on("onPhaseChanged", onPhaseChanged);
        return () => {
          room.callbacks.off("onRoomStateChanged", onRoomStateChanged);
          room.callbacks.off("onPhaseChanged", onPhaseChanged);
        };
      });
    }

    // Blur freeze (same semantics as the Presentation blur thumbnail
    // degradation): while the app is cached and loses focus in a
    // maximized/minimized workspace, freeze the slide (destroy the player,
    // keep a snapshot); on focus, unfreeze. Freezing is skipped in normal
    // mode where several windows are visible side by side. The whole flow is
    // a lazy-mode-only cache optimization: inactive unless the WindowManager
    // runs with lazySetupInMaximizedMode enabled (read dynamically — lazy can
    // be disabled at runtime, e.g. when forceMaximized is cleared).
    sideEffect.add(() =>
      context.emitter.on("focus", (isFocused: boolean) => {
        if (disposed) return;
        const controller = docsViewer?.slideController;
        // Emittery waits for listener return values. Propagate the transition
        // promise so WindowManager commits focus only after resources are
        // frozen/unfrozen and Slide state restoration has completed.
        return controller?.setFocusedState(isFocused);
      })
    );
    sideEffect.add(() =>
      (context.emitter as any).on("runtimeActivity", () => {
        if (!disposed) return docsViewer?.slideController?.reconcileActivity();
      })
    );

    let disposed = false;
    let offDestroy: (() => void) | undefined;
    let teardownPromise: Promise<void> | undefined;
    const teardown = (): Promise<void> => {
      if (teardownPromise) return teardownPromise;
      disposed = true;
      // Store the promise before cleanup can synchronously trigger another teardown.
      teardownPromise = Promise.resolve().then(async () => {
        const removeDestroy = offDestroy;
        offDestroy = undefined;
        removeDestroy?.();
        log("[Slide] destroy", context.appId);
        if (useFreezer) apps.delete(context.appId);
        sideEffect.flushAll();
        if (docsViewer) {
          const viewer = docsViewer;
          docsViewer = null;
          await viewer.destroy();
        }
      });
      return teardownPromise;
    };
    offDestroy = context.emitter.on("destroy", teardown);

    const mounting = enqueueSlideWebGLTransition(
      () => {
        if (!disposed) docsViewer?.mount();
      },
      false,
      `setup:${context.appId}`
    );

    // Resolve once the SlideController finished its first render (renderEnd).
    // New lazy hosts retain the real completion after the warning threshold.
    // Legacy/eager hosts retain timed readiness; disposal/failure rejects below.
    const waitForFirstRender = (timeoutMs: number): Promise<boolean> =>
      new Promise<boolean>(resolve => {
        let settled = false;
        let timedOut = false;
        const settle = (loaded: boolean) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeoutTimer);
          window.clearInterval(pollTimer);
          resolve(loaded);
        };
        const timeoutTimer = window.setTimeout(() => {
          timedOut = true;
          logger.warn("[Slide] first render still pending", context.appId, timeoutMs);
          if (!(context as any).waitForActualSetupReady) settle(false);
        }, timeoutMs);
        // Success path resolves straight from readyPromise (no polling lag);
        // the poll only catches teardown and pre-ready render failures.
        slideControllerRef?.readyPromise.then(
          () => settle(!firstRenderFailed),
          () => {
            firstRenderFailed = true;
            settle(false);
          }
        );
        const pollTimer = window.setInterval(() => {
          if (disposed || firstRenderFailed || firstRenderResourceFailed) settle(false);
          else if (timedOut && !(context as any).waitForActualSetupReady) settle(false);
        }, 100);
      });

    const appResult: AppResult = {
      recoverSlideSync: () => {
        if (disposed) {
          return Promise.reject(
            Object.assign(new Error("[Slide] app disposed"), {
              code: "SLIDE_SYNC_RECOVERY_CANCELLED",
            })
          );
        }
        const controller = docsViewer?.slideController;
        if (!controller?.slide || (room && room.phase !== "connected")) {
          return Promise.reject(
            Object.assign(new Error("[Slide] sync recovery unavailable"), {
              code: "SLIDE_SYNC_RECOVERY_UNAVAILABLE",
            })
          );
        }
        return controller.recoverSlideSync();
      },
      onPptMediaPermissionRequest: callback => {
        const slide = docsViewer?.slideController?.slide;
        return slide?.onPptMediaPermissionRequest(callback) ?? (() => undefined);
      },
      playPptMedia: () => {
        docsViewer?.slideController?.slide.playPptMedia();
      },
      onScaleChanged: (cb: (scale: number) => void) => {
        if (!docsViewer) {
          return () => void 0;
        }
        return docsViewer.resizableContainer.addScaleChangedListener(cb);
      },
      scaleView: (to: number) => {
        const applyScale = Number(to);
        if (!Number.isFinite(applyScale) || applyScale <= 0) return;
        const container = docsViewer?.resizableContainer;
        if (!container || Math.abs(container.getScale() - applyScale) < 0.001) return;

        context.storage.setState({
          slideScale: applyScale,
          translateX: 0.5,
          translateY: 0.5,
        });
        container.handleNormalizeTranslate(0.5, 0.5, {
          triggerScrollBar: true,
          triggerSync: false,
        });
        container.scaleContainer(applyScale);
      },
      getViewScale: () => {
        return docsViewer?.resizableContainer.getScale();
      },
      translateView: (offsetX: number, offsetY: number) => {
        if (docsViewer?.resizableContainer) {
          const container = docsViewer.resizableContainer;
          const parentBounds = context.getBox().$content.getBoundingClientRect();
          const containerBounds = container.container.getBoundingClientRect();

          // 计算当前的最大可滚动像素范围
          const maxScrollX = containerBounds.width - parentBounds.width;
          const maxScrollY = containerBounds.height - parentBounds.height;

          if (maxScrollX > 0 || maxScrollY > 0) {
            // 获取当前标准化位置 (0 ~ 1)
            const currentX = container["translateX"] ?? 0.5;
            const currentY = container["translateY"] ?? 0.5;

            // 将像素偏移转换为标准化偏移
            const normalizedDeltaX = maxScrollX > 0 ? offsetX / maxScrollX : 0;
            const normalizedDeltaY = maxScrollY > 0 ? offsetY / maxScrollY : 0;

            // 计算新的标准化位置
            const newX = Math.max(0, Math.min(1, currentX + normalizedDeltaX));
            const newY = Math.max(0, Math.min(1, currentY + normalizedDeltaY));

            // 存储到 context.storage 实现跨客户端同步
            context.storage.setState({ translateX: newX, translateY: newY });
            container.handleNormalizeTranslate(newX, newY, {
              triggerScrollBar: true,
              triggerSync: false,
            });
          }
        }
      },
      setSildeReadonly: (bol: boolean) => {
        docsViewer?.setJustSildeReadonly(bol);
      },
      setSyncEventQueuePolicy: policy => {
        docsViewer?.setSyncEventQueuePolicy(policy);
      },
      viewer: () => {
        return docsViewer;
      },
      controller: () => {
        return docsViewer?.slideController;
      },
      slide: () => {
        return docsViewer?.slideController?.slide;
      },
      nextStep: () => {
        if (docsViewer && docsViewer.slideController) {
          docsViewer?.slideController?.slide.nextStep();
          return true;
        }
        return false;
      },
      prevStep: () => {
        if (docsViewer && docsViewer.slideController) {
          docsViewer?.slideController?.slide.prevStep();
          return true;
        }
        return false;
      },
      position: () => {
        const controller = docsViewer?.slideController;
        if (controller) {
          return [controller.page, controller.pageCount] as [page: number, pageCount: number];
        }
      },
      nextPage: () => {
        const controller = docsViewer?.slideController;
        if (controller) {
          const { page, pageCount } = controller;
          if (pageCount > 0 && page < pageCount) {
            controller.jumpToPage(page + 1);
            return true;
          }
        }
        return false;
      },
      prevPage: () => {
        const controller = docsViewer?.slideController;
        if (controller) {
          const { page, pageCount } = controller;
          if (pageCount > 0 && page > 1) {
            controller.jumpToPage(page - 1);
            return true;
          }
        }
        return false;
      },
      jumpToPage: (newPage: number) => {
        const controller = docsViewer?.slideController;
        if (controller) {
          const { page, pageCount } = controller;
          if (pageCount > 0 && page > 0 && page <= pageCount) {
            controller.jumpToPage(newPage);
            return true;
          }
        }
        return false;
      },
    };

    const setupReadyTimeout = appOptions?.setupReadyTimeout ?? DEFAULT_SLIDE_SETUP_READY_TIMEOUT;
    return mounting
      .then(() => {
        if (disposed) throw new Error("[Slide] disposed before first render");
        return waitForFirstRender(setupReadyTimeout);
      })
      .then(async () => {
        if (disposed) throw new Error("[Slide] disposed before first render");
        if (firstRenderFailed) {
          throw new Error("[Slide] first render failed before ready");
        }
        if (!firstRenderResourceFailed && !slideControllerRef?.ready) {
          log("[Slide] setup ready wait timed out, slide keeps loading in background");
        }
        return appResult;
      })
      .catch(async error => {
        if (!disposed) await teardown();
        throw error;
      }) as unknown as AppResult;
  },
};

export default SlideApp;
