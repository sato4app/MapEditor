// 通行止め・通行困難地点（closure）の登録機能
// 統合GeoJSON（ポイント・ルート・スポット・エリア）とは別に、本モジュール内で
// closureのFeatureを保持し、使用禁止施設（facilityEditor.js）と同じ1つのファイルで入出力する（fileIO.js）。
// 通行止め・通行困難地点は位置そのものが情報（スポットとは結び付けない）。

import {
    MODES, CLOSURE_STYLES, CLOSURE_ICON_BOX, CLOSURE_HIGHLIGHT_COLOR, CLOSURE_KIND_LABELS,
    CLOSURE_DEFAULT_KIND, CLOSURE_DEFAULT_REASON
} from './constants.js';
import { showMessage } from './message.js';
import { escapeHtml } from './popup.js';
import { getDateIso } from './stats.js';
import { fetchElevation } from './elevation.js';

// closure編集の状態管理
export const state = {
    map: null,
    layer: null,             // マーカーを追加するレイヤー（geoJsonLayer）
    features: [],            // closure Featureの配列（内部の正本）
    closures: [],            // ドロップダウン用 { name, feature }
    markerMap: new Map(),    // feature -> marker
    selectedFeature: null,
    selectedMarker: null,
    isAddMoveMode: false,
    mapClickHandler: null
};

// 地図とレイヤーを受け取って初期化（app.jsから呼ぶ）
export function initClosureEditor(map, layer) {
    state.map = map;
    state.layer = layer;
}

// ===== データへのアクセス（ファイル入出力から使用） =====

// 内部に保持しているclosure Featureの配列
export function getClosureFeatures() {
    return state.features;
}

// 区分別の件数（件数表示・出力ファイル名で使用）
// 区分は通行止め・通行困難のいずれかに正規化済みのため、通行困難以外は通行止めとして数える
export function getClosureCounts() {
    const counts = { closed: 0, difficult: 0, total: state.features.length };

    state.features.forEach(feature => {
        const kind = feature.properties && feature.properties.kind;
        if (kind === 'difficult') counts.difficult++;
        else counts.closed++;
    });

    return counts;
}

// 既存IDの集合（ID重複の検出・新規採番で使用）
export function getExistingClosureIds() {
    return new Set(
        state.features
            .map(feature => feature.properties && feature.properties.id)
            .filter(Boolean)
    );
}

// 既存IDの一覧から次の一意なID（C-01形式）を生成
export function nextClosureId(existingIds) {
    let maxNum = 0;

    existingIds.forEach(id => {
        const matched = /^C-(\d+)$/.exec(id);
        if (matched) {
            const num = parseInt(matched[1], 10);
            if (num > maxNum) maxNum = num;
        }
    });

    return `C-${String(maxNum + 1).padStart(2, '0')}`;
}

// updatedAtを本日の日付に更新（追加・移動・属性編集で呼ぶ）
export function touchUpdatedAt(feature) {
    if (feature && feature.properties) {
        feature.properties.updatedAt = getDateIso();
    }
}

// 読み込んだFeatureを内部データへ追加し、マーカーを生成する（fileIO.jsから呼ぶ）
export function addLoadedClosure(feature) {
    state.features.push(feature);
    createClosureMarker(feature);
}

// ===== マーカーの描画 =====

