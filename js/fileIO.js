// ファイル入出力機能

import { DEFAULTS, MODES, NON_CLOSURE_TYPES, CLOSURE_DEFAULT_KIND, FACILITY_DEFAULT_KIND } from './constants.js';
import { showMessage } from './message.js';
import { updateStats, getDateString, getDateTimeIso } from './stats.js';
import { extractPointsAndRoutes, updateDropdowns, initAllRouteLines, bindRoutePopup, parseRouteId, normalizeId, isSameId, importRouteNames, getRouteNames, setRouteName, refreshRouteNameFields, state as routeEditorState } from './routeEditor.js';
import { refreshRouteCompare } from './routeCompare.js';
import { extractSpots, updateSpotDropdown, highlightSpot, allSpots, isExtractDuplicateMode, isAddMoveSpotMode, makeSpotDraggable, bindSpotPopup, setSpotEnglishName, selectedSpotFeature, assignSpotIds, noteLastSpotIdNumber, getLastSpotIdNumber } from './spotEditor.js';
import { popupHtml, escapeHtml } from './popup.js';
import { extractAreas, updateAreaDropdown, highlightArea, allAreas, bindAreaLabel } from './areaEditor.js';
import * as ClosureEditor from './closureEditor.js';
import * as FacilityEditor from './facilityEditor.js';

// ファイル入出力の状態管理
let loadedDataInternal = null;
let lastLoadedFileHandle = null;
let loadedFileCount = 0;

// type='point' のマーカー（feature -> marker）。後から同じIDのポイントGPSが読み込まれたとき、
// 取り除く対象のマーカーを feature から引くために使う
const pointMarkerMap = new WeakMap();

function updateFileCount() {
    const el = document.getElementById('fileCount');
    if (el) el.value = loadedFileCount;
}

// loadedDataへのアクセサー
export function getLoadedData() {
    return loadedDataInternal;
}

export function initData() {
    if (!loadedDataInternal) {
        loadedDataInternal = {
            type: "FeatureCollection",
            features: []
        };
    }
    return loadedDataInternal;
}

export { loadedDataInternal as loadedData };

// GeoJSONファイルの読み込み (廃止 -> Excel読み込みへ変更)
export function setupFileInput(map, geoJsonLayer, markerMap, spotMarkerMap) {
    document.getElementById('fileInput').addEventListener('change', async function (e) {
        const file = e.target.files[0];
        if (!file) return;

        try {
            // Excelファイルの判定としきい値チェック
            // 拡張子で簡易判定
            if (file.name.toLowerCase().endsWith('.xlsx')) {
                // 動的インポートでExcelローダーを読み込む
                const { loadExcelFile } = await import('./excelLoader.js');
                const points = await loadExcelFile(file);

                if (!points || points.length === 0) {
                    showMessage('有効なポイントデータが見つかりませんでした', 'warning');
                    this.value = '';
                    return;
                }

                // データを初期化または取得
                let data = initData();

                // GeoJSON Featureに変換（英語名は値があるときのみ、名称の直後に置く）
                const newFeatures = points.map(p => ({
                    type: "Feature",
                    properties: {
                        type: "ポイントGPS",
                        id: p.pointId,
                        name: p.name,
                        ...(p.englishName ? { englishName: p.englishName } : {}),
                        pointId: p.pointId,
                        description: p.description
                    },
                    geometry: {
                        type: "Point",
                        coordinates: p.elevation != null ? [p.lng, p.lat, p.elevation] : [p.lng, p.lat]
                    }
                }));

                // 既存データに追加（同IDのポイントGPSがあればExcelを優先して入れ替え）
                let replacedCount = 0;
                let hiddenPointCount = 0;
                newFeatures.forEach(f => {
                    const id = f.properties.id;
                    const key = pointIdKey(f);

                    // 同じIDの type='point' はポイントGPSを優先して取り除く（表示しない）
                    hiddenPointCount += removePointsById(data, key, markerMap, geoJsonLayer);

                    // 同じIDの既存ポイントGPSを除去
                    const existingIndex = key ? data.features.findIndex(
                        ef => ef.properties && ef.properties.type === 'ポイントGPS' && pointIdKey(ef) === key
                    ) : -1;
                    if (existingIndex !== -1) {
                        const [existing] = data.features.splice(existingIndex, 1);
                        // markerMap には既存側のIDで登録されている（数値・文字列の違いがありうる）
                        const oldId = existing.properties.id;
                        const oldMarker = markerMap && markerMap.get(oldId);
                        if (oldMarker && geoJsonLayer) {
                            geoJsonLayer.removeLayer(oldMarker);
                        }
                        if (markerMap) markerMap.delete(oldId);
                        replacedCount++;
                    }

                    data.features.push(f);

                    const lat = f.geometry.coordinates[1];
                    const lng = f.geometry.coordinates[0];
                    const style = DEFAULTS.FEATURE_STYLES['ポイントGPS'];
                    const marker = L.circleMarker([lat, lng], style);
                    bindPointGpsPopup(marker, f);
                    geoJsonLayer.addLayer(marker);
                    if (id && markerMap) {
                        markerMap.set(id, marker);
                    }
                });

                // 統計情報を更新
                loadedFileCount++;
                updateFileCount();
                updateStats(data);

                const addedCount = newFeatures.length - replacedCount;
                let msg = replacedCount > 0
                    ? `${newFeatures.length}件のポイントGPSを読み込みました（${replacedCount}件をExcelで上書き、${addedCount}件を新規追加）`
                    : `${newFeatures.length}件のポイントGPSを読み込みました`;
                if (hiddenPointCount > 0) {
                    msg += `。同じIDのポイント${hiddenPointCount}件は表示しません`;
                }
                showMessage(msg, 'success');

                // 地図の範囲を調整（オプション）
                // 箕面大滝を中心（初期表示）とするため、ここでは移動しない
                if (newFeatures.length > 0) {
                    // 何もしない
                }

            } else {
                showMessage('Excelファイル(.xlsx)を選択してください', 'warning');
            }
        } catch (error) {
            console.error('File load error:', error);
            showMessage(`読み込みエラー: ${error.message}`, 'error');
        } finally {
            // ファイル選択をリセット
            this.value = '';
        }
    });
}

// ポイントID（id、なければ pointId）を比較用の文字列で返す。IDがなければ空文字。
// Excel のIDは数値のこともあるため、文字列にそろえて比較する
function pointIdKey(feature) {
    const props = feature && feature.properties;
    if (!props) return '';
    const id = props.id ?? props.pointId;
    return id == null ? '' : String(id).trim();
}

// 値を前後の空白を除いた文字列にする（null・undefined は空文字）
function toText(value) {
    if (value === undefined || value === null) return '';
    return String(value).trim();
}

// ポイントGPS のマーカーにポップアップ（ID・名称・英語名のうち値のあるもの）を付ける。
// 内容は開くたびに feature から作るため、値を変更すると次に開いたときに反映される
function bindPointGpsPopup(marker, feature) {
    marker.bindPopup(() => {
        const props = feature.properties || {};
        return popupHtml([props.id, props.name, props.englishName], '(PointGPS)');
    });
}

// 指定IDの type='point' をデータと地図から取り除く（同じIDのポイントGPSを優先するため）。
// 取り除いた件数を返す
function removePointsById(data, key, markerMap, geoJsonLayer) {
    if (!key) return 0;
    let removed = 0;
    for (let i = data.features.length - 1; i >= 0; i--) {
        const f = data.features[i];
        if (!f.properties || f.properties.type !== 'point' || pointIdKey(f) !== key) continue;
        data.features.splice(i, 1);
        const marker = pointMarkerMap.get(f);
        if (marker && geoJsonLayer) geoJsonLayer.removeLayer(marker);
        const markerKey = f.properties.id ?? f.properties.pointId;
        if (marker && markerMap && markerMap.get(markerKey) === marker) markerMap.delete(markerKey);
        removed++;
    }
    return removed;
}

