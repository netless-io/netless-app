/* eslint-disable @typescript-eslint/no-var-requires -- Install browser globals before loading the controller. */
import assert from "node:assert/strict";

const noop = () => undefined;
(globalThis as any).window = { addEventListener: noop, removeEventListener: noop };
(globalThis as any).document = {
  visibilityState: "visible",
  addEventListener: noop,
  removeEventListener: noop,
};
const { SlideControllerBase, EmptyAttributes } = require("../src/SlideController");

const tick = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
const snapshot = (page: number) => ({ currentSlideIndex: page, mediaState: { marker: page } });

function fixture(initial: any = snapshot(2), isAddApp = false) {
  const restores: { state: any; done: ReturnType<typeof deferred> }[] = [];
  const received: any[] = [];
  const writes: any[] = [];
  const errors: unknown[] = [];
  const lifecycle: string[] = [];
  const storageListeners = new Set<() => void>();
  let receive!: (event: any) => void;
  let writable = false;
  let activeRestores = 0;
  let maxActiveRestores = 0;
  const room = {
    uid: "reader",
    observerId: 22,
    phase: "connected",
    logger: { info: noop, debug: noop, warn: noop, error: (...args: any[]) => errors.push(args) },
  };
  const storage = {
    state: { ...EmptyAttributes, taskId: "task", state: initial },
    ensureState: noop,
    setState: (state: any) => writes.push(state),
    addStateChangedListener: (listener: () => void) => {
      storageListeners.add(listener);
      return () => storageListeners.delete(listener);
    },
  };
  const context = {
    appId: "app",
    isAddApp,
    getRoom: () => room,
    getDisplayer: () => room,
    getIsWritable: () => writable,
    getAppOptions: () => ({ bgColor: "#fff" }),
    getWindowManager: () => ({ Logger: room.logger, emitter: { on: noop, off: noop } }),
    getBoxStatus: () => undefined,
    getInitScenePath: () => undefined,
    emitter: { off: noop },
    storage,
    addMagixEventListener: (_name: string, listener: (event: any) => void) => {
      receive = listener;
      return noop;
    },
    dispatchMagixEvent: (name: string, payload: any) => writes.push({ name, payload }),
  };
  class Controller extends SlideControllerBase {
    constructor() {
      super({
        context,
        onRenderStart: noop,
        onRenderEnd: noop,
        onPageChanged: noop,
        onTransitionStart: noop,
        onTransitionEnd: noop,
        onError: noop,
      });
      this.slide = this.createSlide({});
      this.slide.setResource = noop;
      this.slide.setResourceList = noop;
      this.slide.doRenderSlide = async () => undefined;
      this.slide.renderSlide = noop;
      this.slide.setSlideState = async (state: any) => {
        activeRestores++;
        maxActiveRestores = Math.max(maxActiveRestores, activeRestores);
        const done = deferred();
        restores.push({ state, done });
        try {
          await done.promise;
          this.slide.slideState = state;
        } finally {
          activeRestores--;
        }
      };
      this.slide.on("syncReceive", (event: any) => received.push(event));
      this.ready = true;
      this.registerEventListeners();
      this.kickStart();
    }
    protected pollReadyState = noop;
  }
  const c = new Controller();
  return {
    c,
    storage,
    restores,
    received,
    writes,
    errors,
    lifecycle,
    storageListeners,
    maxActiveRestores: () => maxActiveRestores,
    makeWritable: () => {
      writable = true;
    },
    update(state: any) {
      storage.state.state = state;
      for (const listener of storageListeners) listener();
    },
    signal(page: number) {
      receive({
        authorId: 11,
        payload: {
          type: "syncDispatch",
          payload: { type: "renderSlide", index: page, clientId: "writer", authorId: 99 },
        },
      });
    },
    unrelatedSignal() {
      receive({ payload: { type: "unrelated" } });
    },
    installLifecycle(style: "promise" | "callback" = "callback") {
      c.slide.notifyFrameResize = noop;
      c.slide.frozen = async () => {
        lifecycle.push("frozen");
      };
      c.slide.release = (
        onRestored: () => void,
        onCreated: () => void,
        onError: (error: unknown) => void
      ) => {
        lifecycle.push("release");
        onCreated?.();
        // Model the engine's own asynchronous frozen-state restoration.
        const restoring = c.slide.setSlideState(snapshot(1));
        if (style === "promise") return restoring;
        void restoring.then(onRestored, onError);
      };
    },
  };
}

