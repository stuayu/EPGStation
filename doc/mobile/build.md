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

## iOS

iOS のビルドには macOS、Xcode と iOS Simulator SDK が必要です。Command Line Tools だけではビルドできません。Xcode の選択をシステム全体で変更せず、各コマンドに `DEVELOPER_DIR` を指定できます。初回は `client/` と `mobile/` でそれぞれ `npm ci` を実行します。

```sh
cd client && npm ci && npm run build && cd ..
cd mobile && npm ci && npx cap sync ios && cd ..
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test --package-path mobile/ios/EPGSGateway
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcodebuild -project mobile/ios/App/App.xcodeproj -scheme App -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build
```

最後のコマンドは署名なしの Simulator 向けビルドです。実機へのインストールには Xcode で署名と対象端末の設定が必要です。Swift の整形と確認は次のように行います。

```sh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun swift-format format -i --recursive mobile/ios/EPGSGateway mobile/ios/App/App
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun swift-format lint --recursive mobile/ios/EPGSGateway mobile/ios/App/App
```

iOS の接続先設定は Keychain に保存されます。初回起動時に外部 URL と必要な認証情報を設定してください。ローカルゲートウェイを経由して同梱 Web UI と上流 API にアクセスします。平文 HTTP の接続先は入力時に検証されます。

Android では初回起動時に接続先を登録します。LAN の EPGStation は `http://192.168.x.x:8888` のような平文 HTTP が普通なので、平文 HTTP は許可しています (`network_security_config.xml` の base-config)。ただし認証情報 (CF Service Token / Basic) を付けたまま公開ホストへ平文 HTTP で接続する設定は、保存時に拒否します (プライベート・ループバック・リンクローカル・`.local` は許可)。Cloudflare 経由の動画配信の利用条件は利用者自身で確認し、必要に応じて VPN / WARP / LAN 直結を使用してください。