// マーカーをID/名称で markerMap に登録する
// スポット名の改行(\n)がスペースに変換されている場合でも引けるよう、正規化したキーも登録する
function registerMarkerKey(markerMap, key, marker) {
    if (!markerMap || !key) return;
    markerMap.set(key, marker);
    const normalized = normalizeId(key);
    if (normalized && normalized !== key) {
        markerMap.set(normalized, marker);
    }
}

// 読み込み種別選択モーダルを表示し、選択結果をPromiseで返す
function showImportTypeModal(features) {
    return new Promise((resolve) => {
        // 種別ごとの件数カウント
        const counts = { point: 0, route: 0, spot: 0, area: 0 };
        features.forEach(f => {
            if (!f.geometry) return;
            const type = f.properties && f.properties.type;
            const geomType = f.geometry.type;
            if (geomType === 'LineString') {
                counts.route++;
            } else if (geomType === 'Polygon' || geomType === 'MultiPolygon') {
                counts.area++;
            } else if (geomType === 'Point') {
                if (type === 'spot') counts.spot++;
                else if (type === 'point' || type === 'ポイントGPS') counts.point++;
            }
        });

        // 件数表示を更新
        document.getElementById('importPointCount').textContent = `${counts.point}点`;
        document.getElementById('importRouteCount').textContent = `${counts.route}本`;
        document.getElementById('importSpotCount').textContent = `${counts.spot}個`;
        document.getElementById('importAreaCount').textContent = `${counts.area}件`;

        // 0件の場合はチェックをオフ、1件以上はオン
        document.getElementById('importPoint').checked = counts.point > 0;
        document.getElementById('importRoute').checked = counts.route > 0;
        document.getElementById('importSpot').checked = counts.spot > 0;
        document.getElementById('importArea').checked = counts.area > 0;

        // モーダルを表示
        const modal = document.getElementById('geoJsonImportModal');
        modal.style.display = 'flex';

        const confirmBtn = document.getElementById('importConfirmBtn');
        const cancelBtn = document.getElementById('importCancelBtn');

        const cleanup = () => {
            modal.style.display = 'none';
            confirmBtn.removeEventListener('click', onConfirm);
            cancelBtn.removeEventListener('click', onCancel);
        };

        const onConfirm = () => {
            const selection = {
                point: document.getElementById('importPoint').checked,
                route: document.getElementById('importRoute').checked,
                spot: document.getElementById('importSpot').checked,
                area: document.getElementById('importArea').checked
            };
            cleanup();
            resolve(selection);
        };

        const onCancel = () => {
            cleanup();
            resolve(null);
        };

        confirmBtn.addEventListener('click', onConfirm);
        cancelBtn.addEventListener('click', onCancel);
    });
}

