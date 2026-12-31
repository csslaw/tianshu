#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
export ANDROID_HOME="$HOME/Library/Android/sdk"
build_tools="$ANDROID_HOME/build-tools/35.0.0"
if [ ! -d "$build_tools" ]; then
  build_tools="$(ls -1d "$ANDROID_HOME"/build-tools/* 2>/dev/null | sort -V | tail -n 1)"
fi
export PATH="$JAVA_HOME/bin:$build_tools:/opt/homebrew/bin:$PATH"
plat="$ANDROID_HOME/platforms/android-35/android.jar"
if [ ! -f "$plat" ]; then
  plat="$(ls -1 "$ANDROID_HOME"/platforms/android-*/android.jar 2>/dev/null | sort -V | tail -n 1)"
fi
test -f "$plat"
mkdir -p builds
zxing=lib/zxing-core-3.5.3.jar
expected=8d8064c1636fdaef7189dd9055c7d59950a8940a12f2293956446ec3c109fd82
if ! test -f "$zxing"; then
  mkdir -p lib
  zxing=$(mktemp -d builds/dependency.XXXXXXXX)/core-3.5.3.jar
  curl --fail --silent --show-error --proto '=https' --retry 2 \
    https://repo.maven.apache.org/maven2/com/google/zxing/core/3.5.3/core-3.5.3.jar -o "$zxing"
fi
printf '%s  %s\n' "$expected" "$zxing" | shasum -a 256 -c -
if [ "$zxing" != lib/zxing-core-3.5.3.jar ]; then
  cp "$zxing" lib/zxing-core-3.5.3.jar
fi
d=$(mktemp -d builds/pocket.XXXXXXXX)
mkdir -p "$d"/{gen,classes,dex}
mkdir -p "$d/res"
cp -R android/res/drawable android/res/xml "$d/res/"
aapt2 compile --dir "$d/res" -o "$d/resources.zip"
aapt2 link -o "$d/raw.apk" -I "$plat" --manifest android/AndroidManifest.xml --java "$d/gen" "$d/resources.zip"
find android/src "$d/gen" -name '*.java' > "$d/sources"
javac -classpath lib/zxing-core-3.5.3.jar -encoding UTF-8 -source 8 -target 8 -bootclasspath "$plat:$build_tools/core-lambda-stubs.jar" -d "$d/classes" @"$d/sources"
jar cf "$d/classes.jar" -C "$d/classes" .
d8 --min-api 26 --lib "$plat" --output "$d/dex" "$d/classes.jar" lib/zxing-core-3.5.3.jar
zip -q -j "$d/raw.apk" "$d"/dex/classes*.dex
zip -q -r "$d/raw.apk" notices
zipalign -p 4 "$d/raw.apk" "$d/aligned.apk"
sign="$HOME/Library/Application Support/Tianshu Pocket/signing"
apksigner sign --ks "$sign/pocket.p12" --ks-pass "file:$sign/store-pass" --out "$d/Tianshu-Pocket-0.5.1.apk" "$d/aligned.apk"
apksigner verify --verbose "$d/Tianshu-Pocket-0.5.1.apk"
aapt dump badging "$d/Tianshu-Pocket-0.5.1.apk" | head -14 || true
printf '%s\n' "$d/Tianshu-Pocket-0.5.1.apk" > builds/latest
cat builds/latest
