import { api, expect, expectNoPageOverflow, test } from './fixtures.mjs';

const records = { records: [], total: 0 };
const reserves = { reserves: [], total: 0 };
const reserveCounts = { normal: 0, conflicts: 0, skips: 0, overlaps: 0 };
const emptyLayout = { schemaVersion: 1, revision: 0, widgets: [] };
const endpoints = {
    'GET /api/dashboard': { recording: records, recentlyRecorded: records, upcomingReserves: reserves, reserveCounts },
    'GET /api/dashboard/layouts': {
        authMode: 'anonymous',
        defaults: { revision: 0, layouts: { mobile: emptyLayout, tablet: emptyLayout, desktop: emptyLayout } },
        effective: {},
    },
    'GET /api/reserves/lists': { normal: [], conflicts: [], skips: [], overlaps: [] },
    'GET /api/reminders': { reminders: [] },
    'GET /api/schedules': [],
    'GET /api/schedules/broadcasting': [],
    'GET /api/schedules/toru-counts': { counts: [] },
    'GET /api/schedules/toru-ranking': { items: [], total: 0 },
    'GET /api/schedules/toru-status': { enabled: false },
    'GET /api/reserves': { reserves: [], total: 0 },
    'GET /api/reserves/cnts': { normal: 0, conflicts: 0, skips: 0 },
    'GET /api/recording': { records: [], total: 0 },
    'GET /api/recording-presets': { items: [], total: 0 },
    'GET /api/recording-presets/default': null,
    'GET /api/rules': { rules: [], total: 0 },
    'POST /api/schedules/search': [],
    'GET /api/series': { items: [], total: 0 },
    'GET /api/series/seasons': [],
    'GET /api/watch-history': { records: [], total: 0 },
    'GET /api/storages': [],
    'GET /api/logs': [],
    'GET /api/tuners': [],
    'GET /api/sns/accounts': { items: [] },
    'GET /api/edcb/status': { configured: true, showReserves: true, allowImport: true, allowControl: false },
    'GET /api/edcb/reserves': { reserves: [] },
    'GET /api/edcb/drops': { drops: [] },
    'GET /api/settings/system': {},
    'GET /api/settings/system/syobocal/channels': [],
    'GET /api/settings/system/syobocal/titles': { titleCount: 0, lastUpdate: null },
    'GET /api/settings/system/annict/works': { workCount: 0, linkedToSyobocalCount: 0, lastUpdate: null },
    'GET /api/settings/system/history': [],
    'GET /api/settings/system/notifications/failures': [],
    'GET /api/videos/metadata': { total: 0, analyzed: 0, unanalyzed: 0 },
    'GET /api/videos/tsinfo': { total: 0, analyzed: 0, unanalyzed: 0 },
    'GET /api/videos/analyze': { status: 'idle' },
};

const screens = [
    ['/', /EPGStation|2\.18\.0/],
    ['/guide', /番組表/],
    ['/guide/setting', /番組表設定/],
    ['/onair', /放映中/],
    ['/recorded', /録画済み/],
    ['/recording', /録画中/],
    ['/reserves', /予約/],
    ['/rule', /ルール/],
    ['/search', /検索/],
    ['/series', /シリーズ/],
    ['/watch-history', /視聴履歴/],
    ['/ranking', /人気番組ランキング/],
    ['/settings', /^設定$/],
    ['/settings/system', /サーバー設定/],
    ['/settings/sns', /SNS 連携/],
    ['/storages', /ストレージ/],
    ['/logs', /ログ/],
    ['/edcb', /EDCB 連携/],
];

for (const width of [320, 768, 1280]) {
    test(`主要画面の起動と横幅を確認する (${width}px)`, async ({ page, mockApi }) => {
        // 1 テストで全画面を順に開くため、既定の 30 秒では CI で上限ぎりぎり (29〜31 秒) になる。画面数に比例させる
        test.setTimeout(10_000 + screens.length * 5_000);
        await page.setViewportSize({ width, height: 800 });
        for (const [path, heading] of screens) {
            await test.step(path, async () => {
                for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
                if (path === '/series') {
                    mockApi.set('GET /api/config', { json: { ...api['GET /api/config'], featureFlags: { ...api['GET /api/config'].featureFlags, seriesLibrary: true } } });
                } else {
                    mockApi.delete('GET /api/config');
                }
                await page.goto(`/?audit=${encodeURIComponent(path)}#${path}`);
                await expect(page.locator('.app-bar-title').filter({ hasText: heading }).first()).toBeVisible();
                await expectNoPageOverflow(page);
            });
        }
    });
}

