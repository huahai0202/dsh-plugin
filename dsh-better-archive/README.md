# DSH Better Archive

> 为 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) Web GUI 提供完整、可管理的已归档会话视图。

`dsh-better-archive` 在 DSH 的设置区域和会话区右侧的 Sidebar 各提供一个「已归档」入口（右侧是 `archive` 页面类型，从引导页的入口胶囊打开）。你可以查找和筛选归档会话、恢复会话，或按需永久删除不再需要的归档记录。归档时不再另弹提示条 —— DSH 自带的归档提示条已经提供「撤销」与「筛选已归档会话」。

## 界面

浅色主题下的示意图（插件页的详细介绍用的就是这张图，中英文各一份）：

![右侧栏的「已归档」页面与设置区的「已归档的聊天」一节](./docs/preview.svg)

早期的深色截图放在 `assets/` 里（Right top: right-Sidebar「已归档」tab、设置区「已归档」一节、引导页入口胶囊、0.10.2 之前自带的归档提示条）：

| 右侧 Sidebar「已归档」 | 设置区「已归档」 |
| :---: | :---: |
| <img src="./assets/screenshot-sidebar.png" alt="右侧 Sidebar 的已归档页面" width="380" /> | <img src="./assets/screenshot-settings.png" alt="设置区的已归档页面" width="460" /> |
| **引导页入口胶囊** | **归档提示条** |
| <img src="./assets/screenshot-guide.png" alt="右侧 Sidebar 引导页的已归档入口" width="380" /> | <img src="./assets/screenshot-toast.png" alt="归档提示条" width="500" /> |

## 功能

- 在 DSH 设置区提供独立的「已归档」页面。
- 在会话区右侧的 Sidebar 提供一个「已归档」页面 tab：以 `sidebar://archive` 页面类型（kind `archive`）注册，引导页的入口胶囊打开它，chip 带归档图标，正文在面板窄列里沿用同一套搜索 / 筛选 / 排序 / 删除界面。0.7.0 曾引入的左侧一级页面与侧边导航行已在 0.8.1 移除，设置区与右侧栏是仅有的两个入口。
- 归档本身不弹提示条：DSH 自己就会在归档时弹出 `workspace.toast`（带「撤销」和「筛选已归档会话」），插件不再叠加第二个。
- 按项目查看归档会话；支持关键词搜索、项目筛选，以及按更新时间或名称排序。
- 一键取消归档。归档集合经由 workspace 快照推送，恢复的会话自动回到会话列表（0.8.3 起不再整表刷新，无列表重排闪动）。
- 支持删除单个会话、某个项目下的全部归档会话，或清空全部归档会话；存活中的会话也会立即停止并永久删除（由 DSH 自己的删除编排完成，无需重启 DSH）。永久删除走 DSH 自己的风险确认：需要先勾选「我已了解」才能按下确认按钮。
- 多选管理：点击「选择」进入多选模式，点击行或复选框勾选任意多个会话，可配合搜索 / 筛选后「全选」，然后批量取消归档或批量删除；批量删除同样走勾选确认的风险门禁。
- 页面文案跟随 DSH 的语言设置，中英文切换无需刷新页面。
- 界面直接使用 DSH 自身的 UI 组件：弹出菜单是 DSH 的 `Menu`，永久删除确认是 DSH 的 `RiskConfirmation`，按钮、图标与卡片沿用同一套基础组件，因此外观、交互、键盘行为与明暗主题都和 DSH 保持一致。

## 界面实现

浏览器端不自己实现弹层与对话框，而是 `require('@deepseek-ai/dsh-client-ui-primitives')` 并直接渲染 DSH 自己的组件：

| 界面元素 | 使用组件 |
| --- | --- |
| 排序 / 项目筛选下拉、项目行「⋯」菜单 | `Menu`（锚点定位、点击外部关闭、Esc 关闭、选中打勾） |
| 多选模式的行复选框 | 原生 `input` 复刻 DSH `Checkbox` 模块 CSS（该组件不透传 `aria-*` / `tabIndex`）；行本体是 `role="checkbox"` 的可操作控件，支持点击与 Space/Enter |
| 排序 / 项目筛选下拉的触发器 | `Button`（`ghost` 形状）+ DSH 设置页选择器同款底色 `--dsw-alias-bg-module-platform` |
| 永久删除确认（单个 / 整个项目 / 全部） | `RiskConfirmation`（基于 `Modal`，自带警告图标、勾选确认与「确认按钮在勾选前保持禁用」的门禁） |
| 全部删除、取消归档、图标按钮 | `Button`（`outline` / `ghost` 变体与 `sm` / `md` 尺寸） |
| 右侧 Sidebar「已归档」tab | 通过 `ctx.inject(['sidebarRightTabs'], ...)` 等待服务后 `sidebarRightTabs.register` 注册页面类型（kind `archive`，引导页入口胶囊）；keyed `sidebar.right.pane.tab` 正文与 `sidebar.right.pane.tab.title` chip 图标经 `ctx.slots.inject` 注册；正文接收框架注入的 `useSessions` / `useWorkspaces`，按面板窄列自适应布局 |
| 图标 | `IconArchiveOutlineRegular`、`IconTrashOutlineRegular`、`IconSearchOutlineRegular`、`IconChevronDownOutlineRegular`、`IconEllipsisOutlineRegular`、`IconFolderOpenRegular`、`IconCloseOutlineRegular`（dsh 0.1.7 的尺寸中性权重名，`Regular` 为 1px 描边） |

