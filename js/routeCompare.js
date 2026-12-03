// ルートの置き換え（測り直したルートの取り込み）
//
// 比較用ファイル(GeoJSON)のルートを、ファイルごとに色分けして地図に表示する。
// ルートを選択すると、そのルートの候補（各ファイルの、開始・終了ポイントが同じルート）を一覧にし、
// 選んだ候補で中間点を丸ごと置き換える。置き換え前の中間点・名称は「元に戻す」で戻せる。
// 比較用データは loadedData に混ぜない（1ルートID=1本の前提を崩さないため）。
//
// 置き換えの決まり
// - 逆向きのID（route_B_to_A）も route_A_to_B の候補とする。置き換えるときは中間点の並びを逆にする。
//   今のデータに同じ向きのルートもあるときは、そちらの候補とする
// - 名称・英語名は値のある方を残す。両方に値があれば候補の値を使う
// - 今のデータに無いルートは候補にしない（ルートは追加しない）

import { showMessage } from './message.js';
import { popupHtml } from './popup.js';
import * as RouteEditor from './routeEditor.js';

// 比較用ファイルの色（読み込んだ順に使い、7ファイル目からは繰り返す）。
// 既存の表示（橙=ルート、赤=選択中のルート、緑=ポイントGPS、青=スポット、シアン=エリア）と見分けられる色
const FILE_COLORS = ['#8e44ad', '#e0218a', '#1f3a93', '#8b4513', '#008080', '#444444'];

// 置き換え前の中間点を結ぶ線（選択中のルートだけ表示）
const ORIGINAL_COLOR = '#888888';
const ORIGINAL_LINE_STYLE = { color: ORIGINAL_COLOR, weight: 3, opacity: 0.9, dashArray: '2 6' };

// 一覧の行にマウスを乗せている間の線のスタイル
const EMPHASIS_STYLE = { weight: 7, opacity: 1 };

const state = {
    files: [],              // 比較用ファイル { name, color, routes: [{ routeId, startId, endId, coords, name, englishName }] }
    matches: [],            // 今のデータのルートに対応した候補 { file, route, targetRouteId, reversed }
    lineByMatch: new Map(), // 候補 -> 地図上の線
    originals: new Map(),   // ルートID -> 最初に置き換える前の { coords, names }（元に戻す用）
    originalLine: null,     // 選択中のルートの置き換え前の線
    layer: null             // 候補の線を載せるレイヤー（ルートの位置編集モードの間だけ地図に表示）
};

let ctx = null; // { map, markerMap, geoJsonLayer, getLoadedData }

// 初期化（アプリ起動時に1回呼ぶ）
export function initRouteCompare({ map, markerMap, geoJsonLayer, getLoadedData }) {
    ctx = { map, markerMap, geoJsonLayer, getLoadedData };
    state.layer = L.layerGroup();

    document.getElementById('routeCompareInput').addEventListener('change', async function (e) {
        const files = Array.from(e.target.files);
        if (files.length === 0) return;
        try {
            await loadCompareFiles(files);
        } catch (error) {
            console.error('Route compare load error:', error);
            showMessage(`読み込みエラー: ${error.message}`, 'error');
        } finally {
            this.value = '';
        }
    });

    document.getElementById('clearRouteCompareBtn').addEventListener('click', clearCompareFiles);

    renderPanel();
}

// 候補の線を地図に表示する・隠す（ルートの位置編集モードの間だけ表示する）
export function setRouteCompareVisible(visible) {
    if (!ctx) return;
    const shown = ctx.map.hasLayer(state.layer);
    if (visible && !shown) {
        state.layer.addTo(ctx.map);
        applyLineStyles();
    } else if (!visible && shown) {
        ctx.map.removeLayer(state.layer);
    }
}

// 今のデータのルートが変わったとき（GeoJSONの読み込み・ルートのクリア）に、候補を対応付け直して表示し直す
export function refreshRouteCompare() {
    if (!ctx) return;

    // クリアなどで無くなったルートの置き換え前の記録は捨てる
    const routeIds = new Set(RouteEditor.state.allRoutes.map(r => r.routeId));
    [...state.originals.keys()].forEach(routeId => {
        if (!routeIds.has(routeId)) state.originals.delete(routeId);
    });

    redrawLines();
    updateRouteCompareSelection();
}

// 選択中のルートが変わったときに、線の強調と候補の一覧を更新する
export function updateRouteCompareSelection() {
    if (!ctx) return;
    drawOriginalLine();
    applyLineStyles();
    renderPanel();
}

// ========================================
// 比較用ファイルの読み込み
// ========================================

