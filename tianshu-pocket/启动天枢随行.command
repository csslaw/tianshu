#!/bin/bash
set -eu
umask 077
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || ! test -x /opt/homebrew/bin/openssl; then
  echo '本版本需要本机已有较新版的运行环境和加密工具，请查看试用说明。'
  exit 1
fi
if node bridge/check-panel.mjs; then
  echo '随行入口已在运行，已重新打开本机配对页。'
  exit 0
elif [[ $? -eq 2 ]]; then
  exit 1
fi
echo '请保持本窗口开启。在电脑上的配对页可以刷新二维码或停止服务。'
exec node bridge/server.mjs --open
