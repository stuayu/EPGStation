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
