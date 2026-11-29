<template>
    <v-main>
        <TitleBar title="設定"></TitleBar>
        <transition name="page">
            <div v-if="isShow" ref="appContent" class="app-content">
                <v-container>
                    <!-- 保存ボタンはページ最下部にあり、設定項目が多いと画面外に出るため、
                         未保存であることは最上部に出したうえでスクロールに追従させる -->
                    <div v-if="isDirty === true" class="unsaved-bar mb-4">
                        <v-alert type="warning" variant="flat" density="compact" class="d-flex align-center">
                            <div class="d-flex align-center flex-wrap ga-2">
                                <span class="text-body-2">未保存の変更があります (保存せずに移動すると破棄されます)</span>
                                <v-spacer></v-spacer>
                                <v-btn size="small" variant="outlined" v-on:click="save">保存</v-btn>
                            </div>
                        </v-alert>
                    </div>
                    <v-btn v-if="isShowSystemSettings === true" block color="primary" class="mb-4" to="/settings/system">サーバー設定を開く</v-btn>
                    <!-- サーバー設定の導線が機能フラグ由来で消えたのか、config 取得失敗で消えたのかを区別できるようにする -->
                    <v-alert v-else-if="isServerConfigMissing === true" type="warning" variant="tonal" class="mb-4">
                        <div class="d-flex align-center flex-wrap ga-2">
                            <span class="text-body-2">サーバーの設定情報を取得できていないため、サーバー設定への導線を表示できません。</span>
                            <v-spacer></v-spacer>
                            <v-btn size="small" variant="outlined" :loading="isRetryingServerConfig" @click="retryFetchServerConfig">再取得</v-btn>
                        </div>
                    </v-alert>
                    <!-- 認証が有効なときだけログイン状態を出す -->
                    <v-card v-if="isAuthEnabled === true" class="mx-auto mb-4" max-width="800">
                        <v-card-text class="d-flex align-center ga-2 flex-wrap">
                            <template v-if="loginUserName !== null">
                                <span class="text-body-2">{{ loginUserName }} としてログイン中</span>
                                <v-chip v-if="isAdmin === true" size="x-small" color="deep-purple" variant="flat">システム管理者</v-chip>
                                <v-spacer></v-spacer>
                                <v-btn size="small" variant="outlined" @click="logout">ログアウト</v-btn>
                            </template>
                            <template v-else>
                                <span class="text-body-2">ログインしていません (閲覧・予約などは利用できます)</span>
                                <v-spacer></v-spacer>
                                <v-btn size="small" color="primary" variant="flat" @click="login">ログイン</v-btn>
                            </template>
                        </v-card-text>
                    </v-card>

                    <v-card class="mx-auto mb-4" max-width="800">
                        <v-list-item>
                            <div class="d-flex flex-row align-center my-2" style="width: 100%">
                                <div style="flex: 1 1 auto; min-width: 0">
                                    <v-list-item-title class="text-subtitle-1">設定をサーバーと同期する</v-list-item-title>
                                    <v-list-item-subtitle v-if="isAuthEnabled !== true">
                                        表示・実況などの設定を端末間で同期します。認証無効時は全端末で共有されます。
                                    </v-list-item-subtitle>
                                    <v-list-item-subtitle v-else-if="loginUserName !== null">
                                        表示・実況などの設定を、このユーザーの端末間で同期します。端末ごとに設定できます。
                                    </v-list-item-subtitle>
                                    <v-list-item-subtitle v-else>設定同期にはログインが必要です。匿名アクセスは設定の取得だけ利用できます。</v-list-item-subtitle>
                                </div>
                                <v-switch
                                    :model-value="clientSettingsSyncEnabled"
                                    :disabled="isAuthEnabled === true && loginUserName === null"
                                    hide-details
                                    @update:model-value="toggleClientSettingsSync"
                                ></v-switch>
                            </div>
                        </v-list-item>
                    </v-card>

                    <v-dialog v-model="showClientSettingsSyncChoice" max-width="480">
                        <v-card>
                            <v-card-title>同期する設定を選択</v-card-title>
                            <v-card-text>サーバーに保存された設定があります。どちらを使いますか？</v-card-text>
                            <v-card-actions class="flex-wrap">
                                <v-spacer></v-spacer>
                                <v-btn variant="text" @click="chooseClientSettingsLocal">この端末の設定をサーバーへ送る</v-btn>
                                <v-btn color="primary" @click="chooseClientSettingsServer">サーバーの設定をこの端末に反映</v-btn>
                            </v-card-actions>
                        </v-card>
                    </v-dialog>

                    <v-card class="mx-auto" max-width="800">
                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">全般</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">オフライン用に番組表などを保存する</v-list-item-title>
                                        <v-list-item-subtitle>通信失敗時に番組表・予約・ルールを表示します (端末内、最大30MB)</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableOfflineApiCache"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <v-btn size="small" variant="outlined" @click="clearOfflineApiCache">保存したデータを消去</v-btn>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">PWA</v-list-item-title>
                                        <v-list-item-subtitle>PWAを有効化する(※再読込後有効になります)</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnablePWA"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">OSカラーテーマ</v-list-item-title>
                                        <v-list-item-subtitle>OSのカラーテーマに連動させる</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="shouldUseOSColorTheme"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">ダークテーマ</v-list-item-title>
                                        <v-list-item-subtitle>ダークテーマを有効化する</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="isForceDarkTheme" :disabled="shouldUseOSColorTheme"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">テーマカラー</v-list-item-title>
                                        <v-list-item-subtitle>ヘッダー・メニュー・スイッチ・進捗バーの色</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select v-model="themeColor" :items="themeColorItems" class="theme-color"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">半角表示</v-list-item-title>
                                        <v-list-item-subtitle>強制的に半角表示にする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isHalfWidthDisplayed"></v-switch>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">再生</div>
                                <div class="my-2">
                                    <v-select
                                        v-model="storageModel.tmp.liveBufferProfile"
                                        :items="liveBufferProfileItems"
                                        label="ライブのバッファ"
                                        hint="低遅延は放送に近く、安定性は追従するまでの余裕を広げます。自動は次回の接続から調整します。ネイティブ HLS と MPEG-2 直接再生には適用されません。"
                                        persistent-hint
                                    ></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">既定の画質</v-list-item-title>
                                        <v-list-item-subtitle>再生開始時に優先する画質です</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select v-model="preferredQuality" :items="playbackQualityItems" class="playback-quality-setting"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">映像補正</v-list-item-title>
                                        <v-list-item-subtitle>古い映像の明るさや走査線を自動調整します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select v-model="videoCorrection" :items="videoCorrectionItems" class="playback-small-setting"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">HDR</v-list-item-title>
                                        <v-list-item-subtitle>対応端末では明るさの情報を保ったまま再生します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select v-model="hdrMode" :items="hdrModeItems" class="playback-small-setting"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">再生前に画質を選ぶ</v-list-item-title>
                                        <v-list-item-subtitle>毎回、再生画質を確認します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="chooseQualityBeforePlay"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">モバイル回線では画質を下げる</v-list-item-title>
                                        <v-list-item-subtitle>通信量を抑えるため自動選択を調整します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="lowerQualityOnMobile"></v-switch>
                                </div>
                                <div class="mt-4 text-subtitle-2">この端末の再生能力</div>
                                <div
                                    v-if="clientCapabilities !== null"
                                    data-testid="client-capability-report"
                                    :data-capabilities="JSON.stringify(clientCapabilities)"
                                    class="text-body-2 mt-1"
                                >
                                    HEVC {{ capabilityLabel(clientCapabilities.hevc) }} / HEVC Main10 (10bit SDR) {{ capabilityLabel(clientCapabilities.hevcMain10) }} / HDR
                                    {{ capabilityLabel(clientCapabilities.hdr) }} / MPEG-2端末変換 {{ capabilityLabel(clientCapabilities.mpeg2toh264) }}
                                </div>
                                <div v-else class="text-body-2 mt-1">判定中…</div>
                                <v-btn size="small" variant="outlined" class="mt-2" :loading="clientCapabilitiesLoading" @click="refreshClientCapabilities">能力を再判定</v-btn>
                                <template v-if="isNativeAppPlatform === true">
                                    <div class="mt-4 text-subtitle-2">アプリの設定</div>
                                    <div class="my-2 d-flex flex-row align-center">
                                        <div style="flex: 1 1 auto; min-width: 0">
                                            <v-list-item-title class="text-subtitle-1 setting-wrap-title">バックグラウンドで音声のみ再生する</v-list-item-title>
                                            <v-list-item-subtitle>アプリを閉じたあとも音声だけ再生を続けます</v-list-item-subtitle>
                                        </div>
                                        <v-switch v-model="backgroundAudioEnabled" hide-details></v-switch>
                                    </div>
                                    <div class="my-2 d-flex flex-row align-center">
                                        <div style="flex: 1 1 auto; min-width: 0">
                                            <v-list-item-title class="text-subtitle-1 setting-wrap-title">音質</v-list-item-title>
                                            <v-list-item-subtitle>音声のみ再生するときの音質です</v-list-item-subtitle>
                                        </div>
                                        <v-select
                                            v-model="backgroundAudioBitrate"
                                            :items="backgroundAudioBitrateItems"
                                            :disabled="backgroundAudioEnabled === false"
                                            hide-details
                                            class="playback-small-setting"
                                        ></v-select>
                                    </div>
                                    <div class="my-2 d-flex flex-row align-center">
                                        <div style="flex: 1 1 auto; min-width: 0">
                                            <v-list-item-title class="text-subtitle-1 setting-wrap-title">ネイティブプレイヤーを使う (実験的)</v-list-item-title>
                                            <v-list-item-subtitle>ライブ視聴を端末の映像プレイヤーで再生します。実況・字幕は未対応です</v-list-item-subtitle>
                                        </div>
                                        <v-switch v-model="nativePlayerEnabled" hide-details></v-switch>
                                    </div>
                                    <div class="my-2 d-flex flex-row align-center flex-wrap" style="gap: 8px">
                                        <div style="flex: 1 1 auto; min-width: 0">
                                            <v-list-item-title class="text-subtitle-1 setting-wrap-title">録画の再生先</v-list-item-title>
                                            <v-list-item-subtitle>録画を開いたときの行き先です。外部アプリは録画 URL を外部へ渡します</v-list-item-subtitle>
                                        </div>
                                        <v-select
                                            v-model="nativePlayerDirectTarget"
                                            :items="nativePlayerDirectTargetItems"
                                            hide-details
                                            class="playback-small-setting"
                                            style="flex: 0 0 auto"
                                        ></v-select>
                                    </div>
                                    <v-btn size="small" variant="outlined" class="mt-2" @click="openConnectionSettingsScreen">接続先の設定を開く</v-btn>
                                    <v-btn size="small" variant="outlined" class="mt-2 ml-2" @click="showAppDiagnosticsDialog = true">アプリ診断</v-btn>
                                    <AppDiagnosticsDialog v-model="showAppDiagnosticsDialog"></AppDiagnosticsDialog>
                                </template>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <v-expansion-panels variant="accordion">
                                    <v-expansion-panel title="カスタムプリセット">
                                        <v-expansion-panel-text>
                                            <CustomStreamPresetEditor :items="customPresetItems" @save="saveCustomPreset" @remove="removeCustomPreset" />
                                        </v-expansion-panel-text>
                                    </v-expansion-panel>
                                </v-expansion-panels>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">放映中</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">放送波種別表示</v-list-item-title>
                                        <v-list-item-subtitle>放送波毎にタブで分ける</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isOnAirTabListView"></v-switch>
                                </div>
                                <div v-if="isSupportedMpegts" class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">web での再生を優先する</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isPreferredPlayingLiveM2TSOnWeb"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-column">
                                    <div class="d-flex">
                                        <div>
                                            <v-list-item-title class="text-subtitle-1">視聴 URL Scheme</v-list-item-title>
                                        </div>
                                        <v-spacer></v-spacer>
                                    </div>
                                    <v-text-field v-model="storageModel.tmp.onAirM2TSViewURLScheme" label="URL" clearable></v-text-field>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">番組表</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">描画設定</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="guideModeItems" v-model="storageModel.tmp.guideMode" class="guide-mode"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">表示時間</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="guideLengthItems" v-model="storageModel.tmp.guideLength" class="guide-time"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">ダークテーマの配色を無効化する</v-list-item-title>
                                        <v-list-item-subtitle>ダークテーマ使用時でも通常時と同じ配色設定になります</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isForceDisableDarkThemeForGuide" :disabled="$vuetify.theme.global.current.dark === false"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">無料放送だけ表示する</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isShowOnlyFreePrograms"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">放送波種別表示</v-list-item-title>
                                        <v-list-item-subtitle>ナビゲーションの表示を放送波別に分ける</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableDisplayForEachBroadcastWave"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">検索時に放送局情報を含むか</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isIncludeChannelIdWhenSearching"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">検索時にジャンル情報を含むか</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isIncludeGenreWhenSearching"></v-switch>
                                </div>
                                <div v-if="isShowFollowingIndicatorSetting === true" class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">追いかけ中インジケータ</v-list-item-title>
                                        <v-list-item-subtitle>録画済みシリーズにつながる番組に印を表示する (簡易判定)</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isShowFollowingIndicatorInGuide"></v-switch>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">データ放送</div>
                                <div class="my-2">
                                    <v-list-item-title class="text-subtitle-1">受信機設定</v-list-item-title>
                                    <v-list-item-subtitle>この端末のブラウザーだけに保存されます</v-list-item-subtitle>
                                </div>
                                <div class="d-flex flex-wrap ga-3">
                                    <v-text-field
                                        v-model="receiverZipcode"
                                        label="郵便番号"
                                        hint="ハイフンなし 7 桁"
                                        maxlength="7"
                                        inputmode="numeric"
                                        class="flex-grow-1"
                                        @change="saveReceiverInfo"
                                    ></v-text-field>
                                    <v-select
                                        v-model="receiverPrefecture"
                                        :items="prefectureItems"
                                        label="都道府県"
                                        class="flex-grow-1"
                                        @update:model-value="saveReceiverInfo"
                                    ></v-select>
                                    <v-text-field
                                        v-model="receiverRegionCode"
                                        label="地域コード"
                                        hint="16 進数 4 桁"
                                        maxlength="4"
                                        class="flex-grow-1"
                                        @change="saveReceiverInfo"
                                    ></v-text-field>
                                </div>
                                <v-btn variant="text" color="error" @click="showClearNvramDialog = true">データ放送の保存データを消去</v-btn>
                                <v-dialog v-model="showClearNvramDialog" max-width="420" scrollable>
                                    <v-card>
                                        <v-card-title>保存データを消去</v-card-title>
                                        <v-card-text>この端末に保存されたデータ放送のデータを消去します。受信機設定も初期化されます。</v-card-text>
                                        <v-card-actions class="flex-wrap">
                                            <v-spacer></v-spacer>
                                            <v-btn variant="text" @click="showClearNvramDialog = false">キャンセル</v-btn>
                                            <v-btn color="error" @click="clearNvram">消去</v-btn>
                                        </v-card-actions>
                                    </v-card>
                                </v-dialog>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">予約</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">表示件数</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="reservesLengthItems" v-model="storageModel.tmp.reservesLength" class="guide-time"></v-select>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>
                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">録画中</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">表示件数</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="recordingLengthItems" v-model="storageModel.tmp.recordingLength" class="guide-time"></v-select>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">録画</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">表示件数</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="recordedLengthItems" v-model="storageModel.tmp.recordedLength" class="guide-time"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">テーブル表示</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isShowTableMode"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">ドロップ情報を表示する</v-list-item-title>
                                        <v-list-item-subtitle>概要の代わりにドロップとファイルサイズ情報を表示する</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isShowDropInfoInsteadOfDescription"></v-switch>
                                </div>
                                <div v-if="isShowSeriesLibrarySetting === true" class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">既定でシリーズ表示にする</v-list-item-title>
                                        <v-list-item-subtitle>録画済み一覧を開いたときにシリーズ単位表示を初期表示にする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isShowRecordedAsSeries"></v-switch>
                                </div>

                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">削除時のチェックを入れるか</v-list-item-title>
                                        <v-list-item-subtitle>有効にするとファイル削除のチェックが入れられた状態で録画削除ダイアログが開かれます</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.deleteRecordedDefaultValue"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">web での再生を優先する</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isPreferredPlayingOnWeb"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-column">
                                    <div class="d-flex">
                                        <div>
                                            <v-list-item-title class="text-subtitle-1">視聴 URL Scheme</v-list-item-title>
                                        </div>
                                        <v-spacer></v-spacer>
                                        <v-switch v-model="storageModel.tmp.shouldUseRecordedViewURLScheme"></v-switch>
                                    </div>
                                    <v-text-field v-model="storageModel.tmp.recordedViewURLScheme" label="URL" clearable></v-text-field>
                                </div>
                                <div class="my-2 d-flex flex-column">
                                    <div class="d-flex">
                                        <div>
                                            <v-list-item-title class="text-subtitle-1">ダウンロード URL Scheme</v-list-item-title>
                                        </div>
                                        <v-spacer></v-spacer>
                                        <v-switch v-model="storageModel.tmp.shouldUseRecordedDownloadURLScheme"></v-switch>
                                    </div>
                                    <v-text-field v-model="storageModel.tmp.recordedDownloadURLScheme" label="URL" clearable></v-text-field>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">検索</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">最大表示件数</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="searchLengthItems" v-model="storageModel.tmp.searchLength" class="guide-time"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">自動スクロール</v-list-item-title>
                                        <v-list-item-subtitle>ルール編集時に検索結果へ自動スクロールする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableAutoScrollWhenEditingRule"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">自動サブディレクトリ設定</v-list-item-title>
                                        <v-list-item-subtitle>ルール作成時にキーワードをサブディレクトリにコピーする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableCopyKeywordToDirectory"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">録画済み番組を排除</v-list-item-title>
                                        <v-list-item-subtitle>ルール作成時に録画済み番組を排除をチェックする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isCheckAvoidDuplicate"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">エンコードの自動設定</v-list-item-title>
                                        <v-list-item-subtitle>ルール作成時にエンコード設定を自動で行う</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableEncodingSettingWhenCreateRule"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">元ファイルの自動削除</v-list-item-title>
                                        <v-list-item-subtitle>ルール作成時に元ファイルの自動削除をチェックする</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isCheckDeleteOriginalAfterEncode"></v-switch>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">ルール</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">表示件数</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="rulesLengthItems" v-model="storageModel.tmp.rulesLength" class="guide-time"></v-select>
                                </div>
                            </div>
                        </v-list-item>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">ビデオプレーヤ</div>
                                <div class="my-2">
                                    <v-list-item-title class="text-subtitle-1">キャプチャに合成する内容</v-list-item-title>
                                    <v-select
                                        v-model="storageModel.tmp.captureCaptionMode"
                                        :items="[
                                            { title: '映像のみ', value: 'video' },
                                            { title: '字幕を合成', value: 'caption' },
                                            { title: '字幕と実況コメントを合成', value: 'caption-comment' },
                                        ]"
                                    ></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div><v-list-item-title class="text-subtitle-1">キャプチャ画像をクリップボードにもコピー</v-list-item-title></div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.captureCopyToClipboard"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div class="flex-grow-1" style="flex: 1 1 auto; min-width: 0">
                                        <v-list-item-title class="text-subtitle-1">キャプチャをサーバのライブラリにも保存</v-list-item-title>
                                        <v-list-item-subtitle>この端末の設定です。保存されると「キャプチャ」画面から見られます</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.captureSaveToServer" hide-details></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div><v-list-item-title class="text-subtitle-1">キャプチャに番組情報を埋め込む</v-list-item-title></div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.captureEmbedMetadata"></v-switch>
                                </div>
                                <div class="my-2">
                                    <v-list-item-title class="text-subtitle-1">保存形式</v-list-item-title>
                                    <v-select v-model="storageModel.tmp.captureFormat" :items="[{ title: 'JPEG', value: 'jpeg' }, { title: 'PNG', value: 'png' }]" hint="PNG には番組情報 (EXIF) を埋め込みません" persistent-hint></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">字幕の縁取りを強制する</v-list-item-title>
                                        <v-list-item-subtitle>aribb24.js 使用時に有効になります</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isForceEnableSubtitleStroke"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">CM を自動でスキップする</v-list-item-title>
                                        <v-list-item-subtitle>録画再生で CM チャプターの開始を跨ぐと自動で飛ばします</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableCmAutoSkip"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div style="flex: 1 1 auto; min-width: 0">
                                        <v-list-item-title class="text-subtitle-1" style="white-space: normal">PiP で映像と字幕・実況を出す</v-list-item-title>
                                        <v-list-item-subtitle style="white-space: normal">対応ブラウザでは PiP ボタンが専用の小窓を開きます。データ放送の表示中と非対応のブラウザは従来の PiP になります</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isUseDocumentPictureInPicture"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div style="flex: 1 1 auto; min-width: 0">
                                        <v-list-item-title class="text-subtitle-1" style="white-space: normal">キーボードショートカットを使う</v-list-item-title>
                                        <v-list-item-subtitle style="white-space: normal">視聴画面で K・M・P キー、録画視聴では N キーも使えます。入力欄にフォーカスがあるときは無効です</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableKeyboardShortcut"></v-switch>
                                </div>
                                <v-btn variant="text" @click="showKeyboardShortcutList = !showKeyboardShortcutList">ショートカット一覧を{{ showKeyboardShortcutList ? '閉じる' : '表示' }}</v-btn>
                                <v-table v-if="showKeyboardShortcutList" density="compact" class="mb-2">
                                    <tbody>
                                        <tr v-for="row in keyboardShortcutRows" :key="row.keys">
                                            <th class="text-no-wrap" style="width: 40%">{{ row.keys }}</th>
                                            <td>{{ row.description }}</td>
                                        </tr>
                                    </tbody>
                                </v-table>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">ニコニコ実況コメントを表示する</v-list-item-title>
                                        <v-list-item-subtitle>ライブ視聴時に NX-Jikkyo のコメントを弾幕表示します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableJikkyoComment"></v-switch>
                                </div>
                                <v-btn variant="text" @click="showJikkyoMuteDialog = true">実況コメントのミュート設定</v-btn>
                                <JikkyoCommentMuteDialog v-model="showJikkyoMuteDialog"></JikkyoCommentMuteDialog>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">実況コメントを投稿する</v-list-item-title>
                                        <v-list-item-subtitle>NX-Jikkyo のライブ実況へ匿名で投稿します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableJikkyoCommentPost"></v-switch>
                                </div>
                                <div class="my-2">
                                    <v-list-item-title class="text-subtitle-1">実況コメントサーバー (NX-Jikkyo)</v-list-item-title>
                                    <v-text-field v-model="storageModel.tmp.jikkyoServerUrl" label="URL"></v-text-field>
                                </div>
                                <div class="my-2">
                                    <v-list-item-title class="text-subtitle-1">実況コメントの表示タイミング微調整</v-list-item-title>
                                    <v-list-item-subtitle>
                                        ライブ視聴時のコメントは、放送波の時刻 (TDT/TOT) と再生バッファから配信遅延を自動で補正します。それでもずれる場合に秒数で微調整します
                                        (正の値でコメントを遅らせ、負の値で早めます)
                                    </v-list-item-subtitle>
                                    <v-text-field
                                        v-model.number="storageModel.tmp.jikkyoLiveOffsetSec"
                                        type="number"
                                        step="0.5"
                                        label="オフセット (秒)"
                                        style="max-width: 200px"
                                    ></v-text-field>
                                </div>
                            </div>
                        </v-list-item>

                        <template v-if="isShowNextUpPanelSetting">
                            <v-divider></v-divider>

                            <v-list-item three-line>
                                <div class="v-list-item-content">
                                    <div class="title">Next Up パネル</div>
                                    <div class="my-2 d-flex flex-row align-center">
                                        <div>
                                            <v-list-item-title class="text-subtitle-1">新着タブの連続再生</v-list-item-title>
                                            <v-list-item-subtitle>
                                                有効にすると新着タブ選択時も再生終了前にカウントダウンして自動で次を再生します (シリーズタブは常時有効)
                                            </v-list-item-subtitle>
                                        </div>
                                        <v-spacer></v-spacer>
                                        <v-switch v-model="storageModel.tmp.isEnableNextUpAutoPlayForLatestTab"></v-switch>
                                    </div>
                                </div>
                            </v-list-item>
                        </template>

                        <v-divider></v-divider>

                        <v-list-item three-line>
                            <div class="v-list-item-content">
                                <div class="title">SNS 投稿</div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">視聴画面に SNS 投稿パネルを表示する</v-list-item-title>
                                        <v-list-item-subtitle>連携アカウントが 1 件もない場合はタブ自体を表示しません</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.isEnableSnsPanel"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">投稿とタイムラインを同時表示する</v-list-item-title>
                                        <v-list-item-subtitle>狭い画面ではこの設定に関わらずタブ切り替えになります</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsUseSplitPanelView"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">本文のライブプレビューを表示する</v-list-item-title>
                                        <v-list-item-subtitle>入力中の本文をカスタム絵文字・MFM 装飾込みで下に表示します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsEnableComposePreview"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">局タグを自動追加</v-list-item-title>
                                        <v-list-item-subtitle>放送局名から解決したハッシュタグを自動で合成します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsAutoAddChannelHashtag"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">番組タグを自動追加</v-list-item-title>
                                        <v-list-item-subtitle>番組概要・詳細から抽出したハッシュタグを自動で合成します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsAutoAddProgramHashtag"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">ハッシュタグの挿入位置</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-select :items="snsHashtagPositionItems" v-model="storageModel.tmp.snsHashtagPosition" class="sns-hashtag-position"></v-select>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">番組切り替え時にハッシュタグをリセット</v-list-item-title>
                                        <v-list-item-subtitle>無効にすると手で編集したハッシュタグを次の番組でも保持します</v-list-item-subtitle>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsResetHashtagOnProgramSwitch"></v-switch>
                                </div>
                                <div class="my-2 d-flex flex-row align-center">
                                    <div>
                                        <v-list-item-title class="text-subtitle-1">投稿後にパネルを畳む</v-list-item-title>
                                    </div>
                                    <v-spacer></v-spacer>
                                    <v-switch v-model="storageModel.tmp.snsFoldPanelAfterPost"></v-switch>
                                </div>
                                <v-btn block variant="outlined" class="mt-2" to="/settings/sns">SNS 連携アカウントを管理</v-btn>
                            </div>
                        </v-list-item>

                        <v-card-actions class="flex-wrap">
                            <!-- 未保存であることは最上部の追従バーが担うため、ここは保存済みの表示だけ -->
                            <div v-if="isDirty === false" class="text-medium-emphasis text-body-2 ml-2">保存済みです</div>
                            <v-spacer></v-spacer>
                            <v-btn variant="text" v-on:click="reset">リセット</v-btn>
                            <v-btn variant="text" color="primary" v-on:click="save">保存</v-btn>
                        </v-card-actions>
                    </v-card>
                    <div style="visibility: hidden">dummy</div>
                </v-container>
            </div>
        </transition>
    </v-main>