test('サーバー設定のセクションを見出しで識別でき、タブを切り替えられる', async ({ page, mockApi }) => {
    for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
    await page.setViewportSize({ width: 320, height: 650 });
    await page.goto('/#/settings/system');
    const logging = page.getByRole('region', { name: 'ログレベル' });
    await expect(logging.getByRole('heading', { name: 'ログレベル' })).toBeVisible();
    await page.getByRole('tab', { name: '連携', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Annict 連携' })).toBeVisible();
    await expectNoPageOverflow(page);
});


test('モバイルで名前付きメニューボタンから設定へ移動できる', async ({ page, mockApi }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/#/recorded');
    const menu = page.getByRole('button', { name: 'メニューを開く' });
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await menu.click();
    await expect(page.getByRole('button', { name: 'メニューを閉じる' })).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('navigation', { name: 'メインメニュー' }).getByText('設定', { exact: true }).click();
    await expect(page).toHaveURL(/#\/settings(?:\?|$)/);
    await expect(page.getByRole('region', { name: '全般' })).toBeVisible();
});

test('録画追従の追加設定を編集し、差分として保存できる', async ({ page, mockApi }) => {
    for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
    const recording = {
        undefinedDurationExtensionMinutes: 30,
        undefinedDurationExtensionLeadSec: 60,
        eventRelayCheckLeadSec: 20,
    };
    mockApi.set('GET /api/settings/config', {
        json: {
            file: { recording },
            effective: { recording },
            overlay: {},
            provenance: {},
            fields: [{
                key: 'recording',
                label: '録画開始・番組追従・リトライ設定',
                editable: 'gui',
                requiresRestart: false,
                fields: [
                    { path: 'recording.undefinedDurationExtensionMinutes', label: '終了時刻未定の計画延長幅 (分)', type: 'number', minimum: 5, maximum: 60 },
                    { path: 'recording.undefinedDurationExtensionLeadSec', label: '計画延長の判定余裕 (秒)', type: 'number' },
                    { path: 'recording.eventRelayCheckLeadSec', label: 'イベントリレー確認の先行時間 (秒)', type: 'number' },
                ],
            }],
        },
    });
    mockApi.set('PUT /api/settings/system', { json: { requiresRestartKeys: [] } });
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/#/settings/system?tab=config&keyword=recording');
    const region = page.getByRole('region', { name: '構成ファイルの項目' });
    const minutes = region.getByLabel('終了時刻未定の計画延長幅 (分)', { exact: true });
    const lead = region.getByLabel('計画延長の判定余裕 (秒)', { exact: true });
    const relay = region.getByLabel('イベントリレー確認の先行時間 (秒)', { exact: true });
    await expect(minutes).toHaveValue('30');
    await expect(minutes).toHaveAttribute('min', '5');
    await expect(minutes).toHaveAttribute('max', '60');
    await expect(lead).toHaveValue('60');
    await expect(relay).toHaveValue('20');
    await minutes.fill('5');
    await lead.fill('120');
    await relay.fill('45');
    const request = page.waitForRequest(req =>
        req.method() === 'PUT' && new URL(req.url()).pathname === '/api/settings/system',
    );
    await region.getByRole('button', { name: '保存', exact: true }).click();
    expect((await request).postDataJSON().config.recording).toEqual({
        undefinedDurationExtensionMinutes: 5,
        undefinedDurationExtensionLeadSec: 120,
        eventRelayCheckLeadSec: 45,
    });
    await expect(page.getByText('設定を保存しました', { exact: true })).toBeVisible();
    await expectNoPageOverflow(page);
});

test('EPGの取得時間帯と曜日をモバイル設定画面から保存できる', async ({ page, mockApi }) => {
    for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
    const epgPolling = { periodicRefreshStartHour: 0, periodicRefreshEndHour: 0, periodicRefreshWeekdays: [0,1,2,3,4,5,6] };
    mockApi.set('GET /api/settings/config', { json: {
        file: { epgPolling }, effective: { epgPolling }, overlay: {}, provenance: {},
        fields: [{ key:'epgPolling', label:'EPG サービス単位 polling', editable:'gui', requiresRestart:false, fields:[
            { path:'epgPolling.periodicRefreshStartHour', label:'定期全件更新の開始時 (JST)', type:'number', minimum:0, maximum:23 },
            { path:'epgPolling.periodicRefreshEndHour', label:'定期全件更新の終了時 (JST)', type:'number', minimum:0, maximum:23 },
            { path:'epgPolling.periodicRefreshWeekdays', label:'定期全件更新の曜日 (1行1件)', type:'lines', itemType:'number' },
        ] }],
    }});
    mockApi.set('PUT /api/settings/system', {json:{requiresRestartKeys:[]}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/settings/system?tab=config&keyword=epgPolling');
    const region=page.getByRole('region',{name:'構成ファイルの項目'});
    const start=region.getByLabel('定期全件更新の開始時 (JST)',{exact:true});
    const end=region.getByLabel('定期全件更新の終了時 (JST)',{exact:true});
    const days=region.getByLabel('定期全件更新の曜日 (1行1件)',{exact:true});
    await expect(start).toHaveAttribute('max','23');
    await start.fill('22');
    await end.fill('3');
    await days.fill('1\n3\n5');
    const request=page.waitForRequest(req=>req.method()==='PUT'&&new URL(req.url()).pathname==='/api/settings/system');
    await region.getByRole('button',{name:'保存',exact:true}).click();
    expect((await request).postDataJSON().config.epgPolling).toEqual({
        periodicRefreshStartHour:22,periodicRefreshEndHour:3,periodicRefreshWeekdays:[1,3,5],
    });
    await expect(page.getByText('設定を保存しました',{exact:true})).toBeVisible();
    await expectNoPageOverflow(page);
});

test('ストレージ画面でNASのマウント未確認と容量取得不能を区別する',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    mockApi.set('GET /api/storages',{json:{items:[
        {name:'NAS',available:0,used:0,total:0,status:'unavailable',unavailableReason:'mount'},
        {name:'offline',available:0,used:0,total:0,status:'unavailable',unavailableReason:'probe'},
        {name:'local',available:1000000000,used:1000000000,total:2000000000,status:'available'},
        {name:'tmp',available:1000000000,used:1000000000,total:2000000000,status:'available',publicationPendingCount:3,publicationReceiptCount:2,publicationReclaimReceipt:{id:7,recordedId:11,videoFileId:22,sha256:'a'.repeat(64),state:'reclaiming',verifiedAt:100,size:188}}
    ]}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/storages');
    await expect(page.getByText('マウント未確認',{exact:true})).toBeVisible();
    await expect(page.getByText('容量情報を取得できません',{exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:/local - /})).toBeVisible();
    await expect(page.getByText('保存先への移動保留: 3 件（手動確認対象を含む）',{exact:true})).toBeVisible();
    await expect(page.getByText('コピー復旧の証跡: 2 件（原本の現存数ではありません）',{exact:true})).toBeVisible();
    await expect(page.getByText('原本回収の確認用証跡 #7（録画 #11）',{exact:true})).toBeVisible();
    await expect(page.getByText('状態: 要手動確認・自動再試行なし',{exact:true})).toBeVisible();
    await expect(page.getByText('SHA-256: '+ 'a'.repeat(64),{exact:true})).toBeVisible();
    await expectNoPageOverflow(page);
});

test('録画結果の受信系・欠落区間・保存先障害をモバイルで確認できる',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    const now=Date.now();
    const session={id:1,reserveId:1,channelId:1,state:'FINISHED',scheduledStartAt:now-60000,scheduledEndAt:now,
        actualStartAt:now-60000,actualEndAt:now,resultStatus:'partial',endReason:'storage-publish-failed',
        retryCount:2,createdAt:now-60000,updatedAt:now,name:'障害試験の番組',channelName:'試験局',isTimeSpecified:true};
    const attempts=[
        {id:1,sessionId:1,attemptNo:1,requestedAt:now-60000,firstDataAt:now-59000,endedAt:now-30000,closeReason:'reconnect-no-data',errorCode:'STREAM_SILENCE_TIMEOUT',priority:1,bytesReceived:1000,fileOffsetStart:0,fileOffsetEnd:1000,backendId:'main'},
        {id:2,sessionId:1,attemptNo:2,requestedAt:now-29000,endedAt:now-28000,closeReason:'transport-lost',errorCode:'EIO',priority:1,bytesReceived:0},
        {id:3,sessionId:1,attemptNo:3,requestedAt:now-27000,firstDataAt:now-25000,endedAt:now,closeReason:'scheduled-end',errorCode:'',priority:1,bytesReceived:2000,fileOffsetStart:1000,fileOffsetEnd:3000,backendId:'backup',failoverReason:'main: STREAM_SILENCE_TIMEOUT'},
    ];
    mockApi.set('GET /api/recording-results',{json:{items:[session],total:1,offset:0,limit:30}});
    mockApi.set('GET /api/recording-results/1',{json:{session,attempts}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/recording-results');
    await page.getByText('障害試験の番組',{exact:true}).click();
    await expect(page.getByText('受信欠落区間 1 件',{exact:true})).toBeVisible();
    await expect(page.getByRole('cell',{name:/^backup/})).toBeVisible();
    await expect(page.getByText('受信中の無データタイムアウト',{exact:true})).toBeVisible();
    await expect(page.getByText(/録画終了時に保存先への移動が失敗/)).toBeVisible();
    await expectNoPageOverflow(page);
});
test('EDCB字幕設定をrevision付き差分で保存する',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    const now=Date.now(), revision='a'.repeat(64);
    const item={reserveId:123,title:'EDCB編集試験',startAt:now+600000,endAt:now+2400000,stationName:'試験局',channelId:null,programId:null,
        enabled:true,priority:2,tuijyuu:true,pittari:false,startMarginSec:null,endMarginSec:null,comment:'',overlapMode:0,
        recMode:1,continueRec:false,partialRec:false,tunerId:0,suspendMode:0,reboot:false,serviceDataMode:'default',revision};
    mockApi.set('GET /api/edcb/status',{json:{configured:true,showReserves:true,allowImport:true,allowControl:true}});
    mockApi.set('GET /api/edcb/control/reserves',{json:{reserves:[item]}});
    mockApi.set('GET /api/edcb/control/tuners',{json:{tuners:[]}});
    mockApi.set('GET /api/edcb/control/activity',{json:{recent:null,watching:true,serverStatus:'normal',events:[],tuners:[]}});
    mockApi.set('PUT /api/edcb/control/reserves/123',{json:{}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/reserves');
    await expect(page.getByText('EDCB編集試験',{exact:true})).toBeVisible();
    await page.locator('.edcb-overview-card').getByRole('button',{name:'設定',exact:true}).click();
    await page.getByRole('combobox',{name:'字幕・データ放送',exact:true}).press('ArrowDown');
    await page.getByRole('option',{name:'字幕・データ放送',exact:true}).click({timeout:5000});
    const request=page.waitForRequest(r=>r.method()==='PUT'&&new URL(r.url()).pathname==='/api/edcb/control/reserves/123');
    await page.getByRole('dialog').getByRole('button',{name:'保存',exact:true}).click();
    expect((await request).postDataJSON()).toEqual({serviceDataMode:'both',expectedRevision:revision});
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expectNoPageOverflow(page);
});


test('segmented recording warning is visible',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    const now=Date.now();
    const session={id:1,reserveId:1,channelId:1,state:'FINISHED',scheduledStartAt:now-60000,scheduledEndAt:now,actualStartAt:now-60000,actualEndAt:now,resultStatus:'partial',endReason:'storage-segmented',retryCount:1,createdAt:now-60000,updatedAt:now,name:'Segmented test',channelName:'Test channel',isTimeSpecified:true};
    mockApi.set('GET /api/recording-results',{json:{items:[session],total:1,offset:0,limit:30}});
    const continuation={segmentNo:2,state:'closed',destinationName:'backup',folder:'.epgstation-continuation-11-12345678-1234-4123-8123-123456789abc',createdAt:100,observedSize:376,inspection:'present'};
    mockApi.set('GET /api/recording-results/1',{json:{session,attempts:[],continuation,continuations:[continuation],continuationMergeEnabled:true}});
    mockApi.set('POST /api/recording-results/1/continuation-merge',{status:202,json:{state:'running',recordedId:11,sessionId:1,startedAt:now}});
    mockApi.set('GET /api/recording-results/1/continuation-merge',{json:{status:{state:'completed',recordedId:11,sessionId:1,startedAt:now,videoFileId:22}}});
    await page.setViewportSize({width:390,height:800});
    await page.goto('/#/recording-results');
    await page.getByText('Segmented test',{exact:true}).click();
    await expect(page.getByText(/保存先障害による分割保全です。/)).toBeVisible();
    await expect(page.getByText('保存先: backup',{exact:true})).toBeVisible();
    await expect(page.getByText(/所在・サイズ一致（内容未検証）/)).toBeVisible();
    await expect(page.getByText('終了時サイズ: 376 bytes',{exact:true})).toBeVisible();
    await expect(page.getByText(/断片 2/)).toBeVisible();
    const requested=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/recording-results/1/continuation-merge');
    await page.getByRole('button',{name:'派生ファイル作成',exact:true}).click();
    await requested;
    await expect(page.getByText('検証・作成中',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'派生ファイル作成',exact:true})).toBeDisabled();
    await page.getByRole('button',{name:'処理状況を確認',exact:true}).click();
    await expect(page.getByText(/作成済み。録画詳細から派生ファイル/)).toBeVisible();
    await expectNoPageOverflow(page);
});

test('中断回収の確認済み状態は削除完了と区別される',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    mockApi.set('GET /api/storages',{json:{items:[{name:'tmp',available:1000,used:1000,total:2000,status:'available',
        publicationReclaimReceipt:{id:7,recordedId:11,videoFileId:22,sha256:'a'.repeat(64),state:'review-missing',
            verifiedAt:100,reviewedAt:1797206400000,size:188,inspection:{source:'missing',destination:'matched'}}}]}});
    await page.setViewportSize({width:320,height:568});
    await page.goto('/#/storages');
    await expect(page.getByText('状態: 確認済み・原本の所在なし（削除完了の証明ではない）',{exact:true})).toBeVisible();
    await expect(page.getByText(/確認日時:/)).toBeVisible();
    await expect(page.getByText('メタデータ照合のみ。削除完了や内容一致の証明ではありません。',{exact:true})).toBeVisible();
    await expectNoPageOverflow(page);
});

test('Service終了後の未確認参照をストレージ画面に表示する',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    mockApi.set('GET /api/storages',{json:{items:[],retiredRecordingReferences:{all:false,recordedIds:[10,11]}}});
    await page.setViewportSize({width:320,height:568});
    await page.goto('/#/storages');
    await expect(page.getByText(/異常終了で残った参照により、自動削除とファイル整理を保留しています/)).toBeVisible();
    await expect(page.getByText(/録画ID: 10, 11/)).toBeVisible();
    await expectNoPageOverflow(page);
});

test('参照記録の障害は参照の保護が無効であることを表示する',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    mockApi.set('GET /api/storages',{json:{items:[],retiredRecordingReferences:{all:false,recordedIds:[],journalUnavailable:true}}});
    await page.setViewportSize({width:320,height:568});
    await page.goto('/#/storages');
    await expect(page.getByText(/参照記録を利用できません。再生中やエンコード中の録画を保護せずに動作しています/)).toBeVisible();
    await expectNoPageOverflow(page);
});

test('再公開の証跡を旧復旧先と区別し回収済みと誤表示しない',async({page,mockApi})=>{
    for(const [key,json] of Object.entries(endpoints))mockApi.set(key,{json});
    mockApi.set('GET /api/storages',{json:{items:[{name:'tmp',available:1000,used:1000,total:2000,status:'available',
        publicationReclaimReceipt:{id:7,recordedId:11,videoFileId:22,sha256:'a'.repeat(64),state:'republished',
            republishReceiptId:9,verifiedAt:100,size:188,inspection:{source:'matched',destination:'matched'}}}]}});
    await page.setViewportSize({width:320,height:568});
    await page.goto('/#/storages');
    await expect(page.getByText('状態: 別保存先へ再公開済み（旧証跡で回収しない）',{exact:true})).toBeVisible();
    await expect(page.getByText('再公開証跡 #9・旧復旧先は使用しません',{exact:true})).toBeVisible();
    await expect(page.getByText(/再公開先: 記録と一致/)).toBeVisible();
    await expect(page.getByText('状態: 回収記録済み',{exact:true})).toHaveCount(0);
    await expectNoPageOverflow(page);
});
