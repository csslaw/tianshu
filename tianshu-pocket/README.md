# 天枢随行 0.3.0

用安卓手机查看 Mac 上天枢的任务、协作室和成果，回复问题、审批或发起任务。电脑执行任务，手机通过配对访问。请只给自己的手机扫码。

## 准备电脑

适用于苹果芯片 Mac。安装本分支构建的天枢桌面版并启动本地服务，默认端口为 3773。需要 Homebrew 安装的 Node.js 26 和 OpenSSL 3，部分文档预览需要 Python 3。安卓端最低支持 Android 8。

桌面入口从个人主目录下的 `dev/tianshu-pocket` 启动独立连接程序。在仓库根目录执行以下命令。已有同名目录时请先核对目录用途，保留已有文件。

```sh
mkdir -p "$HOME/dev"
test ! -e "$HOME/dev/tianshu-pocket" && ln -s "$PWD/tianshu-pocket" "$HOME/dev/tianshu-pocket"
cd tianshu-pocket
npm ci
```

## 构建安卓客户端

使用标准位置的 Android Studio、安卓 SDK 平台 35 和构建工具 35.0.0。在随行目录运行以下命令。首次构建从 Maven Central 获取 ZXing Core 3.5.3 并校验 SHA-256。也可将对应依赖预放在 `lib/zxing-core-3.5.3.jar`。

```sh
bash identity.sh
bash build.sh
cp "$(cat builds/latest)" builds/Tianshu-Pocket-0.3.0.apk
```

首次运行会为当前电脑账号创建签名。覆盖安装必须使用原签名。构建产物留在本地。

## 连接和提醒

1. 电脑和手机连接同一可信局域网，在电脑版左下角选择「手机连接」。也可以从随行目录运行「启动天枢随行.command」，用这种方式时保留终端窗口。
2. 「下载安卓客户端」生成仅在同一局域网可用的限时下载码。用手机相机下载，安装前核对电脑显示的校验值。也可以通过数据线安装。
3. 在安卓应用内扫描「连接手机」的配对码。配对会授予项目文件读取、发起任务和审批等权限。不要分享配对码、管理链接或截图。手机授权最长 24 小时，授权到期或连接服务重启后需重新扫码。可在电脑端解除授权。
4. 允许手机通知后，任务完成、失败、待回复或待审批时默认全局提醒。系统省电策略和后台运行时限可能暂停监看。电脑需要保持唤醒、联网且天枢在运行。
5. 可按需勾选「打开天枢时自动启动手机连接服务」，下次随本地桌面服务静默启动。

## 可选中转

默认只用局域网。需要外出使用时，自行部署透明 TCP 转发，通过自己的安全隧道转到这台 Mac 的回环端口 43774，保持端到端加密。先在电脑「备用中转设置」保存自己的 HTTPS 主机和端口，再配对。更换地址前请先解除授权。仅填写地址不会自动部署转发服务。

`relay/relay.py` 是可选示例，需要分别设置 `TIANSHU_PUBLIC_PORT` 与 `TIANSHU_UPSTREAM_PORT`。它随所属会话运行。请自行管理服务端访问权限与安全隧道。

连接资料和安卓签名分别保存在当前用户的应用支持目录 `Tianshu Pocket/connection` 和 `Tianshu Pocket/signing` 下。不要复制到仓库或分发包。

## 测试

运行 `node --test bridge/*.test.mjs`。本地安装了 Chrome 且网页工程依赖就绪时，可设置 `POCKET_BROWSER_FIXTURES=1` 加测浏览器内嵌预览。
