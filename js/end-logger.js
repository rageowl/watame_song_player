// 끝 시간 기록 페이지 (end-logger.html)
// Total 시트에서 날짜로 고른 방송의 곡을 유튜브로 재생하고, 끝 시간을 찍어 Apps Script 웹앱으로 시트에 저장한다.
// globals.js(SheetHeader, defaultClipSpreadSheetURL)와 utils.js(getSeconds, secondsToTime)를 재사용한다.

const LOGGER_KEY = 'watameEndLogger'
let logger = loadLoggerState()
let songsByDate = new Map()   // date -> [song]
let dates = []
let songs = []                // 고른 날짜의 곡
let curIdx = 0
let ytPlayer = null
let ytReady = false
let loadedVideoId = ''
let checkEndAt = -1           // "끝 5초 전부터 확인" 중이면 멈출 시각

const $ = id => document.getElementById(id)

function loadLoggerState() {
	try {
		return Object.assign({ date: '', saveUrl: '', saveSecret: '', pending: [] }, JSON.parse(localStorage.getItem(LOGGER_KEY)) || {})
	} catch (e) {
		return { date: '', saveUrl: '', saveSecret: '', pending: [] }
	}
}
function saveLoggerState() {
	try { localStorage.setItem(LOGGER_KEY, JSON.stringify(logger)) } catch (e) {}
}

// "1810" → 1090, "1:18:10" → 4690, "18:10" → 1090
function parseTime(text) {
	text = String(text || '').trim()
	if (!text) return NaN
	let parts
	if (text.includes(':')) {
		parts = text.split(':').map(Number)
		while (parts.length < 3) parts.unshift(0)
	} else {
		const digits = text.replace(/\D/g, '')
		if (!digits || digits.length > 6) return NaN
		const p = digits.padStart(6, '0')
		parts = [Number(p.slice(0, 2)), Number(p.slice(2, 4)), Number(p.slice(4, 6))]
	}
	if (parts.length != 3 || parts.some(x => !Number.isFinite(x) || x < 0) || parts[1] > 59 || parts[2] > 59) return NaN
	return parts[0] * 3600 + parts[1] * 60 + parts[2]
}
const fmt = sec => secondsToTime(Math.max(0, Math.round(sec)))
const startSec = s => getSeconds(s.start, NaN)
const hasEnd = s => String(s.end || '').trim().length > 0

let toastTimer
function toast(text) {
	const e = $('toast')
	e.textContent = text
	e.hidden = false
	clearTimeout(toastTimer)
	toastTimer = setTimeout(() => e.hidden = true, 2800)
}
function setStatus(text, isError) {
	const e = $('status')
	e.hidden = !text
	e.textContent = text || ''
	e.className = 'msg' + (isError ? ' err' : '')
}
function ask(text, yesLabel) {
	return new Promise(resolve => {
		$('dlgText').textContent = text
		$('dlgYes').textContent = yesLabel || '덮어쓰기'
		$('dlg').hidden = false
		$('dlgYes').onclick = () => { $('dlg').hidden = true; resolve(true) }
		$('dlgNo').onclick = () => { $('dlg').hidden = true; resolve(false) }
	})
}