async function loadCompareFiles(files) {
    if (RouteEditor.state.allRoutes.length === 0) {
        showMessage('置き換えるルートがありません。先にファイル(GeoJSON)を読み込んでください。', 'warning');
        return;
    }

    const added = [];
    const skippedNames = []; // 読み込み済みのため読み込まなかったファイル
    const errors = [];
    for (const file of files) {
        if (state.files.some(f => f.name === file.name)) {
            skippedNames.push(file.name);
            continue;
        }
        try {
            const json = JSON.parse(await file.text());
            if (!json || !Array.isArray(json.features)) {
                throw new Error('有効なGeoJSONフォーマットではありません');
            }
            const routes = extractCandidateRoutes(json);
            if (routes.length === 0) {
                throw new Error('ルートがありません');
            }
            const entry = { name: file.name, color: FILE_COLORS[state.files.length % FILE_COLORS.length], routes };
            state.files.push(entry);
            added.push(entry);
        } catch (error) {
            errors.push(`読み込みエラー (${file.name}): ${error.message}`);
        }
    }

    if (added.length > 0) {
        refreshRouteCompare();
    }

    const lines = [];
    let type = 'success';
    if (added.length > 0) {
        const matchedRoutes = new Set(state.matches.filter(m => added.includes(m.file)).map(m => m.route));
        lines.push(`比較用ルートを読み込みました（${added.length}ファイル、候補${matchedRoutes.size}本）`);

        const unmatched = added.flatMap(file =>
            file.routes.filter(route => !matchedRoutes.has(route)).map(route => `${file.name}: ${route.routeId}`)
        );
        if (unmatched.length > 0) {
            lines.push(`今のデータに無いルート${unmatched.length}本は候補にしません（一覧はコンソールに出力）`);
            console.warn('比較用ルート: 今のデータに無いルート', unmatched);
        }
        if (matchedRoutes.size === 0) type = 'warning';
    }
    if (skippedNames.length > 0) {
        lines.push(`読み込み済みのファイルは読み込みません: ${skippedNames.join('、')}`);
        type = 'warning';
    }
    if (errors.length > 0) {
        lines.push(...errors);
        type = added.length > 0 ? 'warning' : 'error';
    }
    showMessage(lines.join('\n'), type);
}

// 比較用ファイルのルートを取り出す（ルートIDごとに1本）。中間点は次の順で探す:
// route_waypoint の Point（route_id ごと、waypoint_number 順）→ type='route' の LineString（本アプリの出力形式）
// → type='route_waypoint' の LineString（GeoReferencer 形式）
function extractCandidateRoutes(json) {
    const groups = new Map(); // routeId -> { hasPoints, routeLine, waypointLine }
    const groupOf = routeId => {
        if (!groups.has(routeId)) groups.set(routeId, { hasPoints: false, routeLine: null, waypointLine: null });
        return groups.get(routeId);
    };

    json.features.forEach(f => {
        const props = f && f.properties;
        const geometry = f && f.geometry;
        if (!props || !geometry || !Array.isArray(geometry.coordinates)) return;

        if (geometry.type === 'Point' && props.type === 'route_waypoint' && props.route_id) {
            groupOf(props.route_id).hasPoints = true;
        } else if (geometry.type === 'LineString' && props.id &&
                   (props.type === 'route' || props.type === 'route_waypoint')) {
            const group = groupOf(props.id);
            const key = props.type === 'route' ? 'routeLine' : 'waypointLine';
            if (!group[key]) group[key] = f;
        }
    });

    const routes = [];
    groups.forEach((group, routeId) => {
        const ids = (group.routeLine && RouteEditor.readRouteEndpointIds(group.routeLine.properties))
            || RouteEditor.parseRouteId(routeId);
        if (!ids) return;

        const rawCoords = group.hasPoints
            ? RouteEditor.getSortedWaypoints(routeId, json).map(f => f.geometry.coordinates)
            : (group.routeLine || group.waypointLine).geometry.coordinates;
        const coords = rawCoords.filter(isValidCoord).map(c => [...c]);
        if (coords.length === 0) return;

        const names = group.routeLine
            ? RouteEditor.readRouteNames(group.routeLine.properties)
            : { name: '', englishName: '' };
        routes.push({ routeId, startId: ids.startId, endId: ids.endId, coords, ...names });
    });
    return routes;
}

function isValidCoord(c) {
    return Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]);
}

