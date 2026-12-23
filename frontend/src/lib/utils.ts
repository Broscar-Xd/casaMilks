import { clsx, type ClassValue } from 'clsx';

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

/**
 * Formatea un número como moneda en dólares.
 */
export function formatCurrency(amount: number): string {
  return new Intl.NumberFormat('es-EC', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
  }).format(amount);
}

/**
 * Retorna el color CSS correspondiente al estado de un pedido.
 */
export function getOrderStatusColor(status: string): string {
  const colors: Record<string, string> = {
    OPEN: 'badge-pending',
    CLOSED: 'badge-ready',
    CANCELLED: 'badge-cancelled',
  };
  return colors[status] || 'badge-pending';
}

/**
 * Traduce el estado de un pedido a español.
 */
export function getOrderStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    OPEN: 'Abierto',
    CLOSED: 'Cobrado',
    CANCELLED: 'Cancelado',
  };
  return labels[status] || status;
}

/** Recargo fijo por elegir pan focaccia en un sánduche. */
export const FOCACCIA_EXTRA = 1;

export type ProductKind = 'sandwich' | 'beverage' | 'other';

const normalizeText = (value?: string | null) =>
  (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const SANDWICH_WORD = /\bsanduches?\b|\bsandwich(?:es)?\b/;
const BEVERAGE_WORD = /\bbebidas?\b/;
const NO_BREAD_HINT = /bebida|refresco|gaseosa|jugo|batido|malteada|milkshake|caf[eé]|t[eé]\b|agua|cerveza|c[oó]ctel|coctel|vino|extra|complemento|adicional|postre|helado|papas|snack/i;

/**
 * Clasifica un producto por las palabras Sanduche/Sanduches y Bebida/Bebidas
 * (en el nombre/descripción del producto o de su categoría).
 */
export function getProductKind(product: {
  name?: string;
  description?: string | null;
  category?: { name?: string; description?: string | null; isCombo?: boolean } | null;
}): ProductKind {
  const category = product.category;
  if (category?.isCombo) return 'other';
  const categoryText = normalizeText(`${category?.name || ''} ${category?.description || ''}`);
  if (SANDWICH_WORD.test(categoryText)) return 'sandwich';
  if (BEVERAGE_WORD.test(categoryText)) return 'beverage';
  const productText = normalizeText(`${product.name || ''} ${product.description || ''}`);
  if (SANDWICH_WORD.test(productText)) return 'sandwich';
  if (BEVERAGE_WORD.test(productText)) return 'beverage';
  return 'other';
}

/**
 * Indica si un producto debe mostrar la elección Pan / Focaccia (+$1).
 * Está activo siempre por defecto (sin configuración del admin): se aplica a
 * sánduches y se excluye automáticamente bebidas, extras y postres.
 */
export function supportsBreadChoice(product: {
  name?: string;
  description?: string | null;
  category?: { name?: string; description?: string | null; isCombo?: boolean } | null;
}): boolean {
  const category = product.category;
  if (category?.isCombo) return false;
  const kind = getProductKind(product);
  if (kind === 'sandwich') return true;
  if (kind === 'beverage') return false;
  const all = normalizeText(`${product.name || ''} ${product.description || ''} ${category?.name || ''} ${category?.description || ''}`);
  if (NO_BREAD_HINT.test(all)) return false;
  return true;
}

export function getBreadLabel(type?: string | null): string {
  if (type === 'FOCACCIA') return 'Focaccia';
  if (type === 'PAN') return 'Pan';
  return '';
}

/**
 * Traduce el método de pago a español.
 */
export function getPaymentMethodLabel(method: string): string {
  const labels: Record<string, string> = {
    CASH: 'Efectivo',
    CARD: 'Tarjeta',
    TRANSFER: 'Transferencia',
    DEUNA: 'Deuna',
    PANAPAY: 'PanaPay',
  };
  return labels[method] || method;
}