`@deepseek-ai/dsh-client-ui-primitives` 是 DSH 内核在启动时注入浏览器模块表的基础模块，因此无需在 `dsh.client.external` 中声明。插件自己的样式只剩下组件无法表达的布局、下拉底色、一个破坏性强调色和滚动条皮肤。

> 不要用 `Button` 的 `toolbar` 变体做普通控件：它画的是 `--dsw-alias-button-tool-bar-fill`，这个令牌在 DSH 自带主题和第三方主题里都是同一个固定的半透明深灰（`rgba(84,85,87,0.5)`），叠在任何浅色底上都会变成中灰药丸。它只适合压在深色浮层上的工具栏。

## 安装

需要 dsh 0.4.0-rc.1+、Node.js 24.9+ 和 pnpm（`engines` 声明为 `dsh >=0.4.0-rc.1 <0.5.0-0`、`node >=24.9.0`；0.12.0 起按 0.4 的 `workspaceRegistry.deleteSession`、`ctx.slots.inject` 延迟注册与右侧栏服务等待契约校准，不再兼容 0.2.x / 0.3.x）。

```sh
git clone https://github.com/huahai0202/dsh-plugin.git
cd dsh-plugin
dsh plugin --profile web add ./dsh-better-archive
```

安装完成后重启 `dsh web`。插件会自动加入该 profile 的 `dsh.profile.bundles`；若未自动加入，请在该数组中添加 `"dsh-better-archive"`，然后重启 DSH Web。