</template>

<script lang="ts">
import TitleBar from '@/components/titleBar/TitleBar.vue';
import JikkyoCommentMuteDialog from '@/components/watch/JikkyoCommentMuteDialog.vue';
import container from '@/model/ModelContainer';
import IAuthApiModel from '@/model/api/auth/IAuthApiModel';
import IServerConfigModel from '@/model/serverConfig/IServerConfigModel';
import IScrollPositionState from '@/model/state/IScrollPositionState';
import INavigationState from '@/model/state/navigation/INavigationState';
import ISnackbarState from '@/model/state/snackbar/ISnackbarState';
import { getVideoShortcutHelpItems, VideoShortcut } from '../../../src/util/VideoShortcutUtil';
import { ISettingStorageModel, GuideViewMode } from '@/model/storage/setting/ISettingStorageModel';
import { isFeatureEnabled } from '@/util/FeatureFlags';
import { Component, Vue, Watch, toNative } from 'vue-facing-decorator';
import IColorThemeState from '@/model/state/IColorThemeState';
import StreamSupportUtil from '@/util/StreamSupportUtil';
import ThemeColorUtil from '@/util/ThemeColorUtil';
import OfflineApiCache from '@/util/OfflineApiCache';
import ProgramHashtagUtil from '@/util/ProgramHashtagUtil';
import IPlaybackOptionsState from '@/model/state/video/IPlaybackOptionsState';
import ISystemSettingApiModel from '@/model/api/config/ISystemSettingApiModel';
import CustomStreamPresetEditor, { CustomPresetForm } from '@/components/settings/CustomStreamPresetEditor.vue';
import { clearClientCapabilitiesCache, ClientCapabilities, getClientCapabilities } from '@/util/ClientCapabilityUtil';
import { decodeReceiverInfoValue, encodeReceiverInfoValue, receiverInfoStorageKeys } from '../../../src/util/ReceiverInfoNvram';
import ClientSettingsSyncModel from '@/model/storage/ClientSettingsSyncModel';
import { isNativeApp } from '@/platform/nativeApp';
import { openConnectionSettings } from '@/platform/EpgsApp';
import { BACKGROUND_AUDIO_BITRATES, BackgroundAudioSettings, readBackgroundAudioSettings } from '@/platform/backgroundAudioSettingsUtils';
import { updateBackgroundAudioSettings } from '@/platform/BackgroundAudioSettings';
import { DirectPlaybackTarget, NativePlayerSettings, readNativePlayerSettings, saveNativePlayerSettings } from '@/platform/nativePlayerSettingsUtils';
import AppDiagnosticsDialog from '@/components/settings/AppDiagnosticsDialog.vue';

