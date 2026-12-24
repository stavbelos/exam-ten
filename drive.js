// Google's own window for picking a file from Drive. The page can read only the files picked there.
import { DRIVE } from "./config.js";

const DOC = "application/vnd.google-apps.document", PDF = "application/pdf";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const BLOCKED = "החלון של Google לא נטען. ייתכן שחוסם פרסומות או רשת בית הספר חוסמים אותו. אפשר להעלות את הקובץ מהמחשב.";
export const enabled = Boolean(DRIVE.clientId && DRIVE.apiKey && DRIVE.appId);

const script = src => new Promise((done, stop) => {
  document.head.append(Object.assign(document.createElement("script"), { src, onload: done, onerror: () => stop(new Error(BLOCKED)) }));
});
let ready = null, token = null;

/** Load Google's code ahead of the click, because browsers allow a sign-in window only right after one. */
export function prepare() {
  return ready ||= Promise.all([
    script("https://accounts.google.com/gsi/client"),
    script("https://apis.google.com/js/api.js").then(() => new Promise((callback, stop) =>
      gapi.load("picker", { callback, onerror: () => stop(new Error(BLOCKED)), timeout: 15000, ontimeout: () => stop(new Error(BLOCKED)) }))),
  ]).catch(e => { ready = null; throw e; });
}

const signIn = () => token && token.until > Date.now() ? token.value : new Promise((done, stop) => {
  google.accounts.oauth2.initTokenClient({
    client_id: DRIVE.clientId, scope: "https://www.googleapis.com/auth/drive.file",
    callback: r => {
      if (r.error) return stop(new Error("לא ניתנה גישה ל-Drive. אפשר לנסות שוב, או להעלות את הקובץ מהמחשב."));
      token = { value: r.access_token, until: Date.now() + (r.expires_in - 60) * 1000 };  // in memory only
      done(token.value);
    },
    error_callback: e => e.type === "popup_closed" ? done(null)
      : stop(new Error("חלון הכניסה של Google לא נפתח. יש לאפשר לאתר הזה חלונות קופצים ולנסות שוב.")),
  }).requestAccessToken({ prompt: "" });
});

const choose = (access, types, title) => new Promise(done => {
  const { picker } = google, view = new picker.DocsView(picker.ViewId.DOCS).setMimeTypes(types.join()).setMode(picker.DocsViewMode.LIST);
  new picker.PickerBuilder().addView(view).setOAuthToken(access).setDeveloperKey(DRIVE.apiKey).setAppId(DRIVE.appId)
    .setOrigin(location.origin).setLocale("iw").setTitle(title)
    .setCallback(r => { if (r.action === picker.Action.PICKED) done(r.docs[0]); else if (r.action === picker.Action.CANCEL) done(null); })
    .build().setVisible(true);
});

/** Resolves to {name, read()} for the picked file, or null if the window was closed. A questionnaire unless told otherwise. */
export async function pick({ types = [DOC, DOCX, PDF], title = "בחירת שאלון" } = {}) {
  await prepare();
  const access = await signIn();
  const file = access && await choose(access, types, title);
  if (!file) return null;
  return { name: file.name, read: async () => {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}`;
    const r = await fetch(file.mimeType === DOC ? `${url}/export?mimeType=${encodeURIComponent(DOCX)}` : `${url}?alt=media&supportsAllDrives=true`,
      { headers: { Authorization: "Bearer " + access } }).catch(() => null);
    if (!r?.ok) throw new Error("לא הצלחנו לקרוא את הקובץ מ-Drive. אפשר להוריד אותו למחשב ולהעלות אותו משם.");
    return r.arrayBuffer();
  } };
}
