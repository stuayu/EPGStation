import { expect, test } from './fixtures.mjs';

test('エンコード復元保留を待ち0件と区別し、通常の録画一覧は開ける',async ({page,mockApi})=>{
    mockApi.set('GET /api/encode',{json:{runningItems:[],waitItems:[],restoreHeld:true}});
    await page.goto('/#/encode');
    await expect(page.getByText('エンコードを保留しています。',{exact:false})).toBeVisible();
    await page.goto('/#/recorded');
    await expect(page.getByText('二つ目の録画番組').first()).toBeVisible();
    mockApi.set('GET /api/encode',{json:{runningItems:[],waitItems:[]}});
    await page.goto('/#/encode');
    await expect(page.getByText('エンコードを保留しています。',{exact:false})).toHaveCount(0);
});

test('自動依頼の送達待ち・受領済み・要確認を録画単位で区別し、照合できない時は0件と表示しない',async ({page,mockApi})=>{
    mockApi.set('GET /api/encode',{json:{runningItems:[],waitItems:[],autoHandoff:{pending:2,accepted:1,review:3,unknown:false}}});
    await page.goto('/#/encode');await expect(page.getByText('送達待ち 2 件、受領済み 1 件、要確認 3 件',{exact:false})).toBeVisible();
    await page.goto('/#/recorded');await expect(page.getByText('二つ目の録画番組').first()).toBeVisible();
    mockApi.set('GET /api/encode',{json:{runningItems:[],waitItems:[],autoHandoff:{pending:0,accepted:0,review:0,unknown:true}}});
    await page.goto('/#/encode');await expect(page.getByText('自動エンコード依頼の状態を確認できません。',{exact:false})).toBeVisible();
});

test('旧プリセットの削除フラグを勝手に更新せず、元ファイル削除の指定として表示する',async({page,mockApi})=>{
    for (const [url,json] of Object.entries({
        '/settings/system':{},'/settings/system/syobocal/channels':[], '/settings/system/syobocal/titles':{titleCount:0,lastUpdate:null},
        '/settings/system/annict/works':{workCount:0,linkedToSyobocalCount:0,lastUpdate:null},'/settings/system/history':[],
        '/settings/system/notifications/failures':[],'/videos/metadata':{total:0,analyzed:0,unanalyzed:0},
        '/videos/tsinfo':{total:0,analyzed:0,unanalyzed:0},'/videos/analyze':{status:'idle'},
    })) mockApi.set('GET /api'+url,{json});
    mockApi.set('GET /api/recording-presets',{json:{total:1,items:[{id:12,name:'R59旧プリセット',isDefault:false,settings:{tags:[],mode1:'fixture',isDeleteOriginalAfterEncode:true}}]}});
    let writes=0;page.on('request',req=>{if(req.url().includes('/api/recording-presets')&&!['GET','OPTIONS'].includes(req.method()))writes++;});
    await page.goto('/#/settings/system');await page.getByRole('tab',{name:'録画プリセット',exact:true}).click();
    await page.getByRole('button',{name:'編集',exact:true}).first().click();
    await expect(page.getByRole('checkbox',{name:'エンコード後に元ファイルを削除'})).toBeChecked();
    // 指定は従来どおり有効なので、「この版では削除しない」という案内は出さない
    await expect(page.getByText('この版では元TSを削除しません',{exact:false})).toHaveCount(0);
    await page.getByRole('button',{name:'キャンセル',exact:true}).click();
    await expect(page.getByText('R59旧プリセット')).toBeVisible();expect(writes).toBe(0);
});
