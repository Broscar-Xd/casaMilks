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

const SANDWICH_WORD = /\bsanduches?\b|\bsanguch(?:e|es)\b|\bsandwich(?:es)?\b/;
const BEVERAGE_WORD = /\b(?:bebidas?|limonadas?|jugos?|refrescos?|gaseosas?|aguas?|cervezas?|cafes?|tes?|batidos?|malteadas?|milkshakes?|cocteles?|vinos?|sodas?|colas?|energizantes?|smoothies?|frappes?)\b/;

/**
 * Clasifica un producto por las palabras Sanduche/Sanduches (o Sandwich) y
 * Bebida/Bebidas/Limonada/Jugo/etc. Se evalúa primero el producto y luego su
 * categoría; así una bebida no se confunde con un sánduche por la descripción
 * de la categoría.
 */
export function getProductKind(product: {
  name?: string;
  description?: string | null;
  category?: { name?: string; description?: string | null; isCombo?: boolean } | null;
}): ProductKind {
  const category = product.category;
  if (category?.isCombo) return 'other';

  // 1) Nombre de la categoría: es la señal más explícita (ej: "Sanduche $5", "Bebidas")
  const categoryName = normalizeText(category?.name || '');
  if (SANDWICH_WORD.test(categoryName)) return 'sandwich';
  if (BEVERAGE_WORD.test(categoryName)) return 'beverage';

  // 2) Nombre del producto
  const productName = normalizeText(product.name || '');
  if (SANDWICH_WORD.test(productName)) return 'sandwich';
  if (BEVERAGE_WORD.test(productName)) return 'beverage';

  // 3) Descripción de la categoría (ej: "Sándwiches especiales")
  const categoryDescription = normalizeText(category?.description || '');
  if (SANDWICH_WORD.test(categoryDescription)) return 'sandwich';
  if (BEVERAGE_WORD.test(categoryDescription)) return 'beverage';

  // 4) Descripción del producto como último recurso
  const productDescription = normalizeText(product.description || '');
  if (SANDWICH_WORD.test(productDescription)) return 'sandwich';
  if (BEVERAGE_WORD.test(productDescription)) return 'beverage';

  return 'other';
}

/**
 * Indica si un producto debe mostrar la elección Pan / Focaccia (+$1).
 * Solo aplica a sánduches/sanduches/sandwich (singular o plural); bebidas,
 * extras y cualquier otro producto quedan excluidos automáticamente.
 */
export function supportsBreadChoice(product: {
  name?: string;
  description?: string | null;
  category?: { name?: string; description?: string | null; isCombo?: boolean } | null;
}): boolean {
  if (product.category?.isCombo) return false;
  return getProductKind(product) === 'sandwich';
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
