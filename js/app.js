// メインアプリケーションファイル

import { MODES, RESTRICTION_DATE_LABELS } from './constants.js';
import { showMessage } from './message.js';
import { updateStats } from './stats.js';
import { initializeMap } from './mapCore.js';
import { getLoadedData, initData, setupFileInput, setupFileExport, setupGeoJsonLoad, setupRouteSpotExcelLoad, setupRouteSpotExcelExport, setupRestrictionFileLoad, setupRestrictionFileExport, confirmRestrictionAddStart } from './fileIO.js';
import * as RouteEditor from './routeEditor.js';
import * as RouteCompare from './routeCompare.js';
import * as SpotEditor from './spotEditor.js';
import * as AreaEditor from './areaEditor.js';
import * as ClosureEditor from './closureEditor.js';
import * as FacilityEditor from './facilityEditor.js';
import { escapeHtml } from './popup.js';

// 地図とレイヤーの初期化
const { map, geoJsonLayer, markerMap, spotMarkerMap, areaLayerMap } = initializeMap();

// グローバルアクセス用（最適化関数で使用）
window.geoJsonLayer = geoJsonLayer;

// ルート編集の初期化（ルートのポップアップを開く地図を設定）
RouteEditor.initRouteEditor(map);

// ルートの置き換え（比較用ルートの読み込み・候補の表示）の初期化
RouteCompare.initRouteCompare({ map, markerMap, geoJsonLayer, getLoadedData });

// 登録地点（通行止め・通行困難地点）の初期化
ClosureEditor.initClosureEditor(map, geoJsonLayer);

// 使用禁止施設の初期化（パネルのイベントもここで設定する）。
// 「追加・移動」を始める前に、前回のファイルを読み込んだかを確かめる（登録地点と同じ確認）
FacilityEditor.initFacilityEditor({
    map, layer: geoJsonLayer, spotMarkerMap, getLoadedData,
    confirmAddStart: () => confirmRestrictionAddStart('facilityFileInput')
});

// スポットを動かしたら、そのスポットを基点とする使用禁止施設も一緒に動かす
SpotEditor.setSpotMovedHandler(() => {
    const result = FacilityEditor.syncFacilitiesToSpots();
    if (result.moved.length > 0) {
        showMessage(`スポットの位置を更新しました\n使用禁止施設も移動しました: ${result.moved.join('、')}`, 'success');
    }
});

// ファイル入出力の設定
setupFileInput(map, geoJsonLayer, markerMap, spotMarkerMap);
setupFileExport();
setupGeoJsonLoad(map, geoJsonLayer, markerMap, spotMarkerMap, areaLayerMap);
setupRouteSpotExcelLoad();
setupRouteSpotExcelExport();
// 登録地点・使用禁止施設は1つのファイルで入出力する（どちらのパネルのボタンも同じ動き）
setupRestrictionFileLoad();
setupRestrictionFileExport();

// モード切り替え処理
document.querySelectorAll('input[name="mode"]').forEach(radio => {
    radio.addEventListener('change', function () {
        // 選択状態の表示更新
        document.querySelectorAll('.control-section label span').forEach(span => {
            span.classList.remove('selected');
        });

        if (this.checked) {
            this.nextElementSibling.classList.add('selected');
        }

        // スポットモードから離れる場合、スポット関連の状態をリセット
        if (this.value !== MODES.SPOT) {
            if (SpotEditor.isExtractDuplicateMode) {
                SpotEditor.exitExtractDuplicateMode(map, spotMarkerMap);
            }

            SpotEditor.resetSpotHighlight();

            if (SpotEditor.isAddMoveSpotMode) {
                SpotEditor.exitAddMoveSpotMode(map, spotMarkerMap);
            }

            document.getElementById('spotSelect').value = '';
            SpotEditor.clearSpotInputs();
        }

        // エリアモードから離れる場合、エリア関連の状態をリセット
        if (this.value !== MODES.AREA) {
            AreaEditor.resetAreaHighlight(map);

            if (AreaEditor.isAddAreaMode) {
                AreaEditor.exitAddAreaMode(map);
            }
            if (AreaEditor.isMoveAreaMode) {
                AreaEditor.exitMoveAreaMode(map);
            }

            document.getElementById('areaSelect').value = '';
            const nameInput = document.getElementById('selectedAreaName');
            if (nameInput) nameInput.value = '';
        }

        // 登録地点モードから離れる場合、登録地点関連の状態をリセット
        if (this.value !== MODES.CLOSURE) {
            ClosureEditor.resetClosureHighlight();

            if (ClosureEditor.state.isAddMoveMode) {
                ClosureEditor.exitAddMoveClosureMode();
            }

            document.getElementById('closureSelect').value = '';
            ClosureEditor.clearClosureInputs();
        }

        // 使用禁止施設モードから離れる場合、使用禁止施設関連の状態をリセット
        if (this.value !== MODES.FACILITY) {
            FacilityEditor.leaveFacilityMode();
        }

        // 施設マーカーはスポットに重ねて置くことが多いため、スポットの位置編集モードの間だけスポットの下に回す
        FacilityEditor.setFacilityMarkersAboveSpots(this.value !== MODES.SPOT);

        // パネルの表示切り替え
        const fileIoContainer = document.getElementById('fileIoContainer');
        const routePanel = document.getElementById('routePanel');
        const spotPanel = document.getElementById('spotPanel');
        const closurePanel = document.getElementById('closurePanel');
        const facilityPanel = document.getElementById('facilityPanel');
        const areaPanel = document.getElementById('areaPanel');

        // 一旦すべて非表示にし、選択モードのパネルのみ表示する
        fileIoContainer.style.display = 'none';
        routePanel.style.display = 'none';
        spotPanel.style.display = 'none';
        if (closurePanel) closurePanel.style.display = 'none';
        if (facilityPanel) facilityPanel.style.display = 'none';
        if (areaPanel) areaPanel.style.display = 'none';

        if (this.value === MODES.GEOJSON) {
            fileIoContainer.style.display = 'block';
        } else if (this.value === MODES.ROUTE) {
            routePanel.style.display = 'block';
        } else if (this.value === MODES.SPOT) {
            spotPanel.style.display = 'block';
        } else if (this.value === MODES.CLOSURE) {
            if (closurePanel) closurePanel.style.display = 'block';
        } else if (this.value === MODES.FACILITY) {
            if (facilityPanel) facilityPanel.style.display = 'block';
        } else if (this.value === MODES.AREA) {
            if (areaPanel) areaPanel.style.display = 'block';
        }

        // 比較用ルートの線はルートの位置編集モードの間だけ表示する
        RouteCompare.setRouteCompareVisible(this.value === MODES.ROUTE);
    });
});