// 通行止め（🚷 風）の形状（s×s の領域に描く）。minoh-hiking と同じ描き方
// ISO 7010 P004「No thoroughfare」・道路標識「歩行者通行止め」風。白地に色の輪と斜線、
// 中に黒の歩く人。斜線は人の上に重ねる。人の形は 100 四方で設計して輪の内側に収める
function noThoroughfareShape(s, color) {
    const c = s / 2;
    const glyph = '#111827';
    const sw = Math.max(2, s * 0.13);          // 輪・斜線の太さ
    const rr = s / 2 - 1 - sw / 2;             // 輪の中心半径（外側 1px は白の縁）
    const ri = rr - sw / 2;                    // 輪の内側の半径
    const k = (ri * 1.7) / 100;
    const o = c - 50 * k;
    const q = (x, y) => `${(o + x * k).toFixed(2)},${(o + y * k).toFixed(2)}`;
    const body =
        `M${q(52, 31)} L${q(46, 60)} ` +
        `M${q(50, 36)} L${q(37, 50)} L${q(33, 62)} ` +
        `M${q(50, 36)} L${q(62, 47)} L${q(72, 51)} ` +
        `M${q(46, 60)} L${q(58, 76)} L${q(61, 93)} ` +
        `M${q(46, 60)} L${q(37, 78)} L${q(25, 89)}`;
    const d = ri * 0.74;
    return `<circle cx="${c}" cy="${c}" r="${(s / 2 - 0.5).toFixed(2)}" fill="#ffffff" />`
        + `<circle cx="${c}" cy="${c}" r="${rr.toFixed(2)}" fill="#ffffff" stroke="${color}" stroke-width="${sw.toFixed(2)}" />`
        + `<path d="${body}" fill="none" stroke="${glyph}" stroke-width="${(13 * k).toFixed(2)}" stroke-linecap="round" stroke-linejoin="round" />`
        + `<circle cx="${(o + 56 * k).toFixed(2)}" cy="${(o + 15 * k).toFixed(2)}" r="${(11 * k).toFixed(2)}" fill="${glyph}" />`
        + `<line x1="${(c - d).toFixed(2)}" y1="${(c - d).toFixed(2)}" x2="${(c + d).toFixed(2)}" y2="${(c + d).toFixed(2)}" stroke="${color}" stroke-width="${(sw * 0.9).toFixed(2)}" />`;
}

// 警戒（日本の道路標識の警戒標識風）の形状（s×s の領域に描く）。minoh-hiking と同じ描き方
// 色のひし形に黒枠と「!」、その外側にひし形に沿った白の縁（地図の黄色い線から切り離すため）。
// 白の縁は s×s の外へ約 ring px はみ出すため、CLOSURE_ICON_BOX はその分の余白を見込んでおく。
// 「!」はフォント差をなくすため文字ではなく棒と点で描く
function warningShape(s, color) {
    const c = s / 2;
    const glyph = '#111827';
    const sw = Math.max(1.5, s * 0.09);       // 黒枠の太さ
    const ring = Math.max(1.5, s * 0.1);      // 黒枠の外に見える白の縁の幅
    const inset = sw / 2 + 0.5;
    const p = (x, y) => `${x.toFixed(1)},${y.toFixed(1)}`;
    const pts = `${p(c, inset)} ${p(s - inset, c)} ${p(c, s - inset)} ${p(inset, c)}`;
    const w = Math.max(2, s * 0.11);
    return `<polygon points="${pts}" fill="#ffffff" stroke="#ffffff" stroke-width="${(sw + ring * 2).toFixed(1)}" stroke-linejoin="round" />`
        + `<polygon points="${pts}" fill="${color}" stroke="${glyph}" stroke-width="${sw.toFixed(1)}" stroke-linejoin="round" />`
        + `<rect x="${(c - w / 2).toFixed(1)}" y="${(s * 0.27).toFixed(1)}" width="${w.toFixed(1)}" height="${(s * 0.3).toFixed(1)}" rx="${(w / 2).toFixed(1)}" fill="${glyph}" />`
        + `<circle cx="${c}" cy="${(s * 0.7).toFixed(1)}" r="${(w * 0.55).toFixed(1)}" fill="${glyph}" />`;
}

// 区分（kind）に応じたマーカー形状のHTMLを生成
// closed: 通行止め（歩行者通行止め風）/ difficult: 警戒（ひし形）
function closureShapeHtml(kind, colorOverride) {
    const style = CLOSURE_STYLES[kind] || CLOSURE_STYLES[CLOSURE_DEFAULT_KIND];
    const color = colorOverride || style.color;
    const box = CLOSURE_ICON_BOX;
    const size = style.size;
    const offset = (box - size) / 2; // 当たり領域の中央に形状を置く

    // 透明な背景矩形でアイコン全体をクリック・ドラッグの当たり領域にする
    const hitArea = `<rect x="0" y="0" width="${box}" height="${box}" fill="transparent" pointer-events="all" />`;

    const shape = (style.shape === 'warning') ? warningShape(size, color) : noThoroughfareShape(size, color);

    return `<svg width="${box}" height="${box}" viewBox="0 0 ${box} ${box}" style="display: block;">`
        + hitArea + `<g transform="translate(${offset},${offset})">${shape}</g></svg>`;
}