// 比較用ルートをすべて消す（置き換えた中間点と「元に戻す」の記録は残す）
function clearCompareFiles() {
    if (state.files.length === 0) {
        showMessage('比較用ルートは読み込まれていません', 'warning');
        return;
    }
    state.files = [];
    refreshRouteCompare();
    showMessage('比較用ルートを消去しました（置き換えた中間点はそのまま残ります）', 'success');
}

// ========================================
// 候補の対応付け
// ========================================

// 開始・終了IDの照合用キー（改行とスペースの違いは無視）。どちらかが空なら null
function endpointKey(startId, endId) {
    const toKey = id => RouteEditor.normalizeId(id == null ? '' : String(id));
    const start = toKey(startId);
    const end = toKey(endId);
    return start && end ? `${start}\n${end}` : null;
}

// 比較用ファイルのルートを今のデータのルートに対応付ける。
// 同じ向きのルートを優先し、無ければ逆向きのルートの候補とする。どちらも無いルートは候補にしない
function findMatches(files) {
    const routeIdByKey = new Map();
    RouteEditor.state.allRoutes.forEach(r => {
        const key = endpointKey(r.startId, r.endId);
        if (key && !routeIdByKey.has(key)) routeIdByKey.set(key, r.routeId);
    });

    const matches = [];
    files.forEach(file => file.routes.forEach(route => {
        const forward = routeIdByKey.get(endpointKey(route.startId, route.endId));
        const targetRouteId = forward || routeIdByKey.get(endpointKey(route.endId, route.startId));
        if (targetRouteId) {
            matches.push({ file, route, targetRouteId, reversed: !forward });
        }
    }));
    return matches;
}

// 候補の中間点を、対応する今のルートの向き（開始 → 終了）に並べる
function orientedCoords(match) {
    return match.reversed ? [...match.route.coords].reverse() : match.route.coords;
}

// ========================================
// 地図上の線
// ========================================

// 選択中のルートの値（未選択は空文字）
function selectedRouteId() {
    return document.getElementById('routePath').value;
}

// 置き換えたときのルート線の座標 [lat, lng]（今のデータの開始ポイント → 中間点 → 終了ポイント）
function toPreviewLatLngs(routeId, coords) {
    const { start, end } = RouteEditor.getRouteEndpointLatLngs(routeId, ctx.getLoadedData());
    return [start, ...coords.map(c => [c[1], c[0]]), end].filter(Boolean);
}

// 候補の線のスタイル。選択中のルートの候補は太い実線、それ以外は細い破線
function candidateLineStyle(color, selected) {
    return selected
        ? { color, weight: 4, opacity: 0.85, dashArray: null }
        : { color, weight: 2, opacity: 0.7, dashArray: '6 4' };
}

// 候補を対応付け直し、候補の線をすべて描き直す
function redrawLines() {
    state.layer.clearLayers();
    state.lineByMatch.clear();
    state.originalLine = null;

    state.matches = findMatches(state.files);
    state.matches.forEach(match => {
        const latLngs = toPreviewLatLngs(match.targetRouteId, orientedCoords(match));
        if (latLngs.length < 2) return;

        const line = L.polyline(latLngs, candidateLineStyle(match.file.color, false));
        line.on('click', e => onCandidateLineClick(e, match));
        state.layer.addLayer(line);
        state.lineByMatch.set(match, line);
    });
}

// 選択中のルートに置き換え前の記録があれば、その線を描く
function drawOriginalLine() {
    if (state.originalLine) {
        state.layer.removeLayer(state.originalLine);
        state.originalLine = null;
    }

    const routeId = selectedRouteId();
    const original = routeId ? state.originals.get(routeId) : undefined;
    if (!original) return;

    const latLngs = toPreviewLatLngs(routeId, original.coords);
    if (latLngs.length < 2) return;
    state.originalLine = L.polyline(latLngs, { ...ORIGINAL_LINE_STYLE, interactive: false });
    state.layer.addLayer(state.originalLine);
}

// 線のスタイルを選択中のルートに合わせる。選択中のルートの候補を手前に出し、
// 今のルートの赤い線はさらにその手前に出す
function applyLineStyles() {
    const routeId = selectedRouteId();
    state.lineByMatch.forEach((line, match) => {
        const selected = match.targetRouteId === routeId;
        line.setStyle(candidateLineStyle(match.file.color, selected));
        if (selected) line.bringToFront();
    });
    if (state.originalLine) {
        state.originalLine.setStyle(ORIGINAL_LINE_STYLE);
        state.originalLine.bringToFront();
    }
    if (RouteEditor.state.selectedRouteLine) {
        RouteEditor.state.selectedRouteLine.bringToFront();
    }
}