// ブラウザに入力欄の状態を保存・復元させない。
// ブラウザを開き直したときや「戻る」で、ブラウザは前回の入力値・ラジオボタンの選択を復元する。
// 復元はこのスクリプトの実行後に行われることがあり、起動時に値を戻しても上書きされてしまう。
// データは引き継がれないため、復元された値は古いだけで意味がない。
// （モードのラジオボタンは、復元の時期によらず確実に防げるよう index.html でも autocomplete="off" を指定している）
document.querySelectorAll('input, select, textarea').forEach(el => {
    el.setAttribute('autocomplete', 'off');
});

// ========================================
// ルート編集モードのイベントハンドラー
// ========================================

// 絞り込みドロップダウンの変更イベントリスナー
document.getElementById('routeStart').addEventListener('change', function () {
    const prevRoute = document.getElementById('routePath').value;
    RouteEditor.updateRouteLongDropdown(getLoadedData());
    if (prevRoute && document.getElementById('routePath').value !== prevRoute) {
        if (RouteEditor.state.isAddMoveMode) RouteEditor.exitAddMoveMode(markerMap, map);
        if (RouteEditor.state.isDeleteMode) RouteEditor.exitDeleteMode(markerMap);
        RouteEditor.resetRouteHighlight(markerMap, map, getLoadedData());
    }
    RouteCompare.updateRouteCompareSelection();
});

document.getElementById('routeEnd').addEventListener('change', function () {
    const prevRoute = document.getElementById('routePath').value;
    RouteEditor.updateRoutePathDropdown(getLoadedData());
    if (prevRoute && document.getElementById('routePath').value !== prevRoute) {
        if (RouteEditor.state.isAddMoveMode) RouteEditor.exitAddMoveMode(markerMap, map);
        if (RouteEditor.state.isDeleteMode) RouteEditor.exitDeleteMode(markerMap);
        RouteEditor.resetRouteHighlight(markerMap, map, getLoadedData());
    }
    RouteCompare.updateRouteCompareSelection();
});

// route-dropdown-fullの変更イベントリスナー（ルートハイライト）
document.getElementById('routePath').addEventListener('change', function () {
    const selectedRouteId = this.value;

    // モードが有効な場合は一旦すべて解除
    if (RouteEditor.state.isAddMoveMode) {
        RouteEditor.exitAddMoveMode(markerMap, map);
        showMessage('ルート選択変更により追加・移動モードを解除しました', 'success');
    }
    if (RouteEditor.state.isDeleteMode) {
        RouteEditor.exitDeleteMode(markerMap);
        showMessage('ルート選択変更により削除モードを解除しました', 'success');
    }

    // ルートをハイライト
    RouteEditor.highlightRoute(selectedRouteId, getLoadedData(), markerMap, map);

    // 名称・英語名を選択したルートの値で表示
    RouteEditor.refreshRouteNameFields();

    // 比較用ルートの候補を選択したルートのものにする
    RouteCompare.updateRouteCompareSelection();
});