// 区分（kind）に応じたマーカーアイコン（L.divIcon）を生成
function buildClosureIcon(kind) {
    const box = CLOSURE_ICON_BOX;

    return L.divIcon({
        className: 'closure-marker',
        html: closureShapeHtml(kind),
        iconSize: [box, box],
        iconAnchor: [box / 2, box / 2]
    });
}

// マーカーの色・形状を更新（選択時のハイライト・既定色リセットで共通利用）
// 区分に応じた形状を保ったままアイコン要素の中身を差し替える
// （setIconを使わずドラッグ状態を維持するため）
function applyClosureColor(marker, colorOverride) {
    if (!marker || !marker.getElement) return;

    const element = marker.getElement();
    if (!element) return;

    const kind = marker.feature && marker.feature.properties && marker.feature.properties.kind;
    element.innerHTML = closureShapeHtml(kind, colorOverride);
}

// 選択中マーカーのアイコンを現在の区分（kind）で再描画（ハイライト色を維持）
export function refreshSelectedClosureIcon() {
    if (state.selectedMarker) {
        applyClosureColor(state.selectedMarker, CLOSURE_HIGHLIGHT_COLOR);
    }
}

// ポップアップの内容を生成
function formatClosurePopup(feature) {
    const props = feature.properties || {};
    const lines = [`<strong>${escapeHtml(props.name || props.id || '')}</strong>`];
    if (props.englishName) lines.push(escapeHtml(props.englishName));

    const kindLabel = CLOSURE_KIND_LABELS[props.kind] || CLOSURE_KIND_LABELS[CLOSURE_DEFAULT_KIND];
    lines.push(escapeHtml(kindLabel));
    if (props.reason) lines.push(`理由: ${escapeHtml(props.reason)}`);
    // 解除予定日（YYYY-MM-DD）。過ぎていれば minoh-hiking と同じく注記する
    if (props.reopenDate) {
        const passed = props.reopenDate < getDateIso() ? '（予定日を過ぎています）' : '';
        lines.push(`解除予定: ${escapeHtml(props.reopenDate)}${passed}`);
    }
    if (props.note) lines.push(escapeHtml(props.note));
    if (props.updatedAt) lines.push(`更新日: ${escapeHtml(props.updatedAt)}`);

    return lines.join('<br>');
}

// closureマーカーを生成して地図に追加（追加処理・ファイル読み込みで共通利用）
function createClosureMarker(feature) {
    if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) return null;

    const [lng, lat] = feature.geometry.coordinates;
    const kind = feature.properties && feature.properties.kind;

    const marker = L.marker([lat, lng], {
        draggable: true,
        icon: buildClosureIcon(kind)
    });

    marker.bindPopup(formatClosurePopup(feature));

    marker.on('click', function () {
        const currentMode = document.querySelector('input[name="mode"]:checked').value;
        if (currentMode !== MODES.CLOSURE) return;

        const index = state.closures.findIndex(closure => closure.feature === feature);
        if (index !== -1) {
            document.getElementById('closureSelect').value = index;
            highlightClosure(index);
        }
    });

    marker.feature = feature;
    state.layer.addLayer(marker);

    // 既定はドラッグ無効。追加・移動モード中に生成された場合のみドラッグ可能にする
    if (marker.dragging) marker.dragging.disable();
    if (state.isAddMoveMode) {
        makeClosureDraggable(marker, feature);
    }

    state.markerMap.set(feature, marker);
    return marker;
}

// マーカーのポップアップを最新の内容で更新
export function updateClosurePopup(feature) {
    const marker = state.markerMap.get(feature);
    if (marker) {
        marker.bindPopup(formatClosurePopup(feature));
    }
}

// ===== ドロップダウン・入力欄 =====

// 登録地点一覧を内部データから作り直す
function extractClosures() {
    state.closures = state.features.map(feature => ({
        name: (feature.properties && feature.properties.name) || '名称未設定',
        feature: feature
    }));
}

// 登録地点ドロップダウン・件数表示の更新
export function updateClosureDropdown() {
    extractClosures();

    const counts = getClosureCounts();

    const countDisplay = document.getElementById('closureCountDisplay');
    if (countDisplay) countDisplay.value = counts.total;

    const breakdown = document.getElementById('closureBreakdown');
    if (breakdown) {
        breakdown.textContent = `通行止め ${counts.closed} / 通行困難 ${counts.difficult}`;
    }

    const closureSelect = document.getElementById('closureSelect');
    if (!closureSelect) return;

    const previousSelection = closureSelect.value;

    closureSelect.innerHTML = '<option value="">選択してください</option>';
    state.closures.forEach((closure, index) => {
        const option = document.createElement('option');
        option.value = index;
        option.textContent = closure.name;
        closureSelect.appendChild(option);
    });

    if (previousSelection) {
        closureSelect.value = previousSelection;
    }
}

