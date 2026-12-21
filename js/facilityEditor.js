// 使用禁止施設（facility）の登録機能
// 統合GeoJSON（ポイント・ルート・スポット・エリア）とは別に、本モジュール内で
// facilityのFeatureを保持し、通行止め・通行困難地点（closureEditor.js）と同じ1つのファイルで入出力する（fileIO.js）。
//
// 通行止め地点は位置そのものが情報だが、使用禁止施設はスポットが基点。
// 施設はスポットID（spotId）でスポットを参照し、名称・英語名・位置はスポットに合わせる（どれも直接は編集しない）。
// - 地図をクリック: クリックした位置に近いスポットを一覧にし、選んだスポットの位置に施設を追加する
// - 施設をドラッグして放す: 放した位置に近いスポットを一覧にし、選ぶとその施設をスポットに合わせる
//   （キャンセル・一覧を閉じたときは元の位置に戻す）
// - スポットとの照合（syncFacilitiesToSpots）: スポットの位置から1m以上ずれていれば施設をスポットの位置へ動かし、
//   名称・英語名もスポットに合わせる。ファイルの読み込み・スポットの移動・出力のときに行う
// スポットを読み込んでいないときは「追加・移動」を始めない（スポットの無い施設は登録しない）。
// 前回のファイル（登録地点・使用禁止施設）を読み込んでいないときは、「追加・移動」を始める前に確かめる（fileIO.js）。

import {
    MODES, FACILITY_STYLES, FACILITY_ICON_BOX, FACILITY_HIGHLIGHT_COLOR, FACILITY_KIND_LABELS,
    FACILITY_DEFAULT_KIND, FACILITY_NEAREST_SPOT_COUNT, FACILITY_SPOT_CANDIDATE_COLOR,
    FACILITY_SPOT_SYNC_TOLERANCE_M, RESTRICTION_DATE_LABELS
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
    confirmAddStart: null,   // 「追加・移動」を始めてよいかを確かめる（前回のファイルを読み込んだか。false なら始めない）
    features: [],            // facility Featureの配列（内部の正本）
    facilities: [],          // ドロップダウン用 { name, feature }
    markerMap: new Map(),    // feature -> marker
    selectedFeature: null,
    selectedMarker: null,
    isAddMoveMode: false,
    mapClickHandler: null,
    spotClickHandler: null,  // 追加・移動中のスポットマーカーのクリック
    markersAboveSpots: true  // 施設マーカーをスポットより上に出すか
};

// 近いスポットの一覧（追加・移動中に表示する）の状態
const spotPick = {
    active: false,           // 一覧を表示中
    target: null,            // スポットに合わせる施設のFeature（null: 選んだスポットの位置に新しく追加する）
    revertCoords: null,      // target をドラッグする前の座標（スポットを選ばずに一覧を閉じたら戻す）
    candidates: [],          // 近い順のスポット { name, id, latlng, coordinates, distance }
    circles: [],             // 候補を地図上で囲む円（candidates と同じ順）
    layer: null              // 候補の円・クリックした位置を載せるレイヤー
};