// ルートの名称・英語名の変更（Enterキーまたはフォーカス離脱で確定。GeoJSON出力時にルートのFeatureへ付与する）
[
    { inputId: 'routeName', field: 'name', label: '名称' },
    { inputId: 'routeEnglishName', field: 'englishName', label: '英語名' }
].forEach(({ inputId, field, label }) => {
    document.getElementById(inputId).addEventListener('change', function () {
        const routeId = document.getElementById('routePath').value;
        if (!routeId) return;

        const newValue = this.value.trim();
        this.value = newValue;
        if (newValue === RouteEditor.getRouteNames(routeId)[field]) return;

        RouteEditor.setRouteName(routeId, field, newValue);
        showMessage(newValue ? `ルートの${label}を更新しました` : `ルートの${label}を消去しました`, 'success');
    });
});

// 追加・移動ボタン
document.getElementById('addMoveRouteBtn').addEventListener('click', function () {
    const path = document.getElementById('routePath').value;

    if (!path) {
        showMessage('ルートを選択してください', 'warning');
        return;
    }

    // 既に追加・移動モードの場合は解除
    if (RouteEditor.state.isAddMoveMode) {
        RouteEditor.exitAddMoveMode(markerMap, map);
        showMessage('追加・移動モードを解除しました', 'success');
        return;
    }

    // 他のモードが有効な場合は解除
    if (RouteEditor.state.isDeleteMode) {
        RouteEditor.exitDeleteMode(markerMap);
    }

    // 追加・移動モードを開始
    RouteEditor.state.isAddMoveMode = true;
    this.classList.add('active');

    // ルートを最適化してラインを再描画
    RouteEditor.optimizeRoute(path, false, getLoadedData(), markerMap);
    RouteEditor.redrawRouteLine(path, getLoadedData(), map);

    // カーソルを十字に変更
    map.getContainer().style.cursor = 'crosshair';

    // 中間点をクリック可能にする（移動モード用）
    RouteEditor.makeWaypointsClickableForAddMove(path, getLoadedData(), markerMap, map);

    showMessage('地図上をクリックして中間点を追加できます。\n中間点をクリックして、ドラッグして移動できます。\nボタンをもう一度クリックで解除', 'success');

    // 地図クリックイベントを設定（追加用）
    const handler = function (e) {
        if (!RouteEditor.state.isAddMoveMode) return;

        // クリック位置に中間点を追加
        RouteEditor.addWaypointToRoute(path, e.latlng, getLoadedData(), markerMap, geoJsonLayer);

        // ルート線を再描画
        RouteEditor.redrawRouteLine(path, getLoadedData(), map);

        // 中間点を再度クリック可能にする（新しいマーカーも移動可能にする）
        RouteEditor.makeWaypointsClickableForAddMove(path, getLoadedData(), markerMap, map);

        showMessage('中間点を追加しました', 'success');
    };

    RouteEditor.state.mapClickHandler = handler;
    map.on('click', handler);
});

// 削除ボタン
document.getElementById('deleteRouteBtn').addEventListener('click', function () {
    const path = document.getElementById('routePath').value;

    if (!path) {
        showMessage('ルートを選択してください', 'warning');
        return;
    }

    // 既に削除モードの場合は解除
    if (RouteEditor.state.isDeleteMode) {
        RouteEditor.exitDeleteMode(markerMap);
        showMessage('削除モードを解除しました', 'success');
        return;
    }

    // 他のモードが有効な場合は解除
    if (RouteEditor.state.isAddMoveMode) {
        RouteEditor.exitAddMoveMode(markerMap, map);
    }

    // 削除モードを開始
    RouteEditor.state.isDeleteMode = true;
    this.classList.add('active');

    // 中間点をクリック可能にする
    RouteEditor.makeWaypointsClickable(path, getLoadedData(), markerMap, map);

    showMessage('中間点をクリックして削除できます。削除ボタンをもう一度クリックで解除', 'success');
});

