# GeoJSON データ仕様書

## 1. 概要

本ドキュメントは、**GeoReferencer** からエクスポートされ **MapEditor** に取り込まれる GeoJSON ファイル、MapEditor が出力する統合 GeoJSON ファイル、および MapEditor が入出力する**通行禁止・通行困難地点・使用禁止施設ファイル**のフォーマットを定義します。

### 1.1 データフロー

```
[ハイキングマップPNG (地域A)] ──┐
[ハイキングマップPNG (地域B)] ──┤  GeoReferencer
[ハイキングマップPNG (地域C)] ──┘  ・画像をジオリファレンス
                                    ・画像座標→GPS座標へ変換
                                    ・地域ごとに GeoJSON を出力
                                              │
                                              ▼
                            [地域A.geojson] [地域B.geojson] [地域C.geojson]
                                              │
                                              ▼
                                          MapEditor
                                          ・Excel(.xlsx)からの GPS ポイント取り込み
                                          ・複数 GeoJSON をまとめて読み込み
                                          ・地図上で編集（ポイント／ルート／スポット／エリア）
                                          ・ルート・スポットの名称・英語名の設定（Excel での一括設定を含む）
                                          ・1つの統合 GeoJSON として出力
                                              │
                                              ▼
                                       [統合.geojson]

                                          MapEditor（登録地点パネル・登録施設パネル）
       [Closure-….geojson] ────────────→ ・通行禁止・通行困難地点の登録・編集
                （前回の出力／任意）     ・使用禁止施設の登録・編集（スポットが基点）
                                          ・標高の自動付与
                                          ・両方を 1 つの専用ファイルとして出力
                                              │
                                              ▼
                                [Closure-yyyymmdd_Cw_Dx_Py.geojson]
```

- **GeoReferencer**: PNG 画像を国土地理院地図に対してジオリファレンス（最小二乗法による 6 パラメータアフィン変換）し、画像内座標を GPS 座標（緯度・経度）に変換した結果を GeoJSON で出力します。地域ごとに 1 ファイルを出力する運用を想定します。
- **MapEditor**: GeoReferencer が地域ごとに出力した複数 GeoJSON をまとめて読み込み、地図上で編集後、1 つの GeoJSON として再出力します。

> **通行禁止・通行困難地点（closure）・使用禁止施設（facility）について**: これらのデータは統合 GeoJSON には**含まれません**（読み込み時も無視されます）。MapEditor の登録地点パネル・登録施設パネルで編集し、両方を 1 つの専用ファイルとして入出力します（[5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力)）。使用禁止施設はスポットの `id` を参照するため、統合 GeoJSON のスポットと組み合わせて使います。

### 1.2 公開との関係（MapPublisher）

MapEditor が出力するファイルは**作業用**であり、そのまま利用者へ配信されるわけではありません。
公開は **MapPublisher** が行い、送信前に**公開スキーマへ整形**します。

```
[統合.geojson]       ──┐
                       │  MapPublisher
[Closure-….geojson]  ──┤  ・公開スキーマへ整形（編集用の情報を落とす）
                       │  ・公開API へ送信（全置換）
                       └──────────┬──────────
                                  ▼
                       minoh-hiking（利用者アプリ）
```

整形時に落とされる主なものは次のとおりです。

| type | 落とされるプロパティ | 理由 |
|------|--------------------|------|
| `spot` | `id` / `source` / `description` | 表示に使わない。ルートはスポットを `name` で参照するため `id` は参照されない |
| `ポイントGPS` | `pointId` | `id` と同値のため |
| `route` | `startPoint` / `endPoint` | 端点は `startPointGPS` / `endPointGPS` の座標で渡すため、ID 参照は不要 |

また `point` / `route_waypoint` / `area` は**公開されません**（利用者アプリで描画しないため）。

> 通行禁止・通行困難地点と使用禁止施設の規制開始日（`startDate`）は、MapPublisher が値のあるときだけ `reopenDate` の直前に入れて**公開します**（2026-12-21〜。公開API 契約 3.5）。利用者アプリ（minoh-hiking）は、**規制開始日を迎えるまでその地点・施設を地図に表示しません**（アプリバージョン 2026-12-21.2 以降の版。端末の日付と比べます）。そのため、規制の始まる前から公開しておけば、当日以降にアプリを開いた利用者から表示されます。それより前の版のままの端末では、規制開始日を待たずに公開した時点から表示されます。公開API は `startDate` の形式（`YYYY-MM-DD` の実在する日付）を `reopenDate` と同じく検査します。

> 使用禁止施設（`type: "facility"`）は MapEditor で追加したものです。MapPublisher は `Closure-*.geojson` の通行止め地点と使用禁止施設をまとめて closures として公開します（施設は `spotId` も含めて公開。公開API 契約 3.4 で定義）。利用者アプリ（minoh-hiking）は、アプリバージョン 2026-12-20.2 以降の版で、施設を通行止め地点とは別のマーカー（MapEditor と同じ形・色）で表示します。それより前の版のままの端末では、版が更新されるまで施設が通行止めの地点として表示されます。

**MapEditor 側は出力形式を変更しません。** 編集に必要な識別子は作業ファイルに残したままとし、
配信データとの差は MapPublisher が吸収します。編集の都合と配信の都合を分離することで、
どちらか一方の事情がもう一方に波及しないようにしています。

> 公開スキーマの正本は minoh-hiking の `docs/publish-api-202608.md` §3（契約バージョン 2.0）です。
> 二重管理を避けるため、本書には書き写しません。


## 2. 共通仕様

| 項目 | 値 |
|------|----|
| フォーマット | GeoJSON (RFC 7946) |
| ルートタイプ | `FeatureCollection` |
| 拡張子 | `.geojson` |
| 文字コード | UTF-8 |
| 座標系 | WGS84 (EPSG:4326) |
| 座標順序 | `[経度(longitude), 緯度(latitude)]` または `[経度, 緯度, 標高(メートル)]` |
| 標高 | 取得済みの場合のみ3番目の要素として含む。未取得時は `[lng, lat]` の2要素 |

### 2.1 数値精度

- GeoReferencer 出力: 経度・緯度を **小数点以下5桁** に丸めて出力（標高は小数点以下1桁）。
- MapEditor 出力: 経度・緯度・標高をいずれも **小数点以下5桁** に丸めて出力（内部に保持した座標値は読み込んだ精度を維持し、丸めは出力時のみ適用）。統合 GeoJSON・通行禁止・通行困難地点・使用禁止施設ファイルとも同じ扱いです。

### 2.2 FeatureCollection の基本構造

```json
{
  "type": "FeatureCollection",
  "features": [ /* Feature の配列 */ ]
}
```

