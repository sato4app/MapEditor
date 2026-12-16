// 使用禁止施設（facility）の登録機能
// 通行止め・通行困難地点（closureEditor.js）と同じ使い方で、施設を地点（Point）として登録する。
// 統合GeoJSON（ポイント・ルート・スポット・エリア）とは別に、本モジュール内で
// facilityのFeatureを保持し、専用ファイルとして入出力する（fileIO.js）。
//
// 「追加・移動」中に近いスポットを一覧にし、選んだスポットに名称・位置を合わせ、備考に「id=<スポットID>」を書く。
// - 地図をクリック: クリックした位置に近いスポットを一覧にし、選んだスポットの位置に施設を追加する
//   （「スポットを選ばずにこの位置に追加」でクリックした位置にも追加できる）
// - 施設をドラッグして放す: 放した位置に近いスポットを一覧にし、選ぶとその施設をスポットに合わせる
// スポットを読み込んでいないときは一覧を出さず、クリックした位置にそのまま追加する。

import {
    MODES, FACILITY_STYLES, FACILITY_ICON_BOX, FACILITY_HIGHLIGHT_COLOR, FACILITY_KIND_LABELS,
    FACILITY_DEFAULT_KIND, FACILITY_NEAREST_SPOT_COUNT, FACILITY_SPOT_CANDIDATE_COLOR
} from './constants.js';
import { showMessage } from './message.js';
import { escapeHtml } from './popup.js';
import { getDateIso } from './stats.js';
import { fetchElevation } from './elevation.js';
import { normalizeId } from './routeEditor.js';

// 施設マーカーの重なり順。スポットと同じ位置に置くことが多いため、通常はスポットより上に出す。
// スポットの位置編集モードの間だけはスポットを掴めるよう、スポットの下に回す
const Z_INDEX_ABOVE_SPOTS = 1000;
const Z_INDEX_BELOW_SPOTS = -1000;

// facility編集の状態管理
export const state = {
    map: null,
    layer: null,             // マーカーを追加するレイヤー（geoJsonLayer）
    spotMarkerMap: null,     // スポットのFeature -> マーカー（追加・移動中はスポットのクリックも受け付ける）
    getLoadedData: null,     // 統合GeoJSON（スポットの検索に使う）
    features: [],            // facility Featureの配列（内部の正本）
    facilities: [],          // ドロップダウン用 { name, feature }
    markerMap: new Map(),    // feature -> marker
    selectedFeature: null,
    selectedMarker: null,
    isAddMoveMode: false,
    mapClickHandler: null,
    spotClickHandler: null,  // 追加・移動中のスポットマーカーのクリック
    markersAboveSpots: true, // 施設マーカーをスポットより上に出すか
    loadedVersion: ''        // 読み込んだファイルのversion（出力時に引き継ぐ）
};

// 近いスポットの一覧（追加・移動中に表示する）の状態
const spotPick = {
    active: false,           // 一覧を表示中
    target: null,            // スポットに合わせる施設のFeature（null: 選んだスポットの位置に新しく追加する）
    origin: null,            // 近さを測った位置（クリックした位置・ドラッグして放した位置）
    candidates: [],          // 近い順のスポット { name, id, latlng, distance }
    circles: [],             // 候補を地図上で囲む円（candidates と同じ順）
    layer: null              // 候補の円・クリックした位置を載せるレイヤー
};

// 初期化（app.jsから呼ぶ）。パネルのイベントもここで設定する
export function initFacilityEditor({ map, layer, spotMarkerMap, getLoadedData }) {
    state.map = map;
    state.layer = layer;
    state.spotMarkerMap = spotMarkerMap;
    state.getLoadedData = getLoadedData;
    spotPick.layer = L.layerGroup();

    setupPanelEvents();
}

// ===== データへのアクセス（ファイル入出力から使用） =====

// 内部に保持しているfacility Featureの配列
export function getFacilityFeatures() {
    return state.features;
}

// 区分別の件数（件数表示・出力ファイル名で使用）
// 区分は使用禁止・その他のいずれかに正規化済みのため、その他以外は使用禁止として数える
export function getFacilityCounts() {
    const counts = { prohibited: 0, other: 0, total: state.features.length };

    state.features.forEach(feature => {
        const kind = feature.properties && feature.properties.kind;
        if (kind === 'other') counts.other++;
        else counts.prohibited++;
    });

    return counts;
}

// 既存IDの集合（ID重複の検出・新規採番で使用）
export function getExistingFacilityIds() {
    return new Set(
        state.features
            .map(feature => feature.properties && feature.properties.id)
            .filter(Boolean)
    );
}

