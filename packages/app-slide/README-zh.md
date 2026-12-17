## @netless/app-slide

WebGL 版 PPT 展示插件。

### 用法

```ts
import type { Attributes as SlideAttributes } from "@netless/app-slide";

// 1. 在加入房间前注册此 app
WindowManager.register({
  kind: "Slide",
  appOptions: {
    // 打开这个选项显示 debug 工具栏
    debug: false,
    urlInterrupter: async (url: string) => {
      // 一般会有不同的实现，比如签名。
      const { ak, expire } = await getSTSToken(); // 客户的客户端实现。
      return `${url}?expire=${expire}&ak=${ak}`;
    },
    // 更多选项可以在 https://github.com/netless-io/netless-slide-demo#slide-%E9%85%8D%E7%BD%AE 查看
  },
  src: async () => {
    const app = await import("@netless/app-slide");
    return app.default ?? app;
  },
});

// 2. 加入房间后，这样插入 PPT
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
    ],
    resourceList: [
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-1.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-2.json",
      "https://convertcdn.netless.group/test/dynamicConvert/8ed5cce449874494a9ca7894b39415fb/jsonOutput/slide-3.json",
    ],
    customLinks: [
      { pageIndex: 1, shapeId: "slide-19", link: "https://www.aaa.com" },
      { pageIndex: 1, shapeId: "slide-22", link: "https://www.bbb.com" },
    ],
  } as SlideAttributes,
});
```

参数：

1. (**必须**) `scenePath`

   全局唯一路径，建议为 `"/ppt/" + taskId`。

