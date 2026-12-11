// Base de datos de las comandas: SQLite dentro del volumen de Railway (sin servicios aparte).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const PROCESOS = ['impresion', 'corte'];
export const ESTADOS = ['pendiente', 'proceso', 'listo'];

let db;

export function abrir(ruta) {
  mkdirSync(dirname(ruta), { recursive: true });
  db = new DatabaseSync(ruta);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS comandas (
      id TEXT PRIMARY KEY,
      numero INTEGER NOT NULL UNIQUE,
      fecha TEXT NOT NULL,
      creada TEXT NOT NULL,
      cliente TEXT NOT NULL,
      telefono TEXT NOT NULL DEFAULT '',
      producto TEXT NOT NULL,
      cantidad TEXT NOT NULL DEFAULT '',
      especificaciones TEXT NOT NULL DEFAULT '',
      entrega TEXT NOT NULL DEFAULT '',
      urgente INTEGER NOT NULL DEFAULT 0,
      impresion TEXT NOT NULL DEFAULT '',
      corte TEXT NOT NULL DEFAULT '',
      archivos_impresion TEXT NOT NULL DEFAULT '[]',
      archivos_corte TEXT NOT NULL DEFAULT '[]',
      creada_por TEXT NOT NULL DEFAULT '',
      actualizada TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS comandas_fecha ON comandas (fecha);
    CREATE TABLE IF NOT EXISTS archivos (
      id TEXT PRIMARY KEY,
      proceso TEXT NOT NULL,
      carpeta TEXT NOT NULL,
      nombre TEXT NOT NULL,
      tam INTEGER NOT NULL,
      mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      ruta TEXT NOT NULL,
      creado TEXT NOT NULL,
      borrado TEXT NOT NULL DEFAULT ''
    );
  `);
  return db;
}

const txt = (v, max) => String(v == null ? '' : v).trim().slice(0, max);
const json = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };

function aComanda(f) {
  const procesos = {};
  for (const p of PROCESOS) {
    if (ESTADOS.includes(f[p])) procesos[p] = { estado: f[p], archivos: json(f['archivos_' + p]) };
  }
  return {
    id: f.id, numero: f.numero, fecha: f.fecha, creada: f.creada, cliente: f.cliente, telefono: f.telefono,
    producto: f.producto, cantidad: f.cantidad, especificaciones: f.especificaciones, entrega: f.entrega,
    urgente: !!f.urgente, creadaPor: f.creada_por, procesos
  };
}

/** Lo que muestra la web: todo lo que falta, y lo listo de los últimos `dias` días. */
export function listar(limite) {
  const filas = db.prepare(`
    SELECT * FROM comandas
    WHERE fecha >= ? OR impresion IN ('pendiente','proceso') OR corte IN ('pendiente','proceso')
    ORDER BY numero`).all(limite);
  return filas.map(aComanda);
}

export function todas() {
  return db.prepare('SELECT * FROM comandas ORDER BY numero').all().map(aComanda);
}

export function obtener(id) {
  const f = db.prepare('SELECT * FROM comandas WHERE id = ?').get(String(id));
  return f ? aComanda(f) : null;
}

/** Crea o edita. `hoy` en formato yyyy-mm-dd (hora de Colombia). */
export function guardar(d, hoy, numeroInicial = 1) {
  d = d || {};
  const cliente = txt(d.cliente, 80), producto = txt(d.producto, 80);
  if (!cliente || !producto) throw new Error('Falta el cliente o el producto');
  const procs = d.procesos || {};
  if (!PROCESOS.some((p) => procs[p])) throw new Error('Marca si lleva impresión, corte o los dos');

  let c;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (d.id) {
      c = obtener(d.id);
      if (!c) throw new Error('Esa comanda ya no existe');
    } else {
      const { mayor } = db.prepare('SELECT MAX(numero) AS mayor FROM comandas').get();
      c = { id: randomUUID(), numero: Math.max((mayor || 0) + 1, numeroInicial), fecha: hoy, creada: new Date().toISOString(), procesos: {} };
    }
    c.cliente = cliente;
    c.telefono = txt(d.telefono, 20);
    c.producto = producto;
    c.cantidad = txt(d.cantidad, 20);
    c.especificaciones = txt(d.especificaciones, 600);
    c.entrega = /^\d{4}-\d{2}-\d{2}$/.test(d.entrega || '') ? d.entrega : '';
    c.urgente = !!d.urgente;
    c.creadaPor = txt(d.creadaPor, 30);
    const nuevos = {};
    for (const p of PROCESOS) {
      if (!procs[p]) continue;
      nuevos[p] = {
        estado: (c.procesos[p] && c.procesos[p].estado) || 'pendiente',
        archivos: (procs[p].archivos || []).slice(0, 20)
          .map((a) => ({ id: txt(a.id, 80), nombre: txt(a.nombre, 200), tam: Number(a.tam) || 0 }))
          .filter((a) => /^[\w-]{10,}$/.test(a.id))
      };
    }
    c.procesos = nuevos;
    escribir(c);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return c;
}

function escribir(c) {
  const p = c.procesos || {};
  db.prepare(`
    INSERT INTO comandas (id, numero, fecha, creada, cliente, telefono, producto, cantidad, especificaciones, entrega,
      urgente, impresion, corte, archivos_impresion, archivos_corte, creada_por, actualizada)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET cliente=excluded.cliente, telefono=excluded.telefono, producto=excluded.producto,
      cantidad=excluded.cantidad, especificaciones=excluded.especificaciones, entrega=excluded.entrega,
      urgente=excluded.urgente, impresion=excluded.impresion, corte=excluded.corte,
      archivos_impresion=excluded.archivos_impresion, archivos_corte=excluded.archivos_corte,
      creada_por=excluded.creada_por, actualizada=excluded.actualizada`).run(
    c.id, c.numero, c.fecha, c.creada, c.cliente, c.telefono || '', c.producto, c.cantidad || '', c.especificaciones || '',
    c.entrega || '', c.urgente ? 1 : 0, p.impresion ? p.impresion.estado : '', p.corte ? p.corte.estado : '',
    JSON.stringify(p.impresion ? p.impresion.archivos : []), JSON.stringify(p.corte ? p.corte.archivos : []),
    c.creadaPor || '', new Date().toISOString());
}

export function cambiarEstado(id, proceso, estado) {
  if (!PROCESOS.includes(proceso) || !ESTADOS.includes(estado)) throw new Error('Estado no válido');
  const c = obtener(id);
  if (!c) throw new Error('Esa comanda ya no existe');
  if (!c.procesos[proceso]) throw new Error('Esa comanda no lleva ' + proceso);
  db.prepare(`UPDATE comandas SET ${proceso} = ?, actualizada = ? WHERE id = ?`).run(estado, new Date().toISOString(), c.id);
  return true;
}

export function eliminar(id) {
  db.prepare('DELETE FROM comandas WHERE id = ?').run(String(id));
  return true;
}

/** Para importar comandas antiguas (de la hoja de Google) sin repetir las que ya están. */
export function importar(c) {
  if (obtener(c.id)) return false;
  if (db.prepare('SELECT 1 FROM comandas WHERE numero = ?').get(c.numero)) return false;
  escribir(c);
  return true;
}

/* ───────── Archivos guardados en el volumen ───────── */

export function nuevoArchivo(a) {
  db.prepare('INSERT INTO archivos (id, proceso, carpeta, nombre, tam, mime, ruta, creado) VALUES (?,?,?,?,?,?,?,?)')
    .run(a.id, a.proceso, a.carpeta, a.nombre, a.tam, a.mime, a.ruta, new Date().toISOString());
}

export function archivo(id) {
  return db.prepare('SELECT * FROM archivos WHERE id = ?').get(String(id)) || null;
}

export function archivosLocales() {
  return db.prepare("SELECT * FROM archivos WHERE borrado = '' ORDER BY creado").all();
}

export function marcarBorrado(id) {
  db.prepare('UPDATE archivos SET borrado = ? WHERE id = ?').run(new Date().toISOString(), id);
}

export function usoBytes() {
  return db.prepare("SELECT COALESCE(SUM(tam),0) AS t, COUNT(*) AS n FROM archivos WHERE borrado = ''").get();
}

/** Qué archivos usa cada comanda, y si esa comanda ya está terminada. */
export function referencias() {
  const usados = new Map();
  for (const f of db.prepare('SELECT impresion, corte, archivos_impresion, archivos_corte FROM comandas').all()) {
    const lista = [];
    const estados = [];
    for (const p of PROCESOS) if (ESTADOS.includes(f[p])) { estados.push(f[p]); lista.push(...json(f['archivos_' + p])); }
    const terminada = estados.length > 0 && estados.every((e) => e === 'listo');
    for (const a of lista) {
      const antes = usados.get(a.id);
      usados.set(a.id, antes === false ? false : terminada); // si alguna comanda abierta lo usa, no está terminado
    }
  }
  return usados;
}

export function contar() {
  return db.prepare('SELECT COUNT(*) AS n FROM comandas').get().n;
}