// 既存IDの一覧から次の一意なID（F-01形式）を生成
export function nextFacilityId(existingIds) {
    let maxNum = 0;

    existingIds.forEach(id => {
        const matched = /^F-(\d+)$/.exec(id);
        if (matched) {
            const num = parseInt(matched[1], 10);
            if (num > maxNum) maxNum = num;
        }
    });

    return `F-${String(maxNum + 1).padStart(2, '0')}`;
}

// updatedAtを本日の日付に更新（追加・移動・属性編集で呼ぶ）
function touchUpdatedAt(feature) {
    if (feature && feature.properties) {
        feature.properties.updatedAt = getDateIso();
    }
}

// 読み込んだFeatureを内部データへ追加し、マーカーを生成する（fileIO.jsから呼ぶ）
export function addLoadedFacility(feature) {
    state.features.push(feature);
    createFacilityMarker(feature);
}

// ===== マーカーの描画 =====

// 角の丸い正方形に白の縁を付け、中に記号（×・!）を描く（s×s の領域）。
// 記号は通常は白。ハイライト中は地色がアクアになり白では見えないため黒で描く
function facilityShape(s, color, glyphName, glyphColor) {
    const edge = Math.max(1.5, s * 0.08);   // 外側の白の縁（地図の線から切り離すため）
    const radius = s * 0.2;
    const inner = s - edge * 2;
    const sw = Math.max(2, s * 0.13);       // 記号の線の太さ

    let glyph;
    if (glyphName === 'exclamation') {
        // 「!」はフォント差をなくすため文字ではなく棒と点で描く
        const c = s / 2;
        glyph = `<line x1="${c}" y1="${(s * 0.27).toFixed(1)}" x2="${c}" y2="${(s * 0.55).toFixed(1)}" stroke="${glyphColor}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" />`
            + `<circle cx="${c}" cy="${(s * 0.72).toFixed(1)}" r="${(sw * 0.6).toFixed(1)}" fill="${glyphColor}" />`;
    } else {
        const d = s * 0.3; // 「×」の端の位置（縁からの距離）
        glyph = `<path d="M${d.toFixed(1)},${d.toFixed(1)} L${(s - d).toFixed(1)},${(s - d).toFixed(1)} M${(s - d).toFixed(1)},${d.toFixed(1)} L${d.toFixed(1)},${(s - d).toFixed(1)}" stroke="${glyphColor}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" />`;
    }

    return `<rect x="0" y="0" width="${s}" height="${s}" rx="${radius.toFixed(1)}" fill="#ffffff" />`
        + `<rect x="${edge.toFixed(1)}" y="${edge.toFixed(1)}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${Math.max(0, radius - edge).toFixed(1)}" fill="${color}" />`
        + glyph;
}

// 区分（kind）に応じたマーカー形状のHTMLを生成
function facilityShapeHtml(kind, colorOverride) {
    const style = FACILITY_STYLES[kind] || FACILITY_STYLES[FACILITY_DEFAULT_KIND];
    const color = colorOverride || style.color;
    const glyphColor = colorOverride ? '#111827' : '#ffffff';
    const box = FACILITY_ICON_BOX;
    const size = style.size;
    const offset = (box - size) / 2; // 当たり領域の中央に形状を置く

    // 透明な背景矩形でアイコン全体をクリック・ドラッグの当たり領域にする
    const hitArea = `<rect x="0" y="0" width="${box}" height="${box}" fill="transparent" pointer-events="all" />`;

    return `<svg width="${box}" height="${box}" viewBox="0 0 ${box} ${box}" style="display: block;">`
        + hitArea + `<g transform="translate(${offset},${offset})">${facilityShape(size, color, style.glyph, glyphColor)}</g></svg>`;
}

// 区分（kind）に応じたマーカーアイコン（L.divIcon）を生成
function buildFacilityIcon(kind) {
    const box = FACILITY_ICON_BOX;

    return L.divIcon({
        className: 'facility-marker',
        html: facilityShapeHtml(kind),
        iconSize: [box, box],
        iconAnchor: [box / 2, box / 2]
    });
}

// マーカーの色・形状を更新（選択時のハイライト・既定色リセットで共通利用）
// setIconを使わずアイコン要素の中身を差し替え、ドラッグ状態を維持する
function applyFacilityColor(marker, colorOverride) {
    if (!marker || !marker.getElement) return;

    const element = marker.getElement();
    if (!element) return;

    const kind = marker.feature && marker.feature.properties && marker.feature.properties.kind;
    element.innerHTML = facilityShapeHtml(kind, colorOverride);
}

