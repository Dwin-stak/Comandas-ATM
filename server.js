// COMANDAS ATM · servidor propio (Node, sin dependencias externas).
// Comandas en SQLite y archivos en el volumen /data. Drive es opcional, solo para leer las carpetas del taller.
import http from 'node:http';
import { createReadStream, createWriteStream, mkdirSync, readFileSync, renameSync, rmSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import * as db from './lib/db.js';
import * as drive from './lib/drive.js';
import { leerCsv } from './lib/csv.js';

const AQUI = dirname(fileURLToPath(import.meta.url));
const ENV = process.env;
const PUERTO = Number(ENV.PORT) || 3000;
const DATOS = ENV.DATOS_DIR || (existsSync('/data') ? '/data' : join(AQUI, 'datos'));
const CLAVE = ENV.COMANDAS_CLAVE || '';
const ZONA = 'America/Bogota';
const DIAS_VISIBLES = Number(ENV.DIAS_VISIBLES) || 45;
const NUMERO_INICIAL = Number(ENV.NUMERO_INICIAL) || 1;
const MAX_ARCHIVO = (Number(ENV.MAX_ARCHIVO_MB) || 1024) * 1024 * 1024;
const ALMACEN_MAX = (Number(ENV.ALMACEN_MAX_GB) || 4.5) * 1024 ** 3;
const ARCHIVOS_DIAS = ENV.ARCHIVOS_DIAS === undefined ? 30 : Number(ENV.ARCHIVOS_DIAS);
const CARPETAS = {
  impresion: ENV.DRIVE_CARPETA_IMPRESION || '16lquEw6ze9xRsOdkTYo3G_L6DBY2wbui', // PLOTTER DE IMPRESIÓN
  corte: ENV.DRIVE_CARPETA_CORTE || '1TRmxf1b3tSMZj8nA5lJ2xY7dSdhOfZ5x' // LASER DE CORTE
};
const ARRANQUE = new Date().toISOString();

const ARCHIVOS = join(DATOS, 'archivos');
mkdirSync(join(ARCHIVOS, '.subiendo'), { recursive: true });
db.abrir(join(DATOS, 'comandas.db'));
drive.configurar(ENV.GOOGLE_CUENTA_SERVICIO);

const PAGINA = readFileSync(join(AQUI, 'public', 'index.html'));
const IMPORTAR = readFileSync(join(AQUI, 'public', 'importar.html'));

/* ───────── Utilidades ───────── */

const hoy = () => new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(new Date());
function sumarDias(iso, n) {
  const [a, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}
function claveOk(dada) {
  if (!CLAVE) return true;
  const a = Buffer.from(String(dada || '')), b = Buffer.from(CLAVE);
  return a.length === b.length && timingSafeEqual(a, b);
}
function enviar(res, codigo, datos) {
  const cuerpo = JSON.stringify(datos);
  res.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(cuerpo);
}
const error = (res, codigo, mensaje) => enviar(res, codigo, { error: mensaje });
async function leerCuerpo(req, max = 2 * 1024 * 1024) {
  const trozos = [];
  let n = 0;
  for await (const t of req) {
    n += t.length;
    if (n > max) throw Object.assign(new Error('Demasiado grande'), { codigo: 413 });
    trozos.push(t);
  }
  return Buffer.concat(trozos).toString('utf8');
}
const nombreLimpio = (n) => String(n || 'archivo').replace(/[\\/\u0000-\u001f<>:"|?*]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'archivo';
function disposicion(nombre) {
  const ascii = nombre.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '') || 'archivo';
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(nombre)}`;
}

/* ───────── Avisos en vivo (cuando alguien cambia algo, las demás pantallas se refrescan al instante) ───────── */

const oyentes = new Set();
let version = 0;
function avisarCambio() {
  version++;
  for (const res of oyentes) res.write(`data: ${version}\n\n`);
}
setInterval(() => { for (const res of oyentes) res.write(': sigue\n\n'); }, 25000).unref();

/* ───────── Limpieza del almacenamiento ───────── */

function limpiar() {
  try {
    const usados = db.referencias();
    const ahora = Date.now();
    const lista = db.archivosLocales();
    let { t: total } = db.usoBytes();
    const borrar = (a) => {
      try { rmSync(join(ARCHIVOS, a.ruta), { force: true }); } catch { }
      db.marcarBorrado(a.id);
      total -= a.tam;
    };
    for (const a of lista) {
      const edad = (ahora - Date.parse(a.creado)) / 86400000;
      const uso = usados.get(a.id);
      if (uso === undefined && edad > 2) borrar(a); // subido pero ninguna comanda lo usa (se canceló o se eliminó)
      else if (uso === true && ARCHIVOS_DIAS > 0 && edad > ARCHIVOS_DIAS) borrar(a); // comanda terminada hace tiempo
    }
    // Si aun así se está llenando el disco, se van primero los más viejos de comandas terminadas.
    for (const a of db.archivosLocales()) {
      if (total <= ALMACEN_MAX * 0.9) break;
      if (usados.get(a.id) === true) borrar(a);
    }
  } catch (e) {
    console.error('[limpieza]', e);
  }
}
setInterval(limpiar, 6 * 3600 * 1000).unref();
setTimeout(limpiar, 60000).unref();

/* ───────── Rutas ───────── */

async function subir(req, res, url) {
  const proceso = url.searchParams.get('proceso');
  if (!db.PROCESOS.includes(proceso)) return error(res, 400, 'Proceso no válido');
  const largo = Number(req.headers['content-length']) || 0;
  if (largo > MAX_ARCHIVO) return error(res, 413, `El archivo pasa de ${Math.round(MAX_ARCHIVO / 1048576)} MB`);
  if (db.usoBytes().t + largo > ALMACEN_MAX) {
    limpiar();
    if (db.usoBytes().t + largo > ALMACEN_MAX) return error(res, 507, 'El almacenamiento del servidor está lleno. Marca como listas las comandas terminadas o sube el archivo a Drive.');
  }
  const nombre = nombreLimpio(url.searchParams.get('nombre'));
  const id = 'loc_' + randomBytes(12).toString('hex');
  const fecha = hoy();
  const carpeta = drive.nombreCarpeta(fecha);
  const ruta = join(proceso, carpeta, id.slice(4, 12) + ' ' + nombre);
  const temporal = join(ARCHIVOS, '.subiendo', id);
  let recibidos = 0;
  try {
    await pipeline(req, async function* (fuente) {
      for await (const t of fuente) {
        recibidos += t.length;
        if (recibidos > MAX_ARCHIVO) throw Object.assign(new Error('Archivo demasiado grande'), { codigo: 413 });
        yield t;
      }
    }, createWriteStream(temporal));
    mkdirSync(join(ARCHIVOS, proceso, carpeta), { recursive: true });
    renameSync(temporal, join(ARCHIVOS, ruta));
  } catch (e) {
    rmSync(temporal, { force: true });
    if (!res.headersSent) error(res, e.codigo || 400, e.codigo ? e.message : 'La subida se cortó. Intenta de nuevo.');
    return;
  }
  const mime = String(req.headers['content-type'] || 'application/octet-stream').slice(0, 120);
  db.nuevoArchivo({ id, proceso, carpeta, nombre, tam: recibidos, mime, ruta });
  enviar(res, 200, { id, nombre, tam: recibidos });
}

async function bajar(req, res, id) {
  if (id.startsWith('loc_')) {
    const a = db.archivo(id);
    if (!a) return error(res, 404, 'Ese archivo no existe');
    if (a.borrado) return error(res, 410, 'Ese archivo se borró del servidor por antigüedad para liberar espacio');
    const ruta = join(ARCHIVOS, a.ruta);
    let st;
    try { st = statSync(ruta); } catch { return error(res, 404, 'El archivo no está en el disco'); }
    res.writeHead(200, {
      'content-type': a.mime || 'application/octet-stream', 'content-length': st.size,
      'content-disposition': disposicion(a.nombre), 'cache-control': 'private, max-age=86400'
    });
    return pipeline(createReadStream(ruta), res).catch(() => { });
  }
  // Archivo de Drive (elegido de la carpeta del día o de comandas antiguas).
  if (!/^[\w-]{10,}$/.test(id)) return error(res, 400, 'Archivo no válido');
  if (!drive.activo()) {
    res.writeHead(302, { location: 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id) });
    return res.end();
  }
  try {
    const f = await drive.descargar(id);
    res.writeHead(200, {
      'content-type': f.mime, ...(f.tam ? { 'content-length': f.tam } : {}),
      'content-disposition': disposicion(f.nombre), 'cache-control': 'private, max-age=3600'
    });
    await pipeline(f.flujo, res);
  } catch (e) {
    if (!res.headersSent) {
      console.error('[drive]', e.message, e.detalle || '');
      // Si la cuenta de servicio no lo ve, que el navegador lo intente con la sesión de Google del computador.
      res.writeHead(302, { location: 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(id) });
      res.end();
    } else res.destroy();
  }
}

function importarCsv(texto) {
  const filas = leerCsv(texto);
  if (filas.length < 2) throw new Error('El archivo no tiene filas');
  const cab = filas[0].map((s) => s.trim().toLowerCase());
  const col = (nombres) => { for (const n of nombres) { const i = cab.indexOf(n); if (i >= 0) return i; } return -1; };
  const I = {
    id: col(['id']), numero: col(['nº', 'no', 'numero', 'número']), fecha: col(['fecha']), creada: col(['creada']),
    cliente: col(['cliente']), telefono: col(['teléfono', 'telefono']), producto: col(['producto']), cantidad: col(['cantidad']),
    especificaciones: col(['especificaciones']), entrega: col(['entrega']), urgente: col(['urgente']),
    impresion: col(['impresión', 'impresion']), corte: col(['corte']),
    ai: col(['archivos impresión', 'archivos impresion']), ac: col(['archivos corte']), por: col(['hecha por', 'creada por'])
  };
  if (I.id < 0 || I.numero < 0 || I.cliente < 0) throw new Error('No reconozco las columnas. Descarga la hoja "Comandas" como CSV sin cambiarle nada.');
  const v = (f, i) => (i >= 0 ? String(f[i] || '').trim() : '');
  const arch = (s) => { try { const a = JSON.parse(s || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
  let nuevas = 0, repetidas = 0;
  for (const f of filas.slice(1)) {
    if (!v(f, I.id) || !v(f, I.cliente)) continue;
    const procesos = {};
    if (db.ESTADOS.includes(v(f, I.impresion))) procesos.impresion = { estado: v(f, I.impresion), archivos: arch(v(f, I.ai)) };
    if (db.ESTADOS.includes(v(f, I.corte))) procesos.corte = { estado: v(f, I.corte), archivos: arch(v(f, I.ac)) };
    const c = {
      id: v(f, I.id), numero: parseInt(v(f, I.numero), 10) || 0, fecha: v(f, I.fecha) || hoy(), creada: v(f, I.creada) || new Date().toISOString(),
      cliente: v(f, I.cliente), telefono: v(f, I.telefono), producto: v(f, I.producto) || '-', cantidad: v(f, I.cantidad),
      especificaciones: v(f, I.especificaciones), entrega: v(f, I.entrega), urgente: /^s/i.test(v(f, I.urgente)),
      creadaPor: v(f, I.por), procesos
    };
    if (!c.numero) continue;
    if (db.importar(c)) nuevas++; else repetidas++;
  }
  return { nuevas, repetidas };
}

async function rutas(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const m = req.method;

  if (m === 'GET' && (p === '/' || p === '/index.html')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(PAGINA);
  }
  if (m === 'GET' && p === '/importar') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(IMPORTAR);
  }
  if (m === 'GET' && p === '/salud') {
    const u = db.usoBytes();
    return enviar(res, 200, {
      ok: true, arranque: ARRANQUE, comandas: db.contar(), archivos: u.n,
      almacenamientoMB: Math.round(u.t / 1048576), limiteMB: Math.round(ALMACEN_MAX / 1048576),
      drive: drive.activo(), clave: !!CLAVE, volumen: DATOS === '/data'
    });
  }
  if (!p.startsWith('/api/')) return error(res, 404, 'No existe');

  const clave = req.headers['x-clave'] || url.searchParams.get('k');
  if (!claveOk(clave)) return error(res, 401, 'CLAVE');

  if (m === 'GET' && p === '/api/eventos') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    res.write(`retry: 3000\ndata: ${version}\n\n`);
    oyentes.add(res);
    req.on('close', () => oyentes.delete(res));
    return;
  }
  if (m === 'GET' && p === '/api/comandas') {
    const h = hoy();
    return enviar(res, 200, { comandas: db.listar(sumarDias(h, -DIAS_VISIBLES)), hoy: h, drive: drive.activo() });
  }
  if (m === 'POST' && p === '/api/comandas') {
    const c = db.guardar(JSON.parse(await leerCuerpo(req)), hoy(), NUMERO_INICIAL);
    avisarCambio();
    return enviar(res, 200, c);
  }
  let r = /^\/api\/comandas\/([\w-]+)\/estado$/.exec(p);
  if (m === 'POST' && r) {
    const d = JSON.parse(await leerCuerpo(req));
    db.cambiarEstado(r[1], d.proceso, d.estado);
    avisarCambio();
    return enviar(res, 200, true);
  }
  r = /^\/api\/comandas\/([\w-]+)$/.exec(p);
  if (m === 'DELETE' && r) {
    db.eliminar(r[1]);
    avisarCambio();
    return enviar(res, 200, true);
  }
  if (m === 'GET' && p === '/api/carpeta') {
    const proceso = url.searchParams.get('proceso');
    const fecha = url.searchParams.get('fecha') || hoy();
    if (!db.PROCESOS.includes(proceso) || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return error(res, 400, 'Datos no válidos');
    if (!drive.activo()) return error(res, 400, 'La conexión con Drive no está configurada en el servidor');
    return enviar(res, 200, await drive.archivosDelDia(CARPETAS[proceso], fecha));
  }
  if (m === 'PUT' && p === '/api/subir') return subir(req, res, url);
  r = /^\/api\/archivo\/([\w-]+)$/.exec(p);
  if (m === 'GET' && r) return bajar(req, res, r[1]);
  if (m === 'GET' && p === '/api/exportar') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': disposicion(`comandas-atm-${hoy()}.json`) });
    return res.end(JSON.stringify(db.todas(), null, 1));
  }
  if (m === 'POST' && p === '/api/importar') {
    const out = importarCsv(await leerCuerpo(req, 30 * 1024 * 1024));
    if (out.nuevas) avisarCambio();
    return enviar(res, 200, out);
  }
  return error(res, 404, 'No existe');
}

const servidor = http.createServer((req, res) => {
  rutas(req, res).catch((e) => {
    if (res.headersSent) return res.destroy();
    if (e instanceof SyntaxError) return error(res, 400, 'Datos no válidos');
    if (e.codigo === 413) return error(res, 413, e.message);
    const conocido = /^(Falta|Marca|Esa comanda|Estado no|No encuentro|Ese es|Drive respondió|Google no|El archivo|No reconozco)/.test(e.message);
    if (!conocido) console.error(e);
    error(res, conocido ? 400 : 500, conocido ? e.message : 'Error del servidor');
  });
});
servidor.requestTimeout = 0; // las subidas grandes pueden tardar
servidor.headersTimeout = 60000;
servidor.listen(PUERTO, () => {
  console.log(`Comandas ATM en el puerto ${PUERTO} · datos en ${DATOS} · Drive ${drive.activo() ? 'conectado (' + drive.correo() + ')' : 'sin configurar'} · clave ${CLAVE ? 'sí' : 'no'}`);
});
