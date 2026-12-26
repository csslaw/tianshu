#!/bin/bash
set -euo pipefail
umask 077
sign="$HOME/Library/Application Support/Tianshu Pocket/signing"
mkdir -p "$sign"
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export PATH="/opt/homebrew/bin:$JAVA_HOME/bin:$PATH"
if [[ -e "$sign/pocket.p12" ]]; then
  test -f "$sign/store-pass" || { echo '已存在签名证书，缺少原密码文件。';exit 1; }
  echo '已保留本机签名证书。'
  exit 0
fi
if [[ ! -e "$sign/store-pass" ]]; then openssl rand -hex 24 > "$sign/store-pass"; fi
keytool -genkeypair -alias pocket -storetype PKCS12 -keystore "$sign/pocket.p12" -keyalg RSA -keysize 3072 -validity 9000 -dname "CN=Tianshu Android" -storepass:file "$sign/store-pass"