// 初期化（app.jsから呼ぶ）。パネルのイベントもここで設定する
export function initFacilityEditor({ map, layer, spotMarkerMap, getLoadedData, confirmAddStart }) {
    state.map = map;
    state.layer = layer;
    state.spotMarkerMap = spotMarkerMap;
    state.getLoadedData = getLoadedData;
    state.confirmAddStart = confirmAddStart || null;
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

// 角の丸い正方形に白の縁を付け、中に記号（鍵・!）を描く（s×s の領域）。
// 記号の色は区分ごとの glyphColor（黄の地の使用禁止は黒、橙の地のその他は白）。
// ハイライト中は地色がアクアになり白では見えないため黒で描く。
// MapPublisher の施設マーカー（render.js）と同じ形にしてある
function facilityShape(s, color, glyphName, glyphColor) {
    const edge = Math.max(1.5, s * 0.08);   // 外側の白の縁（地図の線から切り離すため）
    const radius = s * 0.2;
    const inner = s - edge * 2;
    const sw = Math.max(2, s * 0.13);       // 記号の線の太さ
    const c = s / 2;
    const f = (v) => v.toFixed(1);

    let glyph;
    if (glyphName === 'exclamation') {
        // 「!」はフォント差をなくすため文字ではなく棒と点で描く
        glyph = `<line x1="${c}" y1="${f(s * 0.27)}" x2="${c}" y2="${f(s * 0.55)}" stroke="${glyphColor}" stroke-width="${f(sw)}" stroke-linecap="round" />`
            + `<circle cx="${c}" cy="${f(s * 0.72)}" r="${f(sw * 0.6)}" fill="${glyphColor}" />`;
    } else {
        // 鍵（南京錠、閉鎖の意味）: 上の半円のつる＋下の胴、胴には地の色で鍵穴を抜く
        const ar = s * 0.15;                       // つるの半径（左右の脚の間隔の半分）
        const arcY = s * 0.38;                     // つるの半円の中心の高さ
        const bodyTop = s * 0.47;
        const bodyH = s * 0.32;
        const bodyW = s * 0.46;
        const shackleW = Math.max(1.5, s * 0.09);  // つるの線の太さ
        const shackle = `M${f(c - ar)},${f(bodyTop + 0.5)} L${f(c - ar)},${f(arcY)} `
            + `A${f(ar)},${f(ar)} 0 0 1 ${f(c + ar)},${f(arcY)} L${f(c + ar)},${f(bodyTop + 0.5)}`;
        const holeR = Math.max(0.9, s * 0.05);
        glyph = `<path d="${shackle}" fill="none" stroke="${glyphColor}" stroke-width="${f(shackleW)}" />`
            + `<rect x="${f(c - bodyW / 2)}" y="${f(bodyTop)}" width="${f(bodyW)}" height="${f(bodyH)}" rx="${f(s * 0.06)}" fill="${glyphColor}" />`
            + `<circle cx="${c}" cy="${f(bodyTop + bodyH * 0.4)}" r="${f(holeR)}" fill="${color}" />`
            + `<rect x="${f(c - holeR * 0.5)}" y="${f(bodyTop + bodyH * 0.4)}" width="${f(holeR)}" height="${f(bodyH * 0.35)}" fill="${color}" />`;
    }

    return `<rect x="0" y="0" width="${s}" height="${s}" rx="${radius.toFixed(1)}" fill="#ffffff" />`
        + `<rect x="${edge.toFixed(1)}" y="${edge.toFixed(1)}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${Math.max(0, radius - edge).toFixed(1)}" fill="${color}" />`
        + glyph;
}

// 区分（kind）に応じたマーカー形状のHTMLを生成
function facilityShapeHtml(kind, colorOverride) {
    const style = FACILITY_STYLES[kind] || FACILITY_STYLES[FACILITY_DEFAULT_KIND];
    const color = colorOverride || style.color;
    const glyphColor = colorOverride ? '#111827' : (style.glyphColor || '#ffffff');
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
    if (props.englishName) lines.push(escapeHtml(props.englishName));

    const kindLabel = FACILITY_KIND_LABELS[props.kind] || FACILITY_KIND_LABELS[FACILITY_DEFAULT_KIND];
    lines.push(escapeHtml(kindLabel));
    // 規制開始日・解除予定日（YYYY-MM-DD）。解除予定日を過ぎていれば注記する
    if (props.startDate) lines.push(`規制開始: ${escapeHtml(props.startDate)}`);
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

// 入力欄（名称・英語名・スポットID・備考・規制開始・解除予定・区分）をクリア
function clearFacilityInputs() {
    ['selectedFacilityName', 'facilityEnglishName', 'facilitySpotId', 'facilityNote', 'facilityStartDate', 'facilityReopenDate'].forEach(id => {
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
    document.getElementById('facilityEnglishName').value = props.englishName || '';
    document.getElementById('facilitySpotId').value = props.spotId || '';
    document.getElementById('facilityNote').value = props.note || '';
    document.getElementById('facilityStartDate').value = props.startDate || '';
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

// 施設の標高を国土地理院APIから取得し、座標の3番目の要素として付与する（quiet: 結果のメッセージを出さない）
async function applyElevation(feature, { quiet = false } = {}) {
    if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) return;

    const [lng, lat] = feature.geometry.coordinates;
    const elevation = await fetchElevation(lat, lng);

    // 取得中に削除された施設には付与しない
    if (!state.features.includes(feature)) return;

    // 取得中に位置が変わった（別のスポットに合わせた・元の位置に戻した）ときは、取得した標高を使わない
    const coords = feature.geometry.coordinates;
    if (coords[0] !== lng || coords[1] !== lat) return;

    if (elevation != null) {
        feature.geometry.coordinates = [lng, lat, elevation];
        touchUpdatedAt(feature);
        updateFacilityPopup(feature);
        if (!quiet) showMessage(`標高を取得しました（${elevation}m）`, 'success');
    } else if (!quiet) {
        showMessage('標高の取得に失敗しました', 'warning');
    }
}

// スポットの座標（標高があれば標高も）を、施設の座標として新しい配列で返す
function spotCoordinates(spot) {
    const [lng, lat, ele] = spot.coordinates;
    return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
}

// 施設をスポットの位置に置く（座標とマーカー）。スポットに標高が無ければ true（標高を取り直す）を返す
function placeFacilityAtSpot(feature, spot) {
    feature.geometry.coordinates = spotCoordinates(spot);

    const marker = state.markerMap.get(feature);
    if (marker) marker.setLatLng(spot.latlng);

    return feature.geometry.coordinates.length < 3;
}

// 施設を指定の座標へ戻す（ドラッグして放したあと、スポットを選ばなかったとき）
function restoreFacilityPosition(feature, coords) {
    if (!state.features.includes(feature) || !Array.isArray(coords)) return;

    feature.geometry.coordinates = coords.slice();

    const marker = state.markerMap.get(feature);
    if (marker) marker.setLatLng([coords[1], coords[0]]);
}

// 選んだスポットの位置に新しい施設を追加して選択する（名称・英語名・スポットIDはスポットのもの）
async function addFacilityAtSpot(spot) {
    const newFeature = {
        type: 'Feature',
        properties: {
            type: 'facility',
            id: nextFacilityId(getExistingFacilityIds()),
            name: spot.name || spot.id,
            ...(spot.englishName ? { englishName: spot.englishName } : {}),
            spotId: spot.id,
            kind: FACILITY_DEFAULT_KIND,
            updatedAt: getDateIso()
        },
        geometry: {
            type: 'Point',
            coordinates: spotCoordinates(spot)
        }
    };

    state.features.push(newFeature);
    createFacilityMarker(newFeature);
    updateFacilityDropdown();
    selectFacilityFeature(newFeature);

    // スポットに標高が無ければ国土地理院APIから取得して付与（非同期。上の同期処理が完了してから実行される）
    if (newFeature.geometry.coordinates.length < 3) await applyElevation(newFeature);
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

    marker.on('dragstart', function () {
        // 別の施設・追加の一覧が開いていれば閉じる（ドラッグしただけの施設は元の位置に戻る）
        if (spotPick.active && spotPick.target !== feature) closeSpotList();

        // ドラッグ前の位置（スポットを選ばずに一覧を閉じたら戻す）。
        // 一覧を開いたまま同じ施設を続けて動かしたときは、最初に動かす前の位置を保つ
        marker._facilityOrigin = (spotPick.active && spotPick.target === feature)
            ? spotPick.revertCoords
            : feature.geometry.coordinates.slice();
    });

    marker.on('drag', function () {
        const newLatLng = marker.getLatLng();
        feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];
    });

    marker.on('dragend', function () {
        const newLatLng = marker.getLatLng();
        feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];

        // 動かした施設を選択し、放した位置に近いスポットを一覧にする（選ぶとその施設をスポットに合わせる）。
        // 施設はスポットの位置にしか置かないため、スポットが無ければ元の位置に戻す
        selectFacilityFeature(feature);
        if (!showSpotCandidates(newLatLng, feature, marker._facilityOrigin)) {
            restoreFacilityPosition(feature, marker._facilityOrigin);
            showMessage('スポットが見つからないため、施設を元の位置に戻しました', 'warning');
        }
    });
}

// 追加・移動モードを開始（全ての施設をドラッグ可能にし、地図クリックで近いスポットの一覧を出す）
function enterAddMoveFacilityMode() {
    state.isAddMoveMode = true;
    document.getElementById('addMoveFacilityBtn').classList.add('active');

    state.markerMap.forEach((marker, feature) => makeFacilityDraggable(marker, feature));
    state.map.getContainer().style.cursor = 'crosshair';

    // 地図クリック: クリックした位置に近いスポットを一覧にする（選ぶとスポットの位置に追加する）
    const handler = function (e) {
        if (!state.isAddMoveMode) return;
        if (!showSpotCandidates(e.latlng, null)) {
            showMessage('スポットが見つかりません。統合GeoJSON（スポット）を読み込んでください', 'warning');
        }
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

// 追加・移動モードを解除（近いスポットの一覧も閉じる。ドラッグしただけの施設は元の位置に戻る）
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

// ===== スポットの参照 =====

// 文字列以外（数値のID等）も文字列にしてから空白を整える（改行はスペースにする）
function toSpotText(value) {
    return (value === undefined || value === null) ? '' : normalizeId(String(value));
}

// 読み込んだ施設のスポットIDを、スポットのIDと比べられる形に整える（fileIO.jsから呼ぶ）。空なら項目ごと除く
export function normalizeFacilitySpotId(props) {
    const spotId = toSpotText(props.spotId);
    if (spotId) props.spotId = spotId;
    else delete props.spotId;
}

// 統合GeoJSONのスポット一覧 { name, englishName, id, latlng, coordinates }。englishName は無ければ空文字。
// スポットIDは読み込み時・追加時に spot + 3桁 で振る（spotEditor.js）。念のため、IDが無ければ名称をIDとして使う
function getSpotEntries() {
    const data = state.getLoadedData && state.getLoadedData();
    if (!data || !Array.isArray(data.features)) return [];

    return data.features
        .filter(f => f && f.properties && f.properties.type === 'spot'
            && f.geometry && f.geometry.type === 'Point' && Array.isArray(f.geometry.coordinates))
        .map(f => {
            const name = toSpotText(f.properties.name);
            const englishName = toSpotText(f.properties.englishName);
            const id = toSpotText(f.properties.id) || name;
            const [lng, lat] = f.geometry.coordinates;
            return { name, englishName, id, latlng: L.latLng(lat, lng), coordinates: f.geometry.coordinates };
        })
        .filter(spot => spot.id);
}

// ===== スポットとの照合（位置・名称をスポットに合わせる） =====

// スポットIDのスポットを探す。同じIDのスポットが複数あれば、施設に最も近いものを使う
function findFacilitySpot(feature, spots) {
    const spotId = feature.properties && feature.properties.spotId;
    if (!spotId) return null;

    const matched = spots.filter(spot => spot.id === spotId);
    if (matched.length <= 1) return matched[0] || null;

    const [lng, lat] = feature.geometry.coordinates;
    const here = L.latLng(lat, lng);
    return matched.reduce((best, spot) =>
        (here.distanceTo(spot.latlng) < here.distanceTo(best.latlng)) ? spot : best);
}

// 施設の英語名をスポットの英語名に合わせる。スポットに英語名が無ければ施設の英語名を消す。
// 変わったら true を返す
function applySpotEnglishName(props, spot) {
    const englishName = spot.englishName || '';
    if ((props.englishName || '') === englishName) return false;
    if (englishName) props.englishName = englishName;
    else delete props.englishName;
    return true;
}

// 施設をスポットIDのスポットに照合し、位置（1m以上のずれ）と名称・英語名をスポットに合わせる。
// ファイルの読み込み・スポットの移動・出力のときに呼ぶ（fileIO.js・app.js）。
// 戻り値: { checked: スポットを読み込んでいて照合したか,
//          moved: 位置を合わせた施設名, renamed: 名称・英語名を合わせた施設名, missing: スポットが見つからない施設名 }
export function syncFacilitiesToSpots() {
    const result = { checked: false, moved: [], renamed: [], missing: [] };
    if (state.features.length === 0) return result;

    const spots = getSpotEntries();
    if (spots.length === 0) return result;
    result.checked = true;

    const needElevation = [];

    state.features.forEach(feature => {
        const props = feature.properties || (feature.properties = {});
        const spot = findFacilitySpot(feature, spots);
        if (!spot) {
            result.missing.push(props.name || props.id || '名称未設定');
            return;
        }

        const spotName = spot.name || spot.id;
        let changed = false;

        const nameChanged = props.name !== spotName;
        if (nameChanged) props.name = spotName;
        // 英語名は名称と同じく、スポットの値に合わせる（スポットで英語名を変えた・消したときも追う）
        const englishNameChanged = applySpotEnglishName(props, spot);
        if (nameChanged || englishNameChanged) {
            result.renamed.push(spotName);
            changed = true;
        }

        const [lng, lat] = feature.geometry.coordinates;
        if (L.latLng(lat, lng).distanceTo(spot.latlng) >= FACILITY_SPOT_SYNC_TOLERANCE_M) {
            if (placeFacilityAtSpot(feature, spot)) needElevation.push(feature);
            result.moved.push(spotName);
            changed = true;
        }

        if (changed) {
            touchUpdatedAt(feature);
            updateFacilityPopup(feature);
        }
    });

    // 名称が変わった施設を選択中なら、ドロップダウンと入力欄を作り直す
    if (result.moved.length > 0 || result.renamed.length > 0) {
        refreshSelectedFacility();
    }

    // 標高の無いスポットに合わせた施設は、標高を取り直す（1件ずつ順に。メッセージは出さない）
    if (needElevation.length > 0) {
        (async () => {
            for (const feature of needElevation) await applyElevation(feature, { quiet: true });
        })();
    }

    return result;
}

// 照合の結果をメッセージの行にする（includeMissing: スポットが見つからない施設も書くか）
export function facilitySyncMessageLines(result, { includeMissing = true } = {}) {
    const lines = [];
    if (result.moved.length > 0) {
        lines.push(`使用禁止施設の位置をスポットに合わせました: ${result.moved.join('、')}`);
    }
    if (result.renamed.length > 0) {
        lines.push(`使用禁止施設の名称・英語名をスポットに合わせました: ${result.renamed.join('、')}`);
    }
    if (includeMissing && result.missing.length > 0) {
        lines.push(`スポットが見つからない使用禁止施設があります: ${result.missing.join('、')}`);
    }
    return lines;
}

// ===== 近いスポットの一覧（追加・移動中） =====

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

// 指定位置に近いスポットを一覧にし、地図上で番号付きの円で囲む。
// target: スポットに合わせる施設（null なら選んだスポットの位置に新しく追加する）
// revertCoords: target をドラッグする前の座標（スポットを選ばずに一覧を閉じたら戻す）
// スポットが無いときは一覧を出さずに false を返す
function showSpotCandidates(latlng, target, revertCoords = null) {
    // 別の施設・追加の一覧が開いていれば閉じる（同じ施設の一覧は開き直すだけで、戻す位置は保つ）
    if (spotPick.active && !(target && spotPick.target === target)) closeSpotList();

    const candidates = findNearestSpots(latlng);
    if (candidates.length === 0) {
        closeSpotList();
        return false;
    }

    spotPick.active = true;
    spotPick.target = target;
    spotPick.revertCoords = target ? revertCoords : null;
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

    // スポットを選ばない選択肢（施設はスポットの位置にしか置かないため、キャンセルのみ）
    const cancelRow = createCandidateRow(
        '<span class="facility-spot-rank facility-spot-rank-skip">－</span>',
        `<span class="facility-spot-name">${target ? 'キャンセル（元の位置に戻す）' : 'キャンセル（追加しない）'}</span>`,
        '',
        cancelSpotCandidate
    );
    cancelRow.classList.add('facility-spot-skip');
    container.appendChild(cancelRow);

    const hint = document.createElement('div');
    hint.className = 'facility-spot-hint';
    hint.textContent = target
        ? 'スポットを選ぶと、施設をスポットの位置へ移し、名称とスポットIDをスポットに合わせます'
        : 'スポットを選ぶと、スポットの位置に施設を追加します（名称とスポットIDはスポットのもの）';
    container.appendChild(hint);
}

// 一覧（または地図上の円）で選んだスポットを反映する
async function applySpotCandidate(index) {
    const candidate = spotPick.candidates[index];
    if (!candidate) return;

    const target = spotPick.target;
    // 一覧を閉じる（ドラッグした施設はいったん元の位置に戻り、下でスポットの位置へ置き直す）
    closeSpotList();

    // 地図をクリックしていた場合は、スポットの位置に新しい施設を追加する
    if (!target) {
        showMessage(`スポット「${candidate.name || candidate.id}」の位置に施設を追加しました`, 'success');
        await addFacilityAtSpot(candidate);
        return;
    }

    // 動かした施設の名称・英語名・スポットID・位置をスポットに合わせる
    const props = target.properties || (target.properties = {});
    props.name = candidate.name || candidate.id;
    applySpotEnglishName(props, candidate);
    props.spotId = candidate.id;
    const needsElevation = placeFacilityAtSpot(target, candidate);
    touchUpdatedAt(target);

    refreshSelectedFacility();
    updateFacilityPopup(target);
    showMessage(`スポット「${candidate.name || candidate.id}」に合わせました`, 'success');

    // スポットに標高が無ければ、スポットの位置で標高を取り直す
    if (needsElevation) await applyElevation(target);
}

// スポットを選ばずに一覧を閉じる（追加: 追加しない / ドラッグ: 施設を元の位置に戻す）
function cancelSpotCandidate() {
    const moved = !!spotPick.target;
    closeSpotList();
    showMessage(moved ? '施設を元の位置に戻しました' : '施設の追加をキャンセルしました', 'success');
}

// 近いスポットの一覧と地図上の円を片付ける。
// ドラッグして放しただけの施設（スポットを選んでいない）は元の位置に戻す
function closeSpotList() {
    if (!spotPick.active) return;

    if (spotPick.target && spotPick.revertCoords) {
        restoreFacilityPosition(spotPick.target, spotPick.revertCoords);
    }

    spotPick.layer.clearLayers();
    if (state.map.hasLayer(spotPick.layer)) state.map.removeLayer(spotPick.layer);

    spotPick.active = false;
    spotPick.target = null;
    spotPick.revertCoords = null;
    spotPick.candidates = [];
    spotPick.circles = [];

    const container = document.getElementById('facilitySpotCandidates');
    container.innerHTML = '';
    container.style.display = 'none';
}

// ===== パネルのイベント =====

// 規制開始日（startDate）・解除予定日（reopenDate）の設定。空文字は未定としてプロパティごと削除する
function setFacilityDate(key, value) {
    const feature = state.selectedFeature;
    if (!feature || !feature.properties) return;

    const props = feature.properties;
    if (value === (props[key] || '')) return;

    if (value) props[key] = value;
    else delete props[key];
    touchUpdatedAt(feature);
    updateFacilityPopup(feature);

    const label = RESTRICTION_DATE_LABELS[key];
    // 規制開始が解除予定より後になっていれば知らせる（入力した日付はそのまま保存する）
    if (props.startDate && props.reopenDate && props.startDate > props.reopenDate) {
        showMessage(`${label}を更新しました\n規制開始が解除予定より後の日付になっています`, 'warning');
        return;
    }
    showMessage(value ? `${label}を更新しました` : `${label}を未定にしました`, 'success');
}

function setupPanelEvents() {
    // 登録施設ドロップダウン
    document.getElementById('facilitySelect').addEventListener('change', function () {
        highlightFacility(this.value);
    });

    // 選択施設名・スポットIDは編集できない（スポットから決まる）。変えるときは「追加・移動」でスポットを選び直す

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

    // 規制開始・解除予定（date入力）の変更時の処理。日付が確定したとき・消去したときに発生する。
    // 「未定」ボタンは日付を消去する
    [
        { inputId: 'facilityStartDate', clearButtonId: 'clearFacilityStartDateBtn', key: 'startDate' },
        { inputId: 'facilityReopenDate', clearButtonId: 'clearFacilityReopenDateBtn', key: 'reopenDate' }
    ].forEach(({ inputId, clearButtonId, key }) => {
        const input = document.getElementById(inputId);
        input.addEventListener('change', () => setFacilityDate(key, input.value));
        document.getElementById(clearButtonId).addEventListener('click', () => {
            input.value = '';
            setFacilityDate(key, '');
        });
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
    document.getElementById('addMoveFacilityBtn').addEventListener('click', async function () {
        if (state.isAddMoveMode) {
            exitAddMoveFacilityMode();
            showMessage('追加・移動モードを解除しました', 'success');
            return;
        }

        // 使用禁止施設はスポットの位置にしか置かないため、スポットが無ければ始めない
        if (getSpotEntries().length === 0) {
            showMessage('使用禁止施設はスポットの位置に登録します。\n先に統合GeoJSON（スポット）を読み込んでください', 'warning');
            return;
        }

        // 前回のファイルを読み込んでいなければ、追加を始める前に確かめる（読み込まずに出力すると公開中の地点・施設が消えるため）
        if (state.confirmAddStart && !(await state.confirmAddStart())) return;

        enterAddMoveFacilityMode();
        showMessage('地図をクリックすると、近いスポットを一覧にします。\n選んだスポットの位置に施設を追加します。\n施設をドラッグして放すと、近いスポットから選び直せます（キャンセルで元の位置に戻ります）。\nボタンをもう一度クリックで解除', 'success');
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