// GeoJSONファイルの読み込み
export function setupGeoJsonLoad(map, geoJsonLayer, markerMap, spotMarkerMap, areaLayerMap) {
    // ボタンではなく、隠しファイル入力要素のchangeイベントを監視
    // ラベルをクリックすると、関連付けられたinputが動作する
    document.getElementById('geoJsonInput').addEventListener('change', async function (e) {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;

        // 全ファイルのフィーチャーを収集
        const allFeatures = [];
        let fileLastSpotIdNumber = 0; // ファイルに記録された、最後に振ったスポットIDの番号
        for (const file of files) {
            try {
                const text = await file.text();
                const json = JSON.parse(text);
                if (!json.features || !Array.isArray(json.features)) {
                    showMessage(`読み込みエラー (${file.name}): 有効なGeoJSONフォーマットではありません`, 'error');
                    continue;
                }
                allFeatures.push(...json.features);
                if (Number.isInteger(json.lastSpotIdNumber) && json.lastSpotIdNumber > fileLastSpotIdNumber) {
                    fileLastSpotIdNumber = json.lastSpotIdNumber;
                }
            } catch (parseError) {
                showMessage(`読み込みエラー (${file.name}): ${parseError.message}`, 'error');
            }
        }
        if (allFeatures.length === 0) { this.value = ''; return; }

        try {
            // 読み込み種別選択モーダルを1回だけ表示（全ファイルの合計数）
            const selection = await showImportTypeModal(allFeatures);
            if (!selection) { this.value = ''; return; }

            // 選択に応じてフィーチャーをフィルタリング
            let features = allFeatures.filter(f => {
                if (!f.geometry) return false;
                const type = f.properties && f.properties.type;
                const geomType = f.geometry.type;
                if (geomType === 'LineString') return selection.route;
                if (geomType === 'Polygon' || geomType === 'MultiPolygon') return selection.area;
                if (geomType === 'Point') {
                    // 通行止め・通行困難地点（closure）・使用禁止施設（facility）は専用パネルの
                    // 「ファイル読み込み」で扱うため、統合GeoJSONの読み込みでは取り込まない
                    if (type === 'closure' || type === 'facility') return false;
                    if (type === 'spot') return selection.spot;
                    if (type === 'route_waypoint') return selection.route;
                    if (type === 'point' || type === 'ポイントGPS') return selection.point;
                }
                return true;
            });

            // データ初期化 (追加モード)
            let data = initData();

            // ポイントIDの重複を除外する。ポイントGPS と point で同じIDがあればポイントGPSを優先し、
            // point は表示しない（読み込み済み・今回分のどちらにあっても、読み込み順に関係なく）
            const isGps = f => f.properties && f.properties.type === 'ポイントGPS';
            const isPoint = f => f.properties && f.properties.type === 'point';
            const idsOf = pred => new Set(data.features.filter(pred).map(pointIdKey).filter(Boolean));
            const gpsIds = idsOf(isGps);
            const pointIds = idsOf(isPoint);
            let skippedCount = 0;      // 同種の既存ポイントと重複してスキップした件数
            let hiddenPointCount = 0;  // 同じIDのポイントGPSがあるため表示しない point の件数

            // 1) ポイントGPS: 既存と重複するものはスキップ。残すものと同じIDの既存 point は取り除く
            features = features.filter(f => {
                if (!isGps(f)) return true;
                const key = pointIdKey(f);
                if (!key) return true;
                if (gpsIds.has(key)) {
                    skippedCount++;
                    return false;
                }
                gpsIds.add(key); // バッチ内重複も除外
                hiddenPointCount += removePointsById(data, key, markerMap, geoJsonLayer);
                return true;
            });

            // 2) point: 同じIDのポイントGPSがあれば表示しない。既存 point と重複するものはスキップ
            features = features.filter(f => {
                if (!isPoint(f)) return true;
                const key = pointIdKey(f);
                if (!key) return true;
                if (gpsIds.has(key)) {
                    hiddenPointCount++;
                    return false;
                }
                if (pointIds.has(key)) {
                    skippedCount++;
                    return false;
                }
                pointIds.add(key); // バッチ内重複も除外
                return true;
            });

            // スポットIDを spot + 3桁 の連番にそろえる（ファイル順。マーカーを作る前に振る）。
            // 削除したスポットの番号を使い回さないよう、ファイルに記録された最後の番号から続ける
            noteLastSpotIdNumber(fileLastSpotIdNumber);
            const spotIdResult = assignSpotIds(
                data.features,
                features.filter(f => f.properties && f.properties.type === 'spot' && f.geometry && f.geometry.type === 'Point')
            );

            data.features.push(...features);

            // マーカー/レイヤーの表示
            features.forEach(f => {
                if (!f.geometry || !f.geometry.coordinates) return;

                const props = f.properties || {};
                const type = props.type;

                // 1. ポイント (type="point") -> 赤色の丸型
                if (type === 'point' && f.geometry.type === 'Point') {
                    const lat = f.geometry.coordinates[1];
                    const lng = f.geometry.coordinates[0];
                    const style = DEFAULTS.FEATURE_STYLES['point'] || DEFAULTS.FEATURE_STYLES['ポイントGPS'];

                    const marker = L.circleMarker([lat, lng], style);

                    marker.bindPopup(`${escapeHtml(props.id || props.pointId || '')}<br>(Point)`);

                    geoJsonLayer.addLayer(marker);
                    pointMarkerMap.set(f, marker);

                    // ルート選択時に開始・終了ポイントとして強調できるよう、IDで引けるようにする
                    const pointId = props.id ?? props.pointId;
                    if (pointId != null && markerMap) {
                        markerMap.set(pointId, marker);
                    }
                }
                // 1b. ポイントGPS (type="ポイントGPS") -> circleMarker + markerMap登録
                else if (type === 'ポイントGPS' && f.geometry.type === 'Point') {
                    const lat = f.geometry.coordinates[1];
                    const lng = f.geometry.coordinates[0];
                    const style = DEFAULTS.FEATURE_STYLES['ポイントGPS'];

                    const marker = L.circleMarker([lat, lng], style);

                    bindPointGpsPopup(marker, f);

                    geoJsonLayer.addLayer(marker);

                    if (props.id && markerMap) {
                        markerMap.set(props.id, marker);
                    }
                }
                // 2. ルート (type="route") -> route_X_to_Y パターンはポリライン表示（変換処理でマーカー作成）
                //                           それ以外は全座標に菱形マーカー表示
                else if (type === 'route' && f.geometry.type === 'LineString') {
                    // LineString は中間点のみを持つ。中間点が1つのルートもあるため、0 件のときだけ飛ばす
                    const coords = f.geometry.coordinates;
                    if (coords.length === 0) return;

                    const latLngs = coords.map(c => [c[1], c[0]]);
                    const routeId = props.id;
                    const isEditableRoute = !!parseRouteId(routeId);

                    if (isEditableRoute) {
                        // 編集用ルート: ポリラインで参考表示（変換処理でポイントGPS/route_waypointマーカーを別途作成）
                        const line = L.polyline(latLngs, { color: '#f58220', weight: 2, opacity: 0.6 });
                        bindRoutePopup(line, routeId);
                        geoJsonLayer.addLayer(line);
                        // 背景ポリラインを routeLineMap に登録（waypoint削除時に再描画できるよう）
                        routeEditorState.routeLineMap.set(routeId, line);
                    } else {
                        // 非編集用ルート: 全ての座標に菱形マーカーを表示（従来動作）
                        latLngs.forEach((latLng) => {
                            const icon = L.divIcon({
                                className: 'custom-div-icon',
                                html: '<div class="marker-pin marker-diamond"></div>',
                                iconSize: [12, 12],
                                iconAnchor: [6, 6]
                            });

                            const marker = L.marker(latLng, { icon: icon });
                            geoJsonLayer.addLayer(marker);
                        });
                    }
                }
                // 3. スポット (type="spot") -> 青色の正方形
                else if (type === 'spot' && f.geometry.type === 'Point') {
                    const lat = f.geometry.coordinates[1];
                    const lng = f.geometry.coordinates[0];

                    // 正方形マーカー (CSSクラスを使用, 10x10px)
                    const icon = L.divIcon({
                        className: 'custom-div-icon',
                        html: '<div class="marker-pin marker-square" style="width: 10px; height: 10px;"></div>',
                        iconSize: [10, 10],
                        iconAnchor: [5, 5]
                    });

                    const marker = L.marker([lat, lng], { draggable: true, icon: icon });

                    bindSpotPopup(marker, f);

                    // スポットモードでクリックしたときにドロップダウンと連動
                    marker.on('click', function(e) {
                        // 重複スポット抽出モード中はドロップダウン選択を行わない(削除ハンドラに委ねる)
                        if (isExtractDuplicateMode) return;
                        const currentMode = document.querySelector('input[name="mode"]:checked').value;
                        if (currentMode === MODES.SPOT) {
                            const spotIndex = allSpots.findIndex(spot => spot.feature === f);
                            if (spotIndex !== -1) {
                                document.getElementById('spotSelect').value = spotIndex;
                                highlightSpot(spotIndex, spotMarkerMap);
                            }
                        }
                    });

                    geoJsonLayer.addLayer(marker);

                    // 既定はドラッグ無効。追加・移動モード中に読み込まれた場合のみ有効化する
                    if (marker.dragging) marker.dragging.disable();
                    if (isAddMoveSpotMode) {
                        makeSpotDraggable(marker, f);
                    }

                    if (spotMarkerMap) {
                        spotMarkerMap.set(f, marker);
                    }

                    // markerMapにスポットを登録（ルート編集での開始・終了点ハイライト用）
                    if (markerMap) {
                        registerMarkerKey(markerMap, props.name, marker);
                        if (props.id !== props.name) registerMarkerKey(markerMap, props.id, marker);
                    }
                }
                // エリア (type="area") -> Polygon
                else if (type === 'area' && f.geometry.type === 'Polygon') {
                    const coords = f.geometry.coordinates;

                    if (coords.length > 0) {
                        // GeoJSON Polygon coordinates are [[[lng, lat], ...]] (nested arrays for rings)
                        const latLngs = coords.map(ring => ring.map(c => [c[1], c[0]]));

                        const areaStyle = DEFAULTS.FEATURE_STYLES['area'];
                        const polygonStyle = {
                            color: areaStyle.color,
                            fillColor: areaStyle.color,
                            fillOpacity: areaStyle.fillOpacity,
                            opacity: areaStyle.opacity,
                            weight: areaStyle.weight
                        };

                        const polygon = L.polygon(latLngs, polygonStyle);

                        polygon.bindPopup(`<b>${escapeHtml(props.name || 'エリア')}</b>`);

                        // エリアモードでクリックしたときにドロップダウンと連動
                        polygon.on('click', function(e) {
                            const currentMode = document.querySelector('input[name="mode"]:checked').value;
                            if (currentMode === MODES.AREA) {
                                const index = allAreas.findIndex(a => a.feature === f);
                                if (index !== -1) {
                                    document.getElementById('areaSelect').value = index;
                                    highlightArea(index, areaLayerMap, map);
                                    L.DomEvent.stopPropagation(e);
                                }
                            }
                        });

                        geoJsonLayer.addLayer(polygon);
                        bindAreaLabel(f, polygon);

                        if (areaLayerMap) {
                            areaLayerMap.set(f, polygon);
                        }
                    }
                }
            });

            // route_waypoint マーカーを route_id でグループ化し waypoint_number 順にソートして markerMap に登録
            const routeWaypointGroups = new Map();
            features.forEach(f => {
                if (f.properties && f.properties.type === 'route_waypoint' &&
                    f.geometry && f.geometry.type === 'Point') {
                    const routeId = f.properties.route_id;
                    if (routeId) {
                        if (!routeWaypointGroups.has(routeId)) {
                            routeWaypointGroups.set(routeId, []);
                        }
                        routeWaypointGroups.get(routeId).push(f);
                    }
                }
            });

            routeWaypointGroups.forEach((waypoints, routeId) => {
                waypoints.sort((a, b) => {
                    const numA = parseInt(a.properties.waypoint_number) || 0;
                    const numB = parseInt(b.properties.waypoint_number) || 0;
                    return numA - numB;
                });

                const style = DEFAULTS.FEATURE_STYLES['route_waypoint'];
                const markers = [];

                waypoints.forEach(wp => {
                    const [lng, lat] = wp.geometry.coordinates;
                    const marker = L.marker([lat, lng], {
                        icon: L.divIcon({
                            className: 'diamond-marker',
                            html: `<div style="width: ${style.radius * 2}px; height: ${style.radius * 2}px; background-color: #f58220; transform: rotate(45deg); opacity: ${style.fillOpacity};"></div>`,
                            iconSize: [style.radius * 2, style.radius * 2],
                            iconAnchor: [style.radius, style.radius]
                        })
                    });
                    bindRoutePopup(marker, routeId);
                    geoJsonLayer.addLayer(marker);
                    markers.push(marker);
                });

                if (markerMap) {
                    markerMap.set(routeId, markers);
                }
            });

            // type='route' LineString (route_X_to_Y パターン) を MapEditor内部形式に変換
            // ポイントGPS + route_waypoint を自動生成してルート編集を可能にする
            features.forEach(f => {
                if (!f.properties || !f.geometry || f.geometry.type !== 'LineString') return;
                if (f.properties.type !== 'route') return;

                const routeId = f.properties.id;
                if (!routeId) return;

                if (!parseRouteId(routeId)) return;

                // 既に route_waypoint が存在する場合はスキップ（重複防止）
                const alreadyHasWaypoints = data.features.some(feat =>
                    feat.properties && feat.properties.route_id === routeId && feat.properties.type === 'route_waypoint'
                );
                if (alreadyHasWaypoints) return;

                // 中間点が1つのルートも展開する（2つ未満で飛ばすと、書き出し時にルートごと消えるため）
                const coords = f.geometry.coordinates;
                if (coords.length === 0) return;

                const wpStyle = DEFAULTS.FEATURE_STYLES['route_waypoint'];

                // 全座標を中間点(route_waypoint)として登録
                // 開始・終了ポイントはLineStringに含まれず、別途ポイントGPSフィーチャーとして存在する
                const waypointMarkers = [];

                coords.forEach((coord, index) => {
                    const [wLng, wLat, wEle] = coord;
                    const wpCoords = wEle !== undefined ? [wLng, wLat, wEle] : [wLng, wLat];
                    const wpFeature = {
                        type: 'Feature',
                        properties: {
                            type: 'route_waypoint',
                            route_id: routeId,
                            waypoint_number: (index + 1).toString()
                        },
                        geometry: { type: 'Point', coordinates: wpCoords }
                    };
                    data.features.push(wpFeature);

                    const marker = L.marker([wLat, wLng], {
                        icon: L.divIcon({
                            className: 'diamond-marker',
                            html: `<div style="width: ${wpStyle.radius * 2}px; height: ${wpStyle.radius * 2}px; background-color: #f58220; transform: rotate(45deg); opacity: ${wpStyle.fillOpacity};"></div>`,
                            iconSize: [wpStyle.radius * 2, wpStyle.radius * 2],
                            iconAnchor: [wpStyle.radius, wpStyle.radius]
                        })
                    });
                    bindRoutePopup(marker, routeId);
                    geoJsonLayer.addLayer(marker);
                    waypointMarkers.push(marker);
                });

                if (markerMap && waypointMarkers.length > 0) {
                    markerMap.set(routeId, waypointMarkers);
                }
            });

            // 今回読み込んだルートの名称・英語名を取り込む（ドロップダウン更新時に名称欄へ反映される）
            importRouteNames(features);

            // ルート編集ドロップダウンを更新（GeoJSON読み込み後に選択可能にする）
            extractPointsAndRoutes(data);
            updateDropdowns(data);
            initAllRouteLines(data, geoJsonLayer);

            // 比較用ルートの候補を、読み込み後のルートに対応付け直す
            refreshRouteCompare();

            // スポット編集ドロップダウンを更新
            extractSpots(data);
            updateSpotDropdown();

            // エリア編集ドロップダウンを更新
            extractAreas(data);
            updateAreaDropdown();

            // 統計情報を更新
            loadedFileCount++;
            updateFileCount();
            updateStats(data);
            let msg = skippedCount > 0
                ? `${features.length}件のデータを読み込みました（${skippedCount}件の重複ポイントをスキップ）`
                : `${features.length}件のデータを読み込みました`;
            if (hiddenPointCount > 0) {
                msg += `。ポイントGPSと同じIDのポイント${hiddenPointCount}件は表示しません`;
            }
            if (spotIdResult.renumbered > 0) {
                const range = spotIdResult.first === spotIdResult.last
                    ? spotIdResult.first : `${spotIdResult.first}〜${spotIdResult.last}`;
                const duplicated = spotIdResult.duplicated > 0 ? `。うち${spotIdResult.duplicated}件はIDの重複による` : '';
                msg += `\nスポット${spotIdResult.renumbered}件にIDを振りました（${range}${duplicated}）`;
            }

            // スポットを読み込んだら、使用禁止施設（スポットが基点）の位置・名称をスポットに合わせる
            let msgType = 'success';
            if (features.some(f => f.properties && f.properties.type === 'spot')) {
                const syncResult = FacilityEditor.syncFacilitiesToSpots();
                const syncLines = FacilityEditor.facilitySyncMessageLines(syncResult);
                if (syncLines.length > 0) msg += '\n' + syncLines.join('\n');
                if (syncResult.missing.length > 0) msgType = 'warning';
            }
            showMessage(msg, msgType);

        } catch (error) {
            console.error('GeoJSON load error:', error);
            showMessage(`読み込みエラー: ${error.message}`, 'error');
        }

        this.value = '';
    });
}