// ポップアップの内容を生成
function formatFacilityPopup(feature) {
    const props = feature.properties || {};
    const lines = [`<strong>${escapeHtml(props.name || props.id || '')}</strong>`];

    const kindLabel = FACILITY_KIND_LABELS[props.kind] || FACILITY_KIND_LABELS[FACILITY_DEFAULT_KIND];
    lines.push(escapeHtml(kindLabel));
    // 解除予定日（YYYY-MM-DD）。過ぎていれば注記する
    if (props.reopenDate) {
        const passed = props.reopenDate < getDateIso() ? '（予定日を過ぎています）' : '';
        lines.push(`解除予定: ${escapeHtml(props.reopenDate)}${passed}`);
    }
    if (props.note) lines.push(escapeHtml(props.note));
    if (props.updatedAt) lines.push(`更新日: ${escapeHtml(props.updatedAt)}`);

    return lines.join('<br>');
}

// マーカーのポップアップを最新の内容で更新
function updateFacilityPopup(feature) {
    const marker = state.markerMap.get(feature);
    if (marker) {
        marker.bindPopup(formatFacilityPopup(feature));
    }
}

// facilityマーカーを生成して地図に追加（追加処理・ファイル読み込みで共通利用）
function createFacilityMarker(feature) {
    if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) return null;

    const [lng, lat] = feature.geometry.coordinates;
    const kind = feature.properties && feature.properties.kind;

    const marker = L.marker([lat, lng], {
        draggable: true,
        icon: buildFacilityIcon(kind),
        zIndexOffset: state.markersAboveSpots ? Z_INDEX_ABOVE_SPOTS : Z_INDEX_BELOW_SPOTS
    });

    marker.bindPopup(formatFacilityPopup(feature));

    marker.on('click', function () {
        const currentMode = document.querySelector('input[name="mode"]:checked').value;
        if (currentMode !== MODES.FACILITY) return;

        selectFacilityFeature(feature);
    });

    marker.feature = feature;
    state.layer.addLayer(marker);

    // 既定はドラッグ無効。追加・移動モード中に生成された場合のみドラッグ可能にする
    if (marker.dragging) marker.dragging.disable();
    if (state.isAddMoveMode) {
        makeFacilityDraggable(marker, feature);
    }

    state.markerMap.set(feature, marker);
    return marker;
}

// 施設マーカーをスポットより上に出すか下に回すか（モード切り替え時に app.js から呼ぶ）
export function setFacilityMarkersAboveSpots(above) {
    state.markersAboveSpots = above;
    const offset = above ? Z_INDEX_ABOVE_SPOTS : Z_INDEX_BELOW_SPOTS;
    state.markerMap.forEach(marker => marker.setZIndexOffset(offset));
}

// ===== ドロップダウン・入力欄 =====

// 登録施設の一覧を内部データから作り直す
function extractFacilities() {
    state.facilities = state.features.map(feature => ({
        name: (feature.properties && feature.properties.name) || '名称未設定',
        feature: feature
    }));
}

// 登録施設ドロップダウン・件数表示の更新
export function updateFacilityDropdown() {
    extractFacilities();

    const counts = getFacilityCounts();

    const countDisplay = document.getElementById('facilityCountDisplay');
    if (countDisplay) countDisplay.value = counts.total;

    const breakdown = document.getElementById('facilityBreakdown');
    if (breakdown) {
        breakdown.textContent = `使用禁止 ${counts.prohibited} / その他 ${counts.other}`;
    }

    const facilitySelect = document.getElementById('facilitySelect');
    if (!facilitySelect) return;

    const previousSelection = facilitySelect.value;

    facilitySelect.innerHTML = '<option value="">選択してください</option>';
    state.facilities.forEach((facility, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = facility.name;
        facilitySelect.appendChild(option);
    });

    if (previousSelection) {
        facilitySelect.value = previousSelection;
    }
}

// 区分（kind）ラジオボタンの設定。nullを渡すとすべて未選択になる（施設を選択していない状態）
function setKindRadios(value) {
    document.querySelectorAll('input[name="facilityKind"]').forEach(radio => {
        radio.checked = (radio.value === value);
    });
}

// 入力欄（名称・備考・解除予定・区分）をクリア
function clearFacilityInputs() {
    ['selectedFacilityName', 'facilityNote', 'facilityReopenDate'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.value = '';
    });
    setKindRadios(null);
}

// ===== 選択・ハイライト =====

