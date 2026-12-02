import { expect, test } from './fixtures.mjs';

const availability = {
    status: 'unconfirmed',
    reason: null,
    resources: [
        {
            index: 1,
            label: 'DR',
            isOriginal: true,
            isConverted: false,
            isMoveOnly: false,
            isDtcp: true,
            mimeType: 'video/mp4',
            durationMs: 3600000,
            resolution: '1920x1080',
            supportsTimeSeek: false,
        },
    ],
};

test('再生可否確認のあとにストリーム要求を一度だけ開始し、予備 GET を出さない', async ({ page, mockApi }) => {
    const availabilityRequests = [];
    const streamRequests = [];
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: availability });
    page.on('request', request => {
        const url = new URL(request.url());
        if (url.pathname.endsWith('/items/2/playback')) availabilityRequests.push(request);
        if (url.pathname.endsWith('/items/2/stream')) streamRequests.push(request);
    });

    await page.goto('/#/dlna/watch?deviceId=1&itemId=2&resource=1&title=%E6%A8%A1%E6%93%AC%E7%95%AA%E7%B5%84');
    await expect(page.getByText('模擬番組', { exact: true }).first()).toBeVisible();
    await expect.poll(() => streamRequests.length).toBe(1);
    await expect.poll(() => availabilityRequests.length).toBe(1);
    await page.waitForTimeout(300);

    expect(streamRequests).toHaveLength(1);
    expect(availabilityRequests).toHaveLength(1);
    expect(streamRequests[0].method()).toBe('GET');
});

test('再生不可の判定ではストリーム要求を開始しない', async ({ page, mockApi }) => {
    const streamRequests = [];
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', {
        json: { status: 'not-authorized', reason: '認可条件を満たしません', resources: [] },
    });
    page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/items/2/stream')) streamRequests.push(request);
    });

    await page.goto('/#/dlna/watch?deviceId=1&itemId=2&resource=1');
    await expect(page.getByText('認可・保護の条件を満たさないため再生できません')).toBeVisible();
    await page.waitForTimeout(100);
    expect(streamRequests).toHaveLength(0);
});

test('画質指定が無いリンクでは再生可否応答の既定リソースを使う', async ({ page, mockApi }) => {
    const streamRequests = [];
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: availability });
    page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/items/2/stream')) streamRequests.push(request);
    });

    await page.goto('/#/dlna/watch?deviceId=1&itemId=2&title=%E6%A8%A1%E6%93%AC%E7%95%AA%E7%B5%84');
    await expect(page.getByText('模擬番組', { exact: true }).first()).toBeVisible();
    await expect.poll(() => streamRequests.length).toBe(1);
    expect(new URL(streamRequests[0].url()).searchParams.get('resource')).toBe('1');
});

const seekAvailability = {
    status: 'unconfirmed',
    reason: null,
    resources: [{ ...availability.resources[0], supportsTimeSeek: true }],
};

const watchPath = '/#/dlna/watch?deviceId=1&itemId=2&resource=1&title=%E6%A8%A1%E6%93%AC%E7%95%AA%E7%B5%84';

test('時間シーク対応の保護録画は、開始位置を指定すると startMs 付きで再生し直す', async ({ page, mockApi }) => {
    const streamRequests = [];
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: seekAvailability });
    page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/items/2/stream')) streamRequests.push(new URL(request.url()));
    });

    await page.goto(watchPath);
    await expect.poll(() => streamRequests.length).toBe(1);
    // 最初は先頭から。startMs は付かない
    expect(streamRequests[0].searchParams.has('startMs')).toBe(false);
    await expect(page.getByText('先頭から再生し直します')).toBeVisible();

    await page.getByLabel('開始位置').fill('12:30');
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await expect.poll(() => streamRequests.length).toBe(2);
    expect(streamRequests[1].searchParams.get('startMs')).toBe('750000');
    expect(streamRequests[1].searchParams.get('resource')).toBe('1');
    await expect(page.getByText('開始位置 12:30 から再生し直します')).toBeVisible();
});

test('不正な開始位置は理由を表示し、再生し直さない', async ({ page, mockApi }) => {
    const streamRequests = [];
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: seekAvailability });
    page.on('request', request => {
        if (new URL(request.url()).pathname.endsWith('/items/2/stream')) streamRequests.push(request);
    });

    await page.goto(watchPath);
    await expect.poll(() => streamRequests.length).toBe(1);
    const input = page.getByLabel('開始位置');
    await input.fill('abc');
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await expect(page.getByText('開始位置は「分:秒」「時:分:秒」または秒数で入力してください')).toBeVisible();
    // 録画の長さ (60 分) 以上
    await input.fill('60:00');
    await page.getByRole('button', { name: '再生', exact: true }).click();
    await expect(page.getByText('開始位置が録画の長さを超えています')).toBeVisible();
    await page.waitForTimeout(300);
    expect(streamRequests).toHaveLength(1);
});

test('時間シークに対応しない版は、入力欄を出さず理由を表示する', async ({ page, mockApi }) => {
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: availability });

    await page.goto(watchPath);
    await expect(page.getByText('この版は機器が時間シークに対応していないため、開始位置を指定できません')).toBeVisible();
    await expect(page.getByLabel('開始位置')).toHaveCount(0);
});

test('開始位置の入力は 320px でも横にはみ出さず、入力と再生ボタンに触れられる', async ({ page, mockApi }) => {
    mockApi.set('GET /api/dlna/devices/1/items/2/playback', { json: seekAvailability });
    await page.setViewportSize({ width: 320, height: 640 });

    await page.goto(watchPath);
    const input = page.getByLabel('開始位置');
    await input.scrollIntoViewIfNeeded();
    await expect(input).toBeVisible();
    const button = page.getByRole('button', { name: '再生', exact: true });
    await expect(button).toBeVisible();
    for (const box of [await input.boundingBox(), await button.boundingBox()]) {
        expect(box).not.toBeNull();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
});
