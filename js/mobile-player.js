// 모바일 감상 플레이어 (mobile.html)
// 재생목록 편집 없이 듣기만 한다. 날짜·검색으로 고른 곡, 또는 PC 플레이어에서 만든 재생목록을 그대로 재생한다.
// 재생 순서는 원본 코드를 그대로 쓴다: play-context.js(재생 컨텍스트, 섞기), controls.js(trackList_next/prev),
// playlist-data.js(playList_load, playList_newItem). 이 파일은 원본에서 화면과 묶여 있던 부분
// (playVideoData, player_getPlayerState, common_stopVideo, player)만 새로 정의한다.

const MOBILE_KEY = 'watameMobile'
var player = null                 // controls.js 가 player.stopVideo() 를 부른다
let ytReady = false
let pendingClip = null
let curStart = 0, curEnd = -1
let errorRun = 0                  // 연속 재생 실패 수 (모두 막힌 목록에서 끝없이 넘기지 않게)
let exportObj = null              // 불러온 내보내기 내용 { playListData, individualVolumeData, settings }
let allPlayLists = []
let clipsByDate = new Map()
let dates = []
let view = { tab: 'date', date: '' }
let mobile = loadMobileState()

const $ = id => document.getElementById(id)

function loadMobileState() {
	const def = { url: '', autoLoad: true, volume: 100, mode: PLAYMODE_REPEAT_TRACK, volOverrides: [], exportText: '', loadedAt: '', source: '' }
	try {
		return Object.assign(def, JSON.parse(localStorage.getItem(MOBILE_KEY)) || {})
	} catch (e) {
		return def
	}
}
function saveMobileState() {
	try { localStorage.setItem(MOBILE_KEY, JSON.stringify(mobile)) } catch (e) { toast('폰 저장 공간에 쓰지 못했습니다.') }
}

let toastTimer
function toast(text) {
	const e = $('toast')
	e.textContent = text
	e.hidden = false
	clearTimeout(toastTimer)
	toastTimer = setTimeout(() => e.hidden = true, 3000)
}
function setStatus(text, isError) {
	const e = $('status')
	e.hidden = !text
	e.textContent = text || ''
	e.className = 'msg' + (isError ? ' err' : '')
}
function el(tag, cls, text) {
	const e = document.createElement(tag)
	if (cls) e.className = cls
	if (text != undefined) e.textContent = text
	return e
}
const mmss = sec => {
	sec = Math.max(0, Math.floor(sec || 0))
	const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60
	return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0')
}

// ── 내보내기 글 읽기 (export-import.js 의 importList 와 같은 형식) ──────────────
async function decodeExport(text) {
	text = String(text || '').replace(/^\uFEFF/, '').replace(/[\u200B-\u200D]/g, '').trim()
	if (!text) throw new Error('내용이 비어 있습니다.')
	let obj
	try {
		obj = JSON.parse(text)
	} catch (e) {
		// 문서 편집기가 따옴표를 둥근 따옴표로 바꿨을 때
		obj = JSON.parse(text.replace(/[\u201C\u201D\u201E]/g, '"'))
	}
	if (obj && obj.version == 1) {
		const zip = await JSZip.loadAsync(base64ToArrayBuffer(String(obj.data).replace(/\s+/g, '')))
		const file = zip.file('sample.txt')
		if (!file) throw new Error('내보내기 안에 sample.txt 가 없습니다.')
		obj = JSON.parse(await file.async('text'))
	}
	if (!obj || typeof obj != 'object') throw new Error('재생목록 형식이 아닙니다.')
	return {
		playListData: Array.isArray(obj.playListData) ? obj.playListData : [],
		individualVolumeData: Array.isArray(obj.individualVolumeData) ? obj.individualVolumeData : [],
		settings: obj.settings || {},
	}
}
function sheetIdsOf(exp) {
	let list = exp && exp.settings && exp.settings.clipSpreadSheetURL
	if (typeof list == 'string') list = [list]
	if (!Array.isArray(list) || list.length == 0) list = defaultClipSpreadSheetURL
	return list.map(id => String(id).startsWith(SheetHeader) ? String(id).substring(SheetHeader.length) : String(id))
}