// 登録施設の選択時の処理（ドロップダウンのインデックスで指定。空文字は選択解除）
function highlightFacility(facilityIndex) {
    const previousMarker = state.selectedMarker;

    if (facilityIndex === '' || facilityIndex === null || facilityIndex === undefined) {
        if (previousMarker) applyFacilityColor(previousMarker, null);
        state.selectedFeature = null;
        state.selectedMarker = null;
        clearFacilityInputs();
        // 一覧の対象だった施設の選択を外したら、一覧を閉じる
        if (spotPick.active && spotPick.target) closeSpotList();
        return;
    }

    const facility = state.facilities[facilityIndex];
    if (!facility) return;

    const marker = state.markerMap.get(facility.feature);
    if (!marker) return;

    // 別の施設を選んだら、近いスポットの一覧（前の施設・クリックした位置のもの）は閉じる
    if (spotPick.active && spotPick.target !== facility.feature) closeSpotList();

    state.selectedFeature = facility.feature;
    state.selectedMarker = marker;

    if (previousMarker && previousMarker !== marker) {
        applyFacilityColor(previousMarker, null);
    }

    // 区分は使用禁止・その他のいずれかが選択される
    const props = facility.feature.properties || {};
    document.getElementById('selectedFacilityName').value = facility.name;
    document.getElementById('facilityNote').value = props.note || '';
    document.getElementById('facilityReopenDate').value = props.reopenDate || '';
    setKindRadios(props.kind === 'other' ? 'other' : FACILITY_DEFAULT_KIND);

    // ハイライト（アクア色）
    applyFacilityColor(marker, FACILITY_HIGHLIGHT_COLOR);

    if (state.isAddMoveMode) {
        // 追加・移動モード中は全施設がドラッグ可能。選択施設も確実に有効化しておく
        makeFacilityDraggable(marker, facility.feature);
    }
}

// Featureを指定して選択する（ドロップダウンの表示も合わせる）
function selectFacilityFeature(feature) {
    const index = state.facilities.findIndex(facility => facility.feature === feature);
    if (index === -1) return;

    document.getElementById('facilitySelect').value = index;
    highlightFacility(index);
}

// 名称・区分などを変えたあと、ドロップダウンと入力欄を選択を保ったまま作り直す
function refreshSelectedFacility() {
    const feature = state.selectedFeature;
    updateFacilityDropdown();
    if (feature) selectFacilityFeature(feature);
}

// 使用禁止施設の登録モードから離れるときの後始末（app.jsのモード切り替えから呼ぶ）
export function leaveFacilityMode() {
    exitAddMoveFacilityMode();

    if (state.selectedMarker) applyFacilityColor(state.selectedMarker, null);
    state.selectedFeature = null;
    state.selectedMarker = null;

    document.getElementById('facilitySelect').value = '';
    clearFacilityInputs();
}

// ===== 施設の追加・移動・削除 =====

// 施設の標高を国土地理院APIから取得し、座標の3番目の要素として付与する
async function applyElevation(feature) {
    if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) return;

    const [lng, lat] = feature.geometry.coordinates;
    const elevation = await fetchElevation(lat, lng);

    // 取得中に削除された施設には付与しない
    if (!state.features.includes(feature)) return;

    if (elevation != null) {
        // 取得中に位置が変わっている可能性があるため、最新の経度・緯度に標高を付与
        const coords = feature.geometry.coordinates;
        feature.geometry.coordinates = [coords[0], coords[1], elevation];
        touchUpdatedAt(feature);
        updateFacilityPopup(feature);
        showMessage(`標高を取得しました（${elevation}m）`, 'success');
    } else {
        showMessage('標高の取得に失敗しました', 'warning');
    }
}

// 新規施設の名称（施設{連番}。既存の名称と重ならない番号を使う）
function nextFacilityName() {
    let number = 1;
    while (state.facilities.some(facility => facility.name === `施設${number}`)) number++;
    return `施設${number}`;
}

// 新しい施設を追加して選択する。name・note を渡すとその値で作る（近いスポットの一覧から追加するとき）
async function addFacilityAt(latlng, { name, note } = {}) {
    const properties = {
        type: 'facility',
        id: nextFacilityId(getExistingFacilityIds()),
        name: name || nextFacilityName(),
        kind: FACILITY_DEFAULT_KIND
    };
    if (note) properties.note = note;
    properties.updatedAt = getDateIso();

    const newFeature = {
        type: 'Feature',
        properties,
        geometry: {
            type: 'Point',
            coordinates: [latlng.lng, latlng.lat]
        }
    };

    state.features.push(newFeature);
    createFacilityMarker(newFeature);
    updateFacilityDropdown();
    selectFacilityFeature(newFeature);

    // 標高を取得して座標に付与（非同期。上の同期処理が完了してから実行される）
    await applyElevation(newFeature);
}

