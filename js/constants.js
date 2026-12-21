// アプリケーション全体で使用する定数定義

// デフォルト設定
export const DEFAULTS = {
    // 地図設定
    MAP_CENTER: [34.853667, 135.472041], // 箕面大滝
    MAP_ZOOM: 15,
    MAP_MAX_ZOOM: 18,

    // 地理院地図タイル
    GSI_TILE_URL: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png',
    GSI_ATTRIBUTION: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>',

    // Excel読み込み制限
    MAX_EXCEL_ROWS: 1000, // ヘッダー行含む最大読み込み行数

    // 重複スポット判定: 同名かつこの距離(メートル)以内のものを重複とみなす
    DUPLICATE_SPOT_DISTANCE_M: 30,

    // スタイル設定
    POINT_STYLE: {
        radius: 6,
        fillColor: '#006400',
        color: '#006400',
        weight: 0,
        stroke: false,
        opacity: 1,
        fillOpacity: 1
    },

    LINE_STYLE: {
        color: '#3388ff',
        weight: 3,
        opacity: 0.8,
        fillOpacity: 0.3
    },

    // フィーチャータイプ別スタイル設定
    FEATURE_STYLES: {
        // ポイントGPS: 緑(#00AA00)、円形、半径6px、白枠1px（minoh-hikingの緊急ポイントに合わせる）
        'ポイントGPS': {
            radius: 6,
            fillColor: '#00AA00',
            color: '#ffffff',
            weight: 1,
            stroke: true,
            opacity: 1,
            fillOpacity: 1
        },
        // ポイント: 赤色(#ff0000)、円形
        'point': {
            radius: 6,
            fillColor: '#ff0000',
            color: '#ff0000',
            weight: 0,
            stroke: false,
            opacity: 1,
            fillOpacity: 1
        },
        // ルート中間点: 橙色(#f58220)、菱形（ダイヤモンド型）、5x5px（枠なし）
        'route_waypoint': {
            radius: 2.5,
            fillColor: '#f58220',
            color: '#f58220',
            weight: 0,
            stroke: false,
            opacity: 1,
            fillOpacity: 0.8,
            shape: 'diamond'
        },
        // スポット: 青色(#1E90FF)、正方形、12x12px、白枠1px（minoh-hikingのスポットに合わせる）
        'spot': {
            radius: 12,
            fillColor: '#1E90FF',
            color: '#1E90FF',
            weight: 0,
            stroke: false,
            opacity: 1,
            fillOpacity: 0.8,
            shape: 'square'
        },
        // エリア: シアン(#00ffff)、ポリゴン境界線、頂点は円形(radius 4)
        'area': {
            color: '#00ffff',
            weight: 3,
            opacity: 1,
            fillOpacity: 0.2,
            vertex: {
                radius: 4,
                shape: 'circle'
            }
        }
    },

};

// モード定数
export const MODES = {
    GEOJSON: 'geojson',
    ROUTE: 'route',
    SPOT: 'spot',
    CLOSURE: 'closure',
    FACILITY: 'facility',
    AREA: 'area'
};

// ===== 通行止め・通行困難地点（closure）の表示 =====

// 区分（kind）ごとのマーカースタイル。公開後にユーザーが見る地図（minoh-hiking）の
// 既定値に合わせ、見え方を揃える。
// closed: 通行止め（白地に赤の輪と斜線、中に歩く人）/ difficult: 警戒（黄色のひし形に黒枠と「!」）
// サイズは PC で使う MapEditor 向けに minoh-hiking（スマホ主体）と別に決めている
export const CLOSURE_STYLES = {
    closed: { color: '#DC2626', shape: 'noThoroughfare', size: 20 },
    difficult: { color: '#FACC15', shape: 'warning', size: 24 }
};

// 新規登録時の既定値。区分・登録理由は未選択にできないため、
// 読み込んだデータの区分が不正な場合もこの値へ寄せる。
export const CLOSURE_DEFAULT_KIND = 'closed';
export const CLOSURE_DEFAULT_REASON = '工事';