// 区分（kind）ラジオボタンの設定。nullを渡すとすべて未選択になる（地点を選択していない状態）
function setKindRadios(value) {
    document.querySelectorAll('input[name="closureKind"]').forEach(radio => {
        radio.checked = (radio.value === value);
    });
}

// 登録理由（reason）ラジオボタンの設定。空文字は「その他」、nullはすべて未選択
function setReasonRadios(value) {
    document.querySelectorAll('input[name="closureReason"]').forEach(radio => {
        radio.checked = (radio.value === value);
    });
}

// 入力欄（名称・英語名・備考・解除予定・各ラジオ）をクリア
export function clearClosureInputs() {
    const nameInput = document.getElementById('selectedClosureName');
    if (nameInput) nameInput.value = '';

    const englishNameInput = document.getElementById('closureEnglishName');
    if (englishNameInput) englishNameInput.value = '';

    const noteInput = document.getElementById('closureNote');
    if (noteInput) noteInput.value = '';

    const reopenInput = document.getElementById('closureReopenDate');
    if (reopenInput) reopenInput.value = '';

    setKindRadios(null);
    setReasonRadios(null);
}

// ===== 選択・ハイライト =====

// 登録地点選択時の処理
export function highlightClosure(closureIndex) {
    const previousMarker = state.selectedMarker;

    if (closureIndex === '' || closureIndex === null || closureIndex === undefined) {
        if (previousMarker) applyClosureColor(previousMarker, null);
        state.selectedFeature = null;
        state.selectedMarker = null;
        clearClosureInputs();
        return;
    }

    const closure = state.closures[closureIndex];
    if (!closure) return;

    const marker = state.markerMap.get(closure.feature);
    if (!marker) return;

    state.selectedFeature = closure.feature;
    state.selectedMarker = marker;

    if (previousMarker && previousMarker !== marker) {
        applyClosureColor(previousMarker, null);
    }

    // 区分は通行止め・通行困難のいずれか、登録理由は空文字なら「その他」が選択される
    const props = closure.feature.properties || {};
    document.getElementById('selectedClosureName').value = closure.name;
    document.getElementById('closureEnglishName').value = props.englishName || '';
    document.getElementById('closureNote').value = props.note || '';
    document.getElementById('closureReopenDate').value = props.reopenDate || '';
    setKindRadios(props.kind === 'difficult' ? 'difficult' : CLOSURE_DEFAULT_KIND);
    setReasonRadios(props.reason || '');

    // ハイライト（アクア色）
    applyClosureColor(marker, CLOSURE_HIGHLIGHT_COLOR);

    if (state.isAddMoveMode) {
        // 追加・移動モード中は全地点がドラッグ可能。選択地点も確実に有効化しておく
        makeClosureDraggable(marker, closure.feature);
    }
}

// ハイライトのリセット（モード切り替え時に呼ぶ）
export function resetClosureHighlight() {
    if (!state.selectedMarker) return;

    applyClosureColor(state.selectedMarker, null);

    state.selectedFeature = null;
    state.selectedMarker = null;
}

// ===== 地点の追加・移動・削除 =====

// 地点の標高を国土地理院APIから取得し、座標の3番目の要素として付与する
async function applyElevation(feature) {
    if (!feature || !feature.geometry || !Array.isArray(feature.geometry.coordinates)) return;

    const [lng, lat] = feature.geometry.coordinates;
    const elevation = await fetchElevation(lat, lng);

    if (elevation != null) {
        // 取得中に位置が変わっている可能性があるため、最新の経度・緯度に標高を付与
        const coords = feature.geometry.coordinates;
        feature.geometry.coordinates = [coords[0], coords[1], elevation];
        touchUpdatedAt(feature);
        updateClosurePopup(feature);
        showMessage(`標高を取得しました（${elevation}m）`, 'success');
    } else {
        showMessage('標高の取得に失敗しました', 'warning');
    }
}