// マーカーをドラッグ可能にする
function makeFacilityDraggable(marker, feature) {
    if (!marker) return;

    if (marker.getElement) {
        const element = marker.getElement();
        if (element) element.style.cursor = 'move';
    }

    // マーカーは draggable:true で生成済みのため dragging ハンドラは存在する。有効化のみ行う
    if (marker.dragging) marker.dragging.enable();

    // ドラッグハンドラはマーカーごとに1度だけ登録（モード再入時の二重登録を防ぐ）
    if (marker._facilityDragBound) return;
    marker._facilityDragBound = true;

    marker.on('drag', function () {
        const newLatLng = marker.getLatLng();
        feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];
    });

    marker.on('dragend', async function () {
        const newLatLng = marker.getLatLng();
        feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];
        touchUpdatedAt(feature);
        showMessage('施設の位置を更新しました', 'success');

        // 動かした施設を選択し、放した位置に近いスポットを一覧にする（選ぶとその施設をスポットに合わせる）
        selectFacilityFeature(feature);
        showSpotCandidates(newLatLng, feature);

        // 移動後の位置で標高を再取得して付与
        await applyElevation(feature);
    });
}

// 追加・移動モードを開始（全ての施設をドラッグ可能にし、地図クリックで近いスポットの一覧または追加）
function enterAddMoveFacilityMode() {
    state.isAddMoveMode = true;
    document.getElementById('addMoveFacilityBtn').classList.add('active');

    state.markerMap.forEach((marker, feature) => makeFacilityDraggable(marker, feature));
    state.map.getContainer().style.cursor = 'crosshair';

    // 地図クリック: スポットがあれば近いスポットを一覧にする（選ぶと追加）。無ければクリックした位置にそのまま追加する
    const handler = function (e) {
        if (!state.isAddMoveMode) return;
        if (showSpotCandidates(e.latlng, null)) return;

        addFacilityAt(e.latlng);
        showMessage('施設を追加しました', 'success');
    };

    state.mapClickHandler = handler;
    state.map.on('click', handler);

    // スポットのマーカーは地図へクリックを通さないため、マーカーのクリックも受け付ける
    state.spotClickHandler = function (e) {
        e.target.closePopup();
        showSpotCandidates(e.target.getLatLng(), null);
    };
    if (state.spotMarkerMap) {
        state.spotMarkerMap.forEach(marker => marker.on('click', state.spotClickHandler));
    }
}

// 追加・移動モードを解除（近いスポットの一覧も閉じる）
function exitAddMoveFacilityMode() {
    if (!state.isAddMoveMode) return;

    state.isAddMoveMode = false;
    document.getElementById('addMoveFacilityBtn').classList.remove('active');
    closeSpotList();

    if (state.mapClickHandler) {
        state.map.off('click', state.mapClickHandler);
        state.mapClickHandler = null;
    }
    if (state.spotClickHandler) {
        if (state.spotMarkerMap) {
            state.spotMarkerMap.forEach(marker => marker.off('click', state.spotClickHandler));
        }
        state.spotClickHandler = null;
    }

    state.markerMap.forEach(marker => {
        if (marker.dragging) marker.dragging.disable();
        const element = marker.getElement && marker.getElement();
        if (element) element.style.cursor = '';
    });
    state.map.getContainer().style.cursor = '';
}

// 選択中の施設を削除する
function deleteSelectedFacility() {
    if (!state.selectedFeature || !state.selectedMarker) return;

    // 削除直後に地図クリックで施設が増えないよう、追加・移動モードを解除しておく
    exitAddMoveFacilityMode();

    const featureToDelete = state.selectedFeature;
    const markerToDelete = state.selectedMarker;

    const index = state.features.indexOf(featureToDelete);
    if (index !== -1) state.features.splice(index, 1);

    // 地図からマーカーを削除
    if (state.layer.hasLayer(markerToDelete)) {
        state.layer.removeLayer(markerToDelete);
    }
    if (state.map.hasLayer(markerToDelete)) {
        state.map.removeLayer(markerToDelete);
    }
    state.markerMap.delete(featureToDelete);

    state.selectedFeature = null;
    state.selectedMarker = null;

    document.getElementById('facilitySelect').value = '';
    updateFacilityDropdown();
    clearFacilityInputs();
}

// ===== 近いスポットの一覧（追加・移動中） =====

// 文字列以外（数値のID等）も文字列にしてから空白を整える（改行はスペースにする）
function toSpotText(value) {
    return (value === undefined || value === null) ? '' : normalizeId(String(value));
}

