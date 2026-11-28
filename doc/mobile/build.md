# モバイルアプリのビルド

`mobile/` は既存の `client/dist` を同梱する独立した Capacitor プロジェクトです。Node.js 24 / npm 11、JDK 21、Android SDK Platform 36・Build Tools 36.0.0・Platform Tools が必要です。初回はルートと `client/` の依存に加えて `cd mobile && npm ci` を実行してください。

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
export PATH="$JAVA_HOME/bin:$PATH"
export ANDROID_HOME=/opt/homebrew/share/android-commandlinetools
npm run build:android
cd mobile/android && ./gradlew testDebugUnitTest
```

Gradle の既定キャッシュが書き込み不可の場合は、実行前に `export GRADLE_USER_HOME=/private/tmp/epgs-mobile-gradle ANDROID_USER_HOME=/private/tmp/epgs-mobile-android` を指定します。

`npm run build:android` は Web UI をビルドして `cap sync android` で同梱後、デバッグ APK を生成します。APK は `mobile/android/app/build/outputs/apk/debug/app-debug.apk` にあります。`npm run build:web` は Web UI のみ、`npm run build:all` は Android と iOS を順にビルドします。

iOS のビルドには Xcode と iOS Simulator SDK が必要です。`npm run build:ios` は Web UI ビルド、`cap sync ios`、署名なし simulator ビルドを実行します。Xcode の CLI ツールだけではビルドできません。iOS ゲートウェイは別フェーズです。

Android では初回起動時に接続先を登録します。ローカルゲートウェイ以外の平文 HTTP は Android のネットワークセキュリティ設定で禁止されます。LAN 接続先も HTTPS を使用してください。Cloudflare 経由の動画配信の利用条件は利用者自身で確認し、必要に応じて VPN / WARP / LAN 直結を使用してください。