// 座標値を小数点以下5桁に丸める（経度・緯度・標高を含む。ネスト構造に再帰対応）
function roundCoord(value) {
    if (typeof value === 'number') {
        return Math.round(value * 100000) / 100000;
    }
    if (Array.isArray(value)) {
        return value.map(roundCoord);
    }
    return value;
}

// ジオメトリ座標（およびルートのGPS座標プロパティ）を丸めた新しいFeatureを返す
// 元のFeature/内部データは変更しない（読み込んだ精度はメモリ上では維持）
function withRoundedGeometry(feature) {
    if (!feature || !feature.geometry || !feature.geometry.coordinates) {
        return feature;
    }

    const rounded = {
        ...feature,
        geometry: {
            ...feature.geometry,
            coordinates: roundCoord(feature.geometry.coordinates)
        }
    };

    const props = feature.properties;
    if (props && (props.startPointGPS || props.endPointGPS)) {
        rounded.properties = {
            ...props,
            startPointGPS: props.startPointGPS ? roundCoord(props.startPointGPS) : props.startPointGPS,
            endPointGPS: props.endPointGPS ? roundCoord(props.endPointGPS) : props.endPointGPS
        };
    }

    return rounded;
}

// 距離計算ヘルパー (メートル単位近似値)
function calculateTotalDistance(latLngs) {
    let total = 0;
    for (let i = 0; i < latLngs.length - 1; i++) {
        total += L.latLng(latLngs[i]).distanceTo(L.latLng(latLngs[i + 1]));
    }
    return total;
}

// 距離地点計算ヘルパー
function calculatePointAtDistance(latLngs, targetDistance) {
    let covered = 0;
    for (let i = 0; i < latLngs.length - 1; i++) {
        const p1 = L.latLng(latLngs[i]);
        const p2 = L.latLng(latLngs[i + 1]);
        const dist = p1.distanceTo(p2);

        if (covered + dist >= targetDistance) {
            // このセグメント内に中間点がある
            const ratio = (targetDistance - covered) / dist;
            const lat = p1.lat + (p2.lat - p1.lat) * ratio;
            const lng = p1.lng + (p2.lng - p1.lng) * ratio;
            return [lat, lng];
        }
        covered += dist;
    }
    // 端数誤差などで見つからない場合は最後の点
    return latLngs[latLngs.length - 1];
}