// 統合GeoJSONのスポット一覧 { name, id, latlng }。IDが無いスポットは名称をIDとして使う
function getSpotEntries() {
    const data = state.getLoadedData && state.getLoadedData();
    if (!data || !Array.isArray(data.features)) return [];

    return data.features
        .filter(f => f && f.properties && f.properties.type === 'spot'
            && f.geometry && f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates))
        .map(f => {
            const name = toSpotText(f.properties.name);
            const id = toSpotText(f.properties.id) || name;
            const [lng, lat] = f.geometry.coordinates;
            return { name, id, latlng: L.latLng(lat, lng) };
        })
        .filter(spot => spot.id);
}

// 指定位置に近いスポットを近い順に返す
function findNearestSpots(latlng) {
    return getSpotEntries()
        .map(spot => ({ ...spot, distance: latlng.distanceTo(spot.latlng) }))
        .sort((a, b) => a.distance - b.distance)
        .slice(0, FACILITY_NEAREST_SPOT_COUNT);
}

// 距離の表示（1km未満はm、以上はkm）
function formatDistance(meters) {
    return meters < 1000 ? `${Math.round(meters)}m` : `${(meters / 1000).toFixed(1)}km`;
}

// 備考に「id=<スポットID>」を書く。既に書いてある id=（今あるスポットのID）は新しいIDに置き換え、
// それ以外の備考は残す（id= が無ければ先頭に書く）
function noteWithSpotId(note, spotId, knownSpotIds) {
    const entry = `id=${spotId}`;
    const current = (note || '').trim();
    if (!current) return entry;

    // 長いIDから探し、直後が末尾か空白のものだけを一致とする（「WC」と「WC2」の取り違えを防ぐ）
    const ids = [...new Set(knownSpotIds)].sort((a, b) => b.length - a.length);
    for (const id of ids) {
        const old = `id=${id}`;
        let from = 0;
        let index;
        while ((index = current.indexOf(old, from)) !== -1) {
            const next = current.charAt(index + old.length);
            if (next === '' || /\s/.test(next)) {
                return current.slice(0, index) + entry + current.slice(index + old.length);
            }
            from = index + 1;
        }
    }

    return `${entry} ${current}`;
}

// 指定位置に近いスポットを一覧にし、地図上で番号付きの円で囲む。
// target: スポットに合わせる施設（null なら選んだスポットの位置に新しく追加する）
// スポットが無いときは一覧を出さずに false を返す
function showSpotCandidates(latlng, target) {
    const candidates = findNearestSpots(latlng);
    if (candidates.length === 0) {
        closeSpotList();
        return false;
    }

    spotPick.active = true;
    spotPick.target = target;
    spotPick.origin = latlng;
    spotPick.candidates = candidates;
    spotPick.circles = [];
    spotPick.layer.clearLayers();
    if (!state.map.hasLayer(spotPick.layer)) spotPick.layer.addTo(state.map);

    // 施設を追加する場合は、クリックした位置も示す
    if (!target) {
        L.circleMarker(latlng, {
            radius: 5, color: '#333333', weight: 2, fillColor: '#ffffff', fillOpacity: 1,
            interactive: false
        }).addTo(spotPick.layer);
    }

    candidates.forEach((candidate, index) => {
        const circle = L.circleMarker(candidate.latlng, {
            radius: 12,
            color: FACILITY_SPOT_CANDIDATE_COLOR,
            weight: 3,
            fillOpacity: 0,
            bubblingMouseEvents: false // 地図クリック（位置の選び直し）にしない
        });
        circle.bindTooltip(String(index + 1), {
            permanent: true, direction: 'right', offset: [10, 0], className: 'facility-spot-rank-tooltip'
        });
        circle.on('click', () => applySpotCandidate(index));
        circle.on('mouseover', () => emphasizeSpotCandidate(index, true));
        circle.on('mouseout', () => emphasizeSpotCandidate(index, false));
        circle.addTo(spotPick.layer);
        spotPick.circles.push(circle);
    });

    renderSpotCandidates();
    return true;
}

// 一覧の行・地図上の円を強調する（マウスを乗せている間）
function emphasizeSpotCandidate(index, on) {
    const circle = spotPick.circles[index];
    if (circle) circle.setStyle({ weight: on ? 6 : 3 });

    const row = document.querySelector(`#facilitySpotCandidates [data-index="${index}"]`);
    if (row) row.classList.toggle('emphasized', on);
}

