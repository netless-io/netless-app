## @netless/app-slide

Netless App for viewing animated slides, in our new engine.

[中文](./README-zh.md)

### Usage

```ts
import type { Attributes as SlideAttributes } from "@netless/app-slide";

// 1. register before joining room
WindowManager.register({
  kind: "Slide",
  appOptions: {
    // turn on to show debug controller
    debug: false,
    urlInterrupter: async (url: string) => {
      // There will be different implementations depending on different cloud storage services.
      // Generally, signatures are added to the query parameters.
      const { ak, expire } = await getSTSToken(); // Customer service side implementation.
      return `${url}?expire=${expire}&ak=${ak}`;
      // https://github.com/netless-io/netless-slide-demo#slide-%E9%85%8D%E7%BD%AE for more options
    },
  },
  src: async () => {
    const app = await import("@netless/app-slide");
    return app.default ?? app;
  },
});

// 2. when joined room, add ppt to whiteboard
manager.addApp({
  kind: "Slide",
  options: {
    scenePath: `/ppt/${uuid}`, // [1]
    title: "a.pptx",
  },
  attributes: {
    taskId: "1234567...", // [2]
    url: "https://convertcdn.netless.link/dynamicConvert", // [3]
    originSize: manager.mainView.size, // [4]
    previewList: [
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/preview/1.png",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/preview/2.png",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/preview/3.png",
    ],
    resourceList: [
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/note.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/overview.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-1-0-color.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-1-0-color.png",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-2-0-color.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-2-0-color.png",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-3-0-color.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/sheet-3-0-color.png",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-1.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-2.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-3.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/title.json",
    ],
    customLinks: [
      { pageIndex: 1, shapeId: "slide-19", link: "https://www.aaa.com" },
      { pageIndex: 1, shapeId: "slide-22", link: "https://www.bbb.com" },
    ],
  } as SlideAttributes,
});
```

Parameters:

1. (**required**) `scenePath`

   Which scene to be put on top of slides.

2. (**required**) `taskId`

   The [PPT conversion](https://developer.netless.link/server-en/home/server-conversion) task id.

3. (optional) `url`

   The base url of ppt resources, `https://convertcdn.netless.link/dynamicConvert` by default.

4. (optional) `originSize`

   Fixed whiteboard resolution used to fit the slide notes. Pass the main view size when adding the app; use `null` to use the slide resolution.

5. (optional) `navigationButtonMode`

   Controls the footer left/right buttons. It defaults to `"page"`.

   ```ts
   appOptions: {
     navigationButtonMode: "page", // previous/next page
     // navigationButtonMode: "step", // previous/next animation step
   }
   ```

6. (optional) `enableHotKey`

   Enables the up/down/left/right arrow-key shortcuts. Defaults to `true`. Set it to `false` to disable only these shortcuts; mouse clicks, footer buttons, page navigation APIs, and animation step APIs keep their existing behavior.

   ```ts
   appOptions: {
     enableHotKey: false,
   }
   ```

   This option is read when the App initializes.

### Student-side recovery after a slide resource failure

Register `onResourceMaxRetries(url, error, info)` in `WindowManager.register()` under `appOptions`. The callback runs when the built-in loader exhausts its retries. `info` contains the presentation window ID (`appId`), the Slide instance ID (`slideId`), the one-based `pageIndex` (`null` if the resource is not tied to a page), and `isPreload`.

Show your recovery dialog when `isPreload` is `false` and `pageIndex` is positive. Save both IDs from the failure. When the user clicks Retry, use the connected room's `manager` to find the original presentation and verify that it still has the same Slide instance.

```ts
import type { AppResult, ResourceRetryInfo } from "@netless/app-slide";

async function recoverPresentation(info: ResourceRetryInfo) {
  const app = manager.queryOne(info.appId);
  const result = app?.appResult as unknown as AppResult | undefined;
  if (!result) throw new Error("The presentation is unavailable or still loading.");
  if (result.slide()?.slideId !== info.slideId) {
    throw new Error("The original Slide instance is no longer available.");
  }
  await result.recoverSlideSync();
}
```

Keep the dialog open while recovery is pending. `recoverSlideSync()` restores the latest synchronized page known to the student and replays the pending operations for that page. The failure's `pageIndex` is for display. If recovery rejects, handle `error.code` to distinguish `SLIDE_SYNC_RECOVERY_UNAVAILABLE` (no usable synchronization state) and `SLIDE_SYNC_RECOVERY_CANCELLED` (the recovery was cancelled).

Use `onRenderError(error, pageIndex, info?)` to observe page-level errors. Preload decoding errors carry `info.isPreload === true`. Set `showRenderError: false` to hide the error text inside the presentation while continuing to receive the callbacks.

### On-demand rendering

Enable on-demand rendering through `appOptions` before joining the room:

```ts
WindowManager.register({
  kind: "Slide",
  src: async () => {
    const app = await import("@netless/app-slide");
    return app.default ?? app;
  },
  appOptions: {
    onDemandRendering: true,
    onDemandAnimationWaiting: true,
    onDemandMediaWaiting: true,
  },
});
```

| Option                     | Default | Behavior                                                                   |
| -------------------------- | ------- | -------------------------------------------------------------------------- |
| `onDemandRendering`        | `false` | Skip unchanged main-canvas draws on static slides after their first frame  |
| `onDemandAnimationWaiting` | `false` | Skip unchanged draws while tracked animations are waiting or finished      |
| `onDemandMediaWaiting`     | `false` | Skip unchanged draws while tracked media or completed finite GIFs are idle |

The two waiting options require `onDemandRendering`. Enable all three for slides that mix animations and media. Playing media, infinite GIFs, and unsupported dynamic content may still draw continuously. Savings depend on the presentation, browser, and device.

These options are read when a new Slide instance is created. Normal freezing and resuming reuse the same Slide instance and retain its rendering configuration without rereading the registered options. Changing the original `appOptions` object does not automatically update an existing instance. Omitted options retain the disabled defaults.

### Preview

```ts
import { previewSlide } from "@netless/app-slide";

const previewer = previewSlide({
  container: document.getElementById("preview"),
  taskId: "1234567...",
});

previewer.destroy();
```

### License

MIT @ [netless](https://github.com/netless-io)