MapEditor が出力する統合 GeoJSON は、これに加えてトップレベルの `lastSpotIdNumber` を持つことがあります（[4.3 節](#43-トップレベルのプロパティ)）。通行禁止・通行困難地点・使用禁止施設ファイルは、これに加えてトップレベルの `updatedAt`（および任意の `version`）を持ちます（[5.2 節](#52-featurecollection-の構造)）。

---

## 3. GeoReferencer 出力ファイル仕様（MapEditor の入力）

GeoReferencer が「GeoJSON 出力」操作で生成するファイルの仕様です。MapEditor はこのフォーマットの複数ファイルを読み込みます。

### 3.1 ファイル名

```
{略称}-GPS-{P{point数}_R{route数}_S{spot数}_A{area数}}-{YYYYMMDD}.geojson
```

- **略称**: PNG 画像ファイル名の先頭から区切り文字（`-`、`_`、半角スペース、`.`）の前までを使用。
- **件数部**: ポイント／ルート／スポット／エリアの件数。0 件の項目は省略。すべて 0 件の場合は件数部全体を省略。
- **日付**: 出力日 `YYYYMMDD`。

**例**:
- `minoh-GPS-P5_R2_S3-20260427.geojson`
- `takao-GPS-P10_A1-20260427.geojson`

### 3.2 Feature 種別

`features` 配列には次の 4 種類の Feature が含まれます。

| type | Geometry | 説明 |
|------|----------|------|
| `point` | Point | ジオリファレンス基準点／画像内ポイント |
| `route` | LineString | 画像上のルートを変換した経路 |
| `spot` | Point | 画像上のスポット |
| `area` | Polygon | 画像上のエリア |

#### 3.2.1 ポイント（`type: "point"`）

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `id` | String | ポイント ID |
| `name` | String | ポイント名称 |
| `type` | `"point"` | 固定値 |
| `source` | `"image_transformed"` | 固定値 |
| `description` | `"画像ポイント（GPS変換済）"` | 固定値 |

```json
{
  "type": "Feature",
  "properties": {
    "id": "A-01",
    "name": "登山口",
    "type": "point",
    "source": "image_transformed",
    "description": "画像ポイント（GPS変換済）"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.47204, 34.85367, 150.5]
  }
}
```

#### 3.2.2 ルート（`type: "route"`）

中間点（waypoint）を順番に並べた LineString。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `id` | String | ルート ID。形式 `route_{startPoint}_to_{endPoint}` |
| `name` | String | 表示名。形式 `{startPoint} ～ {endPoint}` |
| `type` | `"route"` | 固定値 |
| `startPoint` | String | 開始ポイント ID（取得不能時 `"unknown_start"`） |
| `endPoint` | String | 終了ポイント ID（取得不能時 `"unknown_end"`） |
| `startPointGPS` | `[lng, lat]` または `null` | 開始ポイントの GPS 座標。同一 GeoJSON 内のポイント／スポット Feature から解決 |
| `endPointGPS` | `[lng, lat]` または `null` | 終了ポイントの GPS 座標 |
| `source` | `"image_transformed"` | 固定値 |
| `description` | `"ルート（GPS変換済）"` | 固定値 |

`coordinates` は中間点を順番に並べた `[lng, lat]` または `[lng, lat, elevation]` の配列。

```json
{
  "type": "Feature",
  "properties": {
    "id": "route_A-01_to_A-02",
    "name": "A-01 ～ A-02",
    "type": "route",
    "startPoint": "A-01",
    "endPoint": "A-02",
    "startPointGPS": [135.47204, 34.85367, 100.1],
    "endPointGPS": [135.47500, 34.85800, 120.3],
    "source": "image_transformed",
    "description": "ルート（GPS変換済）"
  },
  "geometry": {
    "type": "LineString",
    "coordinates": [
      [135.47210, 34.85400, 100.1],
      [135.47300, 34.85500, 110.2],
      [135.47400, 34.85700, 120.3]
    ]
  }
}
```

**`startPointGPS` / `endPointGPS` の解決優先順位**:
1. 同一 GeoJSON 内のポイント／スポット Feature から、`id` または `name` の一致でルックアップ。
2. ルート定義中に `startPoint` / `endPoint` の `lat` / `lng` がある場合はそれを使用。
3. いずれも該当しない場合は `null`。

#### 3.2.3 スポット（`type: "spot"`）

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `id` | String | スポット ID。`spot{連番2桁}_{spotName}` 形式（例 `spot01_見晴台`）またはスポット名。MapEditor は読み込み時に `spot{3桁}` へ振り直す（[4.2.4 節](#424-スポットtype-spot)） |
| `name` | String | スポット名称 |
| `type` | `"spot"` | 固定値 |
| `source` | `"image_transformed"` | 固定値 |
| `description` | `"スポット（GPS変換済）"` | 固定値 |

```json
{
  "type": "Feature",
  "properties": {
    "id": "spot01_見晴台",
    "name": "見晴台",
    "type": "spot",
    "source": "image_transformed",
    "description": "スポット（GPS変換済）"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.47210, 34.85400, 400.9]
  }
}
```

#### 3.2.4 エリア（`type: "area"`）

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `id` | String | エリア ID（未指定時は `area_{タイムスタンプ}` を自動付与） |
| `name` | String | エリア名称（未指定時は `"名称未設定エリア"`） |
| `type` | `"area"` | 固定値 |
| `source` | `"image_transformed"` | 固定値 |
| `description` | `"エリア（GPS変換済）"` | 固定値 |

`coordinates` は GeoJSON Polygon 仕様に従い `[ [ [lng,lat], ..., [lng,lat] ] ]` の 3 重ネスト構造。多角形の閉合（始点と終点を一致させる）は出力時に自動付与されます。各頂点の標高が取得済みの場合は `[lng, lat, elevation]` として出力。

```json
{
  "type": "Feature",
  "properties": {
    "id": "area_01",
    "name": "駐車場エリア",
    "type": "area",
    "source": "image_transformed",
    "description": "エリア（GPS変換済）"
  },
  "geometry": {
    "type": "Polygon",
    "coordinates": [[
      [135.47200, 34.85300, 100.2],
      [135.47210, 34.85300, 100.2],
      [135.47210, 34.85310, 100.3],
      [135.47200, 34.85310, 100.3],
      [135.47200, 34.85300, 100.2]
    ]]
  }
}
```

### 3.3 出力に関する注意事項

- **重複出力の回避**: 同一データが複数の内部データソースに存在する場合、片方のみが出力されます。
- **スポットの最新採用**: 同一 ID のスポットが複数存在する場合、最新のもののみが出力されます。
- **ルートのグルーピング**: 中間点はルート ID ごとにグループ化され、各グループが 1 つの LineString Feature として出力されます。
- **標高**: 国土地理院標高 API から取得した値が利用可能な場合のみ、3 番目の座標要素として含まれます。

---

## 4. MapEditor 出力ファイル仕様（統合 GeoJSON）

MapEditor が「GeoJSON 出力」操作で生成する統合ファイルの仕様です。GeoReferencer 由来の Feature と、Excel から取り込んだ GPS ポイントを 1 つの FeatureCollection としてまとめて出力します。

### 4.1 ファイル名

```
MapGPS-{YYYYMMDD}_P{ポイント数}_R{ルート数}_S{スポット数}.geojson
```

**例**: `MapGPS-20260817_P15_R5_S8.geojson`

### 4.2 Feature 種別

| type | Geometry | 由来 |
|------|----------|------|
| `point` | Point | GeoReferencer 等から読み込んだ画像変換ポイント（入力時のプロパティを保持） |
| `ポイントGPS` | Point | Excel(.xlsx) 読み込みによる GPS ポイント |
| `route` | LineString | ルート編集結果（内部の `route_waypoint` から再構成） |
| `spot` | Point | スポット編集結果 |
| `area` | Polygon | エリア編集結果 |

> **注 1**: 内部編集用の `type: "route_waypoint"` Point Feature は出力時に `route` LineString に集約され、ファイルには出力されません（[4.2.6 参照](#426-内部表現-route_waypointファイル出力なし)）。
> **注 2**: 通行禁止・通行困難地点（`type: "closure"`）と使用禁止施設（`type: "facility"`）は統合 GeoJSON には出力されません。専用ファイルとして個別に出力します（[5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力)）。

#### 4.2.1 ポイント（`type: "point"`）

GeoReferencer 等の外部ツールでジオリファレンス変換された基準点。MapEditor は入力時の `properties` をそのまま保持して再出力します。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"point"` | 固定、必須 |
| `id` | String | ポイント ID |
| `name` | String | ポイント名称 |
| `source` | String | 入力時の値を保持（例: `"image_transformed"`） |
| `description` | String | 入力時の値を保持 |

```json
{
  "type": "Feature",
  "properties": {
    "id": "A-01",
    "name": "登山口",
    "type": "point",
    "source": "image_transformed",
    "description": "画像ポイント（GPS変換済）"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [139.123456, 35.654321, 150.5]
  }
}
```

#### 4.2.2 ポイントGPS（`type: "ポイントGPS"`）

Excel(.xlsx) から読み込んだ GPS ポイントデータ。MapEditor 独自の中間種別。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"ポイントGPS"` | 固定、必須 |
| `id` | String | ポイント ID（Excel の `pointId` 列と同値） |
| `name` | String | ポイント名称 |
| `englishName` | String | 英語名。Excel の英語名列に値がある場合のみ付与（`name` の直後） |
| `pointId` | String | ポイント ID（`id` と同値） |
| `description` | String | 備考（Excel に備考列がある場合） |

座標は `[経度, 緯度]` または `[経度, 緯度, 標高]`（Excel に標高列がある場合）。

```json
{
  "type": "Feature",
  "properties": {
    "type": "ポイントGPS",
    "id": "G-51",
    "name": "登山口",
    "englishName": "Trailhead",
    "pointId": "G-001",
    "description": "駐車場あり"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.472041, 34.853667, 150.5]
  }
}
```

#### 4.2.3 ルート（`type: "route"`）

ルート編集結果。内部の中間点群を順序通りに並べた LineString として出力。GeoReferencer 出力仕様（[3.2.2 節](#322-ルートtype-route)）と整合する形で、ID と座標を分離して保持します。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"route"` | 固定、必須 |
| `id` | String | ルート ID。フォーマット: `route_{startPoint}_to_{endPoint}`。`startPoint` / `endPoint` と常に一致 |
| `name` | String | ルートの名称。MapEditor で設定した場合のみ付与 |
| `englishName` | String | ルートの英語名。MapEditor で設定した場合のみ付与 |
| `startPoint` | String | 開始ポイント ID（**真の参照情報**） |
| `endPoint` | String | 終了ポイント ID（**真の参照情報**） |
| `startPointGPS` | `[lng, lat]` / `[lng, lat, elevation]` / `null` | 開始ポイントの GPS 座標。出力時点での `startPoint` 解決結果のスナップショット。解決失敗時は `null` または省略 |
| `endPointGPS` | `[lng, lat]` / `[lng, lat, elevation]` / `null` | 終了ポイントの GPS 座標。出力時点での `endPoint` 解決結果のスナップショット。解決失敗時は `null` または省略 |

座標は中間点の座標を順番に並べたもの。各座標は `[経度, 緯度]` または `[経度, 緯度, 標高]`。

**ID と座標の関係（補完ルール）**:
- `startPoint` / `endPoint`（ID）が **真の参照情報源** です。
- `startPointGPS` / `endPointGPS`（座標）は出力時点でのスナップショットであり、参照先ポイントが移動・改名された場合は古くなり得ます。
- **読み込み時の優先順位**:
  1. `startPoint` / `endPoint` の ID で動的解決を試み、解決できればその **現在座標** を採用（ポイント追随を維持）
  2. ID で解決できない場合のみ、`startPointGPS` / `endPointGPS` の **座標値** にフォールバック
- **出力時の整合保証**:
  - `id`（routeId）に含まれる ID と `startPoint` / `endPoint` は常に一致させて出力
  - `startPointGPS` / `endPointGPS` は、`startPoint` / `endPoint` から下記解決順序で **引き直した現在座標** で書き出す

**開始・終了ポイントの ID 解決順序**: `startPoint` / `endPoint` の値をキーとして、以下の優先順位で対応する Feature を検索します。
1. `type: "ポイントGPS"` の `id` に一致
2. `type: "point"` の `id` に一致
3. `type: "spot"` の `id` または `name` に一致（同名スポットが複数ある場合は、相手側端点に最も近いものを採用）
4. 上記すべてで解決できない場合は `startPointGPS` / `endPointGPS` の座標値にフォールバック

```json
{
  "type": "Feature",
  "properties": {
    "type": "route",
    "id": "route_A-01_to_A-05",
    "name": "滝道",
    "englishName": "Waterfall Path",
    "startPoint": "A-01",
    "endPoint": "A-05",
    "startPointGPS": [135.472041, 34.853667, 150.5],
    "endPointGPS": [135.474000, 34.855000, 170.0]
  },
  "geometry": {
    "type": "LineString",
    "coordinates": [
      [135.472041, 34.853667, 150.5],
      [135.473000, 34.854000, 160.0],
      [135.474000, 34.855000, 170.0]
    ]
  }
}
```

#### 4.2.4 スポット（`type: "spot"`）

ポイント以外の地物（見晴台、休憩所等）。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"spot"` | 固定、必須 |
| `name` | String | スポット名称。MapEditor 上で新規作成した場合の初期値は `"仮{連番}"`（例: `"仮1"`、`"仮2"`、…） |
| `englishName` | String | 英語名。MapEditor で設定した場合のみ付与（`name` の直後）。ルート・スポット(Excel)の読み込みでは、名称が一致するすべてのスポットに同じ英語名を設定する（[6.2 節](#62-ルートスポットexcel-読み込み出力)） |
| `id` | String | スポット ID。`spot{3桁の連番}`（例 `spot001`。1000 以上は桁が増える）。`properties` の先頭に置く。使用禁止施設の `spotId` が参照するため、一度振った ID は変えない（下記） |
| `category` | String | スポット区分。MapEditor で区分を選んだ場合に付与（「選択してください」に戻すと空文字） |
| `description` | String | 入力ファイル由来のプロパティを保持 |

座標は `[経度, 緯度]` または `[経度, 緯度, 標高]`。

```json
{
  "type": "Feature",
  "properties": {
    "id": "spot001",
    "type": "spot",
    "name": "見晴台",
    "englishName": "Observatory"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.480, 34.860, 400]
  }
}
```

**スポット ID の振り方**:

| 振るとき | 振り方 |
|---------|-------|
| 読み込み時 | 読み込むスポットのうち、`spot{3桁}` でない ID（`spot01_見晴台` の形・スポット名・ID なし）と、読み込み済みのスポットや同じ読み込みで先に出てきたスポットと重なる ID に、ファイルの並び順で新しい番号を振る |
| MapEditor 上で新規作成したとき | 次の番号を振る |

- 新しい番号は、これまでに使った最大の番号 + 1。最大の番号には、読み込んだファイルのトップレベル `lastSpotIdNumber`（[4.3 節](#43-トップレベルのプロパティ)）も含める。削除したスポットの番号は使い回さない
- ルートの `startPointGPS` / `endPointGPS` の ID 解決（[4.2.3 節](#423-ルートtype-route)）では、スポットは `id` または `name` で照合されるため、ID を振り直した後も名称で参照しているルートの端点は変わらない

#### 4.2.5 エリア（`type: "area"`）

領域を表すポリゴン（駐車場、休憩エリア等）。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"area"` | 固定、必須 |
| `name` | String | エリア名称。MapEditor 上で新規作成した場合の初期値は `"エリア{連番}"`（例: `"エリア1"`、`"エリア2"`、…） |
| `id` | String | エリア ID（入力ファイル由来。MapEditor 新規作成時は付与されない） |

座標は GeoJSON Polygon 仕様に従い、最初の配列が外周リング、以降が穴を表すリング。各リングの始点と終点の座標は同一であること。

```json
{
  "type": "Feature",
  "properties": {
    "type": "area",
    "name": "駐車場エリア"
  },
  "geometry": {
    "type": "Polygon",
    "coordinates": [[
      [135.470, 34.850, 100.2],
      [135.471, 34.850, 100.2],
      [135.471, 34.851, 100.3],
      [135.470, 34.851, 100.3],
      [135.470, 34.850, 100.2]
    ]]
  }
}
```

#### 4.2.6 内部表現: `route_waypoint`（ファイル出力なし）

MapEditor 内部での編集中、各ルートの全座標を Point Feature として保持しています。**エクスポートファイルには出力されません**。

| プロパティ | 値・型 | 説明 |
|-----------|--------|------|
| `type` | `"route_waypoint"` | 固定 |
| `route_id` | String | 所属するルート ID（例: `route_A-01_to_A-05`） |
| `waypoint_number` | String | 中間点番号（`"1"` から開始） |

### 4.3 トップレベルのプロパティ

```json
{
  "type": "FeatureCollection",
  "lastSpotIdNumber": 187,
  "features": [ /* Feature の配列 */ ]
}
```

| プロパティ | 値・型 | 必須 | 説明 |
|-----------|--------|:----:|------|
| `type` | `"FeatureCollection"` | ○ | 固定 |
| `lastSpotIdNumber` | Number（整数） | | これまでに使ったスポット ID の最大の番号（`spot187` なら `187`）。番号を 1 つ以上使っている場合のみ、`features` の前に出力する。次に読み込んだときはこの続きから番号を振り、削除したスポットの番号を使い回さないようにする |
| `features` | Array | ○ | Feature の配列 |

---

## 5. 通行禁止・通行困難地点・使用禁止施設ファイル仕様（MapEditor 専用入出力）

MapEditor の「登録地点」パネル・「登録施設」パネルが読み書きする専用ファイルの仕様です。統合 GeoJSON とは**独立したファイル**として扱います。通行禁止・通行困難地点（`type: "closure"`）と使用禁止施設（`type: "facility"`）を **1 つのファイル**に入れます。どちらのパネルから読み込み・出力しても同じファイルになります。

### 5.1 ファイル名

```
Closure-{YYYYMMDD}_C{通行止め件数}_D{通行困難件数}_P{使用禁止件数}[_Other{その他件数}].geojson
```

**例**: `Closure-20261218_C3_D2_P1.geojson`、`Closure-20261218_C3_D2_P1_Other1.geojson`、`Closure-20261218_C0_D0_P0.geojson`（すべて 0 件＝全解除用）

- `C`: 登録地点のうち、区分が `closed`（通行止め）の件数
- `D`: 登録地点のうち、区分が `difficult`（通行困難）の件数
- `P`: 使用禁止施設のうち、区分が `prohibited`（使用禁止）の件数
- `Other`: 使用禁止施設のうち、区分が `other`（その他）の件数。その他は当面運用しないため、**1 件以上のときだけ**付ける（0 件のときは `_Other…` ごと省く）
- 区分はそれぞれ 2 種類のみのため、`C` と `D` の合計が登録地点の総数、`P` と `Other`（無いときは 0）の合計が使用禁止施設の総数と一致します

### 5.2 FeatureCollection の構造

```json
{
  "type": "FeatureCollection",
  "version": "2026-08-17.1",
  "updatedAt": "2026-08-17T10:30:00+09:00",
  "features": [ /* closure Feature、続いて facility Feature の配列 */ ]
}
```

| プロパティ | 値・型 | 必須 | 説明 |
|-----------|--------|:----:|------|
| `type` | `"FeatureCollection"` | ○ | 固定 |
| `version` | String | | 公開用のデータバージョン。MapEditor には編集欄がなく、**読み込んだファイルに値があった場合のみ引き継いで出力**します |
| `updatedAt` | String (ISO 8601) | ○ | ファイル出力日時。タイムゾーンオフセット付き |
| `features` | Array | ○ | closure Feature（[5.3 節](#53-通行禁止通行困難地点の-feature-仕様)）、続いて facility Feature（[5.5 節](#55-使用禁止施設の-feature-仕様)）の配列。**全解除用では空配列**（MapPublisher で公開すると全地点が解除される） |

### 5.3 通行禁止・通行困難地点の Feature 仕様

#### 5.3.1 プロパティ

| プロパティ | 値・型 | 必須 | 説明 |
|-----------|--------|:----:|------|
| `type` | `"closure"` | ○ | 固定値。通行禁止・通行困難地点であることの目印 |
| `id` | String | ○ | 地点 ID。`C-{連番2桁}` 形式（例 `C-01`）。**全地点で一意**。MapEditor が自動採番 |
| `name` | String | ○ | 地点名称。新規作成時の初期値は `地点{連番}` |
| `englishName` | String | | 英語名。値があるときのみ出力（`name` の直後）。登録地点パネルの「英語名」で設定 |
| `kind` | `"closed"` / `"difficult"` | ○ | 区分。未選択の状態は存在せず、必ずいずれかを出力（新規登録時の既定値は `"closed"`） |
| `reason` | String | | 登録理由。値があるときのみ出力。標準値は `工事` / `倒木` / `落石`（新規登録時の既定値は `工事`。画面上の「その他」は値なしとして扱う） |
| `note` | String | | 備考。値があるときのみ出力 |
| `relatedRoute` | String | | 関連ルート ID。値があるときのみ出力（入力に含まれていれば保持して再出力。UI からの設定手段はなし） |
| `startDate` | String (YYYY-MM-DD) | | 規制開始日（通行止め・通行困難を始める日・始めた日）。値があるときのみ出力（未定なら出力しない）。登録地点パネルの「規制開始」で設定。`reopenDate` より後の日付でも出力する（MapEditor は入力時に警告するだけ）。MapPublisher が公開し、利用者アプリはこの日になるまで地点を地図に表示しない（[1.2 節](#12-公開との関係mappublisher)） |
| `reopenDate` | String (YYYY-MM-DD) | | 解除予定日。値があるときのみ出力（未定なら出力しない）。日付で書けない見込みは `note` に書く。公開API 契約 3.1 で公開対象 |
| `updatedAt` | String (YYYY-MM-DD) | ○ | 地点の最終更新日（追加・移動・属性編集・標高付与で更新） |

**プロパティの出力順**: `type` → `id` → `name` →（`englishName`）→ `kind` →（`reason`）→（`note`）→（`relatedRoute`）→（`startDate`）→（`reopenDate`）→ `updatedAt`

#### 5.3.2 `kind`（区分）の値

| 値 | 意味 | MapEditor での表示 |
|----|------|-------------------|
| `closed` | 通行止め | 歩行者通行止め風（赤 `#DC2626`） |
| `difficult` | 通行困難 | 警戒標識風のひし形（黄 `#FACC15`） |

> 旧仕様の `"unknown"`（未選択）は廃止しました。読み込んだファイルに `"unknown"` が含まれていた場合は `"closed"`（通行止め）として取り込みます。

#### 5.3.3 Geometry

- `type`: `"Point"`
- `coordinates`: `[経度, 緯度]` または `[経度, 緯度, 標高]`
- 標高は国土地理院標高 API から取得できた場合のみ 3 番目の要素として含みます。

#### 5.3.4 出力例

```json
{
  "type": "Feature",
  "properties": {
    "type": "closure",
    "id": "C-01",
    "name": "崩落地点",
    "englishName": "Collapse Site",
    "kind": "closed",
    "reason": "落石",
    "note": "迂回路あり",
    "updatedAt": "2026-08-17"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.47204, 34.85367, 150.5]
  }
}
```

### 5.4 読み込み時の判定と正規化

複数ファイルを同時に選択でき、すべての Feature を合算して取り込みます。登録地点パネル・登録施設パネルのどちらから読み込んでも、`properties.type` で振り分けて両方を取り込みます。

**使用禁止施設として取り込むもの**:

1. Geometry が `Point` であり、`coordinates` が配列であること
2. `properties.type` が `"facility"` であること

**登録地点として取り込むもの**（すべて満たすもの）:

1. Geometry が `Point` であり、`coordinates` が配列であること
2. `properties.type` が未設定、または `"closure"` であること
3. `properties.type` が統合 GeoJSON 由来の既知種別（`ポイントGPS`、`point`、`route`、`route_waypoint`、`spot`、`スポット`、`area`）・`facility` **でない**こと

> `properties.type` が無い Feature は登録地点として取り込む仕様です（公開ストア由来の GeoJSON には `type` が含まれないため）。統合 GeoJSON を誤って選択した場合は、条件 3 により既知種別が除外されます。

**正規化処理**:

| 対象 | 処理 |
|------|------|
| `type`（登録地点） | `"closure"` を設定 |
| `id`（登録地点） | 未設定なら `C-{連番2桁}` 形式で自動採番（既存の最大番号 +1） |
| `kind`（登録地点） | `closed` / `difficult` 以外の値（`unknown`、未設定等）は `closed`（通行止め）に正規化 |
| `status`（登録地点） | 廃止済みプロパティのため読み込み時に除去 |
| `id`（使用禁止施設） | 未設定なら `F-{連番2桁}` 形式で自動採番（既存の最大番号 +1） |
| `kind`（使用禁止施設） | `prohibited` / `other` 以外の値は `prohibited`（使用禁止）に正規化 |
| `spotId`（使用禁止施設） | 連続する空白・改行を 1 つのスペースにし、前後の空白を除く。空ならプロパティごと除く |
| ID 重複 | 登録地点・使用禁止施設それぞれの中で、既存と同一 `id` のものはスキップ（件数を通知） |
| `version`（トップレベル） | 値があれば保持し、出力時に引き継ぐ |

### 5.5 使用禁止施設の Feature 仕様

使用禁止施設は**スポットが基点**です。`spotId` で統合 GeoJSON のスポット（`id`）を参照し、名称・英語名・位置はそのスポットに合わせます。スポットの位置に置かない施設はありません。

#### 5.5.1 プロパティ

| プロパティ | 値・型 | 必須 | 説明 |
|-----------|--------|:----:|------|
| `type` | `"facility"` | ○ | 固定値。使用禁止施設であることの目印 |
| `id` | String | ○ | 施設 ID。`F-{連番2桁}` 形式（例 `F-01`）。**全施設で一意**。MapEditor が自動採番 |
| `name` | String | ○ | 施設名称。基点のスポットの `name` と同じ値（MapEditor で直接は編集しない） |
| `englishName` | String | | 英語名。基点のスポットの `englishName` と同じ値で、スポットに英語名があるときのみ出力（`name` の直後。MapEditor で直接は編集しない） |
| `spotId` | String | ○ | 基点のスポットの `id`（例 `spot012`）。MapEditor で施設を追加したときは必ず付く。常に出力する（`spotId` の無い施設を読み込んだ場合は空文字） |
| `kind` | `"prohibited"` / `"other"` | ○ | 区分。必ずいずれかを出力（新規登録時の既定値は `"prohibited"`） |
| `note` | String | | 備考。値があるときのみ出力 |
| `startDate` | String (YYYY-MM-DD) | | 規制開始日（使用禁止を始める日・始めた日）。値があるときのみ出力。登録施設パネルの「規制開始」で設定。扱いは通行禁止・通行困難地点と同じ（[5.3.1 節](#531-プロパティ)） |
| `reopenDate` | String (YYYY-MM-DD) | | 解除予定日。値があるときのみ出力 |
| `updatedAt` | String (YYYY-MM-DD) | ○ | 施設の最終更新日（追加・移動・属性編集・標高付与・スポットに合わせたときに更新） |

**プロパティの出力順**: `type` → `id` → `name` →（`englishName`）→ `spotId` → `kind` →（`note`）→（`startDate`）→（`reopenDate`）→ `updatedAt`

#### 5.5.2 `kind`（区分）の値

| 値 | 意味 | MapEditor での表示 |
|----|------|-------------------|
| `prohibited` | 使用禁止 | 角の丸い正方形に黒の鍵（黄 `#FACC15`） |
| `other` | その他 | 角の丸い正方形に白の「!」（橙 `#EA580C`） |

#### 5.5.3 Geometry

- `type`: `"Point"`
- `coordinates`: 基点のスポットの座標（`[経度, 緯度]` または `[経度, 緯度, 標高]`）
- スポットに標高が無いときは、国土地理院標高 API から取得できた場合のみ 3 番目の要素として含みます。

#### 5.5.4 スポットとの照合

MapEditor は、共通ファイルの読み込み時・統合 GeoJSON（スポット）の読み込み時・スポットの移動時・共通ファイルの出力時に、施設を `spotId` のスポットに照らし合わせます。

- 施設の位置がスポットから **1m 以上**ずれていれば、スポットの位置へ動かす（出力時の座標の丸めによる 1m 未満の差は合わせ直さない）
- `name` がスポットの名称と違えば、スポットの名称に合わせる
- `englishName` がスポットの英語名と違えば、スポットの英語名に合わせる（スポットに英語名が無ければ `englishName` を除く）
- 同じ `id` のスポットが複数あれば、施設に最も近いものを使う
- `spotId` のスポットが見つからない施設は変更せず、通知する（出力時は確認ダイアログで表示する）

#### 5.5.5 出力例

```json
{
  "type": "Feature",
  "properties": {
    "type": "facility",
    "id": "F-01",
    "name": "トイレ",
    "englishName": "Toilet",
    "spotId": "spot012",
    "kind": "prohibited",
    "note": "改修工事中",
    "updatedAt": "2026-12-18"
  },
  "geometry": {
    "type": "Point",
    "coordinates": [135.47204, 34.85367, 150.5]
  }
}
```

---

## 6. MapEditor の読み込み処理仕様（ファイル単位の振る舞い）

GeoJSON 読み込み時、MapEditor はファイルレベルで次の処理を行います。

1. **複数ファイルの一括選択**: 複数の `.geojson` ファイルを同時に選択でき、全ファイルの Feature を 1 つに統合します。
2. **読み込み種別選択モーダル**: 全ファイルの合計件数（ポイント／ルート／スポット／エリア）を表示し、種別ごとに読み込み対象を選択できます。
3. **同一 ID 重複の除外**: `type: "point"` および `type: "ポイントGPS"` について、既存データと同一 `id` を持つ Feature は新規追加分をスキップします。バッチ内の重複も除外されます。
4. **`type: "route"` LineString の自動展開**: `id` が `route_{X}_to_{Y}` パターンに一致するルートは、内部編集用に `route_waypoint` Point Feature へ自動展開されます。各座標が順番に `waypoint_number` 1, 2, 3, … として登録されます。中間点が1つのルートも展開します（座標が無いルートは展開しません）。
5. **編集対象としての登録**: `route_waypoint` Point は `route_id` ごとにグループ化し `waypoint_number` 順に並べて編集対象として登録します。
6. **closure・facility の除外**: `type: "closure"` / `type: "facility"` の Point Feature は取り込みません（登録地点パネル・登録施設パネルの専用読み込みで扱います）。
7. **ルートの名称・英語名の取り込み**: `type: "route"` LineString の `name` / `englishName` を、そのルートの名称・英語名として取り込みます。GeoReferencer が付ける表示名（`{startPoint} ～ {endPoint}`、[3.2.2 節](#322-ルートtype-route)）は名称として扱いません。既に値がある項目は上書きしません（先に読み込んだ値・画面で編集した値を優先）。
8. **スポット ID の付与**: 読み込むスポットの ID を `spot{3桁}` にそろえます（[4.2.4 節](#424-スポットtype-spot)）。トップレベルの `lastSpotIdNumber` があれば、その続きから番号を振ります。
9. **使用禁止施設の照合**: スポットを読み込んだときは、登録済みの使用禁止施設をスポットに照らし合わせます（[5.5.4 節](#554-スポットとの照合)）。

### 6.1 Excel(.xlsx) 読み込み

`.xlsx` ファイルを選択した場合は、各行を `type: "ポイントGPS"` の Feature に変換して取り込みます。同一 `id` の既存ポイントGPS が存在する場合は Excel の内容で上書きされます（英語名も Excel の値に置き換わります）。

| Excel 列 | GeoJSON プロパティ |
|----------|------------------|
| ポイントID | `id`、`pointId` |
| 名称 | `name` |
| 英語名（列は必須・値は任意） | `englishName`（値がある場合のみ） |
| 緯度 | `coordinates[1]` |
| 経度 | `coordinates[0]` |
| 標高（任意） | `coordinates[2]` |
| 備考（任意） | `description` |

英語名の列が無いファイルは読み込みを中止します（読み込み済みのデータは変更しません）。

### 6.2 ルート・スポット(Excel) 読み込み・出力

ルートの名称・英語名と、スポットの英語名を一括で設定するための `.xlsx` ファイルです。位置情報は扱いません。読み込みと出力は同じ形式で、出力したファイルを編集してそのまま読み込めます。

| シート | 列（すべて必須） | 照合キー | 設定先 |
|-------|----------------|---------|-------|
| `ルート` | ルートID・名称・英語名 | ルートID | ルートの `name` / `englishName` |
| `スポット` | 名称・英語名 | 名称 | 名称が一致するすべてのスポットの `englishName` |

- **ルートの照合**: ルートIDの開始・終了が一致する行を優先し、無ければ開始と終了を入れ替えた行を使います（`route_A-05_to_A-01` には `route_A-01_to_A-05` の行を使う）。
- **値の扱い**: 既存の値は上書きします。セルが空の場合は名称・英語名を消去します。
- **照合時の表記ゆれ**: ルートIDの開始・終了 ID、スポットの名称とも、改行とスペースの違いは無視します。
- **出力ファイル名**: `RouteSpot-{YYYYMMDD}_R{ルート数}_S{スポット数}.xlsx`。スポットは名称ごとに 1 行にまとめて出力します。

読み込み時の中止条件や出力時の並び順などの振る舞いは、機能仕様書を参照してください。

### 6.3 比較用ルート（GeoJSON）の読み込み

ルートの位置編集モードの「比較用」で読み込む `.geojson` / `.json` です。測り直したルートを、今のデータのルートの中間点を置き換える候補として使います。読み込んだ内容は統合 GeoJSON の内部データには混ぜず、出力もしません。

ファイルは `features` 配列を持つ FeatureCollection とし、ルートはルート ID ごとに 1 本として取り出します。

| 取り出す値 | 読み取り元（上から順に探す） |
|-----------|---------------------------|
| 中間点 | `type: "route_waypoint"` の Point（`route_id` ごと、`waypoint_number` 順）→ `type: "route"` の LineString の座標（本アプリの出力形式）→ `type: "route_waypoint"` の LineString の座標（GeoReferencer 形式） |
| 開始・終了 ID | `type: "route"` LineString の `startPoint` / `endPoint` → `startPointGPS` / `endPointGPS`（文字列の場合）→ ルート ID（`route_{X}_to_{Y}`） |
| 名称・英語名 | `type: "route"` LineString の `name` / `englishName`（GeoReferencer の表示名 `{startPoint} ～ {endPoint}` は名称として扱わない） |

- 開始・終了 ID が読めないルート、有効な座標（経度・緯度が数値）が無いルートは取り出しません。ルートが 1 本も無いファイルはエラーです
- 開始・終了 ID（改行とスペースの違いは無視）が今のデータのルートと一致するルートだけを候補にします。開始と終了が逆のルートも候補とし、置き換えるときは中間点の並びを逆にします
- 置き換えた中間点は `route_waypoint` として内部データに入り、統合 GeoJSON の出力時に `type: "route"` LineString へ集約されます（[7 章](#7-mapeditor-の出力処理仕様ファイル単位の振る舞い)）

置き換えの操作や画面表示は、機能仕様書を参照してください。

---

## 7. MapEditor の出力処理仕様（ファイル単位の振る舞い）

統合 GeoJSON のエクスポート時、MapEditor は内部状態に対して次の変換を行います。

1. **`type: "route_waypoint"` Point** をすべて除外する。
2. **`type: "route"` LineString** をすべて除外する（再生成のため）。
3. 除外した `route_waypoint` Point を `route_id` でグループ化し、`waypoint_number` 昇順に並べて LineString へ集約する。
4. 集約された LineString を `type: "route"` Feature として追加する。プロパティは以下の通り付与する：
   - `type` / `id` を付与（`id` は `route_{startPoint}_to_{endPoint}` 形式）
   - `name` / `englishName`（ルートの名称・英語名）を、値があるときのみ付与
   - `startPoint` / `endPoint`（ID）を `id`（routeId）から抽出して付与
   - `startPointGPS` / `endPointGPS`（座標）を、`startPoint` / `endPoint` の ID から [4.2.3 ID 解決順序](#423-ルートtype-route) に従って引き直した現在座標で付与（解決失敗時は `null` または省略）
5. その他の Feature（`point`、`ポイントGPS`、`spot`、`area`）はそのまま保持する。
6. トップレベルに `lastSpotIdNumber` を `features` の前に付与する（スポット ID の番号を 1 つ以上使っている場合のみ。[4.3 節](#43-トップレベルのプロパティ)）。

通行禁止・通行困難地点と使用禁止施設は統合 GeoJSON とは別に保持しているため、上記の処理対象外です。登録地点パネル・登録施設パネルの「ファイル出力」で、[5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力) の仕様に従って個別に出力します。

---

## 8. 補足

- **`source` / `description` フィールド**: 入力 GeoJSON に含まれていれば保持して再出力されますが、MapEditor が新規生成するルート（`route`）、スポット（`spot`）、エリア（`area`）の Feature には付与されません。
- **`name` / `englishName` フィールド（ルート）**: ルート（`route`）Feature には、MapEditor で設定した名称・英語名を値があるときのみ付与します（ルートの識別は `startPoint` / `endPoint` で行います）。GeoReferencer が付ける表示名（`{startPoint} ～ {endPoint}`）は名称として取り込まないため、出力されません。
- **ポイントGPS** は MapEditor 独自の中間種別であり、GeoReferencer 標準仕様には含まれません。Excel 読み込み機能の入力データとして使用されます。
- **通行禁止・通行困難地点・使用禁止施設** は統合 GeoJSON に混在させないでください。混在したファイルを統合 GeoJSON として読み込んだ場合、closure・facility Feature は取り込まれずに失われます（元ファイルは変更されません）。

## 9. 関連ドキュメント

- 入力 JSON 仕様: `dataspec-json-202604.md`
- Firebase DB 仕様: `firebase-dbspec-202512.md`
- 機能仕様: [funcspec-202612.md](funcspec-202612.md)
- 利用者の手引: [UsersGuide-202612.md](UsersGuide-202612.md)
- 公開API・公開スキーマ（正本）: minoh-hiking `docs/publish-api-202608.md`
- 公開ツール: MapPublisher `docs/funcspec-202611.md` / `docs/dataspec-202611.md`
- 前バージョン: `dataspec-geojson-202611.md`

---

**作成日**: 2026 年 8 月 17 日
**バージョン**: 2.19（利用者アプリの規制開始日への対応を反映）

**変更履歴**:
- v2.19 (2026-12-21): 利用者アプリ（minoh-hiking）が規制開始日 `startDate` に対応し、公開API 契約 3.5 に加わったことを反映。[1.2 節](#12-公開との関係mappublisher)の注記を、利用者アプリは規制開始日を迎えるまで地点・施設を表示しないこと（アプリバージョン 2026-12-21.2 以降。それより前の版では公開した時点から表示される）、公開API が形式を検査することに改めた。[5.3.1 節](#531-プロパティ)の「利用者アプリはまだ表示しない」を改めた。出力形式の変更なし。
- v2.18 (2026-12-21): MapPublisher が規制開始日 `startDate` を公開するようになったことを反映。[1.2 節](#12-公開との関係mappublisher)の「落とされるプロパティ」の表から `startDate` を外し、公開API 契約には未記載だが公開されること、利用者アプリはまだ表示しないことを注記した。[5.3.1 節](#531-プロパティ)の「現在は公開されない」を改めた。あわせて 1.2 節の使用禁止施設の注記を、利用者アプリが施設の表示に対応した（アプリバージョン 2026-12-20.2 以降。それより前の版では施設が通行止めの地点として表示される）ことに合わせて改めた。
- v2.17 (2026-12-21): 通行禁止・通行困難地点と使用禁止施設に規制開始日 `startDate`（`YYYY-MM-DD`・任意。値があるときのみ `reopenDate` の前に出力）を追加（[5.3.1 節](#531-プロパティ)・[5.5.1 節](#551-プロパティ)）。公開API 契約に無いため、MapPublisher の整形で落とされる旨を [1.2 節](#12-公開との関係mappublisher)に追記。
- v2.16 (2026-12-21): 登録地点・使用禁止施設ファイルの名前から `_O{その他件数}` を外し、区分 `other`（その他）が 1 件以上あるときだけ末尾に `_Other{件数}` を付けるよう変更（その他は当面運用しないため。[5.1 節](#51-ファイル名)・1 章の図）。
- v2.15 (2026-12-20): 通行禁止・通行困難地点と使用禁止施設に英語名 `englishName`（任意。値があるときのみ `name` の直後に出力）を追加（[5.3.1 節](#531-プロパティ)・[5.5.1 節](#551-プロパティ)・出力例）。使用禁止施設の英語名は基点のスポットの英語名に合わせる（[5.5.4 節](#554-スポットとの照合)）。使用禁止施設（`prohibited`）の MapEditor での表示を黄 `#FACC15` の地に黒の鍵に変更（[5.5.2 節](#552-kind区分の値)）。
- v2.14 (2026-12-18): 使用禁止施設（`type: "facility"`）を追加し、通行禁止・通行困難地点と 1 つのファイルで入出力するよう変更（[5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力)。ファイル名に `P`・`O` を追加、読み込み時の振り分け、[5.5 節](#55-使用禁止施設の-feature-仕様)を追加）。スポット ID を `spot{3桁}` にそろえ、読み込み時・新規作成時に振るよう変更（[4.2.4 節](#424-スポットtype-spot)）。統合 GeoJSON のトップレベルに `lastSpotIdNumber` を追加（[4.3 節](#43-トップレベルのプロパティ)）。読み込み処理・出力処理・公開との関係に追記。
- v2.13 (2026-12-06): ルートの置き換えで読み込む比較用ルート（GeoJSON）の読み取り仕様を追加（[6.3 節](#63-比較用ルートgeojsonの読み込み)）。読み込み時、中間点が 1 つのルートも `route_waypoint` へ展開するよう変更（[6 章](#6-mapeditor-の読み込み処理仕様ファイル単位の振る舞い) 4.）。関連ドキュメントを 202612 版に更新。
- v2.12 (2026-11-22): 通行禁止・通行困難地点ファイルに 0 件（`features` が空配列。全解除用）を追加（[5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力)）。MapPublisher の文書の参照先を 202611 版に更新。
- v2.11 (2026-11-21): 英語名 `englishName` を追加。ポイントGPS（Excel の英語名列から）・ルート・スポットに、値があるときのみ付与（ポイントGPS・スポットは `name` の直後）。ルート Feature に名称 `name` を付与するよう変更し、[8 章](#8-補足)の「ルートに `name` は付与されない」を改めた。読み込み時のルート名称・英語名の取り込み（[6 章](#6-mapeditor-の読み込み処理仕様ファイル単位の振る舞い) 7.）、ポイントGPS(Excel) の英語名列（列必須・値任意）、ルート・スポット(Excel) の形式（[6.2 節](#62-ルートスポットexcel-読み込み出力)）を追記。スポットの `category`（スポット区分）を表に追記。
- v2.10 (2026-09-25): 通行禁止・通行困難地点の Feature に `reopenDate`（解除予定日・`YYYY-MM-DD`・任意）を追加し、出力順を `relatedRoute` の後・`updatedAt` の前とした。MapPublisher がそのまま公開する（公開API 契約 3.1）。
- v2.9 (2026-08-20): 公開との関係（[1.2 節](#12-公開との関係mappublisher)）を追加。MapEditor の出力は作業用ファイルであり、公開時に MapPublisher が公開スキーマへ整形すること、その際に落とされるプロパティと公開されない type を明記。**MapEditor 側の出力形式は変更なし**。
- v2.8 (2026-08-17): 通行禁止・通行困難地点の `kind` から `"unknown"`（未選択）を廃止し、`"closed"` / `"difficult"` の 2 値に変更。新規登録時の既定値（`kind`: `"closed"`、`reason`: `"工事"`）と、読み込み時に不正な `kind` を `"closed"` へ正規化する仕様を追記。
- v2.7 (2026-08-17): 通行禁止・通行困難地点（closure）の登録機能が MapEditor に追加されたことに伴い、専用ファイルの仕様（ファイル名・FeatureCollection 構造・Feature プロパティ・読み込み時の判定と正規化）を [5 章](#5-通行禁止通行困難地点使用禁止施設ファイル仕様mapeditor-専用入出力) として追加し、以降の章番号を繰り下げ。データフロー図・読み込み／出力処理仕様に closure の扱いを追記。
- v2.6 (2026-07-28): 通行止め・通行困難場所（closure）の編集・入出力機能が MapEditor から別アプリケーション **ClosureEditor** へ移行したことに伴い、MapEditor 側ドキュメント `dataspec-geojson-closure-202606.md` への参照を削除。
- v2.5 (2026-06-21): 通行止め・通行困難場所（closure）の GeoJSON 入出力仕様を独立ドキュメント `dataspec-geojson-closure-202606.md` として分離。本ドキュメントが扱う統合 GeoJSON には closure を含めないことを概要に明記。
- v2.4 (2026-04-28): MapEditor の `route` Feature に `startPoint` / `endPoint`（ID）プロパティを追加し、`startPointGPS` / `endPointGPS` を座標値（`[lng, lat]` または `[lng, lat, elevation]`）に変更（GeoReferencer 形式に統合）。ID を真の参照情報、座標を出力時スナップショットとする補完ルールを追記（読み込み時は ID 動的解決を優先、解決失敗時のみ座標フォールバック。出力時は ID から現在座標を引き直して書き出し）。
- v2.3 (2026-04-27): GeoReferencer 出力仕様（旧 `tmp/dataspec-geojson-202604.md`）と MapEditor 入出力仕様を統合し、データフローを明示。コード構造に関する記述を除外し、ファイル仕様に絞った内容に再構成。
- v2.2 (2026-04-27): ルート Feature のプロパティ名を `startPoint` / `endPoint` から `startPointGPS` / `endPointGPS` に変更。開始・終了ポイントの解決優先順位（ポイントGPS → point → spot）を追記。エリア新規作成時の初期名 `"エリア{連番}"` を明記。
- v2.1 (2026-04-26): MapEditor 現状コード準拠版を作成。
