# GameRsp

局域网游戏库迁移客户端。把已经下载好的游戏目录直接传到另一台电脑，让对方的启动器继续识别，避免重新下载。

- 当前版本：**0.1.5**
- 平台：Windows 10 / 11 x64
- 技术栈：Electron 33 + Node.js + 原生 HTML/CSS/JS
- 仅面向可信局域网，不含账号与鉴权

## 功能

- **识别本机游戏**：直接读取 Steam、Epic、米哈游启动器自己的索引，不扫盘猜测。
  - Steam：`libraryfolders.vdf` + `appmanifest_<appid>.acf`，过滤 Steamworks 公共运行库。
  - Epic：`LauncherInstalled.dat` + `Manifests/*.item`，只保留 `AppCategories` 含 `games` 的项。
  - 米哈游：`HKCU\Software\miHoYo\HYP\1_1\<biz>` 与 `config.ini`；未登记时回退扫描启动器 `games` 目录。
- **双向点对点传输**：两台电脑互为发送端和接收端，通过 HTTP 传输，不经过第三方服务器。
- **断点续传**：接收端按“相对路径 + 文件大小”校验，已完成的文件自动跳过；传输中可取消。
- **传输记录快捷操作**：发送记录可直接打开源目录，接收记录可直接打开落盘目录；失败或取消的发送任务支持一键“续传”。
- **自定义路径**：除启动器游戏外，也可以把任意目录作为自定义游戏发送。
- **局域网自动发现**：UDP 广播/组播发现同网段的 GameRsp 设备，点一下即可连接；也支持手动填写 IP 和端口。
- **接收后按启动器落地**：优先写入本机对应启动器的游戏目录，检测不到时回落到设置里的接收目录。
- **启动器识别**：
  - Steam：随传输写入 `appmanifest_<appid>.acf`，重启 Steam 后显示为已安装。
  - Epic：随传输导入 `.item` 清单并同步 `LauncherInstalled.dat`，重启 Epic 后识别。
  - 米哈游：启动器使用私有数据库，无法自动登记；传输完成后在记录里点“定位游戏”，选择接收目录即可。
- **性能优化**：按平均文件大小自适应并发（小文件最多 12 路），keep-alive 连接复用，接收端直接写入目标文件，海量小文件吞吐更高。
- **速度显示**：2.5 秒滑动窗口、500ms 采样，避免速度与剩余时间剧烈跳动。
- **真实图标**：从游戏主程序提取 256×256 图标并缓存，失败时回退启动器图标。

## 支持范围

| 启动器 | 识别本机游戏 | 接收后自动识别 | 说明 |
| --- | --- | --- | --- |
| Steam | 支持 | 支持 | 写入 `appmanifest_<appid>.acf`，需接收目录位于已注册的 Steam 库 |
| Epic | 支持 | 支持（0.1.5+） | 导入 `.item` 并更新 `LauncherInstalled.dat` |
| 米哈游 | 支持 | 手动 | 传输完成后在启动器里“定位游戏”选择目录 |
| Xbox / Microsoft Store | 不支持 | 不支持 | MSIX 为设备级注册，无法通过拷贝迁移 |

## 使用

### 安装

1. 在两台电脑上安装 `GameRsp-Setup-<version>.exe`（当前用户安装，无需管理员权限）。
2. 安装包未做代码签名，SmartScreen 提示时选择“更多信息 → 仍要运行”。
3. 首次启动允许 Windows 防火墙的“专用网络”访问：
   - TCP `24800`（传输，占用时自动顺延）
   - UDP `24801`（设备发现）

### 配置

打开“设置”：

| 设置项 | 说明 |
| --- | --- |
| 设备名称 | 对方在设备列表里看到的名字 |
| 目标 IP | 可留空，等左侧自动发现后点选；也可手动填写 |
| 本机端口 / 目标端口 | 默认 `24800` |
| 允许接收 | 作为接收端时必须打开 |
| 接收目录 | 回退目录；启动器目录不可用时落到这里 |

自动发现依赖 UDP 广播。路由器开启 AP 隔离或防火墙拦截时，改为手动填写对端 IP 和端口。

### 发送与接收

1. 左侧“局域网设备”选择对端，顶部状态变为“在线”。
2. 在“游戏库”里选择游戏，点“发送”；自定义目录通过“游戏库 → 自定义路径”添加。
3. “传输记录”查看进度、速度、剩余时间，可取消；底部传输条会显示当前任务。
4. 接收端同样能看到“接收”任务。中途失败或取消后，可在“传输记录”里点“续传”重新发送，已完成的文件会自动跳过；记录里的“打开源目录/打开文件夹”可直接定位到磁盘位置。

### 接收目录规则

