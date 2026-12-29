# DSH 插件合集

为 DeepSeek Harness 的 Web 界面和 dsh-go 收集的三个独立插件。点击插件名查看截图、配置与兼容性说明。

| 插件 | 版本 | 用途 |
| --- | --- | --- |
| [归档会话管理](./dsh-better-archive/) | 0.11.1 | 在侧栏或设置中搜索、恢复和删除归档会话 |
| [网页抓取](./dsh-web-fetch-hub/) | 1.0.1 | 在同一插件中配置 Exa Contents 和 Firecrawl Scrape |
| [渠道余额](./dsh-go-balance/) | 0.15.0 | 在 dsh-go 查看余额和 Codex 额度，管理渠道和账号 |

## 安装

在运行 DSH 的主机上克隆一次仓库。进入仓库后，按需选择插件安装。下面以 Web 配置和归档会话插件为例。

```sh
git clone https://github.com/huahai0202/dsh-plugin.git
cd dsh-plugin
dsh plugin --profile web add ./dsh-better-archive
```

| 其他插件 | 在仓库根目录运行 |
| --- | --- |
| 网页抓取 | `dsh plugin --profile web add ./dsh-web-fetch-hub` |
| 渠道余额 | `dsh plugin --profile web add ./dsh-go-balance` |

将 `web` 换成你使用的配置名。安装后重启对应的 DSH 服务，保留本地插件目录。要更新源码，在仓库根目录运行 `git pull --ff-only`，再重启服务。

## 使用前检查

- **归档会话管理**需要 Node.js 24.9+ 和兼容的 DSH 0.2.2 版本。插件页可以分别开关侧栏和设置中的入口。
- **网页抓取**默认启用 Exa。使用 Firecrawl 时，请按[通道设置](./dsh-web-fetch-hub/README.md#enable-the-channels-you-want)配置凭据和 `fetchProvider`。
- **渠道余额**的包名是 `local-balance`。渠道管理依赖 Jet Hub，原生界面需要 dsh-go 桥接。账号备份可能包含登录凭据，请保存在私人目录中，不要上传或贴到 Issue。

## 开发

各子目录保留独立的 `package.json`、测试和 MIT 许可证。在对应插件目录执行 `npm test`。渠道余额插件的备份权限测试需要支持 POSIX 文件权限的环境。