// GeoJSONファイルの出力
export function setupFileExport() {
    document.getElementById('exportBtn').addEventListener('click', async function () {
        if (!loadedDataInternal) {
            showMessage('出力するデータがありません。先にデータを読み込んでください。', 'warning');
            return;
        }

        const pointCount = parseInt(document.getElementById('pointCount').value) || 0;
        const routeCount = parseInt(document.getElementById('routeCount').value) || 0;
        const spotCount = parseInt(document.getElementById('spotCount').value) || 0;

        // route_waypoint Point をルートIDでグループ化し、ルートLineStringを生成
        const waypointsByRoute = {};
        loadedDataInternal.features
            .filter(f => f.properties && f.properties.type === 'route_waypoint'
                      && f.geometry && f.geometry.type === 'Point')
            .forEach(f => {
                const routeId = f.properties.route_id;
                if (!waypointsByRoute[routeId]) waypointsByRoute[routeId] = [];
                waypointsByRoute[routeId].push(f);
            });

        // ID から現在座標を解決（[4.2.3 ID 解決順序] に準拠）
        // refLngLat: 同名スポット複数時に近傍探索の基準とする相手端点座標（[lng, lat]）
        const features = loadedDataInternal.features;
        function resolveCoordsById(id, refLngLat) {
            if (!id) return null;
            const gps = features.find(f =>
                f.properties && f.properties.type === 'ポイントGPS' &&
                (f.properties.id === id || f.properties.pointId === id) &&
                f.geometry && f.geometry.type === 'Point'
            );
            if (gps) return gps.geometry.coordinates;

            const pt = features.find(f =>
                f.properties && f.properties.type === 'point' &&
                f.properties.id === id &&
                f.geometry && f.geometry.type === 'Point'
            );
            if (pt) return pt.geometry.coordinates;

            const spots = features.filter(f =>
                f.properties && f.properties.type === 'spot' &&
                (isSameId(f.properties.id, id) || isSameId(f.properties.name, id)) &&
                f.geometry && f.geometry.type === 'Point'
            );
            if (spots.length === 1) return spots[0].geometry.coordinates;
            if (spots.length > 1 && refLngLat) {
                const [refLng, refLat] = refLngLat;
                let nearest = null;
                let minDist = Infinity;
                spots.forEach(s => {
                    const [lng, lat] = s.geometry.coordinates;
                    const d = (lat - refLat) ** 2 + (lng - refLng) ** 2;
                    if (d < minDist) { minDist = d; nearest = s; }
                });
                if (nearest) return nearest.geometry.coordinates;
            }
            if (spots.length > 0) return spots[0].geometry.coordinates;
            return null;
        }

        const routeLineFeatures = Object.entries(waypointsByRoute).map(([routeId, waypoints]) => {
            waypoints.sort((a, b) =>
                parseInt(a.properties.waypoint_number) - parseInt(b.properties.waypoint_number)
            );
            const coordinates = waypoints.map(wp => wp.geometry.coordinates);
            const ids = parseRouteId(routeId);
            const startPoint = ids ? ids.startId : '';
            const endPoint = ids ? ids.endId : '';

            // 同名スポット解決のため、まず曖昧でない側を引き、その座標を相手側の参照に使う
            let endCoords = resolveCoordsById(endPoint, null);
            const startCoords = resolveCoordsById(startPoint, endCoords ? [endCoords[0], endCoords[1]] : null);
            if (startCoords) {
                endCoords = resolveCoordsById(endPoint, [startCoords[0], startCoords[1]]);
            }

            // 名称・英語名は値があるときのみ出力
            const { name, englishName } = getRouteNames(routeId);

            return {
                type: 'Feature',
                properties: {
                    type: 'route',
                    id: routeId,
                    ...(name ? { name } : {}),
                    ...(englishName ? { englishName } : {}),
                    startPoint,
                    endPoint,
                    startPointGPS: startCoords || null,
                    endPointGPS: endCoords || null
                },
                geometry: { type: 'LineString', coordinates }
            };
        });

        // 個別route_waypoint PointとLineString routeを除外し、生成したLineStringを追加
        // 出力時は座標（経度・緯度・標高）を小数点以下5桁に丸める
        const lastSpotIdNumber = getLastSpotIdNumber();
        const { features: _currentFeatures, ...collectionProps } = loadedDataInternal;
        const exportData = {
            ...collectionProps,
            // 最後に振ったスポットIDの番号（削除したスポットの番号を、次に読み込んだときも使い回さないため）
            ...(lastSpotIdNumber > 0 ? { lastSpotIdNumber } : {}),
            features: [
                ...loadedDataInternal.features.filter(f =>
                    !(f.properties && (
                        (f.properties.type === 'route_waypoint' && f.geometry && f.geometry.type === 'Point') ||
                        (f.properties.type === 'route' && f.geometry && f.geometry.type === 'LineString')
                    ))
                ),
                ...routeLineFeatures
            ].map(withRoundedGeometry)
        };

        const dataStr = JSON.stringify(exportData, null, 2);
        const blob = new Blob([dataStr], { type: 'application/json' });
        const filename = `MapGPS-${getDateString()}_P${pointCount}_R${routeCount}_S${spotCount}.geojson`;

        const saved = await saveBlobAsFile(blob, filename);
        if (saved) {
            showMessage('GeoJSONファイルを出力しました');
        }
    });
}

// ========================================
// ルート・スポット(Excel)の入出力
// ルートの名称・英語名とスポットの英語名だけを扱い、位置情報は扱わない
// ========================================

// 編集対象のルートID（route_waypoint の route_id）。GeoJSON出力で route として書き出されるルートと同じ
function getEditableRouteIds(data) {
    const routeIds = new Set();
    data.features.forEach(f => {
        if (f.properties && f.properties.type === 'route_waypoint' && f.properties.route_id &&
            f.geometry && f.geometry.type === 'Point') {
            routeIds.add(f.properties.route_id);
        }
    });
    return [...routeIds];
}

// スポット（type='spot' の Point）
function getSpotFeatures(data) {
    return data.features.filter(f =>
        f.properties && f.properties.type === 'spot' && f.geometry && f.geometry.type === 'Point'
    );
}

// スポット名称の照合用キー（改行とスペースの違いは無視）
function spotNameKey(name) {
    return normalizeId(toText(name));
}

// ルートの照合用キー（開始・終了IDの改行とスペースの違いは無視）。
// reverse=true のときは開始と終了を入れ替えたキーを返す。ルートID形式でない場合は reverse 側は null
function routeKey(routeId, reverse = false) {
    const ids = parseRouteId(routeId);
    if (!ids) return reverse ? null : normalizeId(routeId);
    const [first, second] = reverse ? [ids.endId, ids.startId] : [ids.startId, ids.endId];
    return `${normalizeId(first)}\n${normalizeId(second)}`;
}

// Excel の「ルート」シートの名称・英語名を読み込み中のルートに設定する（空欄は消去）。
// 同じ向きの行を優先し、無ければ逆向き（route_B_to_A ↔ route_A_to_B）の行を使う
function applyRouteNamesFromExcel(data, rows) {
    const rowByKey = new Map();
    rows.forEach(row => rowByKey.set(routeKey(row.routeId), row)); // 同じルートIDの行は後の行を優先

    const usedKeys = new Set();
    let appliedCount = 0;
    getEditableRouteIds(data).forEach(routeId => {
        let key = routeKey(routeId);
        if (!rowByKey.has(key)) key = routeKey(routeId, true);
        const row = key ? rowByKey.get(key) : undefined;
        if (!row) return;

        usedKeys.add(key);
        setRouteName(routeId, 'name', row.name);
        setRouteName(routeId, 'englishName', row.englishName);
        appliedCount++;
    });

    const unmatched = [...rowByKey.entries()]
        .filter(([key]) => !usedKeys.has(key))
        .map(([, row]) => row.routeId);
    return { appliedCount, unmatched };
}

// Excel の「スポット」シートの英語名を、名称が一致するすべてのスポットに設定する（空欄は消去）
function applySpotEnglishNamesFromExcel(data, rows) {
    const rowByName = new Map();
    rows.forEach(row => rowByName.set(spotNameKey(row.name), row)); // 同じ名称の行は後の行を優先

    const usedKeys = new Set();
    let appliedCount = 0;
    getSpotFeatures(data).forEach(feature => {
        const key = spotNameKey(feature.properties.name);
        const row = key ? rowByName.get(key) : undefined;
        if (!row) return;

        usedKeys.add(key);
        setSpotEnglishName(feature, row.englishName);
        appliedCount++;
    });

    const unmatched = [...rowByName.entries()]
        .filter(([key]) => !usedKeys.has(key))
        .map(([, row]) => row.name);
    return { appliedCount, unmatched };
}