// ── 시트 읽기 (data-loader.js 의 readData_LoadSheet / readData_Finalize 와 같은 키 규칙) ──
let loadedSheetKey = ''
function loadSheets(ids) {
	return new Promise((resolve, reject) => {
		google.charts.load('current', { packages: ['corechart'] }).then(function () {
			const rows = []
			let idx = 0
			const next = () => {
				const URL = SheetHeader + ids[idx]
				new google.visualization.Query(URL).send(function (response) {
					if (response.isError()) {
						reject(new Error('시트를 읽지 못했습니다(' + ids[idx] + '): ' + response.getMessage()))
						return
					}
					rows.push(...sheetRows(response.getDataTable()))
					if (++idx < ids.length) next()
					else resolve(rows)
				})
			}
			next()
		}, reject)
	})
}
function sheetRows(dataTable) {
	const jsonData = JSON.parse(dataTable.toJSON())
	const idxMap = {}
	const header = jsonData.rows[0].c
	for (let i = 0; i < header.length; ++i) {
		const label = header[i] && header[i].v
		if (label == null || String(label).length == 0) continue
		idxMap[String(label).toUpperCase()] = i
	}
	const getVal = (c, idx) => { const m = c[idx]; return m != null && m.v != null ? m.v : '' }
	const out = []
	for (let i = 1; i < jsonData.rows.length; i++) {
		const c = jsonData.rows[i].c
		out.push({ category: getVal(c, idxMap['CATEGORY']), ID: getVal(c, idxMap['ID']), start: getVal(c, idxMap['START']), end: getVal(c, idxMap['END']), date: getVal(c, idxMap['DATE']), trackName: getVal(c, idxMap['TRACKNAME']), coveredBy: getVal(c, idxMap['COVEREDBY']), originalArtist: getVal(c, idxMap['ORIGINALARTIST']) })
	}
	return out
}
function buildClips(rows) {
	videoClipList = rows
	videoClipMap = new Map()
	const counter = new Map()
	for (let i = 0; i < rows.length; ++i) {
		const value = rows[i]
		for (const k of ['category', 'ID', 'start', 'end', 'date', 'trackName', 'coveredBy', 'originalArtist']) value[k] = value[k] == null ? '' : String(value[k])
		makeSearchText(value)
		value.type = 1
		value.ordinal = i + 1
		const n = isUndefined(counter.get(value.ID), 1)
		value.key = value.ID + '_' + n
		counter.set(value.ID, n + 1)
		value.refCount = 0
		videoClipMap.set(value.key, value)
	}
	// 날짜별 묶음: 같은 날짜 안에서는 영상(시트에 먼저 나온 순)별, 영상 안에서는 시작 시각 순
	clipsByDate = new Map()
	for (const v of rows) {
		if (!v.ID || !v.date) continue
		if (!clipsByDate.has(v.date)) clipsByDate.set(v.date, [])
		clipsByDate.get(v.date).push(v)
	}
	for (const list of clipsByDate.values()) {
		const first = new Map()
		for (const v of list) if (!first.has(v.ID)) first.set(v.ID, v.ordinal)
		list.sort((a, b) => (first.get(a.ID) - first.get(b.ID)) || (getSeconds(a.start, 0) - getSeconds(b.start, 0)))
	}
	dates = [...clipsByDate.keys()].sort((a, b) => a < b ? 1 : a > b ? -1 : 0)
}
function buildPlayLists() {
	allPlayLists = []
	playState.playContextMap.clear()
	let missing = 0
	const data = exportObj ? exportObj.playListData : []
	const map = new Map()
	for (const d of data) {
		const pl = playList_load(d)
		allPlayLists.push(pl)
		map.set(pl.key, pl)
	}
	for (let i = 0; i < data.length; ++i) {
		for (const item of (data[i].items || [])) {
			const target = map.get(item.key) || videoClipMap.get(item.key)
			if (target) playList_newItem(allPlayLists[i], target, item.shufflePriority)
			else ++missing
		}
	}
	applyVolumes()
	return missing
}
function applyVolumes() {
	individualVolumeMap = new Map()
	for (const pair of (exportObj ? exportObj.individualVolumeData : [])) individualVolumeMap.set(pair[0], Number(pair[1]) || 0)
	for (const pair of mobile.volOverrides) individualVolumeMap.set(pair[0], Number(pair[1]) || 0)
}