- Steam 游戏：本机 Steam 库的 `steamapps\common\<游戏名>`。
- Epic / 米哈游：本机对应游戏安装目录的上一级。
- 找不到对应启动器或目录不可写：回落到设置里的接收目录。
- 自定义路径：固定使用接收目录。
- 每个接收目录都会写入 `.gamersp/manifest.json` 记录来源与统计信息，请勿删除 `.gamersp` 目录。

## 工作原理

### 端口与接口

接收端监听 `0.0.0.0:24800`（被占用时向后顺延）：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/ping` | 探测对端、获取设备名与接收状态 |
| POST | `/api/transfers` | 创建传输任务 |
| GET | `/api/transfers` | 列出接收任务 |
| POST | `/api/transfers/:id/check` | 校验已有文件，返回缺失列表 |
| PUT | `/api/transfers/:id/file?rel=` | 上传单个文件 |
| POST | `/api/transfers/:id/complete` | 完成并写入 manifest / 启动器清单 |
| POST | `/api/transfers/:id/cancel` | 取消传输 |

UDP `24801` 每 3 秒广播设备信息（`deviceId`、`deviceName`、端口、接收状态），12 秒无心跳视为离线。

### 传输策略

- 平均文件 ≤512KB 用 12 路并发，≤2MB 用 10 路，≤8MB 用 8 路，更大用 4 路；可用环境变量 `GAMERSP_CONCURRENCY` 覆盖。
- 连接池 32、服务端 keep-alive 60 秒、1MB 读写缓冲，减少海量小文件的连接与系统调用开销。
- 接收端直接写入目标文件，不再生成临时文件后 rename；失败时删除半成品，续传按大小重新校验。
- 速度 = 2.5 秒滑动窗口内的字节增量，固定 500ms 采样上报。

## 项目结构

```text
GameRsp/
├─ main/                        Electron 主进程
│  ├─ main.js                   窗口、IPC、服务生命周期、截图模式
│  ├─ preload.js                渲染层安全桥接
│  └─ lib/
│     ├─ games/                 启动器识别与接收目录
│     │  ├─ index.js            汇总扫描
│     │  ├─ steam.js            Steam 库与 appmanifest
│     │  ├─ epic.js             Epic 清单与 LauncherInstalled.dat
│     │  ├─ mihoyo.js           米哈游注册表、config.ini、games 目录回退
│     │  ├─ receiveRoot.js      按启动器定位接收目录
│     │  └─ icons.js            游戏主程序图标提取
│     ├─ transfer/              HTTP 收发与测速
│     │  ├─ server.js           接收端服务
│     │  ├─ client.js           发送端与并发调度
│     │  └─ speed.js            滑动窗口速度计算
│     ├─ sys/                   VDF 解析、Win32 调用、文件工具
│     ├─ discovery.js           UDP 局域网发现
│     ├─ settings.js            配置持久化
│     ├─ history.js             传输历史
│     ├─ iconCache.js           PNG 图标缓存
│     └─ launchers.js           启动器图标
├─ renderer/                    渲染层（原生 HTML/CSS/JS）
│  ├─ index.html                页面骨架
│  ├─ app.js                    页面渲染与交互
│  ├─ styles.css                UU 风格样式
│  └─ mock.js                   浏览器 / 截图模式假数据
├─ build/                       应用图标与生成脚本
├─ dist/                        安装包构建产物（已忽略）
└─ package.json
```

## 开发

要求 Node.js 18+。

```bash
npm install        # 安装依赖
npm start          # 开发模式启动
npm run dist       # 构建 NSIS 安装包到 dist/
```

截图调试（不需要真实数据）：

```bash
npx electron . --screenshot=shot.png --view=device --mock --wait=5000
```

`--view` 可选 `device`、`local`、`library`、`transfers`、`settings`。截图模式会加载 `renderer/mock.js` 的模拟数据。

配置文件位置：

- 开发模式：`%APPDATA%\gamersp\settings.json`、`history.json`
- 安装版：`%APPDATA%\GameRsp\settings.json`、`history.json`
- 图标缓存：上述 userData 目录下的 `icon-cache/`

## 安全说明

- 传输没有鉴权与加密，只适用于可信内网；不要把 TCP `24800`、UDP `24801` 暴露到公网。
- 接收端只写入任务目录内的相对路径，拒绝路径越界。
- 建议给接收目录配置杀毒软件排除项，避免实时扫描拖慢海量小文件写入。

## 已知限制

- 米哈游启动器不支持自动登记，接收后需要手动“定位游戏”。
- Xbox / Microsoft Store 游戏（MSIX）无法迁移。
- 接收端不会删除发送端的源文件，确认传输完成后再手动清理。
- 实际速度受对端网卡、Wi-Fi、接收磁盘和杀毒软件影响；千兆约 110–118 MB/s，2.5G 约 290 MB/s。
