// GitHub Pages 용: 서버 없이 브라우저에서 Google Drive / Slides API 를 직접 호출한다.
// 클라이언트 ID 는 공개되어도 되는 값이다. 비밀번호(client secret)는 사용하지 않는다.
const CLIENT_ID = "263797833300-525gq76e646mf2t1e3v5injlsae7f467.apps.googleusercontent.com";
const ROOT = "1XaGFmftSqS6vKbtX5iT62oMCZadJv4WT"; // 에이전트 테스트 폴더
const PINNED = ["1pYr6speJfbxWaacns9ptV3XJKlKxzv8TthsCj20ER28", "1GIXBdcrs3gEKnQy7bu7nz0w5DoCgJCyFsLjFI6d696g"];
const M = "application/vnd.google-apps.";
const NEW_TYPES = {folder: M + "folder", doc: M + "document", sheet: M + "spreadsheet", slide: M + "presentation"};
const FIELDS = "id,name,mimeType,size,modifiedTime,webViewLink,parents,trashed";
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const SLIDES = "https://slides.googleapis.com/v1/presentations/";
const KEY = "drive-test-token";
let token = null;

const loginScreen = (show, msg = "") => {
  document.querySelector("#login").hidden = !show;
  document.querySelector("#loginMsg").textContent = msg;
};
function startAuth(onReady) {
  let client;
  document.querySelector("#loginBtn").onclick = () => {
    if (!window.google) return loginScreen(true, "Google 로그인 도구를 불러오지 못했습니다. 새로고침해 주세요.");
    client ||= google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: "https://www.googleapis.com/auth/drive",
      callback: (r) => {
        if (r.error || !google.accounts.oauth2.hasGrantedAllScopes(r, "https://www.googleapis.com/auth/drive"))
          return loginScreen(true, "드라이브 권한이 필요합니다. 다시 로그인해 권한을 허용해 주세요.");
        token = r.access_token;
        sessionStorage.setItem(KEY, JSON.stringify({token, until: Date.now() + (r.expires_in - 60) * 1000}));
        loginScreen(false); onReady();
      },
      error_callback: () => loginScreen(true, "로그인 창이 닫혔거나 차단되었습니다. 다시 시도해 주세요."),
    });
    client.requestAccessToken();
  };
  document.querySelector("#logout").onclick = () => {
    sessionStorage.removeItem(KEY);
    if (token && window.google) google.accounts.oauth2.revoke(token, () => location.reload());
    else location.reload();
  };
  const saved = JSON.parse(sessionStorage.getItem(KEY) || "null");
  if (saved && saved.until > Date.now()) { token = saved.token; loginScreen(false); onReady(); }
}

async function request(url, opt = {}) {
  const res = await fetch(url, {...opt, headers: {...opt.headers, Authorization: "Bearer " + token}});
  if (res.status === 401) {
    sessionStorage.removeItem(KEY); loginScreen(true, "로그인이 만료되었습니다. 다시 로그인해 주세요.");
    throw new Error("로그인이 만료되었습니다.");
  }
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || "요청에 실패했습니다.");
  return res;
}
const getJson = async (url, params, opt) => (await request(url + (params ? "?" + new URLSearchParams(params) : ""), opt)).json();
const send = (method, url, body) => getJson(url, null, {method, headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
const getFile = (id, fields = FIELDS) => getJson(`${DRIVE}/${encodeURIComponent(id)}`, {fields});

async function listAll(q) {
  const out = [];
  let pageToken;
  do {
    const r = await getJson(DRIVE, {q, fields: `nextPageToken,files(${FIELDS})`, pageSize: 200,
      orderBy: "folder,modifiedTime desc", ...(pageToken ? {pageToken} : {})});
    out.push(...r.files); pageToken = r.nextPageToken;
  } while (pageToken);
  return out;
}
// 테스트 폴더 안의 항목만 다루도록 상위 폴더를 확인한다.
async function trail(id) {
  const chain = [];
  for (let cur = id, i = 0; cur && i < 20; i++) {
    const f = await getFile(cur);
    if (f.trashed) break;
    chain.unshift({id: f.id, name: f.name, mimeType: f.mimeType});
    if (f.id === ROOT) return chain;
    cur = f.parents?.[0];
  }
  throw new Error("테스트 폴더 밖의 항목은 다룰 수 없습니다.");
}
async function folderOf(id) {
  const chain = await trail(id);
  if (chain.at(-1).mimeType !== NEW_TYPES.folder) throw new Error("폴더가 아닙니다.");
  return chain;
}
const patch = (id, body) => send("PATCH", `${DRIVE}/${encodeURIComponent(id)}?fields=${FIELDS}`, body);
const thumb = async (id, page) => (await getJson(`${SLIDES}${encodeURIComponent(id)}/pages/${encodeURIComponent(page)}/thumbnail`)).contentUrl;

// 로컬 서버와 같은 주소 형식을 받아 화면 코드를 그대로 쓴다.
async function api(url, opt = {}) {
  const u = new URL(url, location.href), q = u.searchParams, route = u.pathname.split("/api/")[1];
  const body = typeof opt.body === "string" ? JSON.parse(opt.body) : opt.body;
  if (route === "list") {
    const chain = await folderOf(q.get("folder") || ROOT);
    return {path: chain, items: await listAll(`'${chain.at(-1).id}' in parents and trashed=false`)};
  }
  if (route === "create") {
    await folderOf(body.folder);
    return send("POST", `${DRIVE}?fields=${FIELDS}`, {name: body.name, mimeType: NEW_TYPES[body.type], parents: [body.folder]});
  }
  if (route === "upload") {
    if (body.size > 100 * 1024 * 1024) throw new Error("파일은 100MB까지 올릴 수 있습니다.");
    await folderOf(q.get("folder"));
    const start = await request(`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=${FIELDS}`, {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-Upload-Content-Type": q.get("type") || "application/octet-stream"},
      body: JSON.stringify({name: q.get("name"), parents: [q.get("folder")]}),
    });
    return (await request(start.headers.get("Location"), {method: "PUT", body})).json();
  }
  if (route === "rename") {
    if (body.id === ROOT) throw new Error("테스트 폴더 자체는 바꿀 수 없습니다.");
    await trail(body.id);
    return patch(body.id, {name: body.name});
  }
  if (route === "trash") {
    if (body.id === ROOT) throw new Error("테스트 폴더 자체는 지울 수 없습니다.");
    if (body.restore) await folderOf((await getFile(body.id, "parents")).parents?.[0]);
    else await trail(body.id);
    return patch(body.id, {trashed: !body.restore});
  }
  if (route === "decks") {
    const inFolder = await listAll(`'${ROOT}' in parents and mimeType='${NEW_TYPES.slide}' and trashed=false`);
    const ids = [...new Set([...PINNED, ...inFolder.map((f) => f.id)])];
    const decks = await Promise.all(ids.map(async (id) => {
      try {
        const f = await getFile(id);
        if (f.trashed) return null;
        const p = await getJson(SLIDES + encodeURIComponent(id), {fields: "slides.objectId"});
        const pages = (p.slides || []).map((s) => s.objectId);
        return {id, name: f.name, modifiedTime: f.modifiedTime, pages, cover: pages[0] ? await thumb(id, pages[0]) : null};
      } catch { return null; }
    }));
    return {decks: decks.filter(Boolean)};
  }
  if (route === "thumb") {
    if (!PINNED.includes(q.get("id"))) await trail(q.get("id"));
    return {url: await thumb(q.get("id"), q.get("page"))};
  }
  throw new Error("없는 기능입니다.");
}
