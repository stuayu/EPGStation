import { api, expect, expectNoPageOverflow, test } from './fixtures.mjs';

function adminFixtures(mockApi) {
    const endpoints = {
        'GET /api/auth': { enabled: true, initialized: true, user: { id: 1, name: 'fixture-admin', role: 'admin' },
            providers: [], allowSignUp: false, allowAnonymous: false, downloadShareEnabled: true },
        'GET /api/auth/users': [],
        'GET /api/settings/system': {},
        'GET /api/settings/system/syobocal/channels': [],
        'GET /api/settings/system/syobocal/titles': { titleCount: 0, lastUpdate: null },
        'GET /api/settings/system/annict/works': { workCount: 0, linkedToSyobocalCount: 0, lastUpdate: null },
        'GET /api/settings/system/history': [],
        'GET /api/settings/system/notifications/failures': [],
        'GET /api/videos/metadata': { total: 0, analyzed: 0, unanalyzed: 0 },
        'GET /api/videos/tsinfo': { total: 0, analyzed: 0, unanalyzed: 0 },
        'GET /api/videos/analyze': { status: 'idle' },
        'GET /api/recording-presets': { items: [], total: 0 },
        'GET /api/recording-presets/default': null,
    };
    for (const [key, json] of Object.entries(endpoints)) mockApi.set(key, { json });
}

test('録画共有管理画面は実効帯域と負荷状態を区別して更新する', async ({ page, mockApi }) => {
    adminFixtures(mockApi);
    const traffic = state => ({
        stopped: false, shares: [],
        traffic: { maxTotalMbps: 0, busyTotalMbps: 50, effectiveTotalMbps: state === 'idle' ? 0 : 50,
            loadScope:'cluster', loadState: state, occupiedSlots: state === 'busy' ? 3 : 0, maxTotalConcurrent: 16, transfers: [] },
    });
    mockApi.set('GET /api/download/admin', { json: traffic('busy') });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/settings/system');
    await page.getByRole('tab', { name: '録画共有', exact: true }).click();
    await expect(page.getByText('全Serviceの負荷保護: 録画・視聴中（通常上限 無制限）')).toBeVisible();
    await expect(page.getByText('このServiceの送信速度 0.00 Mbps / 50 Mbps')).toBeVisible();
    await expect(page.getByText('全Serviceの使用枠 3 / 16（このServiceで転送中 0）')).toBeVisible();
    mockApi.set('GET /api/download/admin', { json: traffic('idle') });
    await expect(page.getByText('全Serviceの負荷保護: 空き状態（通常上限 無制限）')).toBeVisible({ timeout: 8000 });
    await expect(page.getByText('このServiceの送信速度 0.00 Mbps / 無制限')).toBeVisible();
    mockApi.set('GET /api/download/admin', { json: traffic('unknown') });
    await expect(page.getByText('全Serviceの負荷保護: 負荷不明（通常上限 無制限）')).toBeVisible({ timeout: 8000 });
    await expect(page.getByText('このServiceの送信速度 0.00 Mbps / 50 Mbps')).toBeVisible();
    await expectNoPageOverflow(page);
});

test('録画詳細での発行・権限喪失・再開後に古いリンクや監査情報を残さない', async ({ page, mockApi }) => {
    adminFixtures(mockApi);
    mockApi.set('GET /api/recorded/1', {json: {...api['GET /api/recorded'].records[0], videoFiles: [
        {id: 7, name: 'fixture.mp4', type: 'encoded', size: 1024, filePath:'fixture.mp4'}], thumbnails: [], tags: []}});
    mockApi.set('GET /api/recorded/1/recording-sessions', { json:{sessions:[]} });
    const now = Date.now(), id = 'fixture-share', token = 'A'.repeat(43);
    const item = {id, videoFileId:7, recordedId:1, createdBy:1, createdAt:now, expiresAt:now+3600000, revokedAt:null,
        limits:{maxUniqueIps:5,maxRequests:10,maxTotalRequests:50,maxDownloadStarts:10,maxConcurrent:4,maxBytes:4096}, ipGroups:[], sentBytes:0};
    let issued = 0, stops = 0, stopped = false, denied = false, revoked = false;
    await page.route('**/api/download/admin**', async route => {
        const path = new URL(route.request().url()).pathname;
        if (denied) return route.fulfill({status:403,json:{}});
        if (path.endsWith('/stop')) { stops++; stopped=true; revoked=true; return route.fulfill({json:{stopped}}); }
        if (path.endsWith('/resume')) { stopped=false; return route.fulfill({json:{stopped}}); }
        if (route.request().method() === 'POST') { issued++; return route.fulfill({json:{id,path:'/api/download/share/'+token,expiresAt:item.expiresAt}}); }
        return route.fulfill({json:{stopped,shares:issued ? [{...item,revokedAt:revoked ? now : null}]:[]}});
    });
    await page.goto('/#/recorded/detail/1');
    await page.getByRole('button',{name:'共有リンク',exact:true}).click();
    const issue = page.getByRole('button',{name:'リンク発行',exact:true});
    await expect(issue).toBeEnabled();
    await issue.evaluate(btn => { btn.click(); btn.click(); });
    await expect(page.getByLabel('ダウンロードURL')).toHaveValue(new RegExp(token+'$'));
    expect(issued).toBe(1);
    await page.getByRole('button',{name:'緊急停止',exact:true}).click();
    await page.getByRole('button',{name:'キャンセル'}).click();
    expect(stops).toBe(0);
    await page.getByRole('button',{name:'緊急停止',exact:true}).click();
    await page.getByRole('button',{name:'実行',exact:true}).click();
    await expect(page.getByLabel('ダウンロードURL')).toHaveCount(0);
    expect(stops).toBe(1);
    await page.getByRole('button',{name:'再開',exact:true}).click();
    await page.getByRole('button',{name:'実行',exact:true}).click();
    await expect(issue).toBeEnabled();
    await expect(page.getByLabel('ダウンロードURL')).toHaveCount(0);
    revoked=false;
    await issue.click();
    await expect(page.getByLabel('ダウンロードURL')).toBeVisible();
    denied=true;
    await page.getByRole('button',{name:'更新',exact:true}).click();
    await expect(page.getByText('共有リンクを管理する権限がありません。')).toBeVisible();
    await expect(page.getByText('録画 #1 / 動画 #7')).toHaveCount(0);
    await expect(page.getByLabel('ダウンロードURL')).toHaveCount(0);
    await expect(issue).toBeDisabled();
    denied=false;
    await expect(issue).toBeEnabled({timeout:9000});
    await expect(page.getByText('共有リンクを管理する権限がありません。')).toHaveCount(0);
    await expect(page.getByLabel('ダウンロードURL')).toHaveCount(0);
});