async function main() {
  {
    const f = fixture();
    assert.equal(f.storageListeners.size, 1);
    f.c.slide.emit("renderEnd", 2);
    f.restores[0].done.resolve();
    await tick();
    f.unrelatedSignal();
    f.update(snapshot(3));
    assert.deepEqual(
      f.restores.map(r => r.state.currentSlideIndex),
      [2, 3]
    );
    assert.equal(f.storageListeners.size, 1, "renderEnd/ready and a snapshot do not stop intake");
    f.restores[1].done.resolve();
    await tick();
    assert.equal(f.c.page, 3, "a missed startup signal is recovered by late storage");
    f.storage.state.slideScale = 2;
    f.update(snapshot(3));
    assert.equal(f.restores.length, 2, "equal snapshots and unrelated attributes are ignored");
    assert.deepEqual(f.writes, [], "snapshot recovery never writes shared state or signals");
    await f.c.destroy();
    assert.equal(f.storageListeners.size, 0);
  }
  {
    const f = fixture();
    f.update(snapshot(3));
    const latest = snapshot(4);
    f.update(latest);
    latest.mediaState.marker = 99;
    assert.equal(f.restores.length, 1, "pending snapshots wait for the initial restore");
    f.signal(5);
    assert.equal(f.storageListeners.size, 0, "first Slide signal immediately removes listener");
    f.update(snapshot(6));
    f.signal(7);
    assert.deepEqual(f.received, [], "live signals wait for accepted snapshot restores");
    f.restores[0].done.resolve();
    await tick();
    assert.deepEqual(
      f.restores.map(r => r.state.currentSlideIndex),
      [2, 4]
    );
    assert.equal(f.restores[1].state.mediaState.marker, 4, "pending snapshots are copied");
    assert.equal(f.maxActiveRestores(), 1, "setSlideState calls never overlap");
    f.restores[1].done.resolve();
    await tick();
    assert.deepEqual(
      f.received.map(e => e.index),
      [5, 7]
    );
    assert.equal(f.received[0].clientId, "writer");
    assert.equal(f.received[0].authorId, 11, "buffered signals retain transport authorship");
    f.update(snapshot(8));
    f.signal(9);
    assert.equal(f.restores.length, 2, "storage never overrides live signals after handoff");
    assert.deepEqual(
      f.received.map(e => e.index),
      [5, 7, 9]
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.signal(3);
    let reentered = false;
    f.c.slide.on("syncReceive", () => {
      if (!reentered) {
        reentered = true;
        f.signal(5);
      }
    });
    f.signal(4);
    f.restores[0].done.resolve();
    await tick();
    assert.deepEqual(
      f.received.map(e => e.index),
      [3, 4, 5],
      "reentrant delivery preserves FIFO"
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.restores[0].done.reject(new Error("restore failed"));
    await tick();
    assert.equal(f.errors.length, 1, "restore rejection is observed");
    f.update(snapshot(2));
    assert.equal(f.restores.length, 2, "a failed snapshot can be retried");
    f.signal(3);
    f.restores[1].done.reject(new Error("retry failed"));
    await tick();
    assert.deepEqual(
      f.received.map(e => e.index),
      [3],
      "restore failure cannot block live signals"
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.update(snapshot(3));
    f.signal(4);
    await f.c.destroy();
    f.restores[0].done.resolve();
    await tick();
    assert.equal(f.restores.length, 1, "destroy discards pending snapshots");
    assert.deepEqual(f.received, [], "destroy discards buffered signals");
    f.update(snapshot(5));
    assert.equal(f.storageListeners.size, 0);
  }
  {
    const f = fixture(null);
    assert.equal(f.restores.length, 0);
    f.signal(3);
    assert.deepEqual(
      f.received.map(e => e.index),
      [3],
      "no-snapshot setup receives signals directly"
    );
    f.update(snapshot(2));
    assert.equal(f.restores.length, 0);
    await f.c.destroy();
  }
  {
    const f = fixture(null, true);
    assert.equal(
      f.storageListeners.size,
      0,
      "App creator does not follow other clients' snapshots"
    );
    f.update(snapshot(2));
    assert.equal(f.restores.length, 0);
    f.makeWritable();
    f.signal(3);
    assert.deepEqual(
      f.received.map(e => e.index),
      [3]
    );
    await f.c.destroy();
  }
  for (const style of ["promise", "callback"] as const) {
    const f = fixture();
    f.installLifecycle(style);
    const freezing = f.c.freeze();
    f.update(snapshot(3));
    await tick();
    assert.deepEqual(f.lifecycle, [], "freeze waits for the running bootstrap restore");
    f.restores[0].done.resolve();
    await freezing;
    assert.equal(f.restores.length, 1, "pending storage cannot restore a frozen Player");
    f.update(snapshot(4));
    const unfreezing = f.c.unfreeze();
    await tick();
    assert.deepEqual(f.lifecycle, ["frozen", "release"]);
    assert.deepEqual(
      f.restores.map(r => r.state.currentSlideIndex),
      [2, 1]
    );
    f.signal(5);
    f.update(snapshot(6));
    f.signal(7);
    assert.equal(f.storageListeners.size, 0);
    assert.deepEqual(f.received, [], "creation alone does not release buffered signals");
    f.restores[1].done.resolve();
    await tick();
    assert.deepEqual(
      f.restores.map(r => r.state.currentSlideIndex),
      [2, 1, 6]
    );
    assert.deepEqual(f.received, [], "signals also wait for the latest storage restore");
    f.restores[2].done.resolve();
    await unfreezing;
    assert.equal(f.maxActiveRestores(), 1, `${style}: engine and app restores never overlap`);
    assert.deepEqual(
      f.received.map(e => e.index),
      [5, 7]
    );
    assert.equal(f.received[0].authorId, 11);
    assert.equal(f.received[0].clientId, "writer");
    assert.equal(f.storageListeners.size, 0, "unfreeze never reopens the storage listener");
    assert.deepEqual(f.writes, []);
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    const batches: any[] = [];
    f.c.slide.receiveSyncEvents = (events: any[], options: any) => {
      batches.push({ events, options });
      events.forEach(event => f.c.slide.emit("syncReceive", event));
    };
    await f.c.freeze();
    f.signal(3);
    f.signal(4);
    const unfreezing = f.c.unfreeze();
    await tick();
    assert.deepEqual(batches, [], "creation cannot flush the frozen batch");
    f.restores[1].done.resolve();
    await tick();
    assert.deepEqual(batches, [], "the latest storage restore precedes frozen signals");
    f.restores[2].done.resolve();
    await unfreezing;
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].options, { coalesceMedia: true });
    assert.deepEqual(
      batches[0].events.map((event: any) => event.index),
      [3, 4]
    );
    assert.deepEqual(
      f.received.map(event => event.index),
      [3, 4]
    );
    f.signal(5);
    assert.equal(batches.length, 1, "ordinary live delivery remains the original FIFO path");
    assert.deepEqual(
      f.received.map(event => event.index),
      [3, 4, 5]
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    const batches: any[] = [];
    f.c.slide.receiveSyncEvents = (events: any[]) => {
      batches.push(events);
      events.forEach(event => f.c.slide.emit("syncReceive", event));
    };
    f.c.ready = false;
    await f.c.freeze();
    f.signal(3);
    f.signal(4);
    assert.deepEqual(f.lifecycle, [], "deferred freeze has not destroyed a Player");
    assert.deepEqual(
      batches,
      [],
      "a freeze request before ready must not enable recovery batching"
    );
    assert.deepEqual(
      f.received.map(event => event.index),
      [3, 4]
    );
    f.c.ready = true;
    f.c.slide.frozen = async () => {
      throw new Error("controlled freeze failure");
    };
    await assert.rejects(f.c.freeze(), /controlled freeze failure/);
    f.signal(5);
    assert.deepEqual(
      f.received.map(event => event.index),
      [3, 4],
      "unknown resources retain events until recovery"
    );
    const retry = f.c.unfreeze();
    await tick();
    f.restores[1].done.resolve();
    await tick();
    f.restores[2].done.resolve();
    await retry;
    assert.equal(
      batches.length,
      1,
      "completed recovery after a failed freeze still batches its backlog"
    );
    assert.deepEqual(
      batches[0].map((event: any) => event.index),
      [5]
    );
    assert.deepEqual(
      f.received.map(event => event.index),
      [3, 4, 5]
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    f.signal(3);
    await f.c.freeze();
    f.update(snapshot(2));
    const first = f.c.unfreeze();
    const second = f.c.unfreeze();
    await tick();
    assert.equal(f.lifecycle.filter(e => e === "release").length, 1);
    f.restores[1].done.resolve();
    await tick();
    assert.deepEqual(
      f.restores.map(r => r.state.currentSlideIndex),
      [2, 1, 2],
      "unchanged snapshot is forced after Player recreation"
    );
    f.restores[2].done.resolve();
    await Promise.all([first, second]);
    assert.equal(f.maxActiveRestores(), 1);
    assert.equal(
      f.lifecycle.filter(e => e === "release").length,
      1,
      "direct duplicate unfreeze calls share serialized completion"
    );
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    const releasing = f.c.unfreeze();
    const failure = assert.rejects(releasing, /release failed/);
    await tick();
    f.signal(3);
    f.restores[1].done.reject(new Error("release failed"));
    await failure;
    assert.deepEqual(f.received, [], "failed release keeps signals out of an unknown Player");
    const retry = f.c.unfreeze();
    await tick();
    f.restores[2].done.resolve();
    await tick();
    f.restores[3].done.resolve();
    await retry;
    assert.deepEqual(
      f.received.map(e => e.index),
      [3],
      "retry drains buffered signals"
    );
    assert.equal(f.maxActiveRestores(), 1);
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    const freezing = f.c.freeze();
    await f.c.destroy();
    await freezing;
    assert.deepEqual(f.lifecycle, [], "destroy terminates the wait for a bootstrap restore");
    f.restores[0].done.resolve();
    await tick();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    const releasing = f.c.unfreeze();
    await tick();
    f.signal(3);
    await f.c.destroy();
    await releasing;
    f.restores[1].done.resolve();
    await tick();
    assert.equal(f.restores.length, 2, "destroy never applies the post-release snapshot");
    assert.deepEqual(f.received, []);
  }
  {
    const f = fixture(null);
    f.installLifecycle();
    f.c.ready = false;
    await f.c.freeze();
    f.update(snapshot(2));
    assert.equal(f.restores.length, 1, "a deferred freeze cannot block the first render/readiness");
    f.restores[0].done.resolve();
    await tick();
    f.c.ready = true;
    await f.c.freeze();
    assert.deepEqual(f.lifecycle, ["frozen"]);
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    const releasing = f.c.unfreeze();
    await tick();
    f.restores[1].done.resolve();
    await tick();
    const freezing = f.c.freeze();
    f.update(snapshot(3));
    f.signal(4);
    await tick();
    assert.deepEqual(f.lifecycle, ["frozen", "release"], "refreeze waits for post-release storage");
    f.restores[2].done.resolve();
    await Promise.all([releasing, freezing]);
    assert.deepEqual(f.received, [], "refreeze retains signals for the next activation");
    assert.deepEqual(f.lifecycle, ["frozen", "release", "frozen"]);
    const retry = f.c.unfreeze();
    await tick();
    f.restores[3].done.resolve();
    await tick();
    f.restores[4].done.resolve();
    await retry;
    assert.equal(f.maxActiveRestores(), 1);
    assert.deepEqual(
      f.received.map(e => e.index),
      [4]
    );
    await f.c.destroy();
  }
  for (const interruptWithReconnect of [false, true]) {
    const f = fixture();
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    const releasing = f.c.unfreeze();
    const failure = assert.rejects(releasing, /post-release snapshot failed/);
    await tick();
    f.restores[1].done.resolve();
    await tick();
    f.signal(3);
    f.restores[2].done.reject(
      Object.assign(new Error("post-release snapshot failed"), {
        errorType: "RESOURCE_ERROR",
      })
    );
    await failure;
    f.signal(4);
    assert.deepEqual(
      f.received,
      [],
      "failed post-release storage cannot release queued or new signals"
    );
    f.update(snapshot(4));
    const retry = f.c.recoverSlideSync();
    assert.equal(f.c.recoverSlideSync(), retry, "concurrent clicks join the same recovery");
    await tick();
    f.restores[3].done.resolve();
    await tick();
    assert.equal(f.restores[4].state.currentSlideIndex, 4);
    if (interruptWithReconnect) {
      const cancelled = assert.rejects(retry, { code: "SLIDE_SYNC_RECOVERY_CANCELLED" });
      f.c.slide.invalidateSyncRecovery = noop;
      f.c.invalidateSyncRecovery();
      f.restores[4].done.resolve();
      await cancelled;
      assert.deepEqual(
        f.received,
        [],
        "connection change keeps signals out of the abandoned restore"
      );
    } else {
      f.restores[4].done.resolve();
      await retry;
      assert.deepEqual(
        f.received.map(e => e.index),
        [3, 4]
      );
    }
    assert.equal(f.maxActiveRestores(), 1);
    await f.c.destroy();
  }
  for (const outcome of ["local-success", "local-failure", "snapshot-failure"] as const) {
    const f = fixture(snapshot(4));
    f.installLifecycle();
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    f.update(undefined);
    const resourceError = Object.assign(new Error("frozen snapshot failed"), {
      errorType: "RESOURCE_ERROR",
    });
    const unfreezeFailed = assert.rejects(f.c.unfreeze(), /frozen snapshot failed/);
    await tick();
    f.restores[1].done.reject(resourceError);
    await unfreezeFailed;

    const localRetry = deferred();
    let localRetries = 0;
    f.c.slide.recoverSlideSync = () => {
      localRetries++;
      return localRetry.promise;
    };
    const retry = f.c.recoverSlideSync();
    const snapshotFailed = outcome === "snapshot-failure";
    const result = snapshotFailed ? assert.rejects(retry, /room snapshot failed/) : retry;
    let settled = false;
    const onSettled = () => {
      settled = true;
    };
    void retry.then(onSettled, onSettled);
    await tick();
    f.restores[2].done.resolve();
    await tick();
    assert.equal(localRetries, 1);

    f.update(snapshot(5));
    f.signal(6);
    assert.equal(f.restores.length, 3, "room snapshot waits for the local retry");
    assert.deepEqual(f.received, [], "the page 6 signal waits for recovery");
    if (outcome === "local-failure") {
      localRetry.reject(resourceError);
    } else {
      localRetry.resolve();
    }

    await tick();
    assert.equal(f.restores[3].state.currentSlideIndex, 5);
    assert.equal(settled, false, "recovery waits for the room snapshot to finish");
    assert.deepEqual(f.received, [], "live signals still wait while page 5 is loading");
    if (snapshotFailed) {
      f.restores[3].done.reject(
        Object.assign(new Error("room snapshot failed"), { errorType: "RESOURCE_ERROR" })
      );
    } else {
      f.restores[3].done.resolve();
    }
    await result;
    assert.deepEqual(
      f.received.map(e => e.index),
      snapshotFailed ? [] : [6]
    );
    assert.deepEqual(f.writes, [], "recovery is local to the student");
    await f.c.destroy();
  }
  {
    const f = fixture();
    f.installLifecycle();
    let active = true;
    f.c.context.getWindowManager = () => ({ lazySetupInMaximizedMode: true });
    f.c.context.getRuntimeActivity = () => ({ active });
    f.restores[0].done.resolve();
    await tick();
    await f.c.freeze();
    const releasing = f.c.unfreeze();
    await tick();
    active = false;
    f.signal(3);
    f.update(snapshot(3));
    f.restores[1].done.resolve();
    await releasing;
    assert.deepEqual(f.received, [], "inactive host retains signals");
    assert.equal(f.restores.length, 2, "inactive host skips post-release snapshots");
    active = true;
    const activation = f.c.reconcileActivity();
    await tick();
    f.restores[2].done.resolve();
    await tick();
    assert.equal(f.restores[3].state.currentSlideIndex, 3);
    f.restores[3].done.resolve();
    await activation;
    assert.deepEqual(
      f.received.map(e => e.index),
      [3],
      "reactivation without a separate freeze completes recovery and drains signals"
    );
    assert.equal(f.maxActiveRestores(), 1);
    await f.c.destroy();
  }
  console.log(
    "Bootstrap: storage/lifecycle serialization, FIFO handoff, errors and cleanup passed"
  );
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