> 0.12.0 适配 DSH 0.4（本机按 0.4.0-rc.2 核对了 `app.asar` 内的宿主与客户端实现）。① **兼容范围**：`engines.dsh` 改为 `>=0.4.0-rc.1 <0.5.0-0`；旧范围 `>=0.2.2-rc.1 <0.3.0-0` 在 0.4.0-rc.2 上会被宿主直接判为不兼容并跳过 bundle。本版删除了针对 0.2.x 的私有删除链路，因此不再声明兼容 0.2.x。② **删除链路改走官方 API**：永久删除改调 `workspaceRegistry.deleteSession(sessionId)`，由 DSH 完成停止活跃持有者、获取写锁/删除预留、先删子代理与侧边会话后代、删除存储历史、清理 header index / workspace / archive / pin 集合并广播 `workspace/session-deleted`。插件不再调用 `enqueueOperation` / `requireState` / `setState` / `replaceHeaderIndex`、`detachSession` / `attachSession`，不再直接 `rm` 会话目录，也不再按 JSONL 后端限定删除（后端只要支持删除即可）；相应的 `.dsh-better-archive-delete-pending` 重启待删标记、`/archived/pending` 与 `/archived/clear-pending` 路由、客户端待删除缓存全部移除。③ **客户端槽位改 0.4 契约**：4 处 slot 贡献（`settings.section`、`sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`plugins.bundle.config`）改为 `ctx.slots.inject(name, () => ctx.slots.register(...))`；0.4 下向未声明 slot 直接 `register` 会在激活时抛 `slot "..." is not declared`，而 `plugins.bundle.config` 由插件管理器在 bundle 列表 Remote 返回后才声明，尤其依赖该等待。④ **右侧栏服务等待**：`sidebarRightTabs` 不再在 apply 时只查一次（旧代码拿不到只打 warning 且没有实现注释里说的重试），改为 `ctx.inject(['sidebarRightTabs'], ...)`；服务晚到时只有右侧栏入口延迟，设置区与插件卡片照常注册；服务被替换/卸载时对应表面自动撤回。⑤ **删除通知**：改为监听 DSH 的 `workspace/session-deleted`，为事件里每个 gone 成员（根会话及子代理/侧边会话）补发 `api-session/removed`，覆盖面同时包括本插件路由发起和其他调用方发起的删除。⑥ 测试按 0.4 契约重写：Host 用只暴露 `deleteSession` 与 `archivedSessionIds` 的假 registry（完全不含旧私有方法）验证即时删除、活跃会话、项目匹配、多选、部分失败、后代通知与同源校验；客户端用严格 `SlotRegistry` 假实现（未声明即抛错）验证四个槽位都能等声明到达、`sidebarRightTabs` 晚到补挂、入口开关就地撤回/重挂，并断言旧 pending 机制不再残留。

> 0.11.1 修复 0.11.0 引入的崩溃。① **`ctx.baseDir` 不是 Context 的属性**：`baseDir` 只存在于 `hmr` 服务上，直接当属性读在 Cordis 下会抛 `cannot get property "baseDir" without inject`，`/archived/entries` 整条路由随之 500——界面因此显示「无法读取待删除状态」。现在按 `@deepseek-ai/dsh-home-paths` 的文档规则自行解析：优先 `$DSH_HOME`（去空白，空值视为未设），否则 `~/.dsh`；偏好文件落在 `<DSH_HOME>/plugin-data/better-archive/entries.json`。该包不能从 profile 插件里解析到，所以没有 import 它，只复刻那两条规则。② **图标左右不对称**：盖沿、箱体、把手原先各自偏移（中心分别是 8.6 / 8.0 / 8.3），现在统一对齐到 16 单位网格的中心 x=8，并按 1.5 描边内缩 0.75；竖直方向改为按**墨迹范围**而非名义包围盒居中，translate 由 6.8 / 8.13 解出，墨迹中心精确落在 (18,18)。新增一条测试守 `ctx` 属性读取：只有 Cordis 核心成员和 `inject` 里声明的服务才能当属性读，其余必须走 `ctx.get()`。

> 0.11.0 两处产品改动。① **插件页新增「面板入口」设置卡片**：挂在 `plugins.bundle.config` 槽位（`key` 为包名），和 Jet Hub 那类卡片的形态一致——两个独立开关分别控制「右侧栏『已归档』页」与「设置页『已归档』一节」，可同时开启也可只留一个，两个都关会被 Host 拒绝（否则归档列表无处可达）。切换是**就地生效**的：偏好存在 `<profile>/plugin-data/better-archive/entries.json`，客户端据此注册 / 撤回对应的槽位，不需要刷新页面，也没有走 `configEditor`——那是改 profile patch 并重启插件的路径，对一个显隐开关太重了。偏好读取带序号守卫，启动时的 GET 不会覆盖用户刚做的选择。② **重画图标**：保留与相邻插件一致的 36×36 圆角蓝底与蓝渐变，把「盒子 + 箭头」换成抽屉造型（重盖沿、浅箱体、实心把手），因为旧符号缩到 18–20px 会糊成一团；新符号在 18px 下仍能看出抽屉轮廓，浅色与深色主题都验证过。

> 0.10.3 取消归档改走官方 Remote。DSH 在客户端暴露了 `ctx.workspaces.unarchiveSession(sessionId)`（背后是 `remote.workspace.unarchiveSession`），它本身就是一条完整通道：调用 Host 的 `workspaceRegistry.unarchiveSession`、触发 `workspace/session-unarchiving` 钩子、并把返回的归档集合装进共享模型，会话树与本面板因此同步刷新。所以插件删掉了自己那两条 `/archived/unarchive` 与 `/archived/unarchive-selected` 路由，只保留 `/archived/clear-pending` —— 待删除标记是插件自己的记账，必须在 DSH 取消归档之后清掉，否则下次重启会把刚恢复的会话删掉。批量取消归档没有 Remote 形态，改为逐个串行调用同一条官方路径。剩下的私有依赖只有删除链路，因为 DSH 没有任何公开的「删除会话」API。

> 0.10.2 移除插件自带的归档提示条。DSH 0.2.2 在归档时自己就会弹出 `workspace.toast`（带「撤销」与「筛选已归档会话」），两个条一起出现是重复的，所以整块删掉：`ArchivedToastItem` / `ArchiveToastHost`、它注册的那条 `shell.overlay` 槽位、仅供它使用的 12 条 CSS、`toastArchived` / `toastView` / `toastUndo` / `toastUndoFailed` 四个文案键，以及随之失效的 `openArchivedView` / `revealArchiveTab` / `mainViewSessionId` / `mostRecentSessionId`。归档提示条上的「查看」入口因此消失 —— 右侧栏「已归档」tab 仍在引导页入口胶囊与 tab 栏里可打开。插件页说明与 `docs/preview*.svg` 也去掉了提示条，只画两个管理界面。测试新增一条断言：`shell.overlay` 不得被注册，源码里不得再出现提示条相关符号。

> 0.10.1 修复 0.10.0 引入的激活崩溃：插件在浏览器里报 `cannot get property "sidebarRight" without inject`，结果整个客户端 `apply` 当场失败——设置区那一节也一起消失，看起来像「没生效」。原因是 Cordis 的上下文代理对**未在 `inject` 里声明**的服务属性访问会直接抛异常（`ctx.get(x)` 才返回 `undefined`），而 0.10.0 写的 `ctx.get(x) || ctx.x` 回退恰好会在 `get` 落空时读到那个属性。现在所有服务一律只用 `ctx.get(...)` 读取；缺失的右侧栏服务只让对应入口降级，不再影响设置区。测试也改成在会抛异常的严格上下文下运行，并新增一条回归用例（把旧写法改回去会立刻失败）。

> 0.10.0 适配 dsh 0.2.2-rc.5。① **取消归档改走 DSH 自己的公开 API**：0.2.2 新增了 `workspaceRegistry.unarchiveSession(id)`，同时触发 `workspace/session-unarchiving` 钩子——worktree 之类在归档时留下后续工作的提供方靠它回收。单条取消归档现在优先走这条路径（写标记 → 调 `unarchiveSession` → 失败时把标记写回）；批量取消归档仍是一次 `setState`，因为公开 API 没有批量版本，但两条路径共用同一段标记回滚逻辑。② **会话产物位置改读快照**：0.2.2 的 `sessionPersistence.stat(id)` / `list()` 快照自带 `location: { kind: 'jsonl', path }`，插件改为优先用它，`locate(header)` 退为兜底——这是「尚未落盘的活动会话」和旧后端唯一还能算出目录的方式。③ **右侧栏不再拖累整体激活**：`sidebarRightTabs` 与 `sidebarRight` 由右侧栏特性在自己的 apply 里提供，而 `dsh.client.inject` 不参与 Cordis 的激活等待，包之间的激活顺序也没有保证——此前把这两个服务写进插件 `inject` 时，本插件先激活就会整块不挂载（连设置区那一节一起消失）。现在 `exports.inject` 只留 `slots` 与 `locale`，tab 类型等服务出现后注册（约 5 秒有界重试，随插件 fiber 清理），服务始终缺席时只记一条警告，设置区照常可用。④ **元数据与插图**：新增 `locale/en.json`、`locale/zh.json` 的 `meta.title` / `meta.description` / `meta.detail`，插件页现在显示标题、说明与 `docs/preview.svg`（中文 `docs/preview.zh.svg`）——图里的文字全部是轮廓路径，不含 `<text>`/`<style>`/脚本，由 `scripts/make-previews.mjs` 用系统字体生成。⑤ 新增 `icon.svg`（36×36，与相邻插件同一套圆角瓦片 + 蓝色渐变），`files` 同步加入 `locale`、`docs` 与 `icon.svg`。

> 0.8.8 提示条「查看」不再时有时无：此前它用会话列表快照的 `list.current` 判断有没有会话打开，而该快照根本没有这个字段——判断恒为 false，「查看」实际从未渲染。现在改读会话摘要的 `retainedBy.mainView`（DSH 设置外壳判断「是否打开着会话」用的同一个信号）。「查看」同时改为始终可用：右侧栏是每会话一份的面，主视图没有会话时先打开最近的非归档会话（按 `updatedAt`，优先非空会话；一个都没有时由 `startSession` 新开一个空会话），再等该会话的 seat 挂载后打开 tab——`openTab` 在 seat 未挂载时会抛错，所以这一段按 100ms × 50 次重试，超时只记一条警告。
>
> 0.8.7 三处收尾。① 取消归档现在可回滚：它会先清掉待删除标记再改写归档集合，此前若集合写入失败，标记已经没了——「重启后删除」的意图被静默丢弃，而删除路径一直有对称的回滚（`restoreDeleteState`），现在由 `restorePendingDeletion` 把标记写回，失败依旧如实报出（写回也失败时抛 `AggregateError`）。② 读取待删除状态不再为每个归档 id 重读一次会话表头：在真实 JSONL 后端里一次表头读取 = 目录扫描 + 解压首行，而页面每次挂载都会问一次这个接口，所以现在按后端在进程内记忆已解析出的会话目录；只有这条读路径记忆，删除路径照旧读表头确认会话文件真的还在——记忆的目录绝不能替代「文件是否还存在」这个判断。③ 客户端不再在每次操作后重取待删除集合，改为按响应增量推进（批量删除中途失败时响应本身就带 `scheduled`，同样先镜像再报错），顺带消掉「删除已经成功、却因为待删除状态读取失败而弹错」；面板行与提示条「撤销」两个取消归档入口共用同一条缓存更新路径。
>
> 0.8.6 修复永久删除后左侧会话列表又冒出该会话、点开提示会话不存在的问题：0.8.3 依赖归档集合来隐藏被删会话，但删除本身会把 id 从归档集合里移走，而浏览器手里的会话列表只在页面加载时拉过一次——于是这一行重新可见，点开却已没有会话文件。现在每次物理删除都补发 DSH 自己的 `api-session/removed`（`api-session-controller` 在 `session/disposed` 上发的同一个事件，浏览器收到后只摘掉这一行），因此无需重拉整张列表。
>
> 0.8.5 移除对旧版 dsh 的适配，只支持 0.1.5-rc.2+：Host 侧不再兼容 0.1.2-alpha.1 的 `inspect(id)` / 表头形 `list()`（统一走 `stat(id)` 与快照形 `list()`）；客户端把 `sidebarRightTabs` / `sidebarRight` 声明进激活依赖（取代 0.8.4 的等待重试，从机制上消除激活时序竞态），并移除 toast 阶段字段缺失的回退与各处防御性降级。
>
> 0.8.4 修复右侧 Sidebar 的「已归档」tab 在某些重启后消失的问题：`sidebarRightTabs` 由右侧栏特性在自己的 apply 里提供，包之间的激活顺序没有保证——本插件先激活时一次性检查拿不到服务，整个右侧栏注册被静默跳过。现在注册等待服务出现（有界重试约 12 秒，随插件 fiber 清理），服务就绪立即注册；旧版 dsh 无该服务时依旧降级，其余入口不受影响。（0.8.5 已改由激活依赖声明根治。）
>
> 0.8.3 修复取消归档 / 删除后左侧会话列表被整体刷新（字幕式重排）的问题：客户端不再调用 `sessions.refresh()` 全量重拉会话列表。DSH 的会话树本就订阅并过滤 `archivedSessionIds`（`ui-workspace` 的 `SessionTree` / `deriveGroups`），Host 侧 `registry.setState` 推送归档集合变化后，列表会自动把恢复的会话显示回来、把删除的会话隐藏，无需整表重取。
>
> 0.8.2 移除右侧 Sidebar pane 里的标题行（「已归档的聊天」标题与「全部删除」按钮）：tab chip 已经显示「已归档」，列表直接以搜索/筛选行开始；整批删除仍可在设置区一节进行，行级删除与项目菜单不变。
>
> 0.8.1 移除 0.7.0 引入的左侧一级页面（`main` 主面板与 `sidebar.panellist` 导航行），归档管理统一走设置区一节与右侧 Sidebar tab。归档提示条的「查看」仅在当前打开了会话时显示（右侧栏是每会话一份的面），点击直达右侧栏的「已归档」tab；不再有回退到左侧主面板的路径。
>
> 0.8.0 新增右侧 Sidebar 的「已归档」页面 tab：会话区右侧的停靠面里可打开一个归档管理页（`archive` 页面类型，引导页入口胶囊打开它）。正文复用同一份归档列表，按面板窄列自适应布局（12px 内缩 + 搜索/筛选一行 + 列表为唯一滚动区）。归档提示条的「查看」改为打开该 tab（`ctx.sidebarRight.openTab`）。`ctx.sidebarRightTabs` 服务缺失（旧版 dsh）时自动降级为不提供该入口，其余入口不受影响。
>
> 0.7.7 简化提示条展示逻辑：移除卡片折叠/堆叠机制，多个提示条默认直接纵向平铺展开展示，卡片间距清晰，保留悬停暂停倒计时与独立撤销/查看/关闭能力。
>
> 0.7.6 统一提示条宽度与右对齐操作区：提示条改为统一定宽（380px，窄屏自适应），会话标题超长时自适应截断，右侧操作按钮保持对齐；修复因各会话标题长短不一导致折叠时底层卡片左右冒尖、展开时宽度错落参差的问题。
>
> 0.7.5 提示条支持多条卡片堆叠与悬停展开：连续归档多个会话时，提示条以卡片层叠方式展示（露出一截底层卡片轮廓），鼠标移入时平滑展开为纵向列表，悬停期间暂停倒计时，各提示条支持独立查看、撤销与关闭。
>
> 0.7.4 修复两个提示条问题：启动时不再误弹（工作区列表是异步装载的，之前把装载后的真实归档集合误判成“刚归档”）；提示条改为「停留 3.5 秒 → 0.2 秒淡出 → 卸载」的过渡式消失，悬停会暂停倒计时。
>
> 0.7.3 「全部删除」默认是普通按钮，悬停或键盘聚焦时才转为红色，不再常驻一块红色。
>
> 0.7.2 修正两个下拉与触发器的对齐：不再把下拉拉伸成等宽三等分（DSH 菜单最小 218px，拉伸越宽落差越明显），改为搜索框自适应占满、两个下拉按内容自适应，菜单锚定边与触发器精确对齐。
>
> 0.7.1 修正主面板里内容列没有水平居中的问题。
>
> 0.7.0 新增归档提示条与侧边栏一级页面：归档会话后弹出带「查看 / 撤销」的提示条，「查看」跳到「已归档」页，「撤销」直接取消归档；「已归档」同时注册为侧边栏一级入口（`main` 主面板 + `sidebar.panellist` 导航行）和原有的设置页一节，两处共用同一份界面。归档的监听基于归档集合的变化，无论从哪里发起归档都会提示。
>
> 0.6.2 为纯内部整理 + 一个健壮性修复：4 个路由的 method / 同源 / body / 必填 / 错误处理统一收进一个 `registerRoute()`；删掉客户端里永远不会触发的 `notice` 状态；批量删除、读待删除状态、取消归档不再因为某条归档记录找不到会话文件而整体失败（详见「删除行为」）。
>
> 0.6.1 修复浅色主题下排序 / 项目筛选两颗下拉在浅色底上显示为中灰药丸的问题：不再使用 `Button` 的 `toolbar` 变体（其底色令牌是固定值，不随主题变化），改用 `ghost` 形状 + DSH 设置页选择器同款的 `--dsw-alias-bg-module-platform` 底色。
>
> 0.6.0 起界面改为直接调用 DSH 内部 UI 组件（`@deepseek-ai/dsh-client-ui-primitives` 的 `Menu` / `RiskConfirmation` / `Button` 与图标），替换掉此前手写的下拉菜单、对话框与按钮；永久删除改为 DSH 的风险确认流程，需勾选确认后才可执行。同时修复了 0.5.1 中下拉菜单引用了已删除的 `ScrollingLabel` 导致「已归档」页面渲染失败的问题。这些组件需要 dsh 0.1.5-alpha.1+ 的浏览器模块表，旧版 dsh 请使用 0.5.x。
>
> 0.5.0 起适配 dsh 0.1.5-alpha.1：客户端模块系统改为 `dsh-client-modules`（旧版 `dsh-client-runtime` 已移除），Host 侧会话存储读取适配 `stat(id)` / 快照形 `list()`（仍兼容旧版的 `inspect(id)` / 表头形 `list()`）。旧版 dsh 请使用 0.4.x。

> 0.9.0 新增多选管理：设置区与右侧 Sidebar 的「已归档」页均有「选择」入口。进入多选模式后点击行或复选框勾选会话（选中行高亮），工具栏出现批量操作栏——「全选」作用于当前搜索 / 筛选后的可见行，可批量取消归档或批量删除；删除前仍须勾选风险确认，且标题会写明所选数量。批量删除走新增的 `/archived/delete-selected` 路由，复用批量删除管线（无法定位的条目照常上报在 `unresolved`）；已不在归档集合里的 id 会被跳过而非使整个批次失败。归档集合变化时自动剔除已消失的选中项。
>
> 0.9.1 修复取消归档全部失败的问题：共享待删除缓存的 `dropPendingDeleteId` 助手自 0.8.7 起被两处调用点引用，但其定义本身从未提交——提示条「撤销」与行内「取消归档」在请求成功后抛出 `ReferenceError`，被误报为失败。本次补上该定义，并新增客户端守卫测试（模块求值冒烟测试 + 共享助手「有调用必有定义」检查），防止这类零构建手工 bundle 独有的破坏再次流出。
>
> 0.9.2 多选模式的四处打磨。① 批量取消归档改走新增的 `/archived/unarchive-selected`：此前是 N 次单条请求、N 次状态写入、N 次归档集合快照推送（会话列表与面板各重渲染 N 次），中途失败还会留下恢复了一半的选中集；现在一次请求、一次 `setState`、一次推送，失败时整体回滚（含每个已清除的待删除标记）。② `/archived/delete-selected` 只解析选中 id 的会话表头，不再为删 3 个会话去读全部归档会话的表头（每次表头读取 = 目录扫描 + 解压首行）。③ 多选行补齐可访问性：行本体是 `role="checkbox"` 的可聚焦控件（Space/Enter 切换、品牌色焦点环、指针光标），行内复选框改为纯视觉元素——此前用的 DSH `Checkbox` 不透传 `aria-*`，输入框实际没有可访问名称。④ 多选模式下隐藏项目行的「⋯」删除菜单，两套破坏性范围不再同屏。
>
> 0.9.3 适配 dsh 0.1.7-alpha.2。① 0.1.7 把产品图标从画板尺寸后缀改写为尺寸中性权重名（`IconArchiveOutline20` → `IconArchiveOutlineRegular`/`Medium`，渲染尺寸由 `size` 决定），旧名已从模块表移除——此前插件的 7 个图标在 0.1.7 上全部静默丢失（`Icon` 解析不到就渲染空），现在统一按权重名取 `Regular`（DSH 自己在列表/行内用的同款 1px 描边）。② 引导页条目补齐 0.1.7 要求的稳定 `id`：`sidebarRightTabs` 用它做条目身份、`sidebar.right.tab.guide.entry` 的槽位键，并拒绝同一 provider 内的重复 id。③ `peerDependencies` 的 dsh 下限提到 `^0.1.7-alpha.2`——semver 的预发布排除规则下，旧的 `^0.1.5-rc.2` 本就不覆盖 `0.1.7-alpha.2`。

## 更新

通过上述 GitHub 方式安装的插件可使用以下命令更新：

```sh
dsh plugin --profile web update dsh-better-archive
```

更新完成后重启 `dsh web`，使正在运行的 Host 和客户端加载新版本。

## 本地开发

```sh
dsh plugin --profile web add link:<path-to-this-checkout>
```

本地修改后重启 `dsh web`，以加载最新的插件代码。

提交前可运行以下检查：

```sh
node --check lib/index.js
node --check lib/client.js
node --test
npm pack --dry-run
```

## 删除行为

永久删除只作用于已归档会话，操作前会要求确认。删除全部委托给 DSH 0.4 的 `workspaceRegistry.deleteSession(sessionId)`：

- DSH 先向 `workspace/session-stop` 的监听方派发停止请求（`{ sessionIds }` 为删除集合全部成员，根会话在前），最多等待 `deleteReleaseTimeoutMs`，让活跃的会话持有者释放会话；若仍有其他进程占用，会在任何状态变更前拒绝删除。
- 取得写锁与删除预留后，JSONL 后端会先把会话目录 rename 成残留名再删除，并按从后代到根的顺序移除存储历史；随后清理 header index、Workspace 记账、归档集合与固定集合，并通过 `workspace/session-deleted` 通告已消失的成员（根会话在前，随后是子代理与侧边会话）。
- 只要持久化后端声明 `capabilities().delete` 为真即可工作（默认 JSONL 后端为真；可选 SQLite 后端当前为 false，删除会收到 DSH 的明确错误）。

| 会话状态 | 点击删除后的行为 | 页面状态 |
| --- | --- | --- |
| 冷会话 | 立即永久删除存储历史，并同步移除工作区和归档记录 | 从界面中立即移除，不再显示 |
| 当前仍存活的会话 | DSH 立即停止并释放该会话（以及子代理/侧边会话），随后删除存储历史并清理记账；失败会在响应里报出错误，注册表状态保持原样 | 从界面中立即移除，无需重启 DSH |

取消归档仍然走 DSH 的 `ctx.workspaces.unarchiveSession`。0.4 的删除是当场完成的，插件没有「已安排重启后删除」的中间状态，也不再有 `.dsh-better-archive-delete-pending` 标记或待删除查询 / 清理路由。

每次永久删除都会补发 `api-session/removed`。浏览器里的会话列表只在页面加载时拉一次基线，删掉会话记录它并不知道；而这条会话此前之所以不显示，只是因为它在归档集合里——删除又把 id 从归档集合里拿掉了。少了这个事件，被删会话就会重新出现在左侧会话列表里，点开则因为没有会话记录而报错，直到刷新页面。现在插件监听 DSH 的 `workspace/session-deleted` 事件，对事件里每个已消失的成员（含子代理/侧边会话）补发一次 `api-session/removed`；它和 `dsh-api-session-controller` 在 `session/disposed` 上发出的、经 `dsh-api-remotes` 白名单转发的 `api-session/removed` 是同一条通道，浏览器收到后只摘掉这一行，不需要重拉整张列表。

批量删除可以同时处理冷会话和仍存活的会话，按顺序逐条调用 `deleteSession`；若中途失败，响应会报告已经删除的会话列表（`deleted`）和剩余的归档集合（`archived`），页面会同步刷新状态。

归档记账可能比会话数据活得更久（会话存储被手工删除，或当前后端读不到它）。这类条目不会拖垮整批操作：

- 单个删除仍会明确失败并报出该会话，因为这是针对这一条的具体操作。
- 批量删除（整个项目 / 全部 / 多选）会跳过这类条目、删掉其余可删除的会话，并在响应的 `unresolved` 字段里列出没能解析的条目，页面会提示还有几条未能删除。这些条目仍留在归档列表里。
- 取消归档不依赖会话数据，因此仍可用它把这类条目从列表里清掉。

DSH 的附件等内容寻址数据由 DSH 自己的机制管理，本插件不再直接删除任何文件。

## 开发接口

### 用的官方接口

| 能力 | 通道 |
| --- | --- |
| 取消归档 | 客户端 `ctx.workspaces.unarchiveSession(sessionId)`（→ Host `remote.workspace.unarchiveSession` → `workspaceRegistry.unarchiveSession`，并触发 `workspace/session-unarchiving`） |
| 永久删除 | Host `workspaceRegistry.deleteSession(sessionId)`（DSH 负责停止活跃会话、删除子会话与存储历史、清理 header index / workspace / archive / pin 记账并广播 `workspace/session-deleted`） |
| 归档集合读取 | Host `workspaceRegistry.archivedSessionIds`；组件侧 `useWorkspaces(snapshot => snapshot.archivedSessionIds)` 快照推送 |
| 会话列表 | 标准 props `useSessions`（`byId` / `ids` / `phase`），含 `retainedBy.mainView` |
| 会话表头 | live 会话 `ctx.get('sessions').get(id).header`，冷会话 `sessionPersistence.stat(id).header`（只用于判断归档条目是否可解析及项目归属，不再解析会话目录） |
| 界面挂载 | `ctx.slots.inject(name, () => ctx.slots.register(...))`（`settings.section`、`sidebar.right.pane.tab`、`sidebar.right.pane.tab.title`、`plugins.bundle.config` 四处贡献都等待 slot 声明出现后再注册） |
| 右侧栏页面类型 | `ctx.inject(['sidebarRightTabs'], ...)` 等待服务后调用 `sidebarRightTabs.register`（kind `archive` + 引导页入口胶囊） |
| 文案 | `ctx.locale.register` / `ctx.get('locale')`，跟随 DSH 语言设置 |
| HTTP 路由 | `ctx.webServer.register({ kind: 'exact', path, handler })` |
| 会话消失通知 | 监听 `workspace/session-deleted`，对每个 gone 成员 `ctx.emit('api-session/removed', id)`（转发白名单内的 Host 事件） |

### 插件自己的路由

| 路由 | 方法 | 用途 |
| --- | --- | --- |
| `/archived/entries` | `GET` / `POST` | 读取 / 写入两个面板入口的显隐偏好 |
| `/archived/delete` | `POST` | 通过 DSH 的 `deleteSession` 永久删除一个归档会话 |
| `/archived/delete-selected` | `POST` | 永久删除 `sessionIds` 列出的一组归档会话（多选批量操作） |
| `/archived/delete-project` | `POST` | 永久删除一个项目的全部归档会话 |
| `/archived/delete-all` | `POST` | 永久删除全部归档会话 |

四个删除路由返回 `{ archived, deleted }`（`archived` 为删除后剩余的归档 id 列表，`deleted` 为已删除的数量）；批量删除路由在有条目无法解析时额外返回 `unresolved: [{ id, error }]`，中途失败时错误响应带 `{ error, deleted, archived }`（`deleted` 为已删除的 id 列表）。取消归档不再有插件路由，旧的 `/archived/pending` 与 `/archived/clear-pending` 已在 0.12.0 移除。

### 不再依赖私有接口

0.11 及更早版本的删除链路依赖 `workspaceRegistry.enqueueOperation` / `requireState` / `setState` / `replaceHeaderIndex`、`workspace.detachSession` / `attachSession`、`sessionPersistence.locate` 以及直接 `rm()` 会话目录。0.12.0 起 DSH 0.4 提供了公开的删除编排，这些私有调用全部移除：

- Host 只用 `workspaceRegistry.archivedSessionIds` 读取归档集合、`workspaceRegistry.deleteSession(sessionId)` 执行删除、`sessionPersistence.stat(id)` 与 `sessions.get(id).header` 解析会话表头；不再知道存储格式、会话目录位置或后端类型。
- 启动时会做能力检查：缺少 `workspaceRegistry.deleteSession` 或 `archivedSessionIds` 会立刻抛 `unsupported DSH workspace registry: missing …`，缺少 `sessionPersistence.stat` 会抛 `unsupported DSH session persistence: missing stat`，不会静默失败。
- 大范围删除路由在插件内用一条 Promise 队列串行（`deleteSession` 本身也会串行化删除），避免并发请求先解析到同一归档条目再重复删除。

## 目录

```text
dsh-better-archive/
├── lib/
│   ├── index.js            # DSH Host 路由与会话操作
│   └── client.js           # 归档界面（设置区 + 右侧 Sidebar）
├── test/
│   ├── index.test.js       # Host 路由与会话操作测试
│   └── client.test.js      # 浏览器半的求值、helper 与契约守卫
├── locale/                 # 插件页的 meta.title / description / detail
│   ├── en.json
│   └── zh.json
├── docs/                   # 插件页附图（纯路径，无 <text>）
│   ├── DETAIL.md
│   ├── DETAIL.zh.md
│   ├── preview.svg
│   └── preview.zh.svg
├── scripts/
│   └── make-previews.mjs   # 用系统字体把附图文字转成路径
├── icon.svg                # 插件页图标（36×36）
├── cordis.patch.yml        # Host 挂载配置
├── package.json            # 插件声明
└── assets/                 # 早期深色截图
```

## License

[MIT](./LICENSE)