// 一覧の1行（ボタン）を作る
function createCandidateRow(rankHtml, bodyHtml, distanceText, onClick) {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'facility-spot-candidate';
    row.innerHTML = rankHtml
        + `<span class="facility-spot-body">${bodyHtml}</span>`
        + `<span class="facility-spot-distance">${distanceText}</span>`;
    row.addEventListener('click', onClick);
    return row;
}

// 近いスポットの一覧をパネルに表示する
function renderSpotCandidates() {
    const container = document.getElementById('facilitySpotCandidates');
    container.innerHTML = '';
    container.style.display = 'block';

    const target = spotPick.target;
    const title = document.createElement('div');
    title.className = 'facility-spot-subtitle';
    if (target) {
        const name = (target.properties && target.properties.name) || '施設';
        title.textContent = `「${name}」の近くのスポット`;
    } else {
        title.textContent = 'クリックした位置に近いスポット';
    }
    container.appendChild(title);

    spotPick.candidates.forEach((candidate, index) => {
        // IDが名称と同じときはIDを出さない
        const idLine = (candidate.id !== candidate.name)
            ? `<span class="facility-spot-id">id=${escapeHtml(candidate.id)}</span>` : '';
        const row = createCandidateRow(
            `<span class="facility-spot-rank">${index + 1}</span>`,
            `<span class="facility-spot-name">${escapeHtml(candidate.name || candidate.id)}</span>${idLine}`,
            formatDistance(candidate.distance),
            () => applySpotCandidate(index)
        );
        row.dataset.index = index;
        row.addEventListener('mouseenter', () => emphasizeSpotCandidate(index, true));
        row.addEventListener('mouseleave', () => emphasizeSpotCandidate(index, false));
        container.appendChild(row);
    });

    // スポットを選ばない選択肢（追加: クリックした位置に追加する / 移動: 放した位置のままにする）
    const skipRow = createCandidateRow(
        '<span class="facility-spot-rank facility-spot-rank-skip">－</span>',
        `<span class="facility-spot-name">${target ? 'スポットに合わせない（この位置のまま）' : 'スポットを選ばずにこの位置に追加'}</span>`,
        '',
        skipSpotCandidate
    );
    skipRow.classList.add('facility-spot-skip');
    container.appendChild(skipRow);

    const hint = document.createElement('div');
    hint.className = 'facility-spot-hint';
    hint.textContent = target
        ? 'スポットを選ぶと、名称と位置をスポットに合わせ、備考に「id=スポットID」を書きます'
        : 'スポットを選ぶと、スポットの位置に施設を追加し、名称をスポットに合わせ、備考に「id=スポットID」を書きます';
    container.appendChild(hint);
}

// 一覧（または地図上の円）で選んだスポットを反映する
async function applySpotCandidate(index) {
    const candidate = spotPick.candidates[index];
    if (!candidate) return;

    const target = spotPick.target;
    const knownSpotIds = getSpotEntries().map(spot => spot.id);
    closeSpotList();

    // 地図をクリックしていた場合は、スポットの位置に新しい施設を追加する
    if (!target) {
        showMessage(`スポット「${candidate.name || candidate.id}」の位置に施設を追加しました`, 'success');
        await addFacilityAt(candidate.latlng, { name: candidate.name, note: `id=${candidate.id}` });
        return;
    }

    // 動かした施設の名称・位置をスポットに合わせ、備考にスポットIDを書く
    const props = target.properties || (target.properties = {});
    if (candidate.name) props.name = candidate.name;
    props.note = noteWithSpotId(props.note, candidate.id, knownSpotIds);
    target.geometry.coordinates = [candidate.latlng.lng, candidate.latlng.lat];
    touchUpdatedAt(target);

    const marker = state.markerMap.get(target);
    if (marker) marker.setLatLng(candidate.latlng);

    refreshSelectedFacility();
    updateFacilityPopup(target);
    showMessage(`スポット「${candidate.name || candidate.id}」に合わせました`, 'success');

    // スポットの位置で標高を取り直す
    await applyElevation(target);
}

// スポットを選ばない（追加: クリックした位置に追加する / 移動: 放した位置のままにする）
async function skipSpotCandidate() {
    const { target, origin } = spotPick;
    closeSpotList();

    if (target) {
        showMessage('位置はそのままにしました', 'success');
        return;
    }

    showMessage('施設を追加しました', 'success');
    await addFacilityAt(origin);
}

// 近いスポットの一覧と地図上の円を片付ける
function closeSpotList() {
    if (!spotPick.active) return;

    spotPick.layer.clearLayers();
    if (state.map.hasLayer(spotPick.layer)) state.map.removeLayer(spotPick.layer);

    spotPick.active = false;
    spotPick.target = null;
    spotPick.origin = null;
    spotPick.candidates = [];
    spotPick.circles = [];

    const container = document.getElementById('facilitySpotCandidates');
    container.innerHTML = '';
    container.style.display = 'none';
}