2. (**必须**) `taskId`

   [PPT 转换](https://developer.netless.link/server-en/home/server-conversion) 任务 ID。

3. (可选) `url`

   PPT 转码后资源存储服务器链接前缀，默认为 `https://convertcdn.netless.link/dynamicConvert`。

4. (可选) `originSize`

   用于匹配课件笔记的固定白板分辨率。添加 app 时传入主白板尺寸；传入 `null` 时使用 PPT 自身分辨率。

5. (可选) `navigationButtonMode`

   底部左右按钮的导航模式，默认值为 `"page"`。

   ```ts
   appOptions: {
     navigationButtonMode: "page", // 上一页/下一页
     // navigationButtonMode: "step", // 上一步/下一步
   }
   ```

6. (可选) `enableHotKey`

   是否启用上下左右方向键快捷键，默认值为 `true`。设为 `false` 时仅关闭快捷键，鼠标点击、底部按钮、API 翻页和动画步进仍按原有规则工作。

   ```ts
   appOptions: {
     enableHotKey: false,
   }
   ```

   该选项在 App 初始化时读取。

### 学生端课件资源恢复

在 `WindowManager.register()` 的 `appOptions` 中设置 `onResourceMaxRetries(url, error, info)`，可以收到资源重试耗尽通知。`info` 包含 `appId`（课件窗口 ID）、`slideId`（Slide 实例 ID）、`pageIndex`（从 1 开始，不对应某页时为 `null`）和 `isPreload`。

客户应用可在 `isPreload === false` 且 `pageIndex > 0` 时显示恢复弹框。点击恢复时，用通知中的 `appId` 查询原课件，再用 `slideId` 核对实例。

```ts
const appResult = manager.queryOne(info.appId)?.appResult;
if (appResult?.slide()?.slideId === info.slideId) {
  await appResult.recoverSlideSync();
}
```

`recoverSlideSync()` 恢复学生端已收到的同步页和该页待补操作。客户可等待 Promise 成功后关闭弹框。`SLIDE_SYNC_RECOVERY_UNAVAILABLE` 表示当前缺少可用的同步基准，`SLIDE_SYNC_RECOVERY_CANCELLED` 表示恢复已取消。通过 `error.code` 判断这两种结果。

`onRenderError(error, pageIndex, info?)` 可用于页面错误提示。前台错误沿用原有参数，预加载解码错误带 `info.isPreload === true`。`showRenderError: false` 可关闭课件内的错误文字，客户应用仍可接收回调。

### Slide 播放与渲染选项

以下选项均设置在 `WindowManager.register()` 的 `appOptions` 顶层。app-slide 会将渲染参数组装到 Slide 的 `renderOptions`，其余参数直接传给 Slide。未设置时沿用 Slide 的默认行为。

| 选项                         | 作用                                            | 未设置时的行为                                 |
| ---------------------------- | ----------------------------------------------- | ---------------------------------------------- |
| `resize`                     | 缩放时同步调整渲染分辨率                        | `false`；窗口尺寸变化仍由 app-slide 监听和处理 |
| `disableClickDebounce`       | 关闭 PPT 画面点击防抖                           | `false`，保留 300ms 点击防抖                   |
| `enableTracking`             | 开启 Slide 内置日志追踪                         | 不启用                                         |
| `enableAutoForward`          | 根据 PPT 的自动换片时间继续播放动画或翻页       | `false`                                        |
| `transitionResolutionLevel`  | 切页动画截图分辨率等级                          | Android/iOS 为 2，其余平台为 4                 |
| `antialias`                  | 开启渲染抗锯齿                                  | `true`                                         |
| `localGifMaxCompressedBytes` | 单个本地解码 GIF 的压缩文件大小上限，单位为字节 | 64 MiB                                         |
| `localGifMaxWorkingSetBytes` | 单页本地 GIF 的估算工作集上限，单位为字节       | 桌面为 256 MiB，其余平台为 192 MiB             |

```ts
appOptions: {
  antialias: false,
  transitionResolutionLevel: 2,
  localGifMaxCompressedBytes: 32 * 1024 * 1024,
  localGifMaxWorkingSetBytes: 128 * 1024 * 1024,
}
```

### 按需渲染

在加入房间前，通过 `WindowManager.register()` 的 `appOptions` 开启按需渲染：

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

| 选项                       | 默认值  | 作用                                                                    |
| -------------------------- | ------- | ----------------------------------------------------------------------- |
| `onDemandRendering`        | `false` | 总开关：静态页面在首帧完成后，按画面变化补画                            |
| `onDemandAnimationWaiting` | `false` | 依赖总开关：已追踪的页内动画等待触发或播放结束时，减少无变化时的绘制    |
| `onDemandMediaWaiting`     | `false` | 依赖总开关：已追踪的音视频空闲或有限 GIF 播放结束时，减少无变化时的绘制 |

建议同时开启三个选项，以覆盖动画和媒体混合页面。正在播放的音视频、无限循环 GIF 及未覆盖的动态内容仍可能连续绘制；实际收益取决于课件、浏览器和设备。

这些选项在创建新的 Slide 实例时读取。普通冻结和恢复会复用原 Slide 实例，保留该实例已有的渲染配置，不会重新读取注册参数。仅修改原有 `appOptions` 对象不会自动更新已创建的实例。未配置时沿用默认关闭的行为。

### PPT 共享音量（按需启用）

`appOptions.enableSharedMediaVolume` 默认 `false`：不显示音量按钮，不发起或跟随共享音量调整，原播放控件和本地音量 API 保持可用。需要此功能时，所有参与端使用配套的新版本并统一设置：

```ts
appOptions: {
  enableSharedMediaVolume: true,
}
```

开启后默认音量仍为 `0.5`，可写端调整该 PPT 的全部媒体，只读端隐藏控件并跟随。该选项在实例初始化时读取，不是运行中切换开关的 API。

共享音量保存在每个 PPT appId 独立的可选 `sharedMediaVolume` 字段中，通过 storage 变更监听同步，无需轮询。每次调整包含唯一 changeId，因此重新设置相同值也会生效。播放、暂停和翻页沿用原同步方式。

旧房间不需要清空、迁移或重新转换 PPT。没有新字段时，开启功能的实例兼容读取旧快照音量，缺省为 0.5；仅打开房间不写新字段。新字段存在时优先于完整旧快照，防止迟到的旧快照覆盖音量。关闭功能仍保留旧快照数据，但不将共享音量应用到播放器。新旧客户端混用不保证新协议完整同步，应统一升级。

本功能使用配套的正式版 `@netless/slide@1.4.66`，包含 `enableSharedMediaVolume`、`applySharedMediaVolume` 与 host authority 回调。旧 `1.4.66-alpha.0` 不包含本节的开关和持久化修复；参与端应统一升级到配套版本。

### 更新日志

#### 0.2.111（2026-12-01）

- 支持通过 WindowManager 和 White SDK 上报 WB-488 的 Slide 首帧就绪时间。
- `justSildeReadonly` 类型接受可选布尔值。

#### 0.2.110（2026-11-13）

- 新增 `appOptions.enableHotKey`，默认开启，设为 `false` 时仅关闭上下左右方向键快捷键。
- 鼠标点击、底部按钮及翻页和动画步进 API 保持原有行为。

#### 0.2.109（2026-11-04）

- 升级 PPT 引擎至正式版 `@netless/slide@1.4.66`。
- 新增按需开启的 PPT 共享音量控制，默认关闭，默认音量保持 0.5。
- 增加独立的 ES5 app 构建与兼容补丁。

#### 0.2.108（2026-10-21）

- 升级 PPT 引擎至正式版 `@netless/slide@1.4.65`。
- 修复音视频暂停、定位及冻结恢复时的状态与进度同步问题。

#### 0.2.107（2026-10-09）

- 升级 PPT 引擎至 `@netless/slide@1.4.63`。
- 翻页产生的共享白板场景和 PPT 状态仅由发起操作的可写客户端同步，避免接收端重复回写。
- 白板 1.0/1.5 统一使用共享场景路径，修复重连后白板场景被重置而与 PPT 页码不一致的问题。
- 启动和重入时持续接收 storage 状态更新，收到首个同步事件后交接到信令，减少漏信令造成的旧页恢复。
- 冻结、解冻和状态恢复串行执行，等待完整恢复后再转交缓存信令，支持恢复失败后的重试。
- 将白板 uid（suid）传入 Slide 的 clientId，便于日志定位。

### 协议

MIT @ [netless](https://github.com/netless-io)