// マーカーアイコンの当たり領域（px）。形状の縁ぎりぎりでも掴んでドラッグできるよう、
// 実際の描画サイズより大きい正方形を確保する。警戒のひし形は白の縁が描画サイズの
// 外へはみ出す（24px で縁込み約 28px）ため、その分も含めて収める。
export const CLOSURE_ICON_BOX = 36;

// 選択中マーカーのハイライト色（アクア）
export const CLOSURE_HIGHLIGHT_COLOR = '#00ffff';

// 区分（kind）の表示ラベル
export const CLOSURE_KIND_LABELS = {
    closed: '通行止め',
    difficult: '通行困難'
};

// 統合GeoJSONで使われるclosure以外のtype（と使用禁止施設のtype）。
// 統合GeoJSONを誤って「ファイル読み込み」（登録地点・使用禁止施設）で選んでも、通行止めとして取り込まないための除外リスト。
// 使用禁止施設（facility）は同じファイルに入っているが、通行止めとは別に振り分けて取り込む
export const NON_CLOSURE_TYPES = [
    'ポイントGPS', 'point', 'route', 'route_waypoint', 'spot', 'スポット', 'area', 'facility'
];

// 登録地点・使用禁止施設に共通の日付（YYYY-MM-DD）の表示ラベル。キーはプロパティ名。
// startDate: 規制（通行止め・通行困難・使用禁止）を始める日 / reopenDate: 解除予定日
export const RESTRICTION_DATE_LABELS = {
    startDate: '規制開始',
    reopenDate: '解除予定'
};

// ===== 使用禁止施設（facility）の表示 =====

// 区分（kind）ごとのマーカースタイル。施設はスポット（青の正方形）に重ねて置くことが多いため、
// 通行止め（円）・通行困難（ひし形）と見分けられるよう角の丸い正方形で描く。
// prohibited: 使用禁止（黄の正方形に黒の鍵＝閉鎖）/ other: その他（橙の正方形に白の「!」）
// 使用禁止の地色は通行困難（CLOSURE_STYLES.difficult）と同じ黄。黄の地では白が見えにくいため、
// 記号は通行困難の「!」と同じ黒で描く（glyphColor）
export const FACILITY_STYLES = {
    prohibited: { color: '#FACC15', glyph: 'lock', glyphColor: '#111827', size: 20 },
    other: { color: '#EA580C', glyph: 'exclamation', glyphColor: '#ffffff', size: 20 }
};

// 新規登録時の既定の区分。読み込んだデータの区分が不正な場合もこの値へ寄せる
export const FACILITY_DEFAULT_KIND = 'prohibited';

// 区分（kind）の表示ラベル
export const FACILITY_KIND_LABELS = {
    prohibited: '使用禁止',
    other: 'その他'
};

// マーカーアイコンの当たり領域（px）。登録地点（closure）と同じ大きさにする
export const FACILITY_ICON_BOX = 36;

// 選択中マーカーのハイライト色（アクア）
export const FACILITY_HIGHLIGHT_COLOR = '#00ffff';

// 使用禁止施設の「追加・移動」で一覧に出す、近いスポットの数
export const FACILITY_NEAREST_SPOT_COUNT = 5;

// 近いスポットの一覧の候補を地図上で囲む円の色（既存の表示に無い紫）
export const FACILITY_SPOT_CANDIDATE_COLOR = '#9333EA';

// 使用禁止施設の位置がスポットからずれているとみなす距離（m）。これ以上ずれていればスポットの位置へ合わせる。
// 出力時の座標の丸め（小数点以下5桁・約1m）による差は合わせ直さない
export const FACILITY_SPOT_SYNC_TOLERANCE_M = 1;

// スポット区分のリスト
export const SPOT_CATEGORIES = [
    '旧跡',
    '神社・仏閣',
    '石碑・記念碑',
    '展望台',
    '休憩所',
    'トイレ',
    'バス停',
    '交差点'
];