interface GuideModeItem {
    title: string;
    value: GuideViewMode;
}

interface HashtagPositionItem {
    title: string;
    value: ProgramHashtagUtil.HashtagPosition;
}

interface SelectItem {
    title: string;
    value: number;
}

@Component({
    components: {
        TitleBar,
        CustomStreamPresetEditor,
        JikkyoCommentMuteDialog,
        AppDiagnosticsDialog,
    },
})
class Settings extends Vue {
    public isShow: boolean = false;
    public clientSettingsSyncEnabled = container.get<ClientSettingsSyncModel>('ClientSettingsSyncModel').isEnabled();
    public showClientSettingsSyncChoice = false;
    public showJikkyoMuteDialog = false;
    // 視聴画面 (録画) で使えるキーボードショートカットの一覧。設定画面から確認できるようにする
    // 録画視聴で使える一覧 (「?」ヘルプと同じ定義。キーボードショートカットの別名はスイッチの状態に合わせて出す)
    public get keyboardShortcutRows(): VideoShortcut[] {
        return getVideoShortcutHelpItems({ kind: 'recorded', keyboardShortcutEnabled: this.storageModel.tmp.isEnableKeyboardShortcut !== false });
    }
    public showKeyboardShortcutList = false;
    public storageModel: ISettingStorageModel = container.get<ISettingStorageModel>('ISettingStorageModel');
    public playbackState: IPlaybackOptionsState = container.get<IPlaybackOptionsState>('IPlaybackOptionsState');
    public customPresetItems: CustomPresetForm[] = [];
    private customConfigOverlay: Record<string, any> = {};
    private customEffectiveConfig: Record<string, any> = {};
    private systemSettingApi: ISystemSettingApiModel = container.get<ISystemSettingApiModel>('ISystemSettingApiModel');
    public clientCapabilities: ClientCapabilities | null = null;
    public clientCapabilitiesLoading = false;
    public receiverZipcode = '';
    public receiverPrefecture: number | null = null;
    public receiverRegionCode = '0000';
    public showClearNvramDialog = false;
    public showAppDiagnosticsDialog = false;
    public async clearOfflineApiCache(): Promise<void> {
        await OfflineApiCache.clear().catch(() => undefined);
        window.dispatchEvent(new CustomEvent('offline-api-cache-cleared'));
    }
    public prefectureItems = [
        '北海道',
        '青森県',
        '岩手県',
        '宮城県',
        '秋田県',
        '山形県',
        '福島県',
        '茨城県',
        '栃木県',
        '群馬県',
        '埼玉県',
        '千葉県',
        '東京都',
        '神奈川県',
        '新潟県',
        '富山県',
        '石川県',
        '福井県',
        '山梨県',
        '長野県',
        '岐阜県',
        '静岡県',
        '愛知県',
        '三重県',
        '滋賀県',
        '京都府',
        '大阪府',
        '兵庫県',
        '奈良県',
        '和歌山県',
        '鳥取県',
        '島根県',
        '岡山県',
        '広島県',
        '山口県',
        '徳島県',
        '香川県',
        '愛媛県',
        '高知県',
        '福岡県',
        '佐賀県',
        '長崎県',
        '熊本県',
        '大分県',
        '宮崎県',
        '鹿児島県',
        '沖縄県',
    ].map((title, index) => ({ title, value: index + 1 }));

