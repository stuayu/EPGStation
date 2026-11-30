/**
 * 設定画面の項目検索。セクション名・説明・キーに一致したセクションは、
 * 入力欄をすべて表示する (「トル数」で検索したとき、有効切替だけが出て
 * 認証情報の入力欄が隠れないようにする)。入力欄単体の一致は従来どおり欄ごとに絞る。
 * 説明文は一致判定に含めない (説明の語句で広く一致しすぎるため)。
 * @param {{ key: string, label: string, hint?: string }} section
 * @param {Array<{ path: string, label: string }>} fields
 * @param {string} keyword 検索語 (空白のみ・空は絞り込まない)
 * @return {Array<{ path: string, label: string }>}
 */
export function fieldsMatchingKeyword(section, fields, keyword) {
    const word = String(keyword ?? '').trim().toLowerCase();
    if (word === '') return fields;
    const sectionText = [section.key, section.label].join('\n').toLowerCase();
    if (sectionText.includes(word)) return fields;
    return fields.filter(field => field.label.toLowerCase().includes(word) || field.path.toLowerCase().includes(word));
}