// クリアボタン
document.getElementById('clearRouteBtn').addEventListener('click', async function () {
    const path = document.getElementById('routePath').value;

    if (!path) {
        showMessage('ルートを選択してください', 'warning');
        return;
    }

    // 他のモードが有効な場合は解除
    if (RouteEditor.state.isAddMoveMode) {
        RouteEditor.exitAddMoveMode(markerMap, map);
    }
    if (RouteEditor.state.isDeleteMode) {
        RouteEditor.exitDeleteMode(markerMap);
    }

    // ルート名を取得
    const routePathSelect = document.getElementById('routePath');
    const selectedOption = routePathSelect.options[routePathSelect.selectedIndex];
    const routeName = selectedOption ? selectedOption.textContent : path;

    // 確認メッセージを表示
    const confirmed = confirm(`ルート ${routeName} を削除しますか？`);
    if (!confirmed) {
        return;
    }

    // ルートの中間点をすべて削除
    const data = getLoadedData();
    if (data && data.features) {
        for (let i = data.features.length - 1; i >= 0; i--) {
            const feature = data.features[i];
            if (feature.properties &&
                feature.properties.route_id === path &&
                feature.properties.type === 'route_waypoint') {
                data.features.splice(i, 1);
            }
        }
    }

    // 地図から中間点マーカーを削除
    const waypointMarkers = markerMap.get(path);
    if (Array.isArray(waypointMarkers)) {
        waypointMarkers.forEach(marker => {
            map.removeLayer(marker);
        });
        markerMap.delete(path);
    }

    // ルート線を削除
    if (RouteEditor.state.selectedRouteLine) {
        map.removeLayer(RouteEditor.state.selectedRouteLine);
        RouteEditor.state.selectedRouteLine = null;
    }

    // 開始・終了ポイントのマーカー色を元に戻す
    const ids = RouteEditor.parseRouteId(path);
    if (ids) {
        const startId = ids.startId;
        const endId = ids.endId;

        const startMarker = markerMap.get(startId);
        const endMarker = markerMap.get(endId);

        // 種別（ポイントGPS / point）に応じた既定の色・大きさに戻す
        if (startMarker && startMarker.setStyle) {
            const style = RouteEditor.getPointDefaultStyle(startId, data);
            startMarker.setStyle(style);
            if (startMarker.setRadius) startMarker.setRadius(style.radius);
        }
        if (endMarker && endMarker.setStyle) {
            const style = RouteEditor.getPointDefaultStyle(endId, data);
            endMarker.setStyle(style);
            if (endMarker.setRadius) endMarker.setRadius(style.radius);
        }
    }

    // selectedRouteIdをリセット
    RouteEditor.setSelectedRouteId(null);

    // allRoutesから削除したルートを除外
    const routeIndex = RouteEditor.state.allRoutes.findIndex(r => r.routeId === path);
    if (routeIndex !== -1) {
        RouteEditor.state.allRoutes.splice(routeIndex, 1);
    }

    // ルートの名称・英語名も削除
    RouteEditor.deleteRouteNames(path);

    // route-dropdown-shortとroute-dropdown-longを更新
    RouteEditor.updateDropdowns(getLoadedData());

    // route-dropdown-fullを更新して選択無し状態にする
    document.getElementById('routePath').value = '';
    RouteEditor.refreshRouteNameFields();

    // 削除したルートの候補を外す（今のデータに無いルートは候補にしない）
    RouteCompare.refreshRouteCompare();

    showMessage('ルートを削除(=クリア)しました', 'success');
});

// リセットボタン
document.getElementById('resetDropdownBtn').addEventListener('click', function () {
    // モードが有効な場合は解除
    if (RouteEditor.state.isAddMoveMode) RouteEditor.exitAddMoveMode(markerMap, map);
    if (RouteEditor.state.isDeleteMode) RouteEditor.exitDeleteMode(markerMap);

    // ハイライトをリセット
    RouteEditor.resetRouteHighlight(markerMap, map, getLoadedData());

    document.getElementById('routeStart').value = '';
    document.getElementById('routeEnd').value = '';
    document.getElementById('routePath').value = '';
    RouteEditor.updateRouteLongDropdown(getLoadedData());
    RouteCompare.updateRouteCompareSelection();
});

// ========================================
// スポット編集モードのイベントハンドラー
// ========================================

// スポット区分ドロップダウンの初期化
SpotEditor.initSpotCategoryDropdown();

// スポットドロップダウンの変更イベントリスナー
document.getElementById('spotSelect').addEventListener('change', function () {
    const selectedIndex = this.value;
    SpotEditor.highlightSpot(selectedIndex, spotMarkerMap);
});

// テキストボックスのフォーカス離脱時の処理
document.getElementById('selectedSpotName').addEventListener('blur', function () {
    const newName = this.value.trim();

    if (!SpotEditor.selectedSpotFeature || !newName) return;

    // テキストボックスは改行を保持できないため、表示名と同じ入力は「未編集」とみなす。
    // ここで上書きすると、改行を含む名称（例: "昆虫館\n公園管理事務所"）が壊れ、
    // その名称を開始・終了点に持つルートと結び付かなくなる
    const currentName = (SpotEditor.selectedSpotFeature.properties && SpotEditor.selectedSpotFeature.properties.name) || '';
    if (newName === RouteEditor.normalizeId(currentName)) return;

    // GeoJSONデータの名称を更新
    if (SpotEditor.selectedSpotFeature.properties) {
        SpotEditor.selectedSpotFeature.properties.name = newName;
    }

    // 現在の選択インデックスを取得
    const spotSelect = document.getElementById('spotSelect');
    const currentIndex = parseInt(spotSelect.value);

    // allSpotsのデータを更新
    if (SpotEditor.allSpots[currentIndex]) {
        SpotEditor.allSpots[currentIndex].name = newName;
    }

    // ドロップダウンを更新
    SpotEditor.updateSpotDropdown();

    // 選択を維持
    spotSelect.value = currentIndex;

    showMessage('スポット名を更新しました', 'success');
});