// ===== パネルのイベント =====

// 解除予定日（reopenDate）の設定。空文字は未定としてプロパティごと削除する
function setFacilityReopenDate(value) {
    const feature = state.selectedFeature;
    if (!feature || !feature.properties) return;

    const currentDate = feature.properties.reopenDate || '';
    if (value === currentDate) return;

    if (value) feature.properties.reopenDate = value;
    else delete feature.properties.reopenDate;
    touchUpdatedAt(feature);
    updateFacilityPopup(feature);

    showMessage(value ? '解除予定を更新しました' : '解除予定を未定にしました', 'success');
}

function setupPanelEvents() {
    // 登録施設ドロップダウン
    document.getElementById('facilitySelect').addEventListener('change', function () {
        highlightFacility(this.value);
    });

    // 選択施設名のフォーカス離脱時の処理
    document.getElementById('selectedFacilityName').addEventListener('blur', function () {
        const newName = this.value.trim();

        const feature = state.selectedFeature;
        if (!feature || !newName) return;

        const currentName = (feature.properties && feature.properties.name) || '';
        if (newName === currentName) return;

        feature.properties.name = newName;
        touchUpdatedAt(feature);
        refreshSelectedFacility();
        updateFacilityPopup(feature);

        showMessage('施設名を更新しました', 'success');
    });

    // 備考（note）のフォーカス離脱時の処理
    document.getElementById('facilityNote').addEventListener('blur', function () {
        const feature = state.selectedFeature;
        if (!feature || !feature.properties) return;

        const newNote = this.value.trim();
        const currentNote = feature.properties.note || '';
        if (newNote === currentNote) return;

        if (newNote) feature.properties.note = newNote;
        else delete feature.properties.note;
        touchUpdatedAt(feature);
        updateFacilityPopup(feature);

        showMessage('備考を更新しました', 'success');
    });

    // 解除予定（date入力）の変更時の処理。日付が確定したとき・消去したときに発生する
    document.getElementById('facilityReopenDate').addEventListener('change', function () {
        setFacilityReopenDate(this.value);
    });

    // 「未定」ボタン: 解除予定を消去する
    document.getElementById('clearFacilityReopenDateBtn').addEventListener('click', function () {
        document.getElementById('facilityReopenDate').value = '';
        setFacilityReopenDate('');
    });

    // 区分（kind）ラジオボタン
    document.querySelectorAll('input[name="facilityKind"]').forEach(radio => {
        radio.addEventListener('change', function () {
            const feature = state.selectedFeature;
            if (!feature || !feature.properties) return;

            feature.properties.kind = this.value;
            touchUpdatedAt(feature);

            // 区分に応じてマーカーの形状を更新（選択中はハイライト色を維持）
            applyFacilityColor(state.selectedMarker, FACILITY_HIGHLIGHT_COLOR);
            refreshSelectedFacility();
            updateFacilityPopup(feature);

            showMessage('区分を更新しました', 'success');
        });
    });

    // 追加・移動ボタン
    document.getElementById('addMoveFacilityBtn').addEventListener('click', function () {
        if (state.isAddMoveMode) {
            exitAddMoveFacilityMode();
            showMessage('追加・移動モードを解除しました', 'success');
            return;
        }

        enterAddMoveFacilityMode();

        // スポットを読み込んでいれば、クリック・ドラッグした位置に近いスポットを一覧にする
        if (getSpotEntries().length > 0) {
            showMessage('地図をクリックすると、近いスポットを一覧にします。\n選んだスポットの位置に施設を追加します。\n施設はドラッグで移動でき、放した位置でもスポットを選べます。\nボタンをもう一度クリックで解除', 'success');
        } else {
            showMessage('施設をドラッグして移動できます。\n地図をクリックで新しい施設を追加できます。\n（スポットを読み込むと、近いスポットを一覧から選べます）\nボタンをもう一度クリックで解除', 'success');
        }
    });

    // 削除ボタン
    document.getElementById('deleteFacilityBtn').addEventListener('click', function () {
        const feature = state.selectedFeature;
        if (!feature) {
            showMessage('削除する施設を選択してください', 'warning');
            return;
        }

        const props = feature.properties || {};
        if (!confirm(`施設「${props.name || props.id || ''}」を削除しますか？`)) return;

        deleteSelectedFacility();
        showMessage('施設を削除しました', 'success');
    });
}