// ── 재생 (원본 playlist-playback.js 에서 화면 부분을 뺀 것) ──────────────────────
function player_getPlayerState() {
	return ytReady ? player.getPlayerState() : (window.YT && YT.PlayerState ? YT.PlayerState.ENDED : 0)
}
function common_stopVideo() {
	for (const ctx of playState.playContextStack) ctx.currentPlayingItem = undefined
	array_clear(playState.playContextStack)
	playState.currentVideoClip = null
	if (ytReady) player.stopVideo()
	renderNow()
	renderList()
}
function effVolume(key) {
	const rel = individualVolumeMap.get(key)
	return Math.max(0, Math.min(100, Number(mobile.volume) + (rel || 0)))
}
function playVideoData(data) {
	if (!data) { common_stopVideo(); return }
	playState.currentVideoClip = data
	curStart = getSeconds(data.start, 0)
	curEnd = getSeconds(data.end, -1)
	$('blocked').hidden = true
	if (data.restricted) {
		showBlocked(data)
	} else if (!ytReady) {
		pendingClip = data
	} else {
		const opt = { videoId: data.ID, startSeconds: curStart }
		if (curEnd > curStart) opt.endSeconds = curEnd
		player.setVolume(effVolume(data.key))
		player.loadVideoById(opt)
		playState.LastExecFinishVideoTime = Date.now()
	}
	renderNow()
	renderList()
}
function showBlocked(data) {
	const a = $('blockedLink')
	a.href = 'https://www.youtube.com/watch?v=' + encodeURIComponent(data.ID) + (curStart > 0 ? '&t=' + curStart : '')
	$('blocked').hidden = false
	if (++errorRun >= 5) {
		toast('연달아 재생하지 못해 멈췄습니다.')
		errorRun = 0
		return
	}
	setTimeout(() => { if (playState.currentVideoClip === data) onFinishVideo(true) }, 2500)
}
function onFinishVideo(bForce) {
	const now = Date.now()
	if (bForce || now - playState.LastExecFinishVideoTime > 1000) {
		playState.LastExecFinishVideoTime = now
		trackList_next(true)
		renderNow()
		renderList()
	}
}
function onYouTubeIframeAPIReady() {
	player = new YT.Player('player', {
		width: '100%', height: '100%', videoId: '',
		playerVars: { playsinline: 1, rel: 0 },
		events: {
			onReady: function () {
				ytReady = true
				if (pendingClip) { const c = pendingClip; pendingClip = null; playVideoData(c) }
			},
			onStateChange: function (e) {
				if (e.data === YT.PlayerState.PLAYING) {
					errorRun = 0
					if (playState.currentVideoClip) player.setVolume(effVolume(playState.currentVideoClip.key))
				}
				if (e.data === YT.PlayerState.ENDED && playState.currentVideoClip) onFinishVideo(false)
				renderPlayBtn()
			},
			onError: function (e) {
				const c = playState.currentVideoClip
				if (!c) return
				if (e.data === 101 || e.data === 150 || e.data === 153) {
					c.restricted = true
					showBlocked(c)
				} else if (++errorRun < 5) {
					setTimeout(() => { if (playState.currentVideoClip === c) onFinishVideo(true) }, 1500)
				}
			},
		},
	})
}
// 끝 시각을 지났는지 따로도 본다 (endSeconds 가 듣지 않을 때를 대비)
setInterval(function () {
	if (!ytReady || !playState.currentVideoClip) return
	const state = player.getPlayerState()
	if (state != YT.PlayerState.PLAYING && state != YT.PlayerState.PAUSED) return
	const t = player.getCurrentTime()
	const end = curEnd > curStart ? curEnd : player.getDuration()
	if (curEnd > curStart && ((state == YT.PlayerState.PLAYING && t > curEnd + 0.5) || (state == YT.PlayerState.PAUSED && t >= curEnd - 0.2))) onFinishVideo(false)
	const seek = $('seek')
	if (!seek.dragging && end > curStart) {
		seek.max = Math.max(1, Math.round(end - curStart))
		seek.value = Math.round(t - curStart)
	}
	$('timeNow').textContent = mmss(t - curStart) + ' / ' + (end > curStart ? mmss(end - curStart) : '–')
}, 500)