// ルート・スポット(Excel)の読み込み
export function setupRouteSpotExcelLoad() {
    document.getElementById('routeSpotExcelInput').addEventListener('change', async function (e) {
        const file = e.target.files[0];
        if (!file) return;

        try {
            const data = loadedDataInternal;
            if (!data || (getEditableRouteIds(data).length === 0 && getSpotFeatures(data).length === 0)) {
                showMessage('名称を設定するルート・スポットがありません。先にファイル(GeoJSON)を読み込んでください。', 'warning');
                return;
            }

            const { loadRouteSpotExcel } = await import('./excelLoader.js');
            const { routes, spots } = await loadRouteSpotExcel(file);

            const routeResult = routes ? applyRouteNamesFromExcel(data, routes) : null;
            const spotResult = spots ? applySpotEnglishNamesFromExcel(data, spots) : null;

            // 選択中のルート・スポットの名称欄を更新
            refreshRouteNameFields();
            if (selectedSpotFeature) {
                const props = selectedSpotFeature.properties || {};
                document.getElementById('spotEnglishName').value = normalizeId(toText(props.englishName));
            }

            const applied = [];
            if (routeResult) applied.push(`ルート${routeResult.appliedCount}件の名称・英語名`);
            if (spotResult) applied.push(`スポット${spotResult.appliedCount}件の英語名`);
            let msg = `${applied.join('、')}を設定しました`;

            const unmatched = [];
            if (routeResult && routeResult.unmatched.length > 0) {
                unmatched.push(`ルート${routeResult.unmatched.length}件`);
                console.warn('ルート・スポット(Excel): 該当するルートが無い行', routeResult.unmatched);
            }
            if (spotResult && spotResult.unmatched.length > 0) {
                unmatched.push(`スポット${spotResult.unmatched.length}件`);
                console.warn('ルート・スポット(Excel): 該当するスポットが無い行', spotResult.unmatched);
            }
            if (unmatched.length > 0) {
                msg += `\n該当するデータが無い行: ${unmatched.join('・')}（一覧はコンソールに出力）`;
            }
            if (!routeResult) msg += '\n「ルート」シートが無いため、ルートは変更していません';
            if (!spotResult) msg += '\n「スポット」シートが無いため、スポットは変更していません';

            showMessage(msg, unmatched.length > 0 ? 'warning' : 'success');
        } catch (error) {
            console.error('Route/Spot Excel load error:', error);
            showMessage(`読み込みエラー: ${error.message}`, 'error');
        } finally {
            // ファイル選択をリセット
            this.value = '';
        }
    });
}

// ルート・スポット(Excel)の出力。
// ルートは編集対象のルートすべて、スポットは名称ごとに1行（同じ名称のスポットには同じ英語名を与えるため）
export function setupRouteSpotExcelExport() {
    document.getElementById('exportRouteSpotBtn').addEventListener('click', async function () {
        const data = loadedDataInternal;
        const routeIds = data ? getEditableRouteIds(data) : [];
        const spotFeatures = data ? getSpotFeatures(data) : [];
        if (routeIds.length === 0 && spotFeatures.length === 0) {
            showMessage('出力するルート・スポットがありません。先にデータを読み込んでください。', 'warning');
            return;
        }

        const collator = new Intl.Collator('ja', { numeric: true });

        const routes = routeIds
            .sort(collator.compare)
            .map(routeId => ({ routeId, ...getRouteNames(routeId) }));

        // 同じ名称のスポットは1行にまとめ、最初に見つかった英語名を出力する
        const spotRowByKey = new Map();
        const englishNamesByKey = new Map(); // 英語名が食い違う同名スポットの検出用
        spotFeatures.forEach(feature => {
            const props = feature.properties;
            const key = spotNameKey(props.name);
            if (!key) return;

            const englishName = toText(props.englishName);
            const row = spotRowByKey.get(key);
            if (!row) {
                spotRowByKey.set(key, { name: toText(props.name), englishName });
                englishNamesByKey.set(key, new Set());
            } else if (!row.englishName) {
                row.englishName = englishName;
            }
            if (englishName) englishNamesByKey.get(key).add(normalizeId(englishName));
        });
        const spots = [...spotRowByKey.values()].sort((a, b) => collator.compare(a.name, b.name));
        const conflictNames = [...spotRowByKey.entries()]
            .filter(([key]) => englishNamesByKey.get(key).size > 1)
            .map(([, row]) => row.name);

        try {
            const { createRouteSpotExcelBlob } = await import('./excelLoader.js');
            const blob = createRouteSpotExcelBlob(routes, spots);
            const filename = `RouteSpot-${getDateString()}_R${routes.length}_S${spots.length}.xlsx`;

            const saved = await saveBlobAsFile(blob, filename, EXCEL_FILE_TYPE);
            if (!saved) return;

            if (conflictNames.length > 0) {
                console.warn('ルート・スポット(Excel): 英語名が異なる同名スポット', conflictNames);
                showMessage(`ルート・スポット(Excel)を出力しました\n同じ名称で英語名が異なるスポットが${conflictNames.length}件あります（最初に見つかった英語名を出力。一覧はコンソールに出力）`, 'warning');
            } else {
                showMessage('ルート・スポット(Excel)を出力しました');
            }
        } catch (error) {
            console.error('Route/Spot Excel export error:', error);
            showMessage(`出力エラー: ${error.message}`, 'error');
        }
    });
}

// 保存ダイアログで選べるファイル種別
const GEOJSON_FILE_TYPE = {
    description: 'GeoJSON Files',
    accept: { 'application/json': ['.geojson', '.json'] }
};
const EXCEL_FILE_TYPE = {
    description: 'Excel Files',
    accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] }
};

// Blobをファイルとして保存（File System Access API、未対応時はダウンロードにフォールバック）
// fileType: 保存ダイアログのファイル種別（既定は GeoJSON）
// 戻り値: 保存した場合はtrue、ユーザーがキャンセルした場合はfalse
async function saveBlobAsFile(blob, filename, fileType = GEOJSON_FILE_TYPE) {
    if ('showSaveFilePicker' in window) {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: filename,
                types: [fileType]
            });
            const writable = await handle.createWritable();
            await writable.write(blob);
            await writable.close();
            return true;
        } catch (err) {
            if (err.name === 'AbortError') {
                return false;
            }
            console.warn('File System Access API使用失敗、フォールバック:', err);
        }
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    return true;
}

// ========================================
// 登録地点（通行止め・通行困難地点 closure）と使用禁止施設（facility）のファイル入出力
// 2つは1つのファイル（Closure-*.geojson）で入出力し、MapPublisher の通行止めの公開に載せる
// （公開するデータセットを増やさないため）。統合GeoJSONとは別のファイル。
// 読み込み・出力は、登録地点・使用禁止施設のどちらのパネルのボタンからでも同じ動きをする。
// 通行止めは位置そのものが情報、使用禁止施設はスポットが基点（spotId でスポットを参照し、位置はスポットに合わせる）
// ========================================

// 読み込んだファイルの公開用version（本アプリでは編集しないが、出力時に引き継ぐ）
let restrictionLoadedVersion = '';

// 前回のファイル（登録地点・使用禁止施設）を読み込んだか。0件のファイル（全解除用）も読み込んだとみなす
let restrictionFileLoaded = false;
// 前回のファイルを読み込まずに追加することを、利用者が確かめたか（確かめるのはこのセッションで1回だけ）
let restrictionAddWithoutLoadConfirmed = false;

// ID重複でスキップしたときのお知らせ。追加した地点・施設とIDが重なると公開中のものが読み込まれないため、
// 見落とされないよう黄色の警告で長めに出し、スキップしたIDを示す
const RESTRICTION_SKIP_MESSAGE_MS = 8000;
const RESTRICTION_SKIP_ID_DISPLAY_LIMIT = 10; // メッセージに並べるIDの上限（超えた分は件数だけ示す）

// ID重複でスキップしたときにメッセージへ添える行（スキップしたID・名称と、対処のしかた）
function restrictionSkipMessageLines(skipped) {
    const shown = skipped.slice(0, RESTRICTION_SKIP_ID_DISPLAY_LIMIT)
        .map(({ id, name }) => (name ? `${id}（${name}）` : id))
        .join('、');
    const rest = skipped.length > RESTRICTION_SKIP_ID_DISPLAY_LIMIT
        ? ` ほか${skipped.length - RESTRICTION_SKIP_ID_DISPLAY_LIMIT}件` : '';

    return [
        `スキップしたID: ${shown}${rest}`,
        '追加した地点・施設とIDが重なったときは、追加した側を削除してから読み込み直してください'
    ];
}

