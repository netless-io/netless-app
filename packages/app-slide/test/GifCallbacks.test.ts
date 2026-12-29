import assert from "node:assert/strict";
import type { AppOptions } from "../src";

const noop = () => undefined;
Object.assign(globalThis, {
  window: { addEventListener: noop, removeEventListener: noop },
  document: { visibilityState: "visible", addEventListener: noop, removeEventListener: noop },
});
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SlideController } = require("../src/SlideController");

async function main() {
  const events: unknown[][] = [];
  const options: AppOptions = {
    playGifOnlyWhenVisible: true,
    onGifStateChange(event, appId) {
      events.push(["show", event, appId]);
    },
    onGifLoopEnd(event, appId) {
      events.push(["loop", event, appId]);
    },
  };
  const context = {
    appId: "gif-app",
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
  const controller = new Fixture({
    context,
    anchor: {},
    onRenderStart: noop,
    onRenderEnd: noop,
    onPageChanged: noop,
    onTransitionStart: noop,
    onTransitionEnd: noop,
    onError: noop,
  });
  assert.equal(controller.slide.config.renderOptions.playGifOnlyWhenVisible, true);
  const show = {
    taskId: "fixture",
    pageIndex: 1,
    gifId: "picture-2",
    playId: "visit-1",
    durationMs: 240,
    slideIndex: 1,
    totalLoops: 0,
    stepRunId: null,
    completedLoops: 0,
    visible: true,
    state: "playing",
    reason: "show",
  };
  const loop = { ...show, completedLoops: 1, totalLoops: 0 };
  controller.registerRenderCallbacks();
  controller.slide.emit("gifStateChange", show);
  controller.slide.emit("gifLoopEnd", loop);
  assert.deepEqual(events, [
    ["show", show, "gif-app"],
    ["loop", loop, "gif-app"],
  ]);
  assert.strictEqual(
    events[0][1],
    show,
    "forward the original event without adding wrapper fields"
  );
  controller.stopGifCallbacks();
  controller.slide.emit("gifStateChange", show);
  controller.slide.emit("gifLoopEnd", loop);
  assert.equal(
    events.length,
    2,
    "synchronous fence stops notifications before queued resource cleanup"
  );
  await controller.destroy();
  controller.slide.emit("gifStateChange", show);
  controller.slide.emit("gifLoopEnd", loop);
  assert.equal(events.length, 2, "destroyed app must remove both listeners");
  console.log(
    "GIF callbacks: public option, payload identity, appId, deduplication and disposal passed"
  );
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