// ── 시트 읽기 (data-loader.js와 같은 gviz 경로) ───────────────────────────────
function currentSheetId() {
	try {
		const s = JSON.parse(localStorage.getItem('watamePlayer_settings'))
		let list = s && s.clipSpreadSheetURL
		if (typeof list == 'string') list = [list]
		if (list && list.length) {
			let id = list[0]
			if (id.startsWith(SheetHeader)) id = id.substring(SheetHeader.length)
			return id
		}
	} catch (e) {}
	return defaultClipSpreadSheetURL[0]
}
function loadSheet() {
	setStatus('Total 시트를 불러오는 중입니다…')
	google.charts.load('current', { packages: ['corechart'] }).then(function () {
		const query = new google.visualization.Query(SheetHeader + currentSheetId())
		query.send(function (response) {
			if (response.isError()) {
				setStatus('시트를 읽지 못했습니다: ' + response.getMessage(), true)
				return
			}
			parseSheet(response.getDataTable())
		})
	})
}
function parseSheet(dt) {
	const cols = dt.getNumberOfColumns()
	const cell = (r, c) => c < 0 ? '' : String(dt.getFormattedValue(r, c) || '').trim()
	let labels = []
	for (let c = 0; c < cols; ++c) labels.push(String(dt.getColumnLabel(c) || '').trim().toUpperCase())
	let firstRow = 0
	if (!(labels.includes('ID') && labels.includes('START'))) {
		labels = []
		for (let c = 0; c < cols; ++c) labels.push(cell(0, c).toUpperCase())
		firstRow = 1
	}
	const C = {}
	for (const name of ['DATE', 'TRACKNAME', 'ORIGINALARTIST', 'START', 'END', 'ID']) C[name] = labels.indexOf(name)
	if (C.ID < 0 || C.START < 0 || C.END < 0 || C.DATE < 0) {
		setStatus('시트 머리글(DATE, START, END, ID)을 찾지 못했습니다.', true)
		return
	}
	songsByDate = new Map()
	for (let r = firstRow; r < dt.getNumberOfRows(); ++r) {
		const s = { date: cell(r, C.DATE), track: cell(r, C.TRACKNAME), artist: cell(r, C.ORIGINALARTIST), start: cell(r, C.START), end: cell(r, C.END), id: cell(r, C.ID), order: r }
		if (!s.id || !s.date || !Number.isFinite(startSec(s))) continue
		if (!songsByDate.has(s.date)) songsByDate.set(s.date, [])
		songsByDate.get(s.date).push(s)
	}
	// 같은 날짜 안에서는 영상(처음 나온 순서)별로 묶고, 영상 안에서는 시작 시각 순
	for (const list of songsByDate.values()) {
		const firstOrder = new Map()
		for (const s of list) if (!firstOrder.has(s.id)) firstOrder.set(s.id, s.order)
		list.sort((a, b) => (firstOrder.get(a.id) - firstOrder.get(b.id)) || (startSec(a) - startSec(b)))
	}
	for (const p of logger.pending) {
		const s = findSong(p)
		if (s && !hasEnd(s)) { s.end = p.end; s.pending = true }
	}
	setStatus('')
	fillDates()
}
function findSong(p) {
	const list = songsByDate.get(p.date) || []
	return list.find(s => s.id == p.id && s.start == p.start)
}
function fillDates() {
	const blankOnly = $('blankOnly').checked
	dates = [...songsByDate.keys()].filter(d => !blankOnly || songsByDate.get(d).some(s => !hasEnd(s) || s.pending)).sort().reverse()
	const sel = $('dateSel')
	sel.replaceChildren(...dates.map(d => {
		const list = songsByDate.get(d)
		const o = document.createElement('option')
		o.value = d
		o.textContent = d + ' · ' + list.length + '곡' + (list.some(s => !hasEnd(s)) ? ' (빈 칸 ' + list.filter(s => !hasEnd(s)).length + ')' : '')
		return o
	}))
	if (!dates.length) {
		setStatus(blankOnly ? '끝 시간이 빈 곡이 있는 날짜가 없습니다.' : '곡이 없습니다.')
		$('songBox').hidden = true
		$('listTitle').hidden = true
		$('list').replaceChildren()
		return
	}
	selectDate(dates.includes(logger.date) ? logger.date : dates[0])
}
function selectDate(date) {
	logger.date = date
	saveLoggerState()
	$('dateSel').value = date
	songs = songsByDate.get(date) || []
	const firstBlank = songs.findIndex(s => !hasEnd(s))
	selectSong(firstBlank >= 0 ? firstBlank : 0, false)
}