    private navigationState: INavigationState = container.get<INavigationState>('INavigationState');
    private scrollState: IScrollPositionState = container.get<IScrollPositionState>('IScrollPositionState');
    private snackbarState: ISnackbarState = container.get<ISnackbarState>('ISnackbarState');
    private colorThemeState: IColorThemeState = container.get<IColorThemeState>('IColorThemeState');
    private serverConfigModel: IServerConfigModel = container.get<IServerConfigModel>('IServerConfigModel');

    /**
     * Next Up パネル関連の設定項目を表示するか (featureFlags.nextUpPanel 連動)
     */
    get isShowNextUpPanelSetting(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'nextUpPanel');
    }

    /**
     * シリーズライブラリ関連の設定項目を表示するか (featureFlags.seriesLibrary 連動)
     */
    get isShowSeriesLibrarySetting(): boolean {
        return isFeatureEnabled(this.serverConfigModel.getConfig(), 'seriesLibrary');
    }

    /**
     * 番組表の追いかけ中インジケータ設定を表示するか (featureFlags.seriesLibrary かつ programSeriesMapping 連動)
     */
    get isShowFollowingIndicatorSetting(): boolean {
        const config = this.serverConfigModel.getConfig();
        return isFeatureEnabled(config, 'seriesLibrary') === true && isFeatureEnabled(config, 'programSeriesMapping') === true;
    }

    /**
     * サーバー設定 (システム設定) 画面への導線を表示するか。
     * featureFlags.systemSettings に加え、認証有効時はシステム管理者のみに見せる
     */
    get isShowSystemSettings(): boolean {
        // serverConfigModel はリアクティブではないため、再取得したことを画面へ伝える目的で
        // serverConfigRevision を参照している (値そのものは使わない)
        void this.serverConfigRevision;
        if (isFeatureEnabled(this.serverConfigModel.getConfig(), 'systemSettings') === false) return false;
        return this.isAdmin;
    }

    /**
     * サーバーの config を取得できていないか
     * isFeatureEnabled() は config 未取得 (null) でも false を返すため、
     * これが true のときは「機能が無効」ではなく「判断できない」状態を意味する
     */
    get isServerConfigMissing(): boolean {
        void this.serverConfigRevision;

        return this.serverConfigModel.getConfig() === null;
    }

    // serverConfigModel は DI のプレーンクラスでリアクティブではないため、
    // 再取得のたびにこの値を進めて getter を再評価させる
    serverConfigRevision = 0;
    isRetryingServerConfig = false;

    /**
     * サーバーの config を取得し直す
     * 起動時の取得は main.ts の 1 回きりで、失敗すると機能フラグ由来の導線が
     * 黙って消えたままになるため、設定画面から再試行できるようにしている
     */
    public async retryFetchServerConfig(): Promise<void> {
        if (this.isRetryingServerConfig === true) return;

        this.isRetryingServerConfig = true;
        try {
            await this.serverConfigModel.fetchConfig();
            this.serverConfigRevision++;
            if (this.serverConfigModel.getConfig() !== null) {
                this.snackbarState.open({
                    text: 'サーバーの設定情報を取得しました',
                    color: 'success',
                });
            }
        } catch (err) {
            console.error(err);
            this.snackbarState.open({
                color: 'error',
                text: 'サーバーの設定情報を取得できませんでした',
            });
        }
        this.isRetryingServerConfig = false;
    }

    // 認証が無効な場合は全員が管理者相当として扱う (従来どおりの動作)
    isAdmin = true;
    isAuthEnabled = false;
    loginUserName: string | null = null;

    async loadAuthRole(): Promise<void> {
        try {
            const status = await container.get<IAuthApiModel>('IAuthApiModel').getStatus();
            this.isAuthEnabled = status.enabled;
            this.loginUserName = status.user?.name ?? null;
            localStorage.setItem('offlineApiCacheUser', this.loginUserName ?? 'anonymous');
            this.isAdmin = status.enabled === false || status.user?.role === 'admin';
        } catch (err) {
            console.error(err);
        }
    }

    /**
     * ログイン画面へ移動する (匿名利用が許可されている場合はここからログインする)
     */
    public login(): void {
        window.location.replace(`${window.location.pathname}?login=1`);
    }

    public async logout(): Promise<void> {
        try {
            await container.get<IAuthApiModel>('IAuthApiModel').logout();
        } catch (err) {
            console.error(err);
        }
        localStorage.setItem('offlineApiCacheUser', 'anonymous');
        window.location.replace(window.location.pathname);
    }

    public readonly guideModeItems: GuideModeItem[] = [
        {
            title: '逐次',
            value: 'sequential',
        },
        {
            title: '最小',
            value: 'minimum',
        },
        {
            title: 'すべて',
            value: 'all',
        },
    ];

    public readonly snsHashtagPositionItems: HashtagPositionItem[] = [
        { title: '本文の前', value: 'prepend' },
        { title: '本文の後', value: 'append' },
        { title: '本文の前 (改行)', value: 'prependWithLineBreak' },
        { title: '本文の後 (改行)', value: 'appendWithLineBreak' },
    ];

    public readonly playbackQualityItems = [
        { title: '自動・おすすめ', value: 'auto' },
        { title: 'オリジナル (MPEG-2)', value: 'original-mpeg2' },
        { title: 'オリジナル', value: 'original' },
        { title: '4K 高画質', value: '2160p-high' },
        { title: '1080p 高画質', value: '1080p-high' },
        { title: '1080p 標準', value: '1080p' },
        { title: '720p', value: '720p' },
        { title: 'データ節約', value: 'data-saver' },
    ];
    public readonly liveBufferProfileItems = [
        { title: '低遅延', value: 'low-latency' },
        { title: 'バランス', value: 'balanced' },
        { title: '安定性', value: 'stable' },
        { title: '自動', value: 'auto' },
    ];
    public readonly videoCorrectionItems = [
        { title: '自動', value: 'auto' },
        { title: 'オフ', value: 'off' },
        { title: '明るめ', value: 'bright' },
    ];
    public readonly hdrModeItems = [
        { title: '自動', value: 'auto' },
        { title: 'HDR を維持', value: 'preserve' },
        { title: 'SDR に変換', value: 'sdr' },
    ];
    get preferredQuality(): string {
        return this.playbackState.preference.preferredQuality;
    }
    set preferredQuality(value: string) {
        this.playbackState.savePreference({ preferredQuality: value });
    }
    get videoCorrection(): string {
        return this.playbackState.preference.videoCorrection;
    }
    set videoCorrection(value: string) {
        this.playbackState.savePreference({ videoCorrection: value });
    }
    get hdrMode(): string {
        return this.playbackState.preference.hdrMode;
    }
    set hdrMode(value: string) {
        this.playbackState.savePreference({ hdrMode: value });
    }
    get chooseQualityBeforePlay(): boolean {
        return this.playbackState.preference.autoPlayWithRecommendedQuality === false;
    }
    set chooseQualityBeforePlay(value: boolean) {
        this.playbackState.savePreference({ autoPlayWithRecommendedQuality: !value });
    }
    get lowerQualityOnMobile(): boolean {
        return this.playbackState.preference.mobileDataPreference;
    }
    set lowerQualityOnMobile(value: boolean) {
        this.playbackState.savePreference({ mobileDataPreference: value });
    }

    // バックグラウンド音声はネイティブアプリでだけ表示する (判定は platform 側)
    public readonly isNativeAppPlatform: boolean = isNativeApp();
    public backgroundAudioSettings: BackgroundAudioSettings = readBackgroundAudioSettings();
    public readonly backgroundAudioBitrateItems = BACKGROUND_AUDIO_BITRATES.map(bitrate => ({
        title: bitrate === 0 ? '原音 (再エンコードなし・約 128〜256kbps)' : `${bitrate} kbps`,
        value: bitrate,
    }));
    get backgroundAudioEnabled(): boolean {
        return this.backgroundAudioSettings.enabled;
    }
    set backgroundAudioEnabled(value: boolean) {
        this.backgroundAudioSettings = updateBackgroundAudioSettings({ enabled: value });
    }
    public nativePlayerSettings: NativePlayerSettings = readNativePlayerSettings();
    get nativePlayerEnabled(): boolean {
        return this.nativePlayerSettings.enabled;
    }
    set nativePlayerEnabled(value: boolean) {
        this.nativePlayerSettings = { ...this.nativePlayerSettings, enabled: value };
        saveNativePlayerSettings(this.nativePlayerSettings);
    }
    get nativePlayerDirectTarget(): DirectPlaybackTarget {
        return this.nativePlayerSettings.directPlaybackTarget;
    }
    set nativePlayerDirectTarget(value: DirectPlaybackTarget) {
        this.nativePlayerSettings = { ...this.nativePlayerSettings, directPlaybackTarget: value };
        saveNativePlayerSettings(this.nativePlayerSettings);
    }
    public readonly nativePlayerDirectTargetItems: { title: string; value: DirectPlaybackTarget }[] = [
        { title: 'アプリ内で再生', value: 'internal' },
        { title: '外部アプリで開く', value: 'external' },
    ];
    get backgroundAudioBitrate(): number {
        return this.backgroundAudioSettings.bitrate;
    }
    set backgroundAudioBitrate(value: number) {
        this.backgroundAudioSettings = updateBackgroundAudioSettings({ bitrate: value });
    }
    /**
     * ネイティブアプリの接続先設定画面を開く。失敗時は通知する
     * @return Promise<void>
     */
    public async openConnectionSettingsScreen(): Promise<void> {
        try {
            await openConnectionSettings();
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ color: 'error', text: '接続先の設定を開けませんでした' });
        }
    }

    public themeColorItems: ThemeColorUtil.ThemeColorDefinition[] = ThemeColorUtil.COLORS;
    public guideLengthItems: SelectItem[] = [];
    public reservesLengthItems: SelectItem[] = [];
    public recordingLengthItems: SelectItem[] = [];
    public recordedLengthItems: SelectItem[] = [];
    public searchLengthItems: SelectItem[] = [];
    public rulesLengthItems: SelectItem[] = [];

    get shouldUseOSColorTheme(): boolean {
        return this.storageModel.tmp.shouldUseOSColorTheme;
    }

    set shouldUseOSColorTheme(value: boolean) {
        this.storageModel.tmp.shouldUseOSColorTheme = value;
        if (value) {
            this.isForceDarkTheme = this.colorThemeState.isTmpDarkTheme();
        }
    }

    get isForceDarkTheme(): boolean {
        return this.storageModel.tmp.isForceDarkTheme;
    }

    set isForceDarkTheme(value: boolean) {
        this.storageModel.tmp.isForceDarkTheme = value;
        this.$vuetify.theme.change(value ? 'dark' : 'light');
    }

    get themeColor(): ThemeColorUtil.ThemeColorType {
        return this.colorThemeState.getTmpThemeColor();
    }

    set themeColor(value: ThemeColorUtil.ThemeColorType) {
        this.storageModel.tmp.themeColor = value;
        // 保存前にその場で見た目を確認できるようにする (保存せずページを離れると unmounted で元へ戻る)
        ThemeColorUtil.apply(this.$vuetify.theme, value);
    }

    get isSupportedMpegts(): boolean {
        return StreamSupportUtil.isM2TSLLSupported();
    }

    public created(): void {
        this.loadReceiverInfo();
        this.isForceDarkTheme = this.colorThemeState.isTmpDarkTheme();

        for (let i = 1; i <= 24; i++) {
            this.guideLengthItems.push({
                title: i.toString(10),
                value: i,
            });
        }

        for (let i = 1; i <= 100; i++) {
            const item: SelectItem = {
                title: i.toString(10),
                value: i,
            };
            this.reservesLengthItems.push(item);
            this.recordingLengthItems.push(item);
            this.recordedLengthItems.push(item);
            this.rulesLengthItems.push(item);
        }

        for (let i = 50; i <= 600; i += 50) {
            const item: SelectItem = {
                title: i.toString(10),
                value: i,
            };
            this.searchLengthItems.push(item);
        }

        // 上の isForceDarkTheme の代入で tmp が動くため、その後に控える
        // (OS テーマ連動時は保存値と実際のテーマが食い違い、常に未保存扱いになってしまう)
        this.updateSavedSnapshot();
    }

    private loadReceiverInfo(): void {
        const read = (key: string, size: number, fallback: string): string => {
            try {
                return decodeReceiverInfoValue(window.localStorage.getItem(key), size, fallback);
            } catch {
                return fallback;
            }
        };
        this.receiverZipcode = read(receiverInfoStorageKeys.zipcode, 7, '').replace(/\0/g, '');
        this.receiverPrefecture = Number(read(receiverInfoStorageKeys.prefecture, 1, String.fromCharCode(255)).charCodeAt(0));
        if (this.receiverPrefecture === 255) this.receiverPrefecture = null;
        this.receiverRegionCode = Array.from(read(receiverInfoStorageKeys.regioncode, 2, '\0\0'), char => char.charCodeAt(0).toString(16).padStart(2, '0'))
            .join('')
            .toUpperCase();
    }

    public saveReceiverInfo(): void {
        if (/^\d{7}$/.test(this.receiverZipcode)) window.localStorage.setItem(receiverInfoStorageKeys.zipcode, encodeReceiverInfoValue(this.receiverZipcode, 7));
        else window.localStorage.removeItem(receiverInfoStorageKeys.zipcode);
        if (this.receiverPrefecture !== null)
            window.localStorage.setItem(receiverInfoStorageKeys.prefecture, encodeReceiverInfoValue(String.fromCharCode(this.receiverPrefecture), 1));
        else window.localStorage.removeItem(receiverInfoStorageKeys.prefecture);
        if (/^[0-9a-fA-F]{4}$/.test(this.receiverRegionCode)) {
            const bytes = String.fromCharCode(Number.parseInt(this.receiverRegionCode.slice(0, 2), 16), Number.parseInt(this.receiverRegionCode.slice(2), 16));
            window.localStorage.setItem(receiverInfoStorageKeys.regioncode, encodeReceiverInfoValue(bytes, 2));
        }
    }

    public clearNvram(): void {
        for (const key of Object.keys(window.localStorage)) if (key.startsWith('nvram_')) window.localStorage.removeItem(key);
        this.showClearNvramDialog = false;
        this.loadReceiverInfo();
    }

    public mounted(): void {
        void this.loadAuthRole();
        void this.loadCustomPresets();
        void this.refreshClientCapabilities();

        // 起動時の取得に失敗していた場合はここで 1 度だけ取り直す
        if (this.serverConfigModel.getConfig() === null) {
            void this.retryFetchServerConfig();
        }
    }

    public async toggleClientSettingsSync(enabled: boolean | null): Promise<void> {
        if (enabled !== true) {
            container.get<ClientSettingsSyncModel>('ClientSettingsSyncModel').setEnabled(false);
            this.clientSettingsSyncEnabled = false;
            return;
        }
        if (navigator.onLine === false) {
            this.snackbarState.open({ color: 'error', text: 'オンライン時に設定同期を有効化してください' });
            return;
        }
        const sync = container.get<ClientSettingsSyncModel>('ClientSettingsSyncModel');
        try {
            const server = await sync.getServerState();
            sync.setEnabled(true);
            this.clientSettingsSyncEnabled = true;
            if (server.updatedAt > 0) {
                this.showClientSettingsSyncChoice = true;
            } else {
                await sync.chooseLocal();
            }
        } catch {
            this.snackbarState.open({ color: 'error', text: 'サーバー設定を取得できませんでした' });
        }
    }

    public async chooseClientSettingsServer(): Promise<void> {
        this.showClientSettingsSyncChoice = false;
        await container.get<ClientSettingsSyncModel>('ClientSettingsSyncModel').chooseServer();
    }

    public async chooseClientSettingsLocal(): Promise<void> {
        this.showClientSettingsSyncChoice = false;
        await container.get<ClientSettingsSyncModel>('ClientSettingsSyncModel').chooseLocal();
    }

    /** 現在のブラウザーの codec 能力を設定画面へ表示する。 */
    public async refreshClientCapabilities(): Promise<void> {
        if (this.clientCapabilitiesLoading === true) return;
        this.clientCapabilitiesLoading = true;
        clearClientCapabilitiesCache();
        try {
            this.clientCapabilities = await getClientCapabilities();
        } catch (err) {
            console.error(err);
            this.clientCapabilities = null;
        } finally {
            this.clientCapabilitiesLoading = false;
        }
    }

    public capabilityLabel(value: boolean): string {
        return value ? '対応' : '非対応';
    }

    /** カスタムプリセットを app_setting の config オーバーレイから読み込む。 */
    public async loadCustomPresets(): Promise<void> {
        try {
            const config = await this.systemSettingApi.getEditableConfig();
            this.customConfigOverlay = config.overlay ?? {};
            this.customEffectiveConfig = config.effective ?? {};
            const profiles = this.customEffectiveConfig.stream?.profiles ?? {};
            const byId = new Map<string, { profile: any; live: boolean; recorded: boolean }>();
            for (const p of profiles.live ?? []) if (String(p.id).startsWith('custom-')) byId.set(p.id, { profile: p, live: true, recorded: false });
            for (const p of profiles.recorded?.ts ?? [])
                if (String(p.id).startsWith('custom-')) {
                    const current = byId.get(p.id);
                    byId.set(p.id, { profile: current?.profile ?? p, live: current?.live === true, recorded: true });
                }
            this.customPresetItems = [...byId.values()].map(x => this.profileToForm(x.profile, x.live && x.recorded ? 'both' : x.live ? 'live' : 'recorded'));
        } catch (err) {
            // 一般ユーザーなど API が利用できない場合も、通常設定画面は利用可能にする。
            console.error(err);
        }
    }

    private profileToForm(profile: any, useFor: 'live' | 'recorded' | 'both'): CustomPresetForm {
        return {
            id: profile.id,
            name: profile.name,
            useFor,
            container: profile.container,
            resolution: profile.video?.height ? `${profile.video.height}p` : 'source',
            codec: profile.video?.codec?.includes('265') ? 'hevc' : profile.isUnconverted ? 'copy' : 'h264',
            bitDepth: profile.customOptions?.bitDepth ?? 'source',
            frameRate: profile.customOptions?.frameRate ?? 'source',
            hdrMode: profile.customOptions?.hdrMode ?? 'sdr',
            videoCorrection: profile.customOptions?.videoCorrection ?? 'auto',
            encoder: profile.video?.codec ?? '',
            quality: profile.customOptions?.quality ?? 'balanced',
            deinterlace: profile.customOptions?.deinterlace ?? 'auto',
            rawCommand: profile.cmd ?? '',
            options: { ...(profile.customOptions ?? {}) },
        };
    }

    /** カスタムプリセットを用途ごとの stream.profiles へ保存する。 */
    public async saveCustomPreset(item: CustomPresetForm): Promise<void> {
        const profile: any = {
            id: item.id,
            name: item.name,
            container: item.container,
            video:
                item.codec === 'copy'
                    ? undefined
                    : {
                          codec: item.encoder || (item.codec === 'hevc' ? 'libx265' : 'libx264'),
                          height: item.resolution === 'source' ? undefined : Number.parseInt(item.resolution, 10),
                          bitrate: item.options.bitrate,
                      },
            cmd: item.rawCommand.trim() || undefined,
            isUnconverted: item.codec === 'copy',
            customOptions: {
                ...item.options,
                bitDepth: item.bitDepth,
                frameRate: item.frameRate,
                hdrMode: item.hdrMode,
                videoCorrection: item.videoCorrection,
                quality: item.quality,
                deinterlace: item.deinterlace,
            },
        };
        const effective = this.customEffectiveConfig.stream?.profiles ?? {};
        const profiles = {
            live: [...(effective.live ?? []).filter((p: any) => p.id !== item.id)],
            recorded: {
                ts: [...(effective.recorded?.ts ?? []).filter((p: any) => p.id !== item.id)],
                encoded: [...(effective.recorded?.encoded ?? []).filter((p: any) => p.id !== item.id)],
            },
        };
        if (item.useFor === 'live' || item.useFor === 'both') profiles.live.push(profile);
        if (item.useFor === 'recorded' || item.useFor === 'both') {
            profiles.recorded.ts.push(profile);
            profiles.recorded.encoded.push(profile);
        }
        const overlay = JSON.parse(JSON.stringify(this.customConfigOverlay));
        overlay.stream = { ...(overlay.stream ?? {}), profiles };
        try {
            await this.systemSettingApi.update({ config: overlay });
            this.customConfigOverlay = overlay;
            this.customEffectiveConfig.stream = { ...(this.customEffectiveConfig.stream ?? {}), profiles };
            this.snackbarState.open({ text: 'カスタムプリセットを保存しました', color: 'success' });
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ text: 'カスタムプリセットの保存に失敗しました', color: 'error' });
        }
    }

    public async removeCustomPreset(id: string): Promise<void> {
        const item = this.customPresetItems.find(x => x.id === id);
        if (item === undefined) return;
        const effective = this.customEffectiveConfig.stream?.profiles ?? {};
        const overlay = JSON.parse(JSON.stringify(this.customConfigOverlay));
        overlay.stream = {
            ...(overlay.stream ?? {}),
            profiles: {
                live: (effective.live ?? []).filter((p: any) => p.id !== id),
                recorded: { ts: (effective.recorded?.ts ?? []).filter((p: any) => p.id !== id), encoded: (effective.recorded?.encoded ?? []).filter((p: any) => p.id !== id) },
            },
        };
        try {
            await this.systemSettingApi.update({ config: overlay });
            this.customPresetItems = this.customPresetItems.filter(x => x.id !== id);
            this.customConfigOverlay = overlay;
            this.customEffectiveConfig.stream.profiles = overlay.stream.profiles;
        } catch (err) {
            console.error(err);
            this.snackbarState.open({ text: 'カスタムプリセットの削除に失敗しました', color: 'error' });
        }
    }

    public beforeUnmount(): void {
        this.isShow = false;
    }

    public unmounted(): void {
        // ページから移動するときに tmp をリセット
        this.storageModel.resetTmpValue();
        ThemeColorUtil.apply(this.$vuetify.theme, this.colorThemeState.getThemeColor());
        this.$vuetify.theme.change(this.colorThemeState.isDarkTheme() ? 'dark' : 'light');
    }

    /**
     * setting の tmp をデフォルト値へリセットする
     */
    public reset(): void {
        this.storageModel.tmp = this.storageModel.getDefaultValue();
        ThemeColorUtil.apply(this.$vuetify.theme, this.colorThemeState.getTmpThemeColor());
        this.$vuetify.theme.change(this.colorThemeState.isDarkTheme() ? 'dark' : 'light');
    }

    /**
     * tmp の値を保存する
     */
    public save(): void {
        this.storageModel.save();
        this.navigationState.updateItems(this.$route);
        this.updateSavedSnapshot();

        this.snackbarState.open({
            text: '保存されました',
            color: 'success',
        });
    }

    /**
     * 未保存の変更があるか
     * 保存済みの内容をそのまま持っておき、編集中の tmp と比較する。
     * localStorage を都度読み直さないのは、保存後に getter が
     * 再評価されず「未保存」の表示が残ってしまうため
     */
    get isDirty(): boolean {
        return JSON.stringify(this.storageModel.tmp) !== this.savedSnapshot;
    }

    // 保存済みの設定内容 (JSON 文字列)
    savedSnapshot = '';

    /**
     * 保存済みの内容として現在の tmp を控える
     */
    private updateSavedSnapshot(): void {
        this.savedSnapshot = JSON.stringify(this.storageModel.tmp);
    }

    @Watch('$route', { immediate: true, deep: true })
    public onUrlChange(): void {
        this.$nextTick(() => {
            this.isShow = true;

            this.$nextTick(async () => {
                // スクロール位置復元を許可
                await this.scrollState.emitDoneGetData();
            });
        });
    }
}

