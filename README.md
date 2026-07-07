# 🐋 PanelWhale

<p align="center">
  <img src="https://img.shields.io/badge/python-3.8+-blue.svg" alt="Python">
  <img src="https://img.shields.io/badge/GNOME-Project-4A86CF?logo=gnome&logoColor=white" alt="Platform">
  <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License">
  <img src="https://img.shields.io/badge/memory-~80MB-lightgrey.svg" alt="Memory">
</p>

一款轻量级 Linux 桌面应用，在顶部状态栏显示 [DeepSeek](https://platform.deepseek.com) API 余额与用量，支持消耗统计、余额告警、模型级 Token 分析、交互式控制面板和 GTK 设置窗口。同时适配 Windows 系统。

在 GNOME 桌面上优先使用原生 Shell 扩展，扩展未安装时自动回退到 AppIndicator3 托盘模式；非 GNOME 桌面直接使用 AppIndicator3。

本项目基于 [DeepSeekMonitor](https://github.com/JayHome137/DeepSeekMonitor) 及 [DeepSeekMonitorWindows](https://github.com/Joyi-code/DeepSeekMonitorWindows) 项目改进。同时为 Linux(GNOME)/Windows 适配，提供更丰富的功能和更友好的用户体验。

## ✨ 功能特性

- **状态栏常驻** — GNOME 顶部状态栏 / Windows 托盘直接显示余额，一目了然
- **用量统计** — 配置 Usage Token 后，右键菜单/展开菜单显示本月总费用及 Flash / Pro 模型 Token 量、缓存命中率
- **右键菜单** — 查看余额明细、近期消耗、今日累计、本月用量
- **控制面板** — 包含余额、模型用量、缓存命中堆叠柱状图、日/小时消耗折线图、Flash / Pro 详情页
- **设置管理** — 点击 Settings 配置 API Key、Usage Token、轮询间隔、告警阈值、开机自启
- **本地存储** — 会话消费 JSON 存储，重启后自动恢复今日累计
- **systemd 托管** — 不依赖终端、崩溃自动重启、开机自启
- **资源友好** — 约 80MB 内存，空闲 CPU 使用率为零
- **余额告警** — ≤¥5 显示🟡、≤¥1 显示🔴；跨阈值弹出桌面通知
- **快捷充值** — 余额低时菜单出现 Charge 按钮，一键跳转 DeepSeek 充值页

## 安装

### Linux
```bash
cd PanelWhale
chmod +x install.sh
./install.sh
```

安装脚本会自动检测 GNOME Shell 并安装原生扩展，非 GNOME 桌面则使用 AppIndicator3 托盘模式。
> `sudo` 仅用于安装系统包。程序本身以普通用户身份运行。     

### Windows
 [Releases](https://github.com/stephenzhang0529/PanelWhale/releases) 提供了所需的 `.exe` 安装包。

## 配置
### GNOME
可通过以下方式修改配置：
- **扩展设置**：在 GNOME 扩展管理器中打开 PanelWhale 的设置页，调整显示选项和轮询间隔
- **GTK 设置窗口**：在扩展设置页点击「Open Settings Window」，配置 API Key、Usage Token、告警阈值、开机自启
- **配置文件**：直接编辑 `~/.config/panelwhale/config.yaml`：

```yaml
api_key: "sk-your-api-key-here"

# Usage Token（可选）— 登录 platform.deepseek.com 后在浏览器控制台执行：
#   JSON.parse(localStorage.userToken).value
usage_token: ""

poll_interval_seconds: 300          # 余额轮询间隔（秒），最小 30
usage_poll_interval_seconds: 3600   # 用量轮询间隔（秒），最小 600
alert_threshold_yellow: 5.0         # ≤5 元 → 黄色告警
alert_threshold_red: 1.0            # ≤1 元 → 红色告警
```

或使用环境变量：`DEEPSEEK_API_KEY`、`DEEPSEEK_USAGE_TOKEN`。改配置后重启：

```bash
systemctl --user restart panelwhale
```
### Windows
可编辑配置文件 `%APPDATA%\PanelWhale\config.yaml`


## 使用
### GNOME 面板（Shell 扩展）
GNOME 桌面优先使用原生 Shell 扩展：扩展启用时自动启动后台服务，禁用时自动停止。

- **状态栏显示** — 余额图标常驻顶部栏，金额变动带脉冲动画
- **左键点击** — 展开菜单（余额详情、用量统计、控制面板、设置、充值、刷新）
- **扩展设置** — 在 GNOME 扩展管理器中打开扩展设置，可调整轮询间隔、动画开关、用量显示，并启动完整 GTK 设置窗口

> 如果扩展未安装，PanelWhale 自动回退到 AppIndicator3 托盘模式，功能与下图相同。

#### 顶部状态栏常驻显示及右键菜单
![Right-click Menu](assets/menu.png)
#### 控制面板（Open Control Panel）
![Control Panel](assets/panel.png)
#### 设置面板（Settings）
![Settings](assets/setting.png)



### Windows 托盘
- **鼠标悬停** — 显示余额和今日消费提示
- **左键单击** — 在浏览器中打开控制面板
- **右键单击** — 展开菜单（余额详情、刷新、充值、设置、退出）


## 项目结构

```
PanelWhale/
├── main.py                          # 入口，平台检测 & 调度
├── config.yaml                      # 示例配置文件
├── panelwhale.spec                  # PyInstaller 打包配置
├── install.sh / uninstall.sh        # Linux(GNOME) 安装/卸载脚本
├── dev-preview.sh                   # 开发预览脚本
├── systemd/
│   └── panelwhale.service           # systemd 用户服务
├── scripts/
│   ├── generate_fake_data.py        # 生成测试用假数据
│   └── test_balance_display.py      # 测试余额指示器颜色
├── extension/                       # GNOME Shell 扩展 (GNOME 45+)
│   ├── extension.js                 # 面板图标、菜单、状态轮询
│   ├── prefs.js                     # 扩展设置窗口 (GTK 设置启动器)
│   ├── metadata.json                # 扩展元数据
│   ├── stylesheet.css               # 面板样式
│   ├── schemas/                     # GSettings schema
│   └── deepseek-color.png           # 图标
└── monitor/
    ├── config.py                    # 配置加载 / 保存 + 平台路径
    ├── api.py                       # DeepSeek 余额 API 客户端
    ├── usage_api.py                 # 平台用量 / 费用 API 客户端
    ├── usage_cache.py               # 用量数据持久化缓存
    ├── store.py                     # 余额历史 + 会话日志
    ├── indicator.py                 # AppIndicator3 托盘图标（非 GNOME 回退）
    ├── windows_tray.py              # Windows 系统托盘指示器
    ├── report.py                    # 日消费汇总存储
    ├── panel.py                     # 控制面板 HTML 生成器
    ├── settings.py                  # GTK 设置窗口（GNOME）
    ├── status_bridge.py             # 状态桥接：后端 → 扩展 status.json
    ├── panel_template.html          # 控制面板 HTML 模板（中/EN i18n）
    └── deepseek-color.png           # DeepSeek Logo 图标
```

## 许可证

MIT
