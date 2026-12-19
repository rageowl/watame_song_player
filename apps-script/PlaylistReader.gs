/**
 * 모바일 플레이어(mobile.html)가 PC 플레이어의 재생목록 내보내기 글을 구글 문서에서 읽어 가는 Apps Script 웹앱 기능.
 * 끝 시간 기록용 EndTimeWriter.gs 와 같은 Apps Script 프로젝트에 [파일 추가 → 스크립트]로 새 파일을 만들어 붙여 넣는다.
 * 읽을 문서는 코드에 쓰지 말고 [프로젝트 설정 → 스크립트 속성]에 PLAYLIST_FILE_ID 로 문서 주소나 ID를 넣는다.
 * 이 웹앱은 그 문서 하나만 읽는다. 요청에서 다른 문서를 고를 수 없다.
 *
 * 요청: GET <웹앱 주소>?action=playlist
 * 응답(JSON): { ok:true, name, updated, text } 또는 { ok:false, error, message }
 */

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action !== 'playlist') return playlistJson_({ ok: false, error: 'unknown_action' });
  try {
    const id = playlistFileId_();
    if (!id) return playlistJson_({ ok: false, error: 'no_file_id' });
    const doc = DocumentApp.openById(id);
    return playlistJson_({ ok: true, name: doc.getName(), text: doc.getBody().getText() });
  } catch (err) {
    return playlistJson_({ ok: false, error: 'exception', message: String(err) });
  }
}

// 스크립트 속성 PLAYLIST_FILE_ID 에서 문서 ID를 꺼낸다. 문서 주소 전체를 넣어도 된다.
function playlistFileId_() {
  const raw = String(PropertiesService.getScriptProperties().getProperty('PLAYLIST_FILE_ID') || '').trim();
  const m = raw.match(/\/d\/([-\w]{20,})/);
  return m ? m[1] : raw;
}

function playlistJson_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 편집기에서 한 번 실행하면 문서 읽기 권한을 허용하는 창이 뜨고, 로그에 문서 이름과 글자 수가 나온다.
function testPlaylistRead() {
  const id = playlistFileId_();
  if (!id) throw new Error('스크립트 속성 PLAYLIST_FILE_ID 가 비어 있습니다.');
  const doc = DocumentApp.openById(id);
  Logger.log(doc.getName() + ': ' + doc.getBody().getText().length + '자');
}
