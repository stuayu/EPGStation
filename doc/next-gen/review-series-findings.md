重大な指摘は以下の6件です。いずれもコードの静的レビューに基づきます。

1. **medium / [SeriesResolver.ts:605](/Users/ayumu/prog/EPGStation/src/model/series/SeriesResolver.ts:605)**  
   **条件:** 自局の放送予定にサブタイトルがあり、同じ話数を別局でも録画する場合。  
   **起きること:** 自局の `subTitle` が [SeriesEpisode.title に保存](/Users/ayumu/prog/EPGStation/src/model/series/SeriesResolver.ts:916)され、共通話数のタイトルとして別局にも表示されます。系列キー局代用や遅れ放送の録画にも、先に保存された別局の値が見えます。  
   **修正案:** 放送予定由来のサブタイトルは放送回に留め、共通話数のタイトルには作品辞書由来の値を使います。表示には当該放送回の値を優先します。

2. **medium / [1793000000000-AddSeriesBroadcast.ts:7](/Users/ayumu/prog/EPGStation/src/db/migrations/sqlite/1793000000000-AddSeriesBroadcast.ts:7)、[1793000020000-AddSeriesBroadcast.ts:6](/Users/ayumu/prog/EPGStation/src/db/migrations/mysql/1793000020000-AddSeriesBroadcast.ts:6)**  
   **条件:** 旧実装で放送予定のコメントが `SeriesEpisode.comment` に保存された既存 DB を更新する場合。  
   **起きること:** マイグレーションは旧コメントを移行・隔離しません。旧値は[共通話数コメントとして返され](/Users/ayumu/prog/EPGStation/src/model/db/SeriesDB.ts:473)、更新後も同話数の別局に表示されます。  
   **修正案:** 手動コメントを保持したうえで、旧 `commentSource='dictionary'` の値を隔離するか、放送回を再照会して移行します。出所を確定できない値は無理に特定の放送回へ割り当てないようにします。

3. **medium / [SeriesBroadcastDB.ts:72](/Users/ayumu/prog/EPGStation/src/model/db/SeriesBroadcastDB.ts:72)、[SeriesResolver.ts:952](/Users/ayumu/prog/EPGStation/src/model/series/SeriesResolver.ts:952)**  
   **条件:** 同じ `(channelId, startAt)` の放送回を参照する複数の録画が、異なるシリーズや話数に解決された場合。または放送回更新後にリンク保存が失敗した場合。  
   **起きること:** 既存放送回の `seriesId` / `episodeId` が無条件で書き換わり、先行する録画リンクと放送回の所属が食い違います。更新とリンク保存は別トランザクションなので、後者の失敗でも不整合が残ります。書き換え先のシリーズが空として削除されると、先行リンクの参照する放送回も削除され得ます。  
   **修正案:** 所属が異なる既存放送回との競合を検出して解決方針を定め、関連リンクの整合性を確認します。話数・放送回・録画リンクの更新は同一トランザクションにまとめます。

4. **medium / [SeriesMappingApiModel.ts:202](/Users/ayumu/prog/EPGStation/src/model/api/series/SeriesMappingApiModel.ts:202)**  
   **条件:** 放送回付きの録画を手動変更し、取り消す場合。  
   **起きること:** 履歴に以前の `broadcastId` がなく、Undo は常に `null` を保存するため放送回コメントが消えます。復元されたリンクが手動ロック済みなら、次回の自動解決でも復元されません。  
   **修正案:** 変更履歴に以前の `broadcastId` を保存し、Undo 時に復元します。

5. **medium / [1793000020000-AddSeriesBroadcast.ts:8](/Users/ayumu/prog/EPGStation/src/db/migrations/mysql/1793000020000-AddSeriesBroadcast.ts:8)**  
   **条件:** MySQL でマイグレーション後に TypeORM のスキーマ差分を生成する場合。  
   **起きること:** `airType` がマイグレーションでは `varchar(32)`、[エンティティでは `text`](/Users/ayumu/prog/EPGStation/src/db/entities/SeriesBroadcast.ts:43) のため、不要な型変更差分が発生します。`synchronize: false` なので起動時に自動変更されるという意味ではありません。  
   **修正案:** 両定義を揃え、MySQL の実スキーマ差分で確認します。

6. **medium / [1793000000000-AddSeriesBroadcast.ts:23](/Users/ayumu/prog/EPGStation/src/db/migrations/sqlite/1793000000000-AddSeriesBroadcast.ts:23)、[1793000020000-AddSeriesBroadcast.ts:16](/Users/ayumu/prog/EPGStation/src/db/migrations/mysql/1793000020000-AddSeriesBroadcast.ts:16)**  
   **条件:** 新バージョンで放送回データを保存した後、マイグレーションを down する場合。  
   **起きること:** `broadcastId` と放送回テーブルが削除され、保存済みの放送回情報や手動コメントは down 操作だけでは復元できません。  
   **修正案:** ロールバック前に放送回とリンクを退避・復元できる手順を用意し、破壊的な down であることを明示します。

旧バックアップは放送回配列が無い場合に空配列として扱われ、旧リンクの `broadcastId` も nullable のため、静的確認の範囲では重大な互換性問題は見つかりませんでした。MySQL のインデックス名は64文字以内です。

実 DB での up/down、TypeORM のスキーマ差分、旧バックアップのリストア、データ量に応じたロック時間は**未実測**です。ファイルの編集やテスト実行はしていません。