// Arma las páginas finales a partir de src/app.html (la pantalla del taller).
//   public/index.html  → la que sirve el servidor
//   demo/comandas-demo.html → la misma con datos de ejemplo, se abre con doble clic
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const app = readFileSync(new URL('../src/app.html', import.meta.url), 'utf8');
const cab = '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#071330"></head><body>\n';
mkdirSync(new URL('../demo/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/index.html', import.meta.url), cab + '<script>window.ATM_SERVIDOR=1</script>\n' + app + '\n</body></html>\n');
writeFileSync(new URL('../demo/comandas-demo.html', import.meta.url), cab + app + '\n</body></html>\n');
console.log('Listo: public/index.html y demo/comandas-demo.html');
