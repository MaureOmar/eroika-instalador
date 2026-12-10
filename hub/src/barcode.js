'use strict'

/**
 * Criterio unico de identificacion de productos por codigo de barras.
 *
 * Stock y Caja usan estas mismas reglas (el hub es el servidor compartido), asi
 * que un codigo guardado desde Stock siempre se encuentra en Caja.
 *
 * - El codigo se trata SIEMPRE como texto: nunca se convierte a numero, para
 *   no perder los ceros iniciales.
 * - Se eliminan los caracteres invisibles o de control que suelen venir del
 *   lector (CR, LF, BOM, espacios duros, zero width).
 * - Se ignoran espacios al principio y al final, y los espacios internos se
 *   colapsan a uno solo.
 * - La comparacion es EXACTA sobre la clave normalizada: no hay busqueda
 *   aproximada ni coincidencias parciales.
 */

const INVISIBLE_CODEPOINTS = new Set([
  0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
  0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f,
  0x7f, 0xa0, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2028, 0x2029, 0xfeff,
]);

/** Quita los caracteres invisibles o de control que envia el lector. */
function stripInvisibleCharacters(value) {
  let result = '';
  for (const character of String(value ?? '')) {
    if (INVISIBLE_CODEPOINTS.has(character.codePointAt(0))) continue;
    result += character;
  }
  return result;
}

/** Codigo de barras normalizado para guardar y mostrar. */
function normalizeBarcode(value) {
  return stripInvisibleCharacters(value)
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

/** Clave de comparacion: sin mayusculas, sin espacios y sin guiones. */
function barcodeKey(value) {
  return normalizeBarcode(value).replace(/[\s-]/g, '');
}

/** Busca un producto por codigo de barras (coincidencia exacta). */
function findProductByBarcode(products, code) {
  const key = barcodeKey(code);
  if (!key) return null;
  for (const product of products ?? []) {
    if (barcodeKey(product?.barcode) === key) return product;
  }
  return null;
}

const BARCODE_MIN_LENGTH = 4;
const BARCODE_MAX_LENGTH = 64;
const BARCODE_ALLOWED_CHARACTERS = /^[A-Z0-9][A-Z0-9\-_ ]*$/;

/**
 * Valida que un codigo pueda usarse como identificador de producto:
 * entre 4 y 64 caracteres, con letras, numeros, guiones o guiones bajos.
 */
function isValidBarcode(value) {
  const normalized = normalizeBarcode(value);
  if (normalized.length < BARCODE_MIN_LENGTH || normalized.length > BARCODE_MAX_LENGTH) return false;
  return BARCODE_ALLOWED_CHARACTERS.test(normalized);
}

module.exports = { normalizeBarcode, barcodeKey, findProductByBarcode, isValidBarcode };