// 재생 시작 도우미 ──────────────────────────────────────────────────────────
function playQueue(clips, startIdx, shuffled) {
	const pl = playList_new()
	pl.trackName = view.tab == 'date' ? view.date : '검색 결과'
	pl.shuffle = false
	for (const c of clips) playList_newItem(pl, c, 0)
	const ctx = playContext_get(pl)
	if (shuffled) {
		ctx.shuffled = true
		ctx.currentPlayingItem = shuffled === 'all' ? undefined : pl.items[startIdx]
		playContext_shufflePlayOrder(ctx)
	}
	common_stopVideo()
	playState.playContextStack = [ctx]
	ctx.currentPlayingItem = shuffled === 'all' ? ctx.playOrder[0] : pl.items[startIdx]
	errorRun = 0
	if (!playContext_play_r(ctx)) common_stopVideo()
}
// 재생목록 보기에서 항목을 누름 (원본 trackList_play 와 같은 순서)
function playFromView(item) {
	const stack = playState.viewContextStack
	const ctx = stack[stack.length - 1]
	ctx.currentViewingItem = item
	playContext_copyFromView()
	ctx.currentPlayingItem = item
	errorRun = 0
	if (!playContext_play_r(ctx)) common_stopVideo()
	renderNow()
	renderList()
}
function playViewFromStart() {
	const stack = playState.viewContextStack
	const ctx = stack[stack.length - 1]
	if (!ctx || ctx.playOrder.length == 0) return
	if (ctx.shuffled) {
		ctx.currentPlayingItem = undefined
		playContext_shufflePlayOrder(ctx)
	}
	playFromView(ctx.playOrder[0])
}