// 取り込み対象の closure か判定する。
// 公開ストア由来のgeojsonにはproperties.typeが無いため、typeの有無では絞り込まず、
// 統合GeoJSON由来の既知type（と使用禁止施設）だけを除外する。
function isImportableClosure(feature) {
    if (!feature || !feature.geometry || feature.geometry.type !== 'Point') return false;
    if (!Array.isArray(feature.geometry.coordinates)) return false;

    const type = feature.properties && feature.properties.type;
    if (!type || type === 'closure') return true;
    return !NON_CLOSURE_TYPES.includes(type);
}

// 取り込み対象の facility か判定する（type が "facility" の Point だけ）
function isImportableFacility(feature) {
    if (!feature || !feature.geometry || feature.geometry.type !== 'Point') return false;
    if (!Array.isArray(feature.geometry.coordinates)) return false;

    return !!(feature.properties && feature.properties.type === 'facility');
}

// closureフィーチャーのプロパティを正規化（読み込み時）
// idが無ければ採番、不正なkind（unknown等）は既定の区分に寄せ、廃止したstatusは取り除く
function normalizeImportedClosure(feature, existingIds) {
    const props = feature.properties || (feature.properties = {});
    props.type = 'closure';

    if (!props.id) {
        props.id = ClosureEditor.nextClosureId(existingIds);
    }
    if (props.kind !== 'closed' && props.kind !== 'difficult') {
        props.kind = CLOSURE_DEFAULT_KIND;
    }
    // statusは廃止済み。読み込んだ値は捨てる
    delete props.status;

    return feature;
}

// facilityフィーチャーのプロパティを正規化（読み込み時）
// idが無ければ採番し、不正なkindは既定の区分（使用禁止）に寄せ、スポットIDの空白を整える
function normalizeImportedFacility(feature, existingIds) {
    const props = feature.properties;

    if (!props.id) {
        props.id = FacilityEditor.nextFacilityId(existingIds);
    }
    if (props.kind !== 'prohibited' && props.kind !== 'other') {
        props.kind = FACILITY_DEFAULT_KIND;
    }
    FacilityEditor.normalizeFacilitySpotId(props);

    return feature;
}

// 登録地点・使用禁止施設のファイルを読み込む（複数ファイルをまとめて読み込み可）。
// 1つのファイルに両方が入っていれば type で振り分ける
async function loadRestrictionFiles(files) {
    // 既存のIDを収集（ID重複の検出・新規採番に使用。IDは登録地点・施設それぞれの中で一意）
    const closureIds = ClosureEditor.getExistingClosureIds();
    const facilityIds = FacilityEditor.getExistingFacilityIds();
    let closureCount = 0;
    let facilityCount = 0;
    const skipped = []; // ID重複でスキップした地点・施設 { id, name }
    let emptyFileLoaded = false; // 0件のファイル（全解除用）を読み込んだか

    for (const file of files) {
        let json;
        try {
            json = JSON.parse(await file.text());
        } catch (parseError) {
            showMessage(`読み込みエラー (${file.name}): ${parseError.message}`, 'error');
            continue;
        }

        if (!json.features || !Array.isArray(json.features)) {
            showMessage(`読み込みエラー (${file.name}): 有効なGeoJSONフォーマットではありません`, 'error');
            continue;
        }

        // 公開用のversionは編集対象外だが、出力時に引き継げるよう保持する
        if (typeof json.version === 'string' && json.version.trim()) {
            restrictionLoadedVersion = json.version.trim();
        }

        // 0件のファイル（全解除用）、または登録地点・施設が1件でもあるファイル（ID重複でスキップしたものを含む）なら、
        // 前回のファイルを読み込んだとみなす（統合GeoJSONなどを誤って選んだときは含めない）
        if (json.features.length === 0) {
            restrictionFileLoaded = true;
            emptyFileLoaded = true;
        } else if (json.features.some(f => isImportableFacility(f) || isImportableClosure(f))) {
            restrictionFileLoaded = true;
        }

        json.features.forEach(f => {
            if (isImportableFacility(f)) {
                // 既存IDと重複する施設はスキップ
                if (f.properties.id && facilityIds.has(f.properties.id)) {
                    skipped.push({ id: f.properties.id, name: f.properties.name });
                    return;
                }
                normalizeImportedFacility(f, facilityIds);
                facilityIds.add(f.properties.id);
                FacilityEditor.addLoadedFacility(f);
                facilityCount++;
            } else if (isImportableClosure(f)) {
                // 既存IDと重複する地点はスキップ
                if (f.properties && f.properties.id && closureIds.has(f.properties.id)) {
                    skipped.push({ id: f.properties.id, name: f.properties.name });
                    return;
                }
                normalizeImportedClosure(f, closureIds);
                closureIds.add(f.properties.id);
                ClosureEditor.addLoadedClosure(f);
                closureCount++;
            }
        });
    }

    ClosureEditor.updateClosureDropdown();
    FacilityEditor.updateFacilityDropdown();

    if (closureCount + facilityCount === 0) {
        if (skipped.length > 0) {
            showMessage(
                [`${skipped.length}件すべてがID重複のためスキップされました`, ...restrictionSkipMessageLines(skipped)].join('\n'),
                'warning', { duration: RESTRICTION_SKIP_MESSAGE_MS }
            );
        } else if (emptyFileLoaded) {
            showMessage('登録地点・使用禁止施設が0件のファイル（全解除用）を読み込みました', 'success');
        } else {
            showMessage('通行止め・通行困難地点、使用禁止施設のデータが見つかりませんでした', 'warning');
        }
        return;
    }

    loadedFileCount++;
    updateFileCount();

    const lines = [`登録地点${closureCount}件・使用禁止施設${facilityCount}件を読み込みました`];
    let messageType = 'success';
    let duration; // 未指定ならメッセージの種類ごとの表示時間

    // ID重複でスキップしたものがあれば、黄色の警告で長めに出す
    if (skipped.length > 0) {
        lines[0] += `（${skipped.length}件のID重複をスキップ）`;
        lines.push(...restrictionSkipMessageLines(skipped));
        messageType = 'warning';
        duration = RESTRICTION_SKIP_MESSAGE_MS;
    }

    // 使用禁止施設はスポットが基点。スポットを読み込んでいれば、位置・名称をスポットに合わせる
    if (facilityCount > 0) {
        const syncResult = FacilityEditor.syncFacilitiesToSpots();
        lines.push(...FacilityEditor.facilitySyncMessageLines(syncResult));
        if (syncResult.missing.length > 0) messageType = 'warning';
    }
    showMessage(lines.join('\n'), messageType, { duration });
}

// 登録地点・使用禁止施設のファイル読み込み（どちらのパネルの「ファイル読み込み」も同じ動き）
export function setupRestrictionFileLoad() {
    ['closureFileInput', 'facilityFileInput'].forEach(inputId => {
        document.getElementById(inputId).addEventListener('change', async function (e) {
            const files = Array.from(e.target.files);
            if (files.length === 0) return;

            try {
                await loadRestrictionFiles(files);
            } catch (error) {
                console.error('Closure/Facility load error:', error);
                showMessage(`読み込みエラー: ${error.message}`, 'error');
            } finally {
                this.value = '';
            }
        });
    });
}

// closureフィーチャーをスキーマ準拠のプロパティ順に整形（出力時）
// 出力順: type → id → name →（englishName）→ kind →（reason）→（note）→（relatedRoute）→（startDate）→（reopenDate）→ updatedAt
function buildClosureExportFeature(feature) {
    const p = feature.properties || {};
    const props = {
        type: 'closure',
        id: p.id || '',
        name: p.name || ''
    };
    if (p.englishName) props.englishName = p.englishName;
    props.kind = (p.kind === 'difficult') ? 'difficult' : CLOSURE_DEFAULT_KIND;
    if (p.reason) props.reason = p.reason;
    if (p.note) props.note = p.note;
    if (p.relatedRoute) props.relatedRoute = p.relatedRoute;
    if (p.startDate) props.startDate = p.startDate;
    if (p.reopenDate) props.reopenDate = p.reopenDate;
    props.updatedAt = p.updatedAt || '';

    // 座標（経度・緯度・標高）を小数点以下5桁に丸める
    return {
        type: 'Feature',
        properties: props,
        geometry: {
            type: 'Point',
            coordinates: roundCoord(feature.geometry.coordinates)
        }
    };
}