// 英語名の変更（Enterキーまたはフォーカス離脱で確定）。空欄にすると英語名を消去する
document.getElementById('spotEnglishName').addEventListener('change', function () {
    const feature = SpotEditor.selectedSpotFeature;
    if (!feature) return;

    const newValue = this.value.trim();
    this.value = newValue;

    // 表示は改行をスペースに変換しているため、表示と同じ値なら「未編集」とみなす
    const currentValue = (feature.properties && feature.properties.englishName) || '';
    if (newValue === RouteEditor.normalizeId(currentValue)) return;

    SpotEditor.setSpotEnglishName(feature, newValue);
    showMessage(newValue ? 'スポットの英語名を更新しました' : 'スポットの英語名を消去しました', 'success');
});

// スポット区分ドロップダウンの変更イベントリスナー
document.getElementById('spotCategory').addEventListener('change', function () {
    const newCategory = this.value;

    if (!SpotEditor.selectedSpotFeature) return;

    // GeoJSONデータのスポット区分を更新
    if (SpotEditor.selectedSpotFeature.properties) {
        SpotEditor.selectedSpotFeature.properties.category = newCategory;
    }

    showMessage('スポット区分を更新しました', 'success');
});

// 追加・移動ボタン
document.getElementById('addMoveSpotBtn').addEventListener('click', function () {
    // 既に追加・移動モードの場合は解除
    if (SpotEditor.isAddMoveSpotMode) {
        SpotEditor.exitAddMoveSpotMode(map, spotMarkerMap);
        showMessage('追加・移動モードを解除しました', 'success');
        return;
    }

    // データが読み込まれていない場合
    if (!getLoadedData()) {
        showMessage('先にGeoJSONファイルを読み込んでください', 'warning');
        return;
    }

    // 重複スポット抽出モードが有効な場合は解除
    if (SpotEditor.isExtractDuplicateMode) {
        SpotEditor.exitExtractDuplicateMode(map, spotMarkerMap);
    }

    // 追加・移動モードを開始
    SpotEditor.setIsAddMoveSpotMode(true);
    this.classList.add('active');

    // 全てのスポットをドラッグ可能にする（任意のスポットを直接掴んで移動できる）
    SpotEditor.enableAllSpotDragging(spotMarkerMap);
    showMessage('スポットをドラッグして移動できます。\n地図をクリックで新しいスポットを追加できます。\nボタンをもう一度クリックで解除', 'success');

    // カーソルを十字に変更
    map.getContainer().style.cursor = 'crosshair';

    // 地図クリックイベントを設定（スポット追加用）
    const spotHandler = function (e) {
        if (!SpotEditor.isAddMoveSpotMode) return;

        // クリック位置に新しいスポットを追加
        SpotEditor.addSpotToMap(e.latlng, getLoadedData(), spotMarkerMap, geoJsonLayer);

        showMessage('スポットを追加しました', 'success');
    };

    SpotEditor.setSpotMapClickHandler(spotHandler);
    map.on('click', spotHandler);
});

// 削除ボタン
document.getElementById('deleteSpotBtn').addEventListener('click', function () {
    // スポットが選択されていない場合
    if (!SpotEditor.selectedSpotFeature || !SpotEditor.selectedSpotMarker) {
        showMessage('削除するスポットを選択してください', 'warning');
        return;
    }

    // スポット名を取得
    const spotName = SpotEditor.selectedSpotFeature.properties && SpotEditor.selectedSpotFeature.properties.name;

    // 確認メッセージを表示
    const confirmed = confirm(`スポット「${spotName}」を削除しますか？`);
    if (!confirmed) {
        return;
    }

    // 他のモードが有効な場合は解除
    if (SpotEditor.isAddMoveSpotMode) {
        SpotEditor.exitAddMoveSpotMode(map, spotMarkerMap);
    }
    if (SpotEditor.isExtractDuplicateMode) {
        SpotEditor.exitExtractDuplicateMode(map, spotMarkerMap);
    }

    // GeoJSONデータから削除
    const data = getLoadedData();
    if (data && data.features) {
        const featureIndex = data.features.findIndex(f => f === SpotEditor.selectedSpotFeature);
        if (featureIndex !== -1) {
            data.features.splice(featureIndex, 1);
        }
    }

    // 地図からマーカーを削除
    if (SpotEditor.selectedSpotMarker) {
        map.removeLayer(SpotEditor.selectedSpotMarker);
    }

    // spotMarkerMapから削除
    if (SpotEditor.selectedSpotFeature) {
        spotMarkerMap.delete(SpotEditor.selectedSpotFeature);
    }

    // allSpotsから削除
    const spotIndex = SpotEditor.allSpots.findIndex(spot => spot.feature === SpotEditor.selectedSpotFeature);
    if (spotIndex !== -1) {
        SpotEditor.allSpots.splice(spotIndex, 1);
    }

    // 選択状態をリセット
    SpotEditor.setSelectedSpotFeature(null);
    SpotEditor.setSelectedSpotMarker(null);

    // ドロップダウンと統計を更新
    SpotEditor.updateSpotDropdown();
    updateStats(getLoadedData());

    // ドロップダウンの選択をクリア
    document.getElementById('spotSelect').value = '';
    SpotEditor.clearSpotInputs();

    showMessage('スポットを削除しました', 'success');
});