// ── 화면 ────────────────────────────────────────────────────────────────────
function setTab(tab) {
	view.tab = tab
	for (const b of document.querySelectorAll('nav button')) b.setAttribute('aria-selected', b.dataset.tab == tab)
	$('searchBox').hidden = tab != 'search'
	$('settings').hidden = tab != 'settings'
	$('list').hidden = tab == 'settings'
	renderList()
}
function clipRow(c, onTap) {
	const li = el('li')
	const b = el('button', 'row' + (playState.currentVideoClip === c ? ' cur' : ''))
	b.append(el('span', 't', c.trackName || '(제목 없음)'), el('span', 's', [c.originalArtist, c.date].filter(Boolean).join(' · ')))
	b.onclick = onTap
	li.append(b)
	return li
}
function listHead(title, sub, buttons, onBack) {
	const h = el('li', 'head')
	if (onBack) {
		const back = el('button', 'btn sm', '←')
		back.setAttribute('aria-label', '뒤로')
		back.onclick = onBack
		h.append(back)
	}
	const t = el('div', 'grow')
	t.append(el('div', 'ht', title))
	if (sub) t.append(el('div', 's', sub))
	h.append(t)
	const row = el('div', 'btns')
	for (const [label, fn, pressed] of buttons) {
		const b = el('button', 'btn sm', label)
		if (pressed != undefined) b.setAttribute('aria-pressed', pressed)
		b.onclick = fn
		row.append(b)
	}
	h.append(row)
	return h
}
function renderList() {
	const ol = $('list')
	if (!ol || view.tab == 'settings') return
	ol.replaceChildren()
	if (view.tab == 'date') renderDates(ol)
	else if (view.tab == 'search') renderSearch(ol)
	else renderPlayLists(ol)
}
function renderDates(ol) {
	if (view.date && clipsByDate.has(view.date)) {
		const clips = clipsByDate.get(view.date)
		ol.append(listHead(view.date, clips[0].category, [['▶ 전체', () => playQueue(clips, 0)], ['🔀 섞어서', () => playQueue(clips, 0, 'all')]], () => { view.date = ''; renderList(); window.scrollTo(0, 0) }))
		clips.forEach((c, i) => ol.append(clipRow(c, () => playQueue(clips, i))))
		return
	}
	if (dates.length == 0) { ol.append(el('li', 'empty', '시트를 불러오는 중이거나 곡이 없습니다.')); return }
	for (const d of dates) {
		const clips = clipsByDate.get(d)
		const li = el('li')
		const b = el('button', 'row' + (playState.currentVideoClip && playState.currentVideoClip.date == d ? ' cur' : ''))
		b.append(el('span', 't', d), el('span', 's', clips.length + '곡 · ' + (clips[0].category || '')))
		b.onclick = () => { view.date = d; renderList(); window.scrollTo(0, 0) }
		li.append(b)
		ol.append(li)
	}
}
function searchResults() {
	const words = $('searchIn').value.toLowerCase().split(/\s+/).filter(Boolean)
	if (words.length == 0) return []
	return videoClipList.filter(v => v.ID && words.every(w => v.searchLowerCaseTexts.some(t => t.includes(w))))
}
function renderSearch(ol) {
	const res = searchResults()
	if (!$('searchIn').value.trim()) { ol.append(el('li', 'empty', '곡명, 원곡 가수, 날짜로 찾을 수 있습니다.')); return }
	ol.append(listHead(res.length + '곡', '', res.length ? [['▶ 전체', () => playQueue(res, 0)], ['🔀 섞어서', () => playQueue(res, 0, 'all')]] : []))
	res.slice(0, 300).forEach((c, i) => ol.append(clipRow(c, () => playQueue(res, i))))
	if (res.length > 300) ol.append(el('li', 'empty', '앞의 300곡만 보입니다. 검색어를 더 넣어 주세요.'))
}
function playListName(pl) {
	return pl.trackName || pl.category || '(이름 없는 재생목록)'
}
function renderPlayLists(ol) {
	const stack = playState.viewContextStack
	if (stack.length == 0) {
		if (allPlayLists.length == 0) {
			ol.append(el('li', 'empty', '재생목록이 아직 없습니다. 설정에서 드라이브 문서를 불러오거나 내보내기 글을 붙여 넣어 주세요.'))
			return
		}
		let roots = allPlayLists.filter(p => p.refCount == 0)
		if (roots.length == 0) roots = allPlayLists
		for (const pl of roots) ol.append(playListRow(pl, () => openPlayList(pl, null)))
		if (roots.length < allPlayLists.length) {
			const d = el('li', 'empty', '다른 재생목록 안에 든 목록 ' + (allPlayLists.length - roots.length) + '개는 해당 목록을 열면 보입니다.')
			ol.append(d)
		}
		return
	}
	const ctx = stack[stack.length - 1]
	const path = stack.map(c => playListName(c.data)).join(' › ')
	ol.append(listHead(playListName(ctx.data), (stack.length > 1 ? path + ' · ' : '') + ctx.playOrder.length + '개' + (ctx.data.entirePlay ? '' : stack.length > 1 ? ' · 위 목록에서 한 곡씩' : ''),
		[['▶ 처음부터', playViewFromStart], ['🔀 섞기', () => toggleShuffle(ctx), !!ctx.shuffled]],
		() => { stack.pop(); renderList(); window.scrollTo(0, 0) }))
	for (const item of ctx.playOrder) {
		const d = item.data
		if (d.type == 1) ol.append(clipRow(d, () => playFromView(item)))
		else ol.append(playListRow(d, () => openPlayList(d, item), () => playFromView(item)))
	}
}
function playListRow(pl, onOpen, onPlay) {
	const li = el('li', 'pl')
	const playing = playState.playContextStack.some(c => c.data === pl)
	const b = el('button', 'row' + (playing ? ' cur' : ''))
	b.append(el('span', 't', '📁 ' + playListName(pl)), el('span', 's', [pl.items.length + '개', pl.category, pl.date].filter(Boolean).join(' · ')))
	b.onclick = onOpen
	li.append(b)
	if (onPlay) {
		const p = el('button', 'btn sm', '▶')
		p.setAttribute('aria-label', playListName(pl) + ' 재생')
		p.onclick = onPlay
		li.append(p)
	}
	return li
}
function openPlayList(pl, viaItem) {
	const stack = playState.viewContextStack
	if (viaItem && stack.length) stack[stack.length - 1].currentViewingItem = viaItem
	if (!viaItem) array_clear(stack)
	const ctx = playContext_get(pl)
	if (stack.indexOf(ctx) != -1) { toast('이미 열려 있는 목록입니다.'); return }
	stack.push(ctx)
	renderList()
	window.scrollTo(0, 0)
}
function toggleShuffle(ctx) {
	ctx.shuffled = !ctx.shuffled
	if (ctx.shuffled) playContext_shufflePlayOrder(ctx)
	else playContext_resetPlayOrder(ctx)
	renderList()
}
function renderNow() {
	const c = playState.currentVideoClip
	$('nowTitle').textContent = c ? (c.trackName || '(제목 없음)') : '재생 중인 곡 없음'
	const path = playState.playContextStack.map(x => playListName(x.data)).filter(Boolean).join(' › ')
	$('nowSub').textContent = c ? [c.originalArtist, c.date, path].filter(Boolean).join(' · ') : ''
	renderPlayBtn()
	renderVolume()
	const modes = [['🔁', '반복 안 함', .4], ['🔁', '목록 반복', 1], ['🔂', '한 곡 반복', 1]]
	const m = modes[playState.modePlayList] || modes[1]
	$('modeBtn').textContent = m[0]
	$('modeBtn').style.opacity = m[2]
	$('modeBtn').setAttribute('aria-label', m[1])
	$('modeBtn').title = m[1]
}
function renderPlayBtn() {
	const playing = ytReady && player.getPlayerState() == YT.PlayerState.PLAYING
	$('playBtn').textContent = playing ? '⏸' : '▶'
	$('playBtn').setAttribute('aria-label', playing ? '일시정지' : '재생')
}
function renderVolume() {
	$('volAll').value = mobile.volume
	$('volAllText').textContent = mobile.volume + '%'
	const c = playState.currentVideoClip
	$('volClip').disabled = !c
	$('volClipReset').disabled = !c
	const v = c ? effVolume(c.key) : mobile.volume
	$('volClip').value = v
	$('volClipText').textContent = c ? v + '%' : '–'
}