// facilityフィーチャーをプロパティ順に整形（出力時）
// 出力順: type → id → name →（englishName）→ spotId → kind →（note）→（startDate）→（reopenDate）→ updatedAt
function buildFacilityExportFeature(feature) {
    const p = feature.properties || {};
    const props = {
        type: 'facility',
        id: p.id || '',
        name: p.name || ''
    };
    if (p.englishName) props.englishName = p.englishName;
    props.spotId = p.spotId || '';
    props.kind = (p.kind === 'other') ? 'other' : FACILITY_DEFAULT_KIND;
    if (p.note) props.note = p.note;
    if (p.startDate) props.startDate = p.startDate;
    if (p.reopenDate) props.reopenDate = p.reopenDate;
    props.updatedAt = p.updatedAt || '';

    // 座標（経度・緯度・標高）を小数点以下5桁に丸める
    return {
        type: 'Feature',
        properties: props,
        geometry: {
            type: 'Point',
            coordinates: roundCoord(feature.geometry.coordinates)
        }
    };
}

// <dialog> を開き、閉じたときに押したボタンの value を返す（Esc で閉じたときは ''）。
// confirm() は使わない。閉じるまでに5秒を超えるとユーザー操作とみなされず、保存先・ファイル選択のダイアログを開けないため。
// ダイアログ内のボタンを押した直後に次の処理へ進めば、読むのに時間がかかっても開ける
function openDialog(dialogId) {
    const dialog = document.getElementById(dialogId);
    dialog.returnValue = ''; // Esc で閉じたときに前回の選択が残らないように

    return new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
        dialog.showModal();
    });
}

// 出力してよいかを <dialog> で確かめる（dialogId で確認ダイアログを指定。「このまま出力」なら true）
async function confirmByDialog(dialogId) {
    return (await openDialog(dialogId)) === 'export';
}

// 登録地点・使用禁止施設の「追加・移動」を始めてよいかを確かめる（両パネルの「追加・移動」ボタンから呼ぶ）。
// 出力したファイルを MapPublisher で公開すると、公開中のデータはそのファイルの内容に置き換わるため、
// 前回のファイルを読み込まずに追加して出力すると、ファイルに無い公開中の地点・施設が消える。
// 後から前回のファイルを読み込むと、先に追加したものと同じID（C-01・F-01 など）の地点・施設は
// ID重複でスキップされるので、出力時ではなく追加を始める前に確かめる。
// 「ファイルを読み込む」を選んだら fileInputId のファイル選択を開き、追加は始めない
export async function confirmRestrictionAddStart(fileInputId) {
    if (restrictionFileLoaded || restrictionAddWithoutLoadConfirmed) return true;

    const choice = await openDialog('restrictionNotLoadedDialog');
    if (choice === 'add') {
        restrictionAddWithoutLoadConfirmed = true;
        return true;
    }
    if (choice === 'load') {
        // ボタンを押した直後なので、ファイル選択のダイアログを開ける
        document.getElementById(fileInputId).click();
    }
    return false;
}

// 登録地点・使用禁止施設を1つのファイルに出力する。
// 出力ファイル名: Closure-yyyymmdd_Cx_Dy_Pz.geojson（C=通行止め / D=通行困難 / P=使用禁止 の件数）。
// 施設の区分「その他」は当面運用しないため、1件以上あるときだけ末尾に _Other{件数} を付ける。
// 先頭の「Closure-」は MapPublisher がファイルを見分けるのに使うため変えない
async function exportRestrictionFile() {
    // 件数はスポットとの照合（位置・名称を合わせるだけ）では変わらないため、先に数えておく
    const closureCounts = ClosureEditor.getClosureCounts();
    const facilityCounts = FacilityEditor.getFacilityCounts();

    // 前回のファイルを読み込まずに出力するときは確かめる（「追加・移動」を始めるときの確認を素通りした場合の保険）。
    // 1件も無いときは全解除用のファイルとして、下の「登録地点が0件です」で確かめる
    const notLoadedWithData = !restrictionFileLoaded && (closureCounts.total + facilityCounts.total > 0);
    if (notLoadedWithData) {
        document.getElementById('restrictionNotLoadedExportCounts').textContent =
            `登録地点${closureCounts.total}件・使用禁止施設${facilityCounts.total}件`;
        document.getElementById('restrictionNotLoadedExportEmptyText').textContent =
            closureCounts.total === 0 ? '登録地点が0件のため、公開中の通行止め・通行困難地点はすべて消えます。'
            : facilityCounts.total === 0 ? '使用禁止施設が0件のため、公開中の使用禁止施設はすべて消えます。'
            : '';
        if (!(await confirmByDialog('restrictionNotLoadedExportDialog'))) return;
    }

    const syncLines = [];

    // 使用禁止施設はスポットが基点。出力前にスポットの位置へ合わせ直し、合わせられないときは確かめる
    if (FacilityEditor.getFacilityFeatures().length > 0) {
        const syncResult = FacilityEditor.syncFacilitiesToSpots();

        if (!syncResult.checked) {
            if (!(await confirmByDialog('facilityNoSpotExportDialog'))) return;
        } else {
            syncLines.push(...FacilityEditor.facilitySyncMessageLines(syncResult, { includeMissing: false }));

            if (syncResult.missing.length > 0) {
                const list = document.getElementById('facilitySpotMissingList');
                list.innerHTML = '';
                syncResult.missing.forEach(name => {
                    const item = document.createElement('li');
                    item.textContent = name;
                    list.appendChild(item);
                });

                if (!(await confirmByDialog('facilitySpotMissingExportDialog'))) {
                    // 出力はやめても、スポットに合わせた施設があれば知らせる
                    if (syncLines.length > 0) showMessage(syncLines.join('\n'), 'success');
                    return;
                }
            }
        }
    }

    // 登録地点が0件なら、公開中の登録地点がすべて消えることを確かめる（施設も0件なら全解除用）。
    // 前回のファイルを読み込まずに出力する確認を済ませたときは、そちらで確かめているため出さない
    if (closureCounts.total === 0 && !notLoadedWithData) {
        document.getElementById('closureEmptyExportFacilityText').textContent = facilityCounts.total > 0
            ? `使用禁止施設（${facilityCounts.total}件）は出力します。`
            : '使用禁止施設も0件のため、公開中の使用禁止施設もすべて消えます（全解除用のファイル）。';
        if (!(await confirmByDialog('closureEmptyExportDialog'))) return;
    }

    // 公開用のversionは本アプリでは編集しないが、読み込んだ値があれば引き継いで出力する
    const exportData = {
        type: 'FeatureCollection',
        ...(restrictionLoadedVersion ? { version: restrictionLoadedVersion } : {}),
        updatedAt: getDateTimeIso(),
        features: [
            ...ClosureEditor.getClosureFeatures().map(buildClosureExportFeature),
            ...FacilityEditor.getFacilityFeatures().map(buildFacilityExportFeature)
        ]
    };

    const dataStr = JSON.stringify(exportData, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const filename = `Closure-${getDateString()}_C${closureCounts.closed}_D${closureCounts.difficult}`
        + `_P${facilityCounts.prohibited}`
        + (facilityCounts.other > 0 ? `_Other${facilityCounts.other}` : '')
        + '.geojson';

    const saved = await saveBlobAsFile(blob, filename);
    if (saved) {
        const head = (closureCounts.total + facilityCounts.total === 0)
            ? '全解除用のファイル（0件）を出力しました'
            : `登録地点${closureCounts.total}件・使用禁止施設${facilityCounts.total}件を出力しました`;
        showMessage([head, ...syncLines].join('\n'), 'success');
    }
}

// 登録地点・使用禁止施設のファイル出力（どちらのパネルの「ファイル出力」も同じ動き）
export function setupRestrictionFileExport() {
    ['exportClosureBtn', 'exportFacilityBtn'].forEach(buttonId => {
        document.getElementById(buttonId).addEventListener('click', exportRestrictionFile);
    });
}