// 候補の線のクリック: そのルートを選択し、ファイル名などをポップアップで表示する。
// 地図クリックで中間点などを追加している間と中間点の削除中は何もしない（クリックを地図へ通す）
function onCandidateLineClick(e, match) {
    if (ctx.map.listens('click') || RouteEditor.state.isDeleteMode) return;
    L.DomEvent.stop(e);

    selectRoute(match.targetRouteId);

    const { file, route, reversed } = match;
    L.popup()
        .setLatLng(e.latlng)
        .setContent(popupHtml(
            [file.name, `${route.routeId}${reversed ? '（逆向き）' : ''}`, `中間点 ${route.coords.length}点`],
            '(比較用ルート)'
        ))
        .openOn(ctx.map);
}

// ルートのドロップダウンで routeId を選ぶ（絞り込みで表示されていなければ絞り込みを解除する）。
// 選択時の処理（ハイライト・名称欄・候補一覧の更新）は app.js の change ハンドラーに任せる
function selectRoute(routeId) {
    const routePath = document.getElementById('routePath');
    if (routePath.value === routeId) return;

    if (![...routePath.options].some(option => option.value === routeId)) {
        document.getElementById('routeStart').value = '';
        document.getElementById('routeEnd').value = '';
        RouteEditor.updateRouteLongDropdown(ctx.getLoadedData());
    }
    routePath.value = routeId;
    routePath.dispatchEvent(new Event('change'));
}

// ========================================
// 置き換え・元に戻す
// ========================================

// ルートの中間点の座標（waypoint_number 順。[lng, lat(, 標高)] の複製）
function getWaypointCoords(routeId) {
    return RouteEditor.getSortedWaypoints(routeId, ctx.getLoadedData())
        .filter(f => f.geometry && isValidCoord(f.geometry.coordinates))
        .map(f => [...f.geometry.coordinates]);
}

function isSameCoords(a, b) {
    return a.length === b.length &&
        a.every((c, i) => Math.abs(c[0] - b[i][0]) < 1e-9 && Math.abs(c[1] - b[i][1]) < 1e-9);
}

// 中間点の追加・移動、削除の途中なら解除する
function stopEditing() {
    RouteEditor.exitAddMoveMode(ctx.markerMap, ctx.map);
    RouteEditor.exitDeleteMode(ctx.markerMap);
}

// ルートの中間点を coords で丸ごと置き換え、地図とドロップダウンの表示を更新する
function setWaypoints(routeId, coords) {
    const data = ctx.getLoadedData();
    for (let i = data.features.length - 1; i >= 0; i--) {
        const props = data.features[i].properties;
        if (props && props.type === 'route_waypoint' && props.route_id === routeId) {
            data.features.splice(i, 1);
        }
    }
    coords.forEach((coord, index) => {
        data.features.push({
            type: 'Feature',
            properties: {
                type: 'route_waypoint',
                route_id: routeId,
                waypoint_number: String(index + 1)
            },
            geometry: { type: 'Point', coordinates: [...coord] }
        });
    });

    RouteEditor.redrawWaypointMarkers(routeId, data, ctx.markerMap, ctx.geoJsonLayer);
    RouteEditor.redrawRouteLine(routeId, data, ctx.map);
    RouteEditor.updateRoutePathDropdown(data);
}

// 選択中のルートの中間点を候補のもので置き換える
function replaceWithCandidate(routeId, match) {
    if (!ctx.getLoadedData()) return;
    stopEditing();

    // 最初の置き換えのときだけ、元に戻すために今の中間点・名称を記録する
    if (!state.originals.has(routeId)) {
        state.originals.set(routeId, {
            coords: getWaypointCoords(routeId),
            names: { ...RouteEditor.getRouteNames(routeId) }
        });
    }

    const coords = orientedCoords(match);
    setWaypoints(routeId, coords);

    // 名称・英語名は、候補に値があれば候補の値にし、無ければ今の値を残す
    const updatedLabels = [];
    [['name', '名称'], ['englishName', '英語名']].forEach(([field, label]) => {
        const value = match.route[field];
        if (value && value !== RouteEditor.getRouteNames(routeId)[field]) {
            RouteEditor.setRouteName(routeId, field, value);
            updatedLabels.push(label);
        }
    });
    RouteEditor.refreshRouteNameFields();

    updateRouteCompareSelection();

    let msg = `中間点を「${match.file.name}」の候補（${coords.length}点${match.reversed ? '、逆向き' : ''}）に置き換えました`;
    if (updatedLabels.length > 0) {
        msg += `\n${updatedLabels.join('・')}を候補の値にしました`;
    }
    showMessage(msg, 'success');
}

