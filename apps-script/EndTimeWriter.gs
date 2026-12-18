/**
 * 끝 시간 기록 페이지(end-logger.html)가 보내는 끝 시간을 Total 시트에 쓰는 Apps Script 웹앱.
 * "Watame's Song TotalList" 시트에서 [확장 프로그램 → Apps Script]로 열어 붙여 넣고 웹앱으로 배포한다.
 * 비밀값은 코드에 쓰지 말고 [프로젝트 설정 → 스크립트 속성]에 SECRET 으로 넣는다.
 *
 * 요청(JSON): { secret, id, start, trackName, end, overwrite }
 * 응답(JSON): { ok:true, row, end } 또는 { ok:false, error, ... }
 */
const SHEET_NAME = 'Total';

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply_({ ok: false, error: 'busy' });
  try {
    const req = JSON.parse(e.postData.contents);
    const secret = PropertiesService.getScriptProperties().getProperty('SECRET');
    if (!secret || req.secret !== secret) return reply_({ ok: false, error: 'bad_secret' });

    const end = String(req.end || '');
    if (!/^\d{2}:\d{2}:\d{2}$/.test(end)) return reply_({ ok: false, error: 'bad_end' });

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAME);
    const data = sheet.getDataRange().getDisplayValues();
    const head = data[0].map(function (h) { return String(h).trim().toUpperCase(); });
    const cId = head.indexOf('ID'), cStart = head.indexOf('START'), cEnd = head.indexOf('END'), cTrack = head.indexOf('TRACKNAME');
    if (cId < 0 || cStart < 0 || cEnd < 0 || cTrack < 0) return reply_({ ok: false, error: 'bad_header' });

    // 행 번호는 바뀔 수 있으니 영상 ID + 시작 시각으로 찾는다
    const hits = [];
    for (let r = 1; r < data.length; r++) {
      if (data[r][cId] === String(req.id) && data[r][cStart] === String(req.start)) hits.push(r);
    }
    if (hits.length === 0) return reply_({ ok: false, error: 'not_found' });
    if (hits.length > 1) return reply_({ ok: false, error: 'ambiguous', count: hits.length });

    const r = hits[0];
    if (data[r][cTrack] !== String(req.trackName || '')) {
      return reply_({ ok: false, error: 'track_mismatch', sheetTrack: data[r][cTrack] });
    }
    const old = data[r][cEnd];
    if (old && old !== end && !req.overwrite) return reply_({ ok: false, error: 'exists', end: old });

    const cell = sheet.getRange(r + 1, cEnd + 1);
    cell.setNumberFormat('@');   // 기존 START/END 칸처럼 텍스트로 둔다
    cell.setValue(end);
    return reply_({ ok: true, row: r + 1, end: end });
  } catch (err) {
    return reply_({ ok: false, error: 'exception', message: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function reply_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
