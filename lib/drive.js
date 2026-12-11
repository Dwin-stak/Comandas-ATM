// Lectura opcional de las carpetas de Drive del taller (PLOTTER DE IMPRESIÓN y LASER DE CORTE).
// Usa una cuenta de servicio de Google con permiso de lector en esas carpetas. Sin ella todo lo demás funciona.
import { createSign } from 'node:crypto';
import { Readable } from 'node:stream';

const MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const API = 'https://www.googleapis.com/drive/v3';

let cuenta = null;
let token = null, vence = 0;

export function configurar(jsonTexto) {
  if (!jsonTexto) return false;
  try {
    const c = JSON.parse(jsonTexto.trim().startsWith('{') ? jsonTexto : Buffer.from(jsonTexto, 'base64').toString('utf8'));
    if (!c.client_email || !c.private_key) throw new Error('faltan client_email o private_key');
    cuenta = c;
    return true;
  } catch (e) {
    console.error('[drive] GOOGLE_CUENTA_SERVICIO no es válida:', e.message);
    return false;
  }
}

export const activo = () => !!cuenta;
export const correo = () => (cuenta ? cuenta.client_email : '');

/** "2026-11-11" → "11 NOV 26", igual a como ya nombran las carpetas. */
export function nombreCarpeta(iso) {
  const p = iso.split('-');
  return (+p[2]) + ' ' + MESES[+p[1] - 1] + ' ' + p[0].slice(-2);
}

const b64u = (s) => Buffer.from(s).toString('base64url');

async function acceso() {
  if (token && Date.now() < vence) return token;
  const ahora = Math.floor(Date.now() / 1000);
  const cab = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const cuerpo = b64u(JSON.stringify({
    iss: cuenta.client_email, scope: 'https://www.googleapis.com/auth/drive.readonly',
    aud: 'https://oauth2.googleapis.com/token', iat: ahora, exp: ahora + 3600
  }));
  const firma = createSign('RSA-SHA256').update(cab + '.' + cuerpo).sign(cuenta.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: cab + '.' + cuerpo + '.' + firma })
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Google no aceptó la cuenta de servicio: ' + (j.error_description || j.error || r.status));
  token = j.access_token;
  vence = Date.now() + (j.expires_in - 120) * 1000;
  return token;
}

async function pedir(ruta, params) {
  const url = new URL(API + ruta);
  for (const [k, v] of Object.entries({ supportsAllDrives: 'true', ...params })) url.searchParams.set(k, v);
  const r = await fetch(url, { headers: { authorization: 'Bearer ' + (await acceso()) } });
  if (!r.ok) {
    const t = await r.text();
    const e = new Error(r.status === 404 ? 'No encuentro eso en Drive (¿la carpeta está compartida con la cuenta de servicio?)' : 'Drive respondió ' + r.status);
    e.detalle = t.slice(0, 300);
    e.codigo = r.status;
    throw e;
  }
  return r;
}

const q = (s) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

/** Archivos que ya están en la carpeta del día (para elegirlos sin volver a subirlos). */
export async function archivosDelDia(carpetaRaiz, iso) {
  const nombre = nombreCarpeta(iso);
  const dirs = await (await pedir('/files', {
    q: `'${q(carpetaRaiz)}' in parents and name = '${q(nombre)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
    fields: 'files(id)', includeItemsFromAllDrives: 'true', pageSize: '5'
  })).json();
  if (!dirs.files || !dirs.files.length) return [];
  const salida = [];
  for (const d of dirs.files) {
    const r = await (await pedir('/files', {
      q: `'${q(d.id)}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`,
      fields: 'files(id,name,size,modifiedTime)', orderBy: 'modifiedTime desc', includeItemsFromAllDrives: 'true', pageSize: '200'
    })).json();
    for (const f of r.files || []) salida.push({ id: f.id, nombre: f.name, tam: Number(f.size) || 0, t: f.modifiedTime });
  }
  salida.sort((a, b) => (a.t < b.t ? 1 : -1));
  return salida.map(({ id, nombre, tam }) => ({ id, nombre, tam }));
}

/** Descarga un archivo de Drive como flujo, para pasarlo directo al navegador. */
export async function descargar(id) {
  const meta = await (await pedir('/files/' + encodeURIComponent(id), { fields: 'name,size,mimeType' })).json();
  if (/^application\/vnd\.google-apps\./.test(meta.mimeType)) throw new Error('Ese es un documento de Google, no un archivo para descargar');
  const r = await pedir('/files/' + encodeURIComponent(id), { alt: 'media' });
  return { nombre: meta.name, tam: Number(meta.size) || 0, mime: meta.mimeType || 'application/octet-stream', flujo: Readable.fromWeb(r.body) };
}
