import assert from "node:assert/strict";
import type { AppOptions } from "../src";

const noop = () => undefined;
Object.assign(globalThis, {
  window: { addEventListener: noop, removeEventListener: noop },
  document: { visibilityState: "visible", addEventListener: noop, removeEventListener: noop },
});
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { SlideController } = require("../src/SlideController");

function createFixture(appId: string, events: unknown[][], failSetup = false) {
  const options: AppOptions = {
    registerSlideInstance(slideId, owner) {
      events.push(["register", slideId, owner]);
      return () => events.push(["dispose", slideId, owner]);
    },
    onRenderStart(page, owner) {
      events.push(["start", page, owner]);
      throw new Error("customer callback");
    },
    onRenderEnd(page, owner) {
      events.push(["end", page, owner]);
      throw new Error("customer callback");
    },
  };
  const manager = {
    Logger: { error: noop, warn: noop, debug: noop, info: noop },
    emitter: { on: noop, off: noop },
  };
  const context = {
    appId,
    isAddApp: true,
    getAppOptions: () => options,
    getRoom: () => undefined,
    getDisplayer: () => ({}),
    getIsWritable: () => false,
    getWindowManager: () => manager,
    getInitScenePath: () => "/deck",
    getBoxStatus: () => undefined,
    storage: { state: {} },
    addMagixEventListener: () => noop,
    emitter: { on: noop, off: noop },
  };
  class Fixture extends SlideController {
    protected kickStart() {
      if (failSetup) throw new Error("setup failed");
      this.ready = true;
      this.slide.emit("renderStart", 1);
      this.slide.emit("renderEnd", 1);
    }
  }
  return new Fixture({
    context,
    anchor: {},
    onRenderStart: () => events.push(["viewer-start", appId]),
    onRenderEnd: () => events.push(["viewer-end", appId]),
    onPageChanged: noop,
    onTransitionStart: noop,
    onTransitionEnd: noop,
    onError: noop,
  });
}

async function main() {
  const events: unknown[][] = [];
  const first = createFixture("a", events);
  const second = createFixture("b", events);
  const firstId = first.slide.slideId;
  const secondId = second.slide.slideId;
  assert.notEqual(firstId, secondId);
  assert.deepEqual(events, [
    ["register", firstId, "a"],
    ["viewer-start", "a"],
    ["start", 1, "a"],
    ["viewer-end", "a"],
    ["end", 1, "a"],
    ["register", secondId, "b"],
    ["viewer-start", "b"],
    ["start", 1, "b"],
    ["viewer-end", "b"],
    ["end", 1, "b"],
  ]);

  // Re-registration keeps exactly one public observer per event.
  first.registerRenderCallbacks();
  first.slide.emit("renderStart", 2);
  assert.deepEqual(events.slice(-2), [
    ["viewer-start", "a"],
    ["start", 2, "a"],
  ]);
  await first.destroy();
  assert.deepEqual(events.at(-1), ["dispose", firstId, "a"]);
  first.slide.emit("renderEnd", 2);
  assert.deepEqual(events.at(-1), ["dispose", firstId, "a"]);
  second.slide.emit("renderEnd", 3);
  assert.deepEqual(events.at(-1), ["end", 3, "b"]);
  await second.destroy();

  const failed: unknown[][] = [];
  assert.throws(() => createFixture("failed", failed, true), /setup failed/);
  assert.equal(failed[0][0], "register");
  assert.deepEqual(failed[1], ["dispose", failed[0][1], "failed"]);
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