// 重複スポット抽出ボタン
document.getElementById('extractDuplicateSpotsBtn').addEventListener('click', function () {
    // 既に抽出モードの場合は解除
    if (SpotEditor.isExtractDuplicateMode) {
        SpotEditor.exitExtractDuplicateMode(map, spotMarkerMap);
        showMessage('重複スポット抽出モードを解除しました', 'success');
        return;
    }

    // データが読み込まれていない場合
    if (!getLoadedData()) {
        showMessage('先にGeoJSONファイルを読み込んでください', 'warning');
        return;
    }

    // 他のスポットモードが有効な場合は解除
    if (SpotEditor.isAddMoveSpotMode) {
        SpotEditor.exitAddMoveSpotMode(map, spotMarkerMap);
    }

    SpotEditor.enterExtractDuplicateMode(map, spotMarkerMap, getLoadedData, geoJsonLayer);
    showMessage('地図上でドラッグして長方形を描いてください。\n長方形内の同名スポットの重複を抽出します。\nアクア色のスポットをクリックすると削除できます。\nボタンをもう一度クリックで解除', 'success');
});

// ========================================
// 通行禁止・通行困難地点の登録モードのイベントハンドラー
// ========================================

// 登録地点ドロップダウンの変更イベントリスナー
document.getElementById('closureSelect').addEventListener('change', function () {
    ClosureEditor.highlightClosure(this.value);
});

// 選択地点名のフォーカス離脱時の処理
document.getElementById('selectedClosureName').addEventListener('blur', function () {
    const newName = this.value.trim();

    const feature = ClosureEditor.state.selectedFeature;
    if (!feature || !newName) return;

    const currentName = (feature.properties && feature.properties.name) || '';
    if (newName === currentName) return;

    // 内部データの名称を更新
    if (feature.properties) {
        feature.properties.name = newName;
    }
    ClosureEditor.touchUpdatedAt(feature);

    // ドロップダウンを更新して選択を維持
    const closureSelect = document.getElementById('closureSelect');
    const currentIndex = closureSelect.value;
    ClosureEditor.updateClosureDropdown();
    closureSelect.value = currentIndex;

    // マーカーのポップアップを更新
    ClosureEditor.updateClosurePopup(feature);

    showMessage('登録地点名を更新しました', 'success');
});

// 英語名（englishName）のフォーカス離脱時の処理。空欄にすると英語名を消去する
// （minoh-hiking は English 表示のとき英語名を出し、無ければ日本語の名称を出す）
document.getElementById('closureEnglishName').addEventListener('blur', function () {
    const feature = ClosureEditor.state.selectedFeature;
    if (!feature || !feature.properties) return;

    const newValue = this.value.trim();
    this.value = newValue;
    const currentValue = feature.properties.englishName || '';
    if (newValue === currentValue) return;

    if (newValue) feature.properties.englishName = newValue;
    else delete feature.properties.englishName;
    ClosureEditor.touchUpdatedAt(feature);
    ClosureEditor.updateClosurePopup(feature);

    showMessage(newValue ? '英語名を更新しました' : '英語名を消去しました', 'success');
});

// 備考（note）のフォーカス離脱時の処理
document.getElementById('closureNote').addEventListener('blur', function () {
    const feature = ClosureEditor.state.selectedFeature;
    if (!feature || !feature.properties) return;

    const newNote = this.value.trim();
    const currentNote = feature.properties.note || '';
    if (newNote === currentNote) return;

    feature.properties.note = newNote;
    ClosureEditor.touchUpdatedAt(feature);
    ClosureEditor.updateClosurePopup(feature);

    showMessage('備考を更新しました', 'success');
});

// 規制開始日（startDate）・解除予定日（reopenDate）の設定。空文字は未定としてプロパティごと削除する
function setClosureDate(key, value) {
    const feature = ClosureEditor.state.selectedFeature;
    if (!feature || !feature.properties) return;

    const props = feature.properties;
    if (value === (props[key] || '')) return;

    if (value) props[key] = value;
    else delete props[key];
    ClosureEditor.touchUpdatedAt(feature);
    ClosureEditor.updateClosurePopup(feature);

    const label = RESTRICTION_DATE_LABELS[key];
    // 規制開始が解除予定より後になっていれば知らせる（入力した日付はそのまま保存する）
    if (props.startDate && props.reopenDate && props.startDate > props.reopenDate) {
        showMessage(`${label}を更新しました\n規制開始が解除予定より後の日付になっています`, 'warning');
        return;
    }
    showMessage(value ? `${label}を更新しました` : `${label}を未定にしました`, 'success');
}