// ── 재생목록 불러오기 ─────────────────────────────────────────────────────────
async function applyExportText(text, source) {
	const exp = await decodeExport(text)
	const sheetChanged = sheetIdsOf(exp).join() != sheetIdsOf(exportObj).join()
	exportObj = exp
	mobile.exportText = text
	mobile.loadedAt = new Date().toLocaleString()
	mobile.source = source
	saveMobileState()
	array_clear(playState.viewContextStack)
	if (sheetChanged && loadedSheetKey) await reloadSheets()
	const missing = buildPlayLists()
	renderSettings()
	renderList()
	return { count: exp.playListData.length, missing }
}
async function loadFromDrive(quiet) {
	const url = mobile.url.trim()
	if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) {
		if (!quiet) toast('Apps Script 웹앱 주소(https://script.google.com/…)를 넣어 주세요.')
		return
	}
	$('driveBtn').disabled = true
	try {
		const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'action=playlist', { redirect: 'follow' })
		const j = await res.json()
		if (!j.ok) throw new Error(driveError(j))
		if (j.text.trim() == mobile.exportText.trim() && exportObj) {
			if (!quiet) toast('드라이브 문서가 그대로입니다.')
			mobile.loadedAt = new Date().toLocaleString()
			saveMobileState()
			renderSettings()
			return
		}
		const r = await applyExportText(j.text, '드라이브 문서 "' + (j.name || '') + '"')
		toast('드라이브에서 재생목록 ' + r.count + '개를 불러왔습니다.' + (r.missing ? ' 시트에서 못 찾은 곡 ' + r.missing + '개는 빠졌습니다.' : ''))
	} catch (e) {
		toast('드라이브에서 불러오지 못했습니다: ' + e.message)
	} finally {
		$('driveBtn').disabled = false
	}
}
function driveError(j) {
	if (j.error == 'no_file_id') return 'Apps Script 스크립트 속성에 PLAYLIST_FILE_ID 가 없습니다.'
	if (j.error == 'unknown_action') return '웹앱에 재생목록 읽기 기능(PlaylistReader.gs)이 아직 배포되지 않았습니다.'
	return j.message || j.error || '알 수 없는 오류'
}
async function reloadSheets() {
	setStatus('시트를 불러오는 중입니다…')
	try {
		const ids = sheetIdsOf(exportObj)
		buildClips(await loadSheets(ids))
		loadedSheetKey = ids.join()
		setStatus('')
	} catch (e) {
		setStatus(e.message, true)
	}
}
function renderSettings() {
	$('urlIn').value = mobile.url
	$('autoLoad').checked = mobile.autoLoad
	$('loadedInfo').textContent = exportObj
		? '지금 쓰는 재생목록: ' + exportObj.playListData.length + '개, ' + (mobile.source || '') + ' (' + mobile.loadedAt + ')'
		: '아직 불러온 재생목록이 없습니다.'
	$('overrideInfo').textContent = '이 폰에서 바꾼 곡 볼륨: ' + mobile.volOverrides.length + '곡'
}