// 新しい登録地点を追加
async function addClosureAt(latlng) {
    let closureNumber = 1;
    let newName = '';
    let nameExists = true;

    while (nameExists) {
        newName = `地点${closureNumber}`;
        nameExists = state.closures.some(closure => closure.name === newName);
        if (nameExists) closureNumber++;
    }

    const newFeature = {
        type: 'Feature',
        properties: {
            type: 'closure',
            id: nextClosureId(getExistingClosureIds()),
            name: newName,
            kind: CLOSURE_DEFAULT_KIND,
            reason: CLOSURE_DEFAULT_REASON,
            updatedAt: getDateIso()
        },
        geometry: {
            type: 'Point',
            coordinates: [latlng.lng, latlng.lat]
        }
    };

    state.features.push(newFeature);
    createClosureMarker(newFeature);
    updateClosureDropdown();

    const index = state.closures.findIndex(closure => closure.feature === newFeature);
    if (index !== -1) {
        document.getElementById('closureSelect').value = index;
        highlightClosure(index);
    }

    // 標高を取得して座標に付与（非同期。上の同期処理が完了してから実行される）
    await applyElevation(newFeature);
}

// マーカーをドラッグ可能にする
function makeClosureDraggable(marker, feature) {
    if (!marker) return;

    if (marker.getElement) {
        const element = marker.getElement();
        if (element) element.style.cursor = 'move';
    }

    // マーカーは draggable:true で生成済みのため dragging ハンドラは存在する。有効化のみ行う
    if (marker.dragging) marker.dragging.enable();

    // ドラッグハンドラはマーカーごとに1度だけ登録（モード再入時の二重登録を防ぐ）
    if (marker._closureDragBound) return;
    marker._closureDragBound = true;

    marker.on('drag', function () {
        const newLatLng = marker.getLatLng();
        if (feature.geometry) {
            feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];
        }
    });

    marker.on('dragend', async function () {
        const newLatLng = marker.getLatLng();
        if (feature.geometry) {
            feature.geometry.coordinates = [newLatLng.lng, newLatLng.lat];
        }
        touchUpdatedAt(feature);
        showMessage('登録地点の位置を更新しました', 'success');

        // 移動後の位置で標高を再取得して付与
        await applyElevation(feature);
    });
}

// 追加・移動モード中、全ての登録地点マーカーをドラッグ可能にする
// （任意の地点を直接掴んで移動できるようにする）
function enableAllClosureDragging() {
    state.markerMap.forEach((marker, feature) => makeClosureDraggable(marker, feature));
}

// 全ての登録地点マーカーのドラッグを無効化する
function disableAllClosureDragging() {
    state.markerMap.forEach(marker => {
        if (marker.dragging) marker.dragging.disable();
        const element = marker.getElement && marker.getElement();
        if (element) element.style.cursor = '';
    });
}

// 追加・移動モードを開始
export function enterAddMoveClosureMode() {
    state.isAddMoveMode = true;

    const addMoveBtn = document.getElementById('addMoveClosureBtn');
    if (addMoveBtn) addMoveBtn.classList.add('active');

    // 全ての登録地点をドラッグ可能にする
    enableAllClosureDragging();

    // カーソルを十字に変更
    state.map.getContainer().style.cursor = 'crosshair';

    // 地図クリックイベントを設定（地点追加用）
    const handler = function (e) {
        if (!state.isAddMoveMode) return;

        addClosureAt(e.latlng);
        showMessage('地点を追加しました', 'success');
    };

    state.mapClickHandler = handler;
    state.map.on('click', handler);
}

// 追加・移動モードを解除
export function exitAddMoveClosureMode() {
    if (!state.isAddMoveMode) return;

    state.isAddMoveMode = false;

    const addMoveBtn = document.getElementById('addMoveClosureBtn');
    if (addMoveBtn) addMoveBtn.classList.remove('active');

    if (state.mapClickHandler) {
        state.map.off('click', state.mapClickHandler);
        state.mapClickHandler = null;
    }

    disableAllClosureDragging();
    state.map.getContainer().style.cursor = '';
}

// 選択中の地点を削除する
export function deleteSelectedClosure() {
    if (!state.selectedFeature || !state.selectedMarker) return;

    // 削除直後に地図クリックで地点が増えないよう、追加・移動モードを解除しておく
    exitAddMoveClosureMode();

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

    document.getElementById('closureSelect').value = '';
    updateClosureDropdown();
    clearClosureInputs();
}
