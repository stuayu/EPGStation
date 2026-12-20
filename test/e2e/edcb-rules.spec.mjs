import { expect, expectNoPageOverflow, test } from './fixtures.mjs';

// ルール一覧に出す EDCB の自動予約 (EPGStation の画面だけで、有効/無効・編集・削除・ルールへのコピー)

const controlStatus = { configured: true, showReserves: false, allowImport: false, allowControl: true };
const offStatus = { configured: true, showReserves: true, allowImport: true, allowControl: false };

const autoAdd = (id, overrides = {}) => ({
    id,
    keyword: `キーワード${id}`,
    notKeyword: '',
    disabled: false,
    regExp: false,
    titleOnly: true,
    caseSensitive: false,
    aimai: false,
    serviceCount: 1,
    contentCount: 1,
    dateCount: 0,
    addCount: 4,
    priority: 2,
    recEnabled: true,
    channelIds: [100001],
    unmappedServiceCount: 0,
    genres: [{ genre: 6, subGenre: 2 }],
    notContent: false,
    times: [{ start: 18, range: 12, week: 0b0000110 }],
    timesComplex: false,
    notDate: false,
    durationMinSec: 900,
    durationMaxSec: 0,
    ...overrides,
});

const channel = { id: 100001, serviceId: 1, networkId: 1, name: '試験用テレビ', halfWidthName: '試験用テレビ', hasLogoData: false, channelType: 'GR', channel: '1', type: 1 };
const channel2 = { ...channel, id: 100002, serviceId: 2, name: '二番目の局', halfWidthName: '二番目の局' };

const stub = (mockApi, { status = controlStatus, autoAdds = [autoAdd(1), autoAdd(2, { keyword: '別の条件', disabled: true })] } = {}) => {
    mockApi.set('GET /api/rules', { json: { rules: [], total: 0 } });
    mockApi.set('GET /api/rules/keyword', { json: { items: [] } });
    mockApi.set('GET /api/channels', { json: [channel, channel2] });
    mockApi.set('GET /api/edcb/status', { json: status });
    mockApi.set('GET /api/edcb/control/autoadds', { json: { autoAdds, manualAdds: [] } });
    mockApi.set('PUT /api/edcb/control/autoadds/1', { json: { code: 200 } });
    mockApi.set('PUT /api/edcb/control/autoadds/2', { json: { code: 200 } });
    mockApi.set('DELETE /api/edcb/control/autoadds/1', { json: { code: 200 } });
    mockApi.set('POST /api/edcb/control/autoadd-preview', { json: matches });
};

const capture = (page, method, pathPrefix) => {
    const calls = [];
    page.on('request', request => {
        if (request.method() !== method) return;
        const url = new URL(request.url());
        if (url.pathname.startsWith(pathPrefix) === false) return;
        calls.push({ path: url.pathname, body: method === 'GET' ? null : request.postDataJSON() });
    });

    return calls;
};

const matches = {
    total: 80,
    items: [
        { eventId: 1, title: '選ばれる番組A', startAt: Date.now() + 3600000, endAt: Date.now() + 5400000, stationName: '試験用テレビ', channelId: 100001 },
        { eventId: 2, title: '選ばれる番組B', startAt: Date.now() + 7200000, endAt: Date.now() + 9000000, stationName: '二番目の局', channelId: 100002 },
    ],
};

const section = page => page.getByTestId('edcb-rule-autoadds');

test('ルール一覧: EDCB の自動予約が並び、キーワード・条件・予約件数・無効の印が見える。キーワードで絞り込める', async ({ page, mockApi }) => {
    stub(mockApi);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');

    const card = section(page);
    await expect(card).toBeVisible();
    await expect(card.getByText('2 件')).toBeVisible();
    await expect(card.getByText('キーワード1', { exact: true })).toBeVisible();
    await expect(card.getByText('予約 4 件 ・ 優先度 2').first()).toBeVisible();
    await expect(card.getByText('無効', { exact: true })).toBeVisible();

    await card.getByRole('textbox', { name: 'キーワードで絞り込み' }).fill('別の');
    await expect(card.getByText('別の条件')).toBeVisible();
    await expect(card.getByText('キーワード1', { exact: true })).toHaveCount(0);
});

