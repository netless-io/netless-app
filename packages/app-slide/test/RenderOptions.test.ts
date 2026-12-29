import assert from "node:assert/strict";
import type { AppOptions } from "../src";

const noop = () => undefined;
Object.assign(globalThis, {
  window: { addEventListener: noop, removeEventListener: noop },
  document: { visibilityState: "visible", addEventListener: noop, removeEventListener: noop },
});
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SlideController } = require("../src/SlideController");

function createController(options?: AppOptions) {
  const context = {
    appId: "render-options",
    isAddApp: true,
    getAppOptions: () => options,
    getRoom: () => undefined,
    getDisplayer: () => ({}),
    getIsWritable: () => false,
    getWindowManager: () => ({ emitter: { on: noop, off: noop } }),
    getInitScenePath: () => "/deck",
    getBoxStatus: () => undefined,
    storage: { state: {} },
    addMagixEventListener: () => noop,
    emitter: { on: noop, off: noop },
  };
  class Fixture extends SlideController {
    protected kickStart() {
      this.ready = true;
    }
  }
  return new Fixture({
    context,
    anchor: {},
    onRenderStart: noop,
    onRenderEnd: noop,
    onPageChanged: noop,
    onTransitionStart: noop,
    onTransitionEnd: noop,
    onError: noop,
  });
}

async function main() {
  // Exercise the real controller constructor with omitted options, explicit
  // values, and mixed settings; the rendering engine alone is replaced.
  const cases: (AppOptions | undefined)[] = [
    undefined,
    {},
    {
      onDemandRendering: true,
      onDemandAnimationWaiting: true,
      onDemandMediaWaiting: true,
      playGifOnlyWhenVisible: true,
    },
    {
      onDemandRendering: false,
      onDemandAnimationWaiting: false,
      onDemandMediaWaiting: false,
      playGifOnlyWhenVisible: false,
    },
    { onDemandRendering: true, onDemandAnimationWaiting: false },
    { onDemandMediaWaiting: true },
  ];
  for (const options of cases) {
    // Recreated controllers must receive the same options as the first one.
    for (let generation = 0; generation < 2; generation++) {
      const controller = createController(options);
      const renderOptions = controller.slide.config.renderOptions;
      assert.equal(renderOptions.onDemandRendering, options?.onDemandRendering);
      assert.equal(renderOptions.onDemandAnimationWaiting, options?.onDemandAnimationWaiting);
      assert.equal(renderOptions.onDemandMediaWaiting, options?.onDemandMediaWaiting);
      assert.equal(renderOptions.playGifOnlyWhenVisible, options?.playGifOnlyWhenVisible);
      assert.equal(renderOptions.minFPS, 25);
      assert.equal(renderOptions.maxFPS, 30);
      await controller.destroy();
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