// 選択中のルートを、置き換え前の中間点・名称に戻す
function restoreOriginal(routeId) {
    const original = state.originals.get(routeId);
    if (!original || !ctx.getLoadedData()) return;
    stopEditing();

    setWaypoints(routeId, original.coords);
    RouteEditor.setRouteName(routeId, 'name', original.names.name);
    RouteEditor.setRouteName(routeId, 'englishName', original.names.englishName);
    RouteEditor.refreshRouteNameFields();

    state.originals.delete(routeId);
    updateRouteCompareSelection();

    showMessage('置き換え前の中間点・名称に戻しました', 'success');
}

// ========================================
// パネル（比較用ファイルの一覧と、選択中のルートの候補）
// ファイル名などは textContent で入れ、HTML として解釈させない
// ========================================

function createElement(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
}

function createSwatch(color) {
    const swatch = createElement('span', 'route-compare-swatch');
    swatch.style.backgroundColor = color;
    return swatch;
}

// 長い名前は省略して表示し、マウスを乗せると全体を表示する
function createName(text) {
    const span = createElement('span', 'route-compare-name', text);
    span.title = text;
    return span;
}

function renderPanel() {
    renderFileList();
    renderCandidateList();
}

function renderFileList() {
    const container = document.getElementById('routeCompareFiles');
    container.replaceChildren();

    if (state.files.length === 0) {
        container.appendChild(createElement('div', 'route-compare-hint',
            '測り直したルートのファイル(GeoJSON)を読み込むと、ルートごとに候補を選んで中間点を置き換えられます'));
        return;
    }

    state.files.forEach(file => {
        const count = state.matches.filter(m => m.file === file).length;
        const row = createElement('div', 'route-compare-file');
        row.append(createSwatch(file.color), createName(file.name), createElement('span', 'route-compare-meta', `候補${count}本`));
        container.appendChild(row);
    });
}

function renderCandidateList() {
    const container = document.getElementById('routeCompareCandidates');
    container.replaceChildren();

    const routeId = selectedRouteId();
    const original = routeId ? state.originals.get(routeId) : undefined;
    if (state.files.length === 0 && !original) {
        container.style.display = 'none';
        return;
    }
    container.style.display = '';
    container.appendChild(createElement('div', 'route-compare-subtitle', '選択中のルートの候補'));

    if (!routeId) {
        container.appendChild(createElement('div', 'route-compare-hint', 'ルートを選択すると候補を表示します'));
        return;
    }

    const matches = state.matches.filter(m => m.targetRouteId === routeId);
    if (matches.length === 0 && !original) {
        container.appendChild(createElement('div', 'route-compare-hint', 'このルートの候補はありません'));
        return;
    }

    const current = getWaypointCoords(routeId);
    const list = createElement('div', 'route-compare-list');
    matches.forEach(match => {
        const coords = orientedCoords(match);
        const adopted = isSameCoords(current, coords);
        list.appendChild(createCandidateRow({
            color: match.file.color,
            label: match.file.name,
            detail: `${coords.length}点${match.reversed ? '（逆向き）' : ''}`,
            buttonText: adopted ? '採用中' : '置き換え',
            disabled: adopted,
            onClick: () => replaceWithCandidate(routeId, match),
            line: state.lineByMatch.get(match)
        }));
    });
    if (original) {
        list.appendChild(createCandidateRow({
            color: ORIGINAL_COLOR,
            label: '置き換え前',
            detail: `${original.coords.length}点`,
            buttonText: '元に戻す',
            disabled: false,
            onClick: () => restoreOriginal(routeId),
            line: state.originalLine
        }));
    }
    container.appendChild(list);
}

function createCandidateRow({ color, label, detail, buttonText, disabled, onClick, line }) {
    const row = createElement('div', 'route-compare-candidate');

    const head = createElement('div', 'route-compare-candidate-head');
    head.append(createSwatch(color), createName(label));

    const button = createElement('button', 'route-btn route-compare-apply-btn', buttonText);
    button.disabled = disabled;
    button.addEventListener('click', onClick);

    const body = createElement('div', 'route-compare-candidate-body');
    body.append(createElement('span', 'route-compare-meta', detail), button);

    row.append(head, body);

    // 行にマウスを乗せている間、地図上の線を太くして手前に出す
    if (line) {
        row.addEventListener('mouseenter', () => {
            line.setStyle(EMPHASIS_STYLE);
            line.bringToFront();
        });
        row.addEventListener('mouseleave', applyLineStyles);
    }
    return row;
}