test('ルール一覧: 有効/無効の切替は enabled だけを送る', async ({ page, mockApi }) => {
    stub(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/autoadds/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    const card = section(page);
    await card.getByRole('button', { name: '無効化' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toBe('/api/edcb/control/autoadds/1');
    expect(puts[0].body).toEqual({ enabled: false });
    // 無効な自動予約は「有効化」
    await card.getByRole('button', { name: '有効化' }).click();
    await expect.poll(() => puts.length).toBe(2);
    expect(puts[1].body).toEqual({ enabled: true });
});

test('ルール一覧: 編集ダイアログは変更した項目だけを送り、変更がなければ保存できない', async ({ page, mockApi }) => {
    stub(mockApi);
    const puts = capture(page, 'PUT', '/api/edcb/control/autoadds/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '自動予約を編集' }).first().click();
    const dialog = page.getByTestId('edcb-autoadd-edit-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('検索キーワード')).toHaveValue('キーワード1');
    // 時間帯・番組の長さは読み取り専用で見える
    await expect(dialog.getByText('時間帯: 月・火 18:00〜06:00')).toBeVisible();
    await expect(dialog.getByText('15 分以上')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled();

    await dialog.getByLabel('検索キーワード').fill('新番組');
    await dialog.getByLabel('除外キーワード').fill('再放送');
    await dialog.getByLabel('正規表現').check();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toBe('/api/edcb/control/autoadds/1');
    expect(puts[0].body).toEqual({ keyword: '新番組', notKeyword: '再放送', regExp: true });
    await expect(dialog).toBeHidden();
});

test('ルール一覧: ジャンルの追加・変更は genres 全体を送る。局を変えなければ channelIds は送らない', async ({ page, mockApi }) => {
    stub(mockApi, { autoAdds: [autoAdd(1, { unmappedServiceCount: 2 })] });
    const puts = capture(page, 'PUT', '/api/edcb/control/autoadds/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '自動予約を編集' }).click();
    const dialog = page.getByTestId('edcb-autoadd-edit-dialog');
    // EPGStation に無い局があるときの注意
    await expect(dialog.getByText('EPGStation に無い局が 2 件')).toBeVisible();

    await dialog.getByRole('button', { name: 'ジャンルを追加' }).click();
    await dialog.getByRole('button', { name: 'ジャンル 1 を削除' }).click();
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect.poll(() => puts.length).toBe(1);
    // 追加した 1 つだけが残った (ジャンル 1 = 元の 6/2 を消した)。局は送らない
    expect(puts[0].body).toEqual({ genres: [{ genre: 0 }] });
    expect(Object.keys(puts[0].body)).not.toContain('channelIds');
});

test('ルール一覧: 条件がすべて空にできない (保存できない)。保存の失敗は理由を出して入力を残す', async ({ page, mockApi }) => {
    stub(mockApi, { autoAdds: [autoAdd(1, { channelIds: [], serviceCount: 0, genres: [], contentCount: 0 })] });
    mockApi.set('PUT /api/edcb/control/autoadds/1', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: down' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '自動予約を編集' }).click();
    const dialog = page.getByTestId('edcb-autoadd-edit-dialog');
    await dialog.getByLabel('検索キーワード').fill('');
    await expect(dialog.getByText('検索キーワード・ジャンル・放送局のいずれかを指定してください')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '保存' })).toBeDisabled();

    await dialog.getByLabel('検索キーワード').fill('x');
    await dialog.getByRole('button', { name: '保存' }).click();
    await expect(dialog.getByRole('status')).toBeVisible();
    await expect(dialog.getByLabel('検索キーワード')).toHaveValue('x');
});

test('ルール一覧: 削除は確認後に DELETE (キャンセルなら送らない)', async ({ page, mockApi }) => {
    stub(mockApi);
    const deletes = capture(page, 'DELETE', '/api/edcb/control/autoadds/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    const card = section(page);
    await card.getByRole('button', { name: '自動予約を削除' }).first().click();
    const confirm = page.getByRole('dialog').filter({ hasText: 'EDCB の自動予約を削除しますか?' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByText('この自動予約で作られた予約は残ります')).toBeVisible();
    await confirm.getByRole('button', { name: 'キャンセル' }).click();
    expect(deletes.length).toBe(0);

    await card.getByRole('button', { name: '自動予約を削除' }).first().click();
    await page.getByRole('dialog').filter({ hasText: 'EDCB の自動予約を削除しますか?' }).getByRole('button', { name: '削除', exact: true }).click();
    await expect.poll(() => deletes.length).toBe(1);
    expect(deletes[0].path).toBe('/api/edcb/control/autoadds/1');
});

test('ルール一覧: 「ルールにコピー」で下見を確認してコピーできる (EDCB → EPGStation)', async ({ page, mockApi }) => {
    stub(mockApi);
    mockApi.set('GET /api/edcb/control/rule-copy', { json: { ok: true, unsupported: [], keyword: 'キーワード1', notKeyword: '', serviceCount: 1, genreCount: 1, timeCount: 1, priority: 2, enabled: true } });
    mockApi.set('POST /api/edcb/control/rule-copy', { json: { copied: true, createdId: 9, failure: null } });
    const posts = capture(page, 'POST', '/api/edcb/control/rule-copy');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: 'ルールにコピー' }).first().click();
    const dialog = page.getByTestId('edcb-rule-copy-dialog');
    await expect(dialog.getByText('キーワード: キーワード1')).toBeVisible();
    await dialog.getByRole('button', { name: 'コピーする' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ direction: 'edcbToRule', id: 1, disableSource: true });
});

test('ルール一覧: EDCB の操作が許可されていなければ欄を出さず、取りにも行かない。取得できなければ出さない', async ({ page, mockApi }) => {
    stub(mockApi, { status: offStatus });
    const gets = capture(page, 'GET', '/api/edcb/control/autoadds');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await expect(section(page)).toHaveCount(0);
    expect(gets.length).toBe(0);

    mockApi.set('GET /api/edcb/status', { json: controlStatus });
    mockApi.set('GET /api/edcb/control/autoadds', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: x' } });
    await page.reload();
    await expect(section(page)).toHaveCount(0);
});

test('ルール一覧: 幅 320px でも EDCB の自動予約と編集ダイアログが横にはみ出さない', async ({ page, mockApi }) => {
    stub(mockApi);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/#/rule');
    await expect(section(page)).toBeVisible();
    await expectNoPageOverflow(page);
    await section(page).getByRole('button', { name: '自動予約を編集' }).first().click();
    await expect(page.getByTestId('edcb-autoadd-edit-dialog')).toBeVisible();
    await expectNoPageOverflow(page);
});

test('ルール一覧: 「対象番組」で EDCB が選ぶ番組 (これから放送される番組と総数) を確認できる。何も書き込まない', async ({ page, mockApi }) => {
    stub(mockApi);
    const posts = capture(page, 'POST', '/api/edcb/control/autoadd-preview');
    const puts = capture(page, 'PUT', '/api/edcb/control/autoadds/');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '対象番組を確認' }).first().click();
    const dialog = page.getByTestId('edcb-matches-dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: '選ばれる番組を確認' }).click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].body).toEqual({ id: 1 }); // 編集なし = 現在の条件
    await expect(dialog.getByText('先頭 2 件を表示 (該当 80 件)')).toBeVisible();
    await expect(dialog.getByText('選ばれる番組A')).toBeVisible();
    await expect(dialog.getByText('試験用テレビ').first()).toBeVisible();
    expect(puts.length).toBe(0);
});

test('編集ダイアログ: 編集中 (保存前) の条件で選ばれる番組を確認でき、条件を変えると結果が古い扱いになる', async ({ page, mockApi }) => {
    stub(mockApi);
    const posts = capture(page, 'POST', '/api/edcb/control/autoadd-preview');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '自動予約を編集' }).first().click();
    const dialog = page.getByTestId('edcb-autoadd-edit-dialog');
    await dialog.getByLabel('検索キーワード').fill('新しいキーワード');
    await dialog.getByRole('button', { name: '選ばれる番組を確認' }).click();
    await expect.poll(() => posts.length).toBe(1);
    // 保存前の編集 (キーワード) だけが重なる。優先度・有効/無効は番組の選び方に関係しないので送らない
    expect(posts[0].body).toEqual({ id: 1, keyword: '新しいキーワード' });
    await expect(dialog.getByText('先頭 2 件を表示 (該当 80 件)')).toBeVisible();
    await expect(dialog.getByText('条件を変えたので、もう一度確認してください。')).toHaveCount(0);

    await dialog.getByLabel('除外キーワード').fill('再放送');
    await expect(dialog.getByText('条件を変えたので、もう一度確認してください。')).toBeVisible();
    await dialog.getByRole('button', { name: '選ばれる番組を確認' }).click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts[1].body).toEqual({ id: 1, keyword: '新しいキーワード', notKeyword: '再放送' });
});

test('ルール一覧: 選ばれる番組の確認が失敗したら理由を出し、番組の一覧は出さない', async ({ page, mockApi }) => {
    stub(mockApi);
    mockApi.set('POST /api/edcb/control/autoadd-preview', { status: 502, json: { code: 502, message: 'EdcbRequestFailed: down' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/#/rule');
    await section(page).getByRole('button', { name: '対象番組を確認' }).first().click();
    const dialog = page.getByTestId('edcb-matches-dialog');
    await dialog.getByRole('button', { name: '選ばれる番組を確認' }).click();
    await expect(dialog.getByRole('status')).toBeVisible();
    await expect(dialog.locator('.match-item')).toHaveCount(0);
});
