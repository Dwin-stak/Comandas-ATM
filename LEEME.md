# Comandas ATM (servidor propio)

La web de comandas del taller, ahora en un servidor propio en Railway con su base de datos. Reemplaza la
versión de Google Apps Script + hoja de cálculo. La pantalla es la misma: ver comandas, filtrar Impresión o
Corte, estados Pendiente / En proceso / Listo, descargar el archivo con un botón.

## Qué cambió

| Antes (Apps Script) | Ahora (Railway) |
|---|---|
| Comandas en una hoja de Google | Base de datos SQLite en el volumen del servidor (`/data/comandas.db`) |
| Archivos subidos a Drive por la web, por partes de 8 MB | Archivos guardados en el volumen (`/data/archivos/impresion/11 NOV 26/...`), subida directa con barra de avance |
| Descarga por Drive (aviso de virus en archivos grandes) | Descarga directa desde el servidor, sin Drive ni aviso |
| Pantallas se refrescaban cada 20 s | Se actualizan al instante cuando alguien crea o cambia una comanda |
| Franja gris de Google arriba, límites diarios de Apps Script | Sin franja ni límites de Google |

Drive queda **opcional**: solo hace falta para el botón "Ya lo subí a Drive" (elegir un archivo que ya está en
la carpeta del día) y para descargar archivos de comandas antiguas. Sin configurarlo, ese botón no aparece y los
archivos de Drive de comandas viejas se abren con el enlace normal de Drive.

## Ponerlo en Railway (una vez, unos 5 minutos)

1. En Railway, dentro del proyecto donde está Despachos, pulsa **+ Create → GitHub Repo** y elige
   `Dwin-stak/comandas-atm`. Queda como un servicio aparte; Despachos no se toca.
2. En el servicio nuevo: clic derecho → **Attach volume** (o Settings → Volumes) con ruta de montaje `/data`.
3. **Variables**: agrega `COMANDAS_CLAVE` con la clave que quieras para el taller. Opcional: `NUMERO_INICIAL`
   para seguir la numeración que traían (ver `.env.example` para el resto).
4. **Settings → Networking → Generate Domain**. Esa es la dirección de las comandas.
5. Abre `https://TU-DOMINIO/salud`: debe decir `"ok": true`.

Cada push a `main` vuelve a publicar solo.

## Pasar las comandas de la hoja de Google (si ya la estaban usando)

1. Abre la hoja **Comandas ATM** → Archivo → Descargar → **CSV**.
2. Entra a `https://TU-DOMINIO/importar`, elige el archivo y pulsa Importar. No repite las que ya estén.
   Los archivos de esas comandas siguen en Drive y se descargan desde allí.

## Espacio de los archivos

El volumen de Railway en el plan Hobby es de 5 GB. Para que no se llene, el servidor limpia solo:

- archivos que no quedaron en ninguna comanda (formulario cancelado o comanda eliminada), a los 2 días;
- archivos de comandas ya **listas**, a los 30 días (`ARCHIVOS_DIAS`);
- si aun así pasa de `ALMACEN_MAX_GB` (4,5 GB), borra primero los más viejos de comandas listas.

Nunca borra archivos de comandas pendientes o en proceso. `/salud` muestra cuánto espacio se está usando.
La web es la cola de trabajo, no el archivo histórico: si quieren guardar los diseños para siempre, sigan
dejando una copia en Drive.

## Conectar Drive (opcional, para "Ya lo subí a Drive")

1. En <https://console.cloud.google.com> crea un proyecto, activa **Google Drive API**.
2. IAM → Cuentas de servicio → Crear. Luego Claves → Agregar clave → JSON. Se descarga un archivo.
3. En Drive, comparte las carpetas **PLOTTER DE IMPRESIÓN** y **LASER DE CORTE** con el correo de esa cuenta
   de servicio (termina en `iam.gserviceaccount.com`) como **Lector**.
4. En Railway pega el contenido completo del JSON en la variable `GOOGLE_CUENTA_SERVICIO`.

Solo lee: no sube ni borra nada en Drive. Si cambian de carpeta: `DRIVE_CARPETA_IMPRESION` y `DRIVE_CARPETA_CORTE`.

## Para quien programe

- `node server.js` arranca en http://localhost:3000 (datos en `./datos`). Node 22.13 o más nuevo, sin dependencias.
- La pantalla se edita en `src/app.html`; `npm run build` genera `public/index.html` y `demo/comandas-demo.html`.
- `npm test` prueba de punta a punta: crear, editar, estados, subir, descargar, importar, eliminar, avisos en vivo.
- `/api/exportar` (con la clave) baja todas las comandas en JSON como respaldo.
