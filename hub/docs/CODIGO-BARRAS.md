# Codigo de barras: criterio unico Stock <-> Caja

Documento oficial de identificacion de productos por codigo de barras en EROika.

## Regla principal

**El codigo de barras es la referencia para encontrar un producto.** El SKU interno no se usa para buscar: es un
identificador tecnico que genera el hub y que no se muestra ni se escribe en las interfaces.

## Donde vive el criterio

| Pieza | Archivo | Rol |
| --- | --- | --- |
| Hub (servidor compartido) | `eroika-local-hub/src/barcode.js` | Fuente de verdad: normaliza, compara y expone la busqueda |
| Caja (front) | `Gestor Caja minorista Accesorios/Services/catalog/barcode.js` | Espejo exacto para la busqueda instantanea en el catalogo |
| Stock (front + back) | `Proyecto Gestor Stock Minorista Accesorios/backend/services/barcode.js` | Espejo exacto para guardar y validar el codigo |

Las tres implementaciones son identicas y hay un test que lo verifica
(`Gestor Caja minorista Accesorios/Services/tests/barcode.test.js`).

## Normalizacion

1. El codigo se trata **siempre como texto**: nunca se pasa por `Number()`, asi se conservan los ceros iniciales
   (`0012345678905` sigue siendo `0012345678905`).
2. Se eliminan los caracteres invisibles o de control: CR, LF, tabuladores, NUL, BOM (`﻿`), espacio duro
   (` `) y zero width.
3. Se recortan los espacios del principio y del final.
4. Los espacios internos se colapsan a uno solo.
5. Mayusculas: el codigo se guarda en mayusculas.

La **clave de comparacion** (`barcodeKey`) es el codigo normalizado sin espacios ni guiones, en mayusculas.

## Comparacion

- La busqueda es **exacta** sobre la clave normalizada. No hay busqueda aproximada ni coincidencias parciales.
- Un codigo que no existe devuelve `404` con el mensaje `El codigo X no esta registrado en el catalogo.`
- Un codigo repetido en dos productos se rechaza al guardar (`Ese codigo de barras ya esta registrado en otro
  producto.`), con la misma normalizacion: `7798123456888` y ` 7798123456888 ` son el mismo codigo.

## Endpoints del hub

| Endpoint | Uso |
| --- | --- |
| `GET /api/products/barcode?code=...` | **Busqueda canonica por codigo de barras** (la que usa Caja) |
| `GET /api/products/code?code=...` | Busqueda heredada por id / SKU / codigo de barras |
| `GET /api/products` | Catalogo completo (lo usan Caja y Stock) |
| `POST /api/products` | Alta de producto (lo usa Stock) |

## Como entra el codigo en cada proyecto

### Stock (`frontend/src/services/barcodeScanner.js`)

Los tres metodos de captura usan la misma normalizacion:

- **Lector USB/Bluetooth** (teclado): `attachBarcodeCapture` acumula las teclas y confirma con Enter.
- **Teclado**: el mismo campo, escribiendo el codigo a mano.
- **Camara**: `startCameraScanner` con `BarcodeDetector` nativo o ZXing.

El codigo se guarda con `normalizeBarcode` en el alta y en la edicion (`backend/controllers/inventoryController.js`).

### Caja (`Front/views/PosView.jsx`)

- El escaner USB/Bluetooth (`Front/hooks/useBarcodeScanner.js`) y la camara (`ScannerPanel`) llegan a `handleScan`.
- `handleScan` normaliza el codigo y busca primero en el catalogo cargado y, si no esta, en
  `GET /api/products/barcode` (el hub).
- La busqueda manual (`Front/components/pos/ManualCodeModal.jsx`) usa **el mismo criterio**: si el texto normalizado
  coincide exactamente con un codigo de barras, ese producto se selecciona; si no, se filtra por nombre.
- El Enter duplicado del lector se ignora (ventana de 1,5 s, `isRepeatedScan`).

## SKU

- El alta de producto en Stock **ya no pide SKU**: el hub lo genera (`ERK-001`, o el propio codigo de barras si no
  choca con uno historico).
- Caja no muestra el SKU: muestra el codigo de barras.
- Un producto con SKU historico (`ERK-016`) sigue encontrandose por su codigo de barras sin migrar nada.

## Pruebas

```bash
cd eroika-local-hub && npm test                                  # incluye test/barcode.test.js
cd "Gestor Caja minorista Accesorios" && npx vitest run Services/tests/barcode.test.js Services/tests/stockScanner.test.js
cd "Proyecto Gestor Stock Minorista Accesorios/frontend" && npm run build
```