// ── 이벤트 ──────────────────────────────────────────────────────────────────
function bind() {
	for (const b of document.querySelectorAll('nav button')) b.onclick = () => { setTab(b.dataset.tab); window.scrollTo(0, 0) }
	let searchTimer
	$('searchIn').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderList, 200) }
	$('playBtn').onclick = () => {
		if (!playState.currentVideoClip) {
			if (view.tab == 'playlist' && playState.viewContextStack.length) playViewFromStart()
			else if (view.tab == 'date' && view.date) playQueue(clipsByDate.get(view.date), 0)
			else toast('날짜나 재생목록에서 곡을 골라 주세요.')
			return
		}
		if (!ytReady) return
		const s = player.getPlayerState()
		if (s == YT.PlayerState.PLAYING || s == YT.PlayerState.BUFFERING) player.pauseVideo()
		else if (s == YT.PlayerState.PAUSED) player.playVideo()
		else playVideoData(playState.currentVideoClip)
	}
	$('prevBtn').onclick = () => { if (!ytReady || !playState.playContextStack.length) return; errorRun = 0; trackList_prev(); renderNow(); renderList() }
	$('nextBtn').onclick = () => { if (!ytReady || !playState.playContextStack.length) return; errorRun = 0; trackList_next(false); renderNow(); renderList() }
	$('modeBtn').onclick = () => {
		playState.modePlayList = (playState.modePlayList + 1) % 3
		mobile.mode = playState.modePlayList
		saveMobileState()
		renderNow()
	}
	$('nowBox').onclick = e => { if (e.target.closest('button,input,a')) return; window.scrollTo({ top: 0, behavior: 'smooth' }) }
	const seek = $('seek')
	seek.oninput = () => { seek.dragging = true }
	seek.onchange = () => {
		seek.dragging = false
		if (ytReady && playState.currentVideoClip) player.seekTo(curStart + Number(seek.value), true)
	}
	$('volBtn').onclick = () => { $('volPanel').hidden = !$('volPanel').hidden; renderVolume() }
	$('volAll').oninput = () => {
		mobile.volume = Number($('volAll').value)
		saveMobileState()
		if (ytReady && playState.currentVideoClip) player.setVolume(effVolume(playState.currentVideoClip.key))
		renderVolume()
	}
	$('volClip').oninput = () => {
		const c = playState.currentVideoClip
		if (!c) return
		setOverride(c.key, Number($('volClip').value) - Number(mobile.volume))
		if (ytReady) player.setVolume(effVolume(c.key))
		renderVolume()
	}
	$('volClipReset').onclick = () => {
		const c = playState.currentVideoClip
		if (!c) return
		mobile.volOverrides = mobile.volOverrides.filter(p => p[0] != c.key)
		saveMobileState()
		applyVolumes()
		if (ytReady) player.setVolume(effVolume(c.key))
		renderVolume()
		renderSettings()
	}
	$('urlIn').onchange = () => { mobile.url = $('urlIn').value.trim(); saveMobileState() }
	$('autoLoad').onchange = () => { mobile.autoLoad = $('autoLoad').checked; saveMobileState() }
	$('driveBtn').onclick = () => { mobile.url = $('urlIn').value.trim(); saveMobileState(); loadFromDrive(false) }
	$('pasteBtn').onclick = async () => {
		try {
			const r = await applyExportText($('pasteIn').value, '붙여 넣은 글')
			$('pasteIn').value = ''
			toast('재생목록 ' + r.count + '개를 불러왔습니다.' + (r.missing ? ' 시트에서 못 찾은 곡 ' + r.missing + '개는 빠졌습니다.' : ''))
		} catch (e) {
			toast('읽지 못했습니다: ' + e.message)
		}
	}
	$('clearOverrides').onclick = () => {
		mobile.volOverrides = []
		saveMobileState()
		applyVolumes()
		renderSettings()
		renderVolume()
	}
	$('reloadSheetBtn').onclick = async () => { await reloadSheets(); buildPlayLists(); renderList() }
}
function setOverride(key, rel) {
	const i = mobile.volOverrides.findIndex(p => p[0] == key)
	if (i >= 0) mobile.volOverrides[i][1] = rel
	else mobile.volOverrides.push([key, rel])
	individualVolumeMap.set(key, rel)
	saveMobileState()
	renderSettings()
}

async function init() {
	bind()
	playState.modePlayList = isUndefined(mobile.mode, PLAYMODE_REPEAT_TRACK)
	if (!mobile.url) {
		// 끝 시간 기록 페이지에 넣어 둔 같은 웹앱 주소가 있으면 미리 채운다
		try { mobile.url = (JSON.parse(localStorage.getItem('watameEndLogger')) || {}).saveUrl || '' } catch (e) {}
	}
	if (mobile.exportText) {
		try { exportObj = await decodeExport(mobile.exportText) } catch (e) { exportObj = null }
	}
	renderSettings()
	renderNow()
	setTab(allPlayListsWanted() ? 'playlist' : 'date')
	await reloadSheets()
	buildPlayLists()
	renderList()
	if (mobile.url && mobile.autoLoad) loadFromDrive(true)
}
function allPlayListsWanted() {
	return !!(exportObj && exportObj.playListData.length)
}
document.addEventListener('DOMContentLoaded', init)