// ── 곡 선택과 재생 ────────────────────────────────────────────────────────────
function cur() { return songs[curIdx] }
function selectSong(i, play) {
	if (i < 0 || i >= songs.length) return
	curIdx = i
	checkEndAt = -1
	const s = cur()
	$('songBox').hidden = false
	$('listTitle').hidden = false
	$('pos').textContent = (i + 1) + ' / ' + songs.length + '곡 · ' + s.date
	$('track').textContent = s.track || '(곡명 없음)'
	$('artist').textContent = s.artist
	$('endIn').value = s.end || ''
	updateParsed()
	updateTimes()
	drawList()
	$('prevBtn').disabled = i == 0
	$('nextBtn').disabled = i >= songs.length - 1
	if (ytReady) {
		if (loadedVideoId == s.id) {
			ytPlayer.seekTo(startSec(s), true)
			if (play) ytPlayer.playVideo()
		} else if (play) {
			ytPlayer.loadVideoById({ videoId: s.id, startSeconds: startSec(s) })
			loadedVideoId = s.id
		} else {
			ytPlayer.cueVideoById({ videoId: s.id, startSeconds: startSec(s) })
			loadedVideoId = s.id
		}
	}
}
function playerTime() {
	return ytReady && ytPlayer.getCurrentTime ? ytPlayer.getCurrentTime() : NaN
}
function updateTimes() {
	const s = cur()
	if (!s) return
	const t = playerTime()
	let text = '시작 ' + s.start + ' · 끝 ' + (s.end || '비어 있음') + (s.pending ? ' (저장 대기)' : '')
	if (Number.isFinite(t) && loadedVideoId == s.id) text += ' · 지금 ' + fmt(t) + (t >= startSec(s) ? ' (곡 ' + fmt(t - startSec(s)).substring(3) + ')' : '')
	$('times').textContent = text
}
function updateParsed() {
	const s = cur()
	const v = $('endIn').value.trim()
	const t = parseTime(v)
	let text = ''
	if (!v) text = '곡이 끝나는 순간 "끝 찍기"를 누르세요. 직접 입력도 됩니다.'
	else if (!Number.isFinite(t)) text = '시각을 읽지 못했습니다. 예: 1810, 11810, 01:18:10'
	else {
		const len = t - startSec(s)
		text = '저장할 값 ' + fmt(t)
		if (len <= 0) text += ' · 시작보다 빠릅니다'
		else text += ' · 곡 길이 ' + fmt(len).substring(3) + (len > 20 * 60 ? ' (20분이 넘습니다)' : '')
	}
	$('parsed').textContent = text
}
function drawList() {
	$('list').replaceChildren(...songs.map((s, i) => {
		const li = document.createElement('li')
		const b = document.createElement('button')
		if (i == curIdx) b.className = 'cur'
		const t = document.createElement('span'); t.className = 't'; t.textContent = (i + 1) + '. ' + (s.track || '(곡명 없음)')
		const e = document.createElement('span'); e.className = 'e' + (hasEnd(s) && !s.pending ? ' ok' : ''); e.textContent = s.end ? s.end + (s.pending ? ' (대기)' : '') : '—'
		const st = document.createElement('span'); st.className = 's'; st.textContent = s.start + ' 시작'
		b.append(t, e, st)
		b.onclick = () => { selectSong(i, false); window.scrollTo({ top: 0, behavior: 'smooth' }) }
		li.append(b)
		return li
	}))
}

// ── 저장 ──────────────────────────────────────────────────────────────────────
function addPending(s, end) {
	logger.pending = logger.pending.filter(p => !(p.date == s.date && p.id == s.id && p.start == s.start))
	logger.pending.push({ date: s.date, track: s.track, start: s.start, end: end, id: s.id })
	saveLoggerState()
	drawPending()
}
function removePending(s) {
	logger.pending = logger.pending.filter(p => !(p.date == s.date && p.id == s.id && p.start == s.start))
	saveLoggerState()
	drawPending()
}
function drawPending() {
	$('pendingOut').value = logger.pending.map(p => [p.date, p.track, p.start, p.end, p.id].join('\t')).join('\n')
}
async function postEnd(s, end, overwrite) {
	const res = await fetch(logger.saveUrl, {
		method: 'POST',
		body: JSON.stringify({ secret: logger.saveSecret, id: s.id, start: s.start, trackName: s.track, end: end, overwrite: !!overwrite }),
	})
	return await res.json()
}
async function saveCurrent() {
	const s = cur()
	const t = parseTime($('endIn').value)
	if (!Number.isFinite(t)) { toast('끝 시간을 먼저 찍거나 입력해 주세요'); return }
	if (t <= startSec(s)) { toast('끝 시간이 시작보다 빠릅니다'); return }
	const end = fmt(t)
	const btn = $('saveBtn')
	btn.disabled = true
	try {
		if (!logger.saveUrl) {
			addPending(s, end)
			s.end = end; s.pending = true
			toast('저장 설정이 없어 기록만 모았습니다 (저장 설정에서 복사)')
		} else {
			let r = await postEnd(s, end, false)
			if (r.error == 'exists') {
				if (!(await ask('이 곡의 끝 시간이 이미 ' + r.end + '(으)로 들어가 있습니다. ' + end + '(으)로 바꿀까요?'))) return
				r = await postEnd(s, end, true)
			}
			if (!r.ok) {
				const why = { bad_secret: '비밀값이 맞지 않습니다', not_found: '시트에서 이 곡을 찾지 못했습니다', ambiguous: '같은 곡이 시트에 여러 줄 있습니다', track_mismatch: '시트의 곡명이 다릅니다 (' + (r.sheetTrack || '') + ')', bad_end: '끝 시간 형식이 잘못됐습니다' }[r.error] || ('저장 실패: ' + (r.message || r.error))
				addPending(s, end)
				s.end = end; s.pending = true
				toast(why + ' · 기록은 모아 뒀습니다')
				drawList(); updateTimes()
				return
			}
			s.end = r.end || end; s.pending = false
			removePending(s)
			toast((s.track || '곡') + ' 끝 시간 ' + s.end + ' 저장')
		}
		goNextAfterSave()
	} catch (e) {
		addPending(s, end)
		s.end = end; s.pending = true
		toast('저장하지 못했습니다 (' + e.message + ') · 기록은 모아 뒀습니다')
		drawList(); updateTimes()
	} finally {
		btn.disabled = false
	}
}
function goNextAfterSave() {
	const next = songs.findIndex((x, i) => i > curIdx && !hasEnd(x))
	if (next >= 0) selectSong(next, true)
	else if (curIdx < songs.length - 1) selectSong(curIdx + 1, true)
	else { toast('이 날짜의 곡을 모두 기록했습니다'); drawList(); updateTimes() }
}