// 規制開始・解除予定（date入力）の変更時の処理。日付が確定したとき・消去したときに発生する。
// 「未定」ボタンは日付を消去する
[
    { inputId: 'closureStartDate', clearButtonId: 'clearClosureStartDateBtn', key: 'startDate' },
    { inputId: 'closureReopenDate', clearButtonId: 'clearClosureReopenDateBtn', key: 'reopenDate' }
].forEach(({ inputId, clearButtonId, key }) => {
    const input = document.getElementById(inputId);
    input.addEventListener('change', () => setClosureDate(key, input.value));
    document.getElementById(clearButtonId).addEventListener('click', () => {
        input.value = '';
        setClosureDate(key, '');
    });
});

// 区分（kind）ラジオボタンの変更イベントリスナー
document.querySelectorAll('input[name="closureKind"]').forEach(radio => {
    radio.addEventListener('change', function () {
        const feature = ClosureEditor.state.selectedFeature;
        if (!feature) return;

        if (feature.properties) {
            feature.properties.kind = this.value;
        }
        ClosureEditor.touchUpdatedAt(feature);

        // 区分に応じてマーカーの形状を更新（選択中はハイライト色を維持）
        ClosureEditor.refreshSelectedClosureIcon();
        ClosureEditor.updateClosureDropdown();
        ClosureEditor.updateClosurePopup(feature);

        showMessage('区分を更新しました', 'success');
    });
});

// 登録理由（reason）ラジオボタンの変更イベントリスナー
document.querySelectorAll('input[name="closureReason"]').forEach(radio => {
    radio.addEventListener('change', function () {
        const feature = ClosureEditor.state.selectedFeature;
        if (!feature) return;

        if (feature.properties) {
            feature.properties.reason = this.value;
        }
        ClosureEditor.touchUpdatedAt(feature);
        ClosureEditor.updateClosurePopup(feature);

        showMessage('登録理由を更新しました', 'success');
    });
});

// 追加・移動ボタン
document.getElementById('addMoveClosureBtn').addEventListener('click', async function () {
    // 既に追加・移動モードの場合は解除
    if (ClosureEditor.state.isAddMoveMode) {
        ClosureEditor.exitAddMoveClosureMode();
        showMessage('追加・移動モードを解除しました', 'success');
        return;
    }

    // 前回のファイルを読み込んでいなければ、追加を始める前に確かめる（読み込まずに出力すると公開中の地点・施設が消えるため）
    if (!(await confirmRestrictionAddStart('closureFileInput'))) return;

    // 追加・移動モードを開始（全ての登録地点をドラッグ可能にし、地図クリックで追加）
    ClosureEditor.enterAddMoveClosureMode();

    showMessage('地点をドラッグして移動できます。\n地図をクリックで新しい地点を追加できます。\nボタンをもう一度クリックで解除', 'success');
});

// 削除ボタン
document.getElementById('deleteClosureBtn').addEventListener('click', function () {
    const feature = ClosureEditor.state.selectedFeature;

    // 地点が選択されていない場合
    if (!feature) {
        showMessage('削除する地点を選択してください', 'warning');
        return;
    }

    const props = feature.properties || {};
    const confirmed = confirm(`地点「${props.name || props.id || ''}」を削除しますか？`);
    if (!confirmed) {
        return;
    }

    ClosureEditor.deleteSelectedClosure();

    showMessage('地点を削除しました', 'success');
});

// ========================================
// エリア編集モードのイベントハンドラー
// ========================================

// エリアドロップダウンの変更イベントリスナー
document.getElementById('areaSelect').addEventListener('change', function () {
    const selectedIndex = this.value;
    AreaEditor.highlightArea(selectedIndex, areaLayerMap, map);
});

// エリア名の変更イベントリスナー
const areaNameInput = document.getElementById('selectedAreaName');
if (areaNameInput) {
    areaNameInput.addEventListener('blur', function () {
        const newName = this.value.trim();
        if (!AreaEditor.selectedAreaFeature || !newName) return;

        // GeoJSONデータの名称を更新
        if (AreaEditor.selectedAreaFeature.properties) {
            AreaEditor.selectedAreaFeature.properties.name = newName;
        }

        // allAreasの名称を更新
        const areaSelect = document.getElementById('areaSelect');
        const currentIndex = parseInt(areaSelect.value);
        if (AreaEditor.allAreas[currentIndex]) {
            AreaEditor.allAreas[currentIndex].name = newName;
        }

        // Update dropdown
        AreaEditor.updateAreaDropdown();
        areaSelect.value = currentIndex;

        // 選択中レイヤーのポップアップとラベルも更新
        if (AreaEditor.selectedAreaLayer) {
            AreaEditor.selectedAreaLayer.bindPopup(`<b>${escapeHtml(newName)}</b>`);
            AreaEditor.bindAreaLabel(AreaEditor.selectedAreaFeature, AreaEditor.selectedAreaLayer);
        }

        showMessage('エリア名を更新しました', 'success');
    });
}

