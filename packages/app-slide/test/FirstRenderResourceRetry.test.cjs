const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { transformSync } = require("esbuild");

const code = transformSync(readFileSync("src/index.ts", "utf8"), {
  loader: "ts",
  format: "cjs",
  define: { "import.meta.env.DEV": "false", __APP_VERSION__: '"test"' },
}).code;

async function testFirstRender(errorType, info) {
  let destroyed = false;
  let preloadCaseReady = false;
  let onDestroy;
  const reports = [];
  const appModule = { exports: {} };
  const noop = () => undefined;
  const renderError = Object.assign(new Error("first page failed"), { errorType });
  const retries = [];
  let recoveryCalls = 0;
  let invalidations = 0;
  const roomListeners = new Map();
  const room = {
    phase: "connected",
    state: { memberState: { currentApplianceName: "clicker" } },
    callbacks: {
      on: (event, callback) => roomListeners.set(event, callback),
      off: (event, callback) => {
        assert.equal(roomListeners.get(event), callback);
        roomListeners.delete(event);
      },
    },
  };
  const recoveryError = Object.assign(new Error("missing synchronization state"), {
    code: "SLIDE_SYNC_RECOVERY_UNAVAILABLE",
  });
  class SlideController {
    constructor(options) {
      this.ready = false;
      this.slide = {
        doRenderSlide: async index => {
          retries.push(index);
        },
        invalidateSyncRecovery: () => {
          invalidations++;
        },
        recoverSlideSync: () => {
          recoveryCalls++;
          return recoveryCalls === 1 ? Promise.resolve() : Promise.reject(recoveryError);
        },
      };
      this.readyPromise = new Promise(resolve => {
        queueMicrotask(() => {
          options.onRenderError(renderError, 1, info);
          if (info?.isPreload) {
            setTimeout(() => {
              this.ready = true;
              preloadCaseReady = true;
              resolve(1);
            }, 150);
          }
        });
      });
    }
    invalidateSyncRecovery() {
      this.slide.invalidateSyncRecovery();
    }
    recoverSlideSync() {
      return this.slide.recoverSlideSync();
    }
  }
  class SlideDocsViewer {
    constructor(options) {
      this.options = options;
    }
    setSyncEventQueuePolicy() {}
    setJustSildeReadonly() {}
    toggleClickThrough() {}
    mount() {
      this.slideController = this.options.mountSlideController({ onReady: noop });
    }
    destroy() {
      destroyed = true;
    }
  }
  const imports = {
    "@netless/slide": { Slide: { usePlugin: noop } },
    "side-effect-manager": require("side-effect-manager"),
    "./SlideController": {
      SlideController,
      enqueueSlideWebGLTransition: async run => run(),
    },
    "./SlideDocsViewer": { SlideDocsViewer },
    "./utils/freezer": {},
    "./utils/logger": {
      log: noop,
      setRoomLogger: noop,
      logger: { setAppContext: noop, setAppController: noop, deleteApp: noop, warn: noop },
    },
    "./style.scss?inline": "",
    "./SlidePreviewer": {},
    "./DocsViewer": {},
  };
  new Function("module", "exports", "require", "window", code)(
    appModule,
    appModule.exports,
    name => {
      assert.ok(name in imports, name);
      return imports[name];
    },
    globalThis
  );
  const context = {
    appId: "test-app",
    storage: { state: { taskId: "fixture" } },
    getIsWritable: () => false,
    getView: () => ({}),
    getWindowManager: () => ({ lazySetupInMaximizedMode: true }),
    getBox: () => ({ mountStyles: noop, $content: { dataset: {} } }),
    getInitScenePath: () => "/fixture",
    getAppOptions: () => ({
      setupReadyTimeout: 50,
      onRenderError: (...args) => reports.push(args),
    }),
    getRoom: () => room,
    dispatchAppEvent: noop,
    mountView: noop,
    waitForActualSetupReady: true,
    emitter: {
      on: (event, callback) => {
        if (event === "destroy") onDestroy = callback;
        return noop;
      },
    },
  };
  const setup = appModule.exports.default.setup(context);
  if (errorType === "RESOURCE_ERROR") {
    const result = await setup;
    assert.equal(destroyed, false);
    if (info?.isPreload) {
      assert.equal(
        preloadCaseReady,
        true,
        "preload error must not finish setup before the first render"
      );
    } else {
      await result.slide().doRenderSlide(1);
      assert.deepEqual(retries, [1]);
    }
    await result.recoverSlideSync();
    await assert.rejects(result.recoverSlideSync(), error => error === recoveryError);
    room.phase = "reconnecting";
    roomListeners.get("onPhaseChanged")(room.phase);
    assert.equal(invalidations, 1);
    await assert.rejects(result.recoverSlideSync(), { code: "SLIDE_SYNC_RECOVERY_UNAVAILABLE" });
    room.phase = "connected";
    roomListeners.get("onPhaseChanged")(room.phase);
    assert.equal(invalidations, 1);
    await onDestroy();
    assert.equal(roomListeners.size, 0);
    await assert.rejects(result.recoverSlideSync(), { code: "SLIDE_SYNC_RECOVERY_CANCELLED" });
    assert.equal(recoveryCalls, 2);
  } else {
    await assert.rejects(setup, /first render failed before ready/);
  }
  assert.deepEqual(reports, [info ? [renderError, 1, info] : [renderError, 1]]);
  assert.equal(destroyed, true);
}

(async () => {
  await testFirstRender("RESOURCE_ERROR");
  await testFirstRender("RUNTIME_ERROR");
  await testFirstRender("RESOURCE_ERROR", { isPreload: true });
  console.log("app-slide first render resource recovery passed");
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
