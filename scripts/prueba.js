// Prueba de punta a punta: arranca el servidor con datos temporales y recorre todo lo que usa la pantalla.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const dir = mkdtempSync(join(tmpdir(), 'comandas-'));
const PORT = 3999, B = 'http://127.0.0.1:' + PORT;
const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server.js'], {
  env: { ...process.env, PORT, DATOS_DIR: dir, COMANDAS_CLAVE: 'taller', NUMERO_INICIAL: '500' }, stdio: 'inherit'
});
const H = { 'x-clave': 'taller', 'content-type': 'application/json' };
const j = async (r) => ({ s: r.status, b: await r.json() });
try {
  for (let i = 0; i < 50; i++) { try { await fetch(B + '/salud'); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  assert.equal((await fetch(B + '/api/comandas')).status, 401);
  let r = await j(await fetch(B + '/api/comandas', { headers: H }));
  assert.equal(r.b.comandas.length, 0);
  assert.equal(r.b.drive, false);

  // subir un archivo
  const datos = Buffer.alloc(3 * 1024 * 1024, 7);
  r = await j(await fetch(B + '/api/subir?proceso=impresion&nombre=' + encodeURIComponent('pendón 80x200.pdf'), { method: 'PUT', headers: { 'x-clave': 'taller', 'content-type': 'application/pdf' }, body: datos }));
  assert.equal(r.s, 200); assert.equal(r.b.tam, datos.length); assert.match(r.b.id, /^loc_/);
  const arch = r.b;

  // crear comanda
  const eventos = await fetch(B + '/api/eventos?k=taller');
  const lector = eventos.body.getReader();
  await lector.read();
  r = await j(await fetch(B + '/api/comandas', { method: 'POST', headers: H, body: JSON.stringify({ cliente: 'Café', producto: 'Stickers', urgente: true, procesos: { impresion: { archivos: [arch] }, corte: { archivos: [] } } }) }));
  assert.equal(r.s, 200); assert.equal(r.b.numero, 500);
  const id = r.b.id;
  const ev = new TextDecoder().decode((await lector.read()).value);
  assert.match(ev, /data: 1/);
  lector.cancel();

  // segunda comanda: número sigue
  r = await j(await fetch(B + '/api/comandas', { method: 'POST', headers: H, body: JSON.stringify({ cliente: 'B', producto: 'C', procesos: { corte: {} } }) }));
  assert.equal(r.b.numero, 501);

  // estado
  r = await j(await fetch(B + `/api/comandas/${id}/estado`, { method: 'POST', headers: H, body: JSON.stringify({ proceso: 'corte', estado: 'listo' }) }));
  assert.equal(r.s, 200);
  r = await j(await fetch(B + `/api/comandas/${id}/estado`, { method: 'POST', headers: H, body: JSON.stringify({ proceso: 'corte', estado: 'malo' }) }));
  assert.equal(r.s, 400);

  // editar conserva estados
  r = await j(await fetch(B + '/api/comandas', { method: 'POST', headers: H, body: JSON.stringify({ id, cliente: 'Café 2', producto: 'Stickers', procesos: { impresion: { archivos: [arch] }, corte: { archivos: [] } } }) }));
  assert.equal(r.b.procesos.corte.estado, 'listo'); assert.equal(r.b.numero, 500);

  // descargar
  const d = await fetch(B + '/api/archivo/' + arch.id + '?k=taller');
  assert.equal(d.status, 200);
  assert.match(d.headers.get('content-disposition'), /filename\*=UTF-8''pend%C3%B3n/);
  assert.equal((await d.arrayBuffer()).byteLength, datos.length);
  // archivo de Drive sin cuenta de servicio → redirige a Drive
  const dr = await fetch(B + '/api/archivo/16lquEw6ze9xRsOdkTYo3G_L6DBY2wbui?k=taller', { redirect: 'manual' });
  assert.equal(dr.status, 302);

  // importar CSV con el formato de la hoja
  const csv = 'ID,Nº,Fecha,Creada,Cliente,Teléfono,Producto,Cantidad,Especificaciones,Entrega,Urgente,Impresión,Corte,Archivos impresión,Archivos corte,Hecha por,Actualizada\n' +
    'abc-1,12,2026-11-20,2026-11-20T10:00:00Z,"Panadería ""La Espiga""",300,Pendón,2,"80x200\nlona",,SI,proceso,,"[{""id"":""1AbCdEfGhIjK"",""nombre"":""p.pdf"",""tam"":10}]",,Laura,x\n';
  r = await j(await fetch(B + '/api/importar', { method: 'POST', headers: { 'x-clave': 'taller' }, body: csv }));
  assert.deepEqual(r.b, { nuevas: 1, repetidas: 0 });
  r = await j(await fetch(B + '/api/importar', { method: 'POST', headers: { 'x-clave': 'taller' }, body: csv }));
  assert.deepEqual(r.b, { nuevas: 0, repetidas: 1 });
  r = await j(await fetch(B + '/api/comandas', { headers: H }));
  const imp = r.b.comandas.find((c) => c.id === 'abc-1');
  assert.equal(imp.cliente, 'Panadería "La Espiga"'); assert.equal(imp.especificaciones, '80x200\nlona'); assert.equal(imp.urgente, true);
  assert.equal(imp.procesos.impresion.archivos[0].id, '1AbCdEfGhIjK');

  // eliminar
  assert.equal((await fetch(B + '/api/comandas/' + id, { method: 'DELETE', headers: H })).status, 200);
  r = await j(await fetch(B + '/api/comandas', { headers: H }));
  assert.equal(r.b.comandas.length, 2);
  r = await j(await fetch(B + '/salud'));
  assert.equal(r.b.archivos, 1);
  const pag = await fetch(B + '/');
  assert.match(await pag.text(), /ATM_SERVIDOR=1/);
  console.log('Todo bien');
} finally {
  srv.kill();
  rmSync(dir, { recursive: true, force: true });
}