// ── 유튜브 ────────────────────────────────────────────────────────────────────
function onYouTubeIframeAPIReady() {
	ytPlayer = new YT.Player('player', {
		width: '100%',
		height: '100%',
		playerVars: { playsinline: 1, rel: 0 },
		events: {
			onReady: function () {
				ytReady = true
				if (cur()) selectSong(curIdx, false)
			},
			onError: function (e) {
				if (e.data === 101 || e.data === 150 || e.data === 153) toast('이 영상은 페이지 안에서 재생할 수 없습니다')
			},
		},
	})
}
setInterval(function () {
	if (!ytReady) return
	updateTimes()
	if (checkEndAt >= 0 && playerTime() >= checkEndAt) {
		ytPlayer.pauseVideo()
		checkEndAt = -1
	}
}, 250)

// ── 이벤트 ────────────────────────────────────────────────────────────────────
$('dateSel').onchange = e => selectDate(e.target.value)
$('blankOnly').onchange = fillDates
$('playStartBtn').onclick = () => { checkEndAt = -1; selectSong(curIdx, true) }
$('markBtn').onclick = () => {
	const t = playerTime()
	if (!Number.isFinite(t) || loadedVideoId != cur().id) { toast('먼저 곡을 재생해 주세요'); return }
	ytPlayer.pauseVideo()
	$('endIn').value = fmt(t)
	updateParsed()
}
$('checkEndBtn').onclick = () => {
	const t = parseTime($('endIn').value)
	if (!Number.isFinite(t) || !ytReady) { toast('먼저 끝 시간을 찍어 주세요'); return }
	const s = cur()
	if (loadedVideoId != s.id) { ytPlayer.loadVideoById({ videoId: s.id, startSeconds: Math.max(0, t - 5) }); loadedVideoId = s.id }
	else { ytPlayer.seekTo(Math.max(0, t - 5), true); ytPlayer.playVideo() }
	checkEndAt = t
}
$('endIn').addEventListener('input', updateParsed)
document.querySelectorAll('.grid4 button').forEach(b => b.onclick = () => {
	let t = parseTime($('endIn').value)
	if (!Number.isFinite(t)) t = playerTime()
	if (!Number.isFinite(t)) return
	$('endIn').value = fmt(t + Number(b.dataset.d))
	updateParsed()
})
$('saveBtn').onclick = saveCurrent
$('prevBtn').onclick = () => selectSong(curIdx - 1, false)
$('nextBtn').onclick = () => selectSong(curIdx + 1, false)
$('saveUrl').value = logger.saveUrl
$('saveSecret').value = logger.saveSecret
$('saveSettingsBtn').onclick = () => {
	const url = $('saveUrl').value.trim()
	if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { toast('Apps Script 웹앱 주소(…/exec)를 넣어 주세요'); return }
	logger.saveUrl = url
	logger.saveSecret = $('saveSecret').value
	saveLoggerState()
	toast(url ? '저장 설정을 바꿨습니다' : '저장 설정을 지웠습니다')
}
$('reloadBtn').onclick = loadSheet
$('copyBtn').onclick = () => {
	const text = $('pendingOut').value
	if (!text) { toast('복사할 기록이 없습니다'); return }
	navigator.clipboard.writeText(text).then(() => toast('복사했습니다'), () => { $('pendingOut').select(); toast('길게 눌러 복사해 주세요') })
}
$('clearPendingBtn').onclick = async () => {
	if (!logger.pending.length) return
	if (!(await ask('저장 못 한 기록 ' + logger.pending.length + '개를 지울까요?', '지우기'))) return
	logger.pending = []
	saveLoggerState()
	drawPending()
	loadSheet()
}
if (!logger.saveUrl) $('settings').open = true
drawPending()
loadSheet()