// 追加ボタン（新規エリア作成）
document.getElementById('addAreaBtn').addEventListener('click', function () {
    // 既に追加モードなら解除
    if (AreaEditor.isAddAreaMode) {
        AreaEditor.exitAddAreaMode(map);
        showMessage('追加モードを解除しました', 'success');
        return;
    }

    // 移動モードが有効なら解除
    if (AreaEditor.isMoveAreaMode) {
        AreaEditor.exitMoveAreaMode(map);
    }

    // データ初期化
    let loadedData = getLoadedData();
    if (!loadedData) {
        loadedData = initData();
    }

    AreaEditor.setIsAddAreaMode(true);
    this.classList.add('active');
    map.getContainer().style.cursor = 'crosshair';

    showMessage('地図をクリックしてエリアの頂点を追加してください。（3点以上で始点付近をクリックして完了）\nボタンをもう一度クリックで解除', 'success');

    const areaHandler = function (e) {
        if (!AreaEditor.isAddAreaMode) return;
        AreaEditor.addAreaVertex(e.latlng, map, loadedData, areaLayerMap, geoJsonLayer);
    };

    AreaEditor.setAreaMapClickHandler(areaHandler);
    map.on('click', areaHandler);
});

// 移動ボタン（選択中エリアの移動）
document.getElementById('moveAreaBtn').addEventListener('click', function () {
    // 既に移動モードなら解除
    if (AreaEditor.isMoveAreaMode) {
        AreaEditor.exitMoveAreaMode(map);
        showMessage('移動モードを解除しました', 'success');
        return;
    }

    if (!AreaEditor.selectedAreaFeature) {
        showMessage('移動するエリアを選択してください', 'warning');
        return;
    }

    // 追加モードが有効なら解除
    if (AreaEditor.isAddAreaMode) {
        AreaEditor.exitAddAreaMode(map);
    }

    AreaEditor.setIsMoveAreaMode(true);
    this.classList.add('active');
    map.getContainer().style.cursor = 'crosshair';

    AreaEditor.setupAreaDragMarker(AreaEditor.selectedAreaLayer, AreaEditor.selectedAreaFeature, map, areaLayerMap);
    showMessage('中心マーカーをドラッグしてエリアを移動できます。\nボタンをもう一度クリックで解除', 'success');
});


// 削除ボタン
document.getElementById('deleteAreaBtn').addEventListener('click', function () {
    if (!AreaEditor.selectedAreaFeature) {
        showMessage('削除するエリアを選択してください', 'warning');
        return;
    }

    const areaName = AreaEditor.selectedAreaFeature.properties && AreaEditor.selectedAreaFeature.properties.name;
    if (!confirm(`エリア「${areaName}」を削除しますか？`)) return;

    if (AreaEditor.isAddAreaMode) {
        AreaEditor.exitAddAreaMode(map);
    }
    if (AreaEditor.isMoveAreaMode) {
        AreaEditor.exitMoveAreaMode(map);
    }

    // 削除前に参照を保持
    const featureToDelete = AreaEditor.selectedAreaFeature;
    const layerToDelete = AreaEditor.selectedAreaLayer;

    // 頂点マーカー等を削除してハイライト状態をリセット
    AreaEditor.resetAreaHighlight(map);

    const data = getLoadedData();
    if (data && data.features) {
        const featureIndex = data.features.findIndex(f => f === featureToDelete);
        if (featureIndex !== -1) data.features.splice(featureIndex, 1);
    }

    // Remove layer
    if (layerToDelete) {
        if (geoJsonLayer.hasLayer(layerToDelete)) {
            geoJsonLayer.removeLayer(layerToDelete);
        }
        if (map.hasLayer(layerToDelete)) {
            map.removeLayer(layerToDelete);
        }
    }

    // Remove from allAreas
    const idx = AreaEditor.allAreas.findIndex(a => a.feature === featureToDelete);
    if (idx !== -1) {
        AreaEditor.allAreas.splice(idx, 1);
    }

    // Remove from marker map
    areaLayerMap.delete(featureToDelete);

    // Update Dropdown/Stats
    AreaEditor.updateAreaDropdown();
    updateStats(getLoadedData());

    // Reset inputs
    document.getElementById('areaSelect').value = '';
    const nameInput = document.getElementById('selectedAreaName');
    if (nameInput) nameInput.value = '';

    showMessage('エリアを削除しました', 'success');
});