export default toNative(Settings);
</script>

<style lang="sass" scoped>
// スクロールしても画面上端に留まる。
// top を 0 にすると固定表示のヘッダー (v-app-bar) の裏へ潜って見えなくなるため、
// Vuetify がレイアウトから算出しているヘッダーの高さ (--v-layout-top) だけ下げる
.unsaved-bar
    position: sticky
    top: var(--v-layout-top, 64px)
    z-index: 5
.theme-color
    max-width: 170px
.guide-mode
    max-width: 120px
.guide-time
    max-width: 90px
.sns-hashtag-position
    max-width: 190px
.playback-quality-setting
    max-width: 170px
.playback-small-setting
    max-width: 140px
.setting-wrap-title
    white-space: normal

// 設定行 (説明 + v-spacer + スイッチ / セレクト)。
// 既定では説明側の div が縮まず、入力側の .v-input (flex: 1 1 auto) だけが縮むため、
// 狭い端末では説明が 1 行のまま伸びてスイッチが画面外へ押し出され、
// セレクトは「ブ...」のように選択値が読めない幅まで潰れる
.my-2.d-flex.flex-row.align-center
    > div:first-child
        flex: 1 1 auto
        min-width: 0

    > .v-input
        flex: 0 0 auto

// v-list-item-title は 1 行固定 (nowrap + ellipsis) なので、狭い端末では項目名の
// 後半が読めなくなる (「実況コメントサーバー (NX-Jikky...」)。設定項目名は折り返す
.my-2.d-flex .v-list-item-title
    white-space: normal
</style>

<style lang="sass">
// toggle switch の橋が途切れるため
.v-input--switch
    margin-right: 4px
    margin-top: 0 !important
    padding-top: 0 !important
    .v-input__slot
        margin-bottom: 0 !important
    .v-messages
        display: none
</style>
