import { orderRepository } from '../repositories/order.repository';
import { tableRepository } from '../repositories/table.repository';
import { inventoryRepository } from '../repositories/inventory.repository';
import { branchRepository } from '../repositories/branch.repository';
import { prisma } from '../config/database';
import { AppError } from '../middlewares/errorHandler';
import { CreateTableOrderInput, CreateTakeoutOrderInput, AddItemsToOrderInput, UpdateOrderItemInput, CloseOrderInput } from '../validators/order.validator';
import { startOfEcuadorDay, endOfEcuadorDay } from '../utils/date';

/** Opciones de transacción para Prisma: eleva timeout a 20s y maxWait a 5s para evitar abortos por latencia de red */
const TX_OPTIONS = { maxWait: 5000, timeout: 20000 } as const;

/** Recargo fijo por elegir focaccia en un sánduche (simple o dentro de combo). */
const FOCACCIA_EXTRA = 1;

type BreadType = 'PAN' | 'FOCACCIA';

type ComboSelectionInput = {
  productId: string;
  productName: string;
  lineLabel?: string;
  extraPrice?: number;
  isCustom?: boolean;
  breadType?: BreadType | null;
};

type ResolvedComboSelection = {
  productId: string;
  productName: string;
  lineLabel?: string;
  extraPrice: number;
  isCustom: boolean;
  breadType: BreadType | null;
};

type OrderItemInput = {
  productId: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  breadType?: BreadType | null;
  comboSelections?: ComboSelectionInput[];
};

type ResolvedOrderItem = Omit<OrderItemInput, 'unitPrice' | 'subtotal' | 'breadType' | 'comboSelections'> & {
  unitPrice: number;
  subtotal: number;
  breadType: BreadType | null;
  comboSelections?: ResolvedComboSelection[];
};

type PricingProduct = {
  id: string;
  name: string;
  price: unknown;
  breadOption: boolean;
  category: { isCombo: boolean } | null;
};

const roundMoney = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function fetchProductsForPricing(ids: string[]): Promise<Map<string, PricingProduct>> {
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) return new Map();
  const products = await prisma.product.findMany({
    where: { id: { in: uniqueIds } },
    select: {
      id: true,
      name: true,
      price: true,
      breadOption: true,
      category: { select: { isCombo: true } },
    },
  });
  return new Map(products.map((p) => [p.id, p]));
}

function resolveComboSelections(
  selections: ComboSelectionInput[] | undefined,
  productMap: Map<string, PricingProduct>
): ResolvedComboSelection[] {
  if (!selections || selections.length === 0) return [];
  return selections.map((sel) => {
    const product = productMap.get(sel.productId);
    if (!product) throw new AppError('Producto del combo no encontrado', 404);
    if (product.category?.isCombo) {
      throw new AppError(`El producto "${product.name}" es un combo y no puede seleccionarse dentro de otro combo`);
    }
    const extraPrice = roundMoney(Number(sel.extraPrice || 0));
    if (!Number.isFinite(extraPrice) || extraPrice < 0) {
      throw new AppError('El valor adicional no puede ser negativo');
    }
    const breadType = sel.breadType ?? null;
    if (breadType && !product.breadOption) {
      throw new AppError(`El producto "${product.name}" no permite elegir pan o focaccia`);
    }
    return {
      productId: product.id,
      productName: product.name,
      lineLabel: sel.lineLabel,
      extraPrice,
      isCustom: Boolean(sel.isCustom) || extraPrice > 0,
      breadType,
    };
  });
}

function comboSelectionsExtra(selections: Array<{ extraPrice?: unknown; breadType?: string | null }>): number {
  return roundMoney(
    selections.reduce(
      (sum, sel) => sum + Number(sel.extraPrice || 0) + (sel.breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0),
      0
    )
  );
}

/** Recalcula precios de los items en el servidor a partir del catálogo actual. */
async function resolveOrderItems(items: OrderItemInput[]): Promise<ResolvedOrderItem[]> {
  const ids = items.flatMap((i) => [i.productId, ...(i.comboSelections || []).map((s) => s.productId)]);
  const productMap = await fetchProductsForPricing(ids);

  return items.map((item) => {
    const product = productMap.get(item.productId);
    if (!product) throw new AppError('Producto no encontrado', 404);

    const isCombo = Boolean(product.category?.isCombo);
    if (isCombo) {
      const comboSelections = resolveComboSelections(item.comboSelections, productMap);
      const unitPrice = roundMoney(Number(product.price) + comboSelectionsExtra(comboSelections));
      return {
        productId: item.productId,
        quantity: item.quantity,
        unitPrice,
        subtotal: roundMoney(unitPrice * item.quantity),
        breadType: null,
        comboSelections,
      };
    }

    const breadType = item.breadType ?? null;
    if (breadType && !product.breadOption) {
      throw new AppError(`El producto "${product.name}" no permite elegir pan o focaccia`);
    }
    const unitPrice = roundMoney(Number(product.price) + (breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0));
    return {
      productId: item.productId,
      quantity: item.quantity,
      unitPrice,
      subtotal: roundMoney(unitPrice * item.quantity),
      breadType,
    };
  });
}

export const orderService = {
  getById: async (id: string) => {
    const order = await orderRepository.findById(id);
    if (!order) throw new AppError('Pedido no encontrado', 404);
    return order;
  },

  getByTable: async (tableId: string) => {
    const order = await orderRepository.findByTable(tableId);
    return order;
  },

  listByBranch: (branchId: string, dateFrom?: string, dateTo?: string, takeoutOpen?: boolean) => {
    // dateFrom → inicio del día (00:00:00.000) y dateTo → fin (23:59:59.999),
    // ambos en hora de Ecuador (UTC-5). Sin esto, filtrar por un día
    // excluye todo lo posterior a las 19:00 (server en UTC).
    const parsedDateFrom = dateFrom ? startOfEcuadorDay(dateFrom) : undefined;
    const parsedDateTo = dateTo ? endOfEcuadorDay(dateTo) : undefined;
    return orderRepository.listByBranch(branchId, parsedDateFrom, parsedDateTo, takeoutOpen);
  },

  getKitchenSends: (branchId: string) => orderRepository.getKitchenSends(branchId),

  /**
   * Crea un pedido para una mesa. Si la mesa está FREE, pasa a OCCUPIED.
   * Los productos que requieren preparación se envían a cocina automáticamente.
   */
  /**
   * Crea un pedido para llevar (sin mesa). Solo requiere nombre de cliente.
   */
  createTakeout: async (input: CreateTakeoutOrderInput, userId: string) => {
    const resolvedItems = await resolveOrderItems(input.items);
    const total = resolvedItems.reduce((s, i) => s + i.subtotal, 0);
    const order = await prisma.order.create({
      data: {
        branchId: input.branchId,
        userId,
        customerName: input.customerName,
        notes: input.notes,
        status: 'OPEN',
        total,
      },
    });
    // createManyAndReturn preserva el orden de entrada (clave para mapear combos)
    const orderItems = await prisma.orderItem.createManyAndReturn({
      data: resolvedItems.map(i => ({
        orderId: order.id,
        productId: i.productId,
        quantity: i.quantity,
        unitPrice: i.unitPrice,
        subtotal: i.subtotal,
        breadType: i.breadType,
        sentToKitchen: false,
      })),
    });

    // Crear combos y enviar a cocina en paralelo
    await Promise.all([
      createOrderItemCombos(order.id, resolvedItems, orderItems),
      sendToKitchen(order.id, resolvedItems, orderItems),
    ]);

    return orderRepository.findById(order.id);
  },

  create: async (input: CreateTableOrderInput, userId: string) => {
    const resolvedItems = await resolveOrderItems(input.items);
    // Crear la orden (valida atómicamente la mesa, previene órdenes dobles y marca OCCUPIED en la misma transacción)
    const { order, items: orderItems } = await orderRepository.create({
      branchId: input.branchId,
      tableId: input.tableId,
      userId,
      customerName: input.customerName,
      notes: input.notes,
      items: resolvedItems,
    });

    // Crear combos y enviar a cocina en paralelo
    await Promise.all([
      createOrderItemCombos(order.id, resolvedItems, orderItems),
      sendToKitchen(order.id, resolvedItems, orderItems),
    ]);

    return orderRepository.findById(order.id);
  },

  /**
   * Agrega productos a una orden existente (mesa ocupada).
   * Solo los productos nuevos se envían a cocina.
   */
  addItems: async (orderId: string, input: AddItemsToOrderInput) => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true },
    });
    if (!order) throw new AppError('Pedido no encontrado', 404);
    if (order.status !== 'OPEN') throw new AppError('El pedido ya está cerrado');

    const resolvedItems = await resolveOrderItems(input.items);
    const createdItems = await orderRepository.addItems(orderId, resolvedItems);

    // Crear combos y enviar a cocina en paralelo
    await Promise.all([
      createOrderItemCombos(orderId, resolvedItems, createdItems),
      sendToKitchen(orderId, resolvedItems, createdItems),
    ]);

    return orderRepository.findById(orderId);
  },

  /**
   * Marca como leída la nota de un envío de cocina.
   */
  markKitchenNoteRead: async (sendId: string) => {
    const send = await prisma.kitchenSend.findUnique({
      where: { id: sendId },
      include: { order: { select: { notes: true } } },
    });
    if (!send) throw new AppError('Envío de cocina no encontrado', 404);
    if (!send.order.notes?.trim()) throw new AppError('El pedido no tiene nota para marcar como leída');
    if (send.noteReadAt) return send;
    return orderRepository.markKitchenNoteRead(sendId);
  },

  /**
   * Marca un envío de cocina como listo.
   * Si el pedido tiene nota, exige que la nota haya sido marcada como leída.
   */
  markKitchenReady: async (sendId: string) => {
    const send = await prisma.kitchenSend.findUnique({
      where: { id: sendId },
      include: { order: { select: { notes: true } } },
    });
    if (!send) throw new AppError('Envío de cocina no encontrado', 404);
    if (send.order.notes?.trim() && !send.noteReadAt) {
      throw new AppError('Debes marcar la nota de cocina como leída antes de marcar el pedido como listo');
    }
    return orderRepository.markKitchenSendReady(sendId);
  },

  /**
   * Edita un item de la orden (cantidad y/o selecciones de combo).
   * Recalcula el total y sincroniza los envíos PENDING de cocina.
   */
  updateItem: async (orderId: string, itemId: string, input: UpdateOrderItemInput) => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        items: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            breadType: true,
            product: {
              select: {
                id: true,
                name: true,
                breadOption: true,
                category: { select: { isCombo: true } },
              },
            },
            comboItems: {
              select: {
                productId: true,
                productName: true,
                extraPrice: true,
                isCustom: true,
                breadType: true,
                lineLabel: true,
              },
            },
          },
        },
      },
    });
    if (!order) throw new AppError('Pedido no encontrado', 404);
    if (order.status !== 'OPEN') throw new AppError('El pedido ya está cerrado');
    // Resolver el OrderItem: se acepta el id del OrderItem o de un KitchenSendItem vinculado
    let item = order.items.find(i => i.id === itemId) ?? null;
    if (!item) {
      const sendItem = await prisma.kitchenSendItem.findFirst({
        where: { id: itemId, send: { orderId } },
        select: { orderItemId: true },
      });
      if (sendItem?.orderItemId) item = order.items.find(i => i.id === sendItem.orderItemId) ?? null;
    }
    if (!item) throw new AppError('Producto no encontrado', 404);

    const isCombo = Boolean(item.product?.category?.isCombo);
    const quantity = input.quantity ?? item.quantity;
    let newUnitPrice = Number(item.unitPrice);
    let newBreadType: string | null = item.breadType ?? null;
    let resolvedSelections: ResolvedComboSelection[] | undefined;

    if (input.comboSelections) {
      const productMap = await fetchProductsForPricing(input.comboSelections.map(s => s.productId));
      resolvedSelections = resolveComboSelections(input.comboSelections, productMap);
      const oldExtras = comboSelectionsExtra(item.comboItems || []);
      const newExtras = comboSelectionsExtra(resolvedSelections);
      // Se conserva el precio base histórico del item y solo se ajusta la diferencia de extras.
      newUnitPrice = roundMoney(newUnitPrice - oldExtras + newExtras);
    } else if (input.breadType !== undefined && !isCombo) {
      const breadType = input.breadType ?? null;
      if (breadType && !item.product?.breadOption) {
        throw new AppError(`El producto "${item.product?.name || 'Producto'}" no permite elegir pan o focaccia`);
      }
      const oldBreadExtra = item.breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0;
      const newBreadExtra = breadType === 'FOCACCIA' ? FOCACCIA_EXTRA : 0;
      newUnitPrice = roundMoney(Number(item.unitPrice) - oldBreadExtra + newBreadExtra);
      newBreadType = breadType;
    }

    const newSubtotal = roundMoney(newUnitPrice * quantity);

    await prisma.$transaction(async (tx) => {
      await tx.orderItem.update({
        where: { id: item.id },
        data: {
          quantity,
          unitPrice: newUnitPrice,
          subtotal: newSubtotal,
          ...(!isCombo && input.breadType !== undefined ? { breadType: newBreadType } : {}),
        },
      });

      if (resolvedSelections) {
        await tx.orderItemCombo.deleteMany({ where: { orderItemId: item.id } });
        if (resolvedSelections.length > 0) {
          await tx.orderItemCombo.createMany({
            data: resolvedSelections.map(sel => ({
              orderItemId: item.id,
              productId: sel.productId,
              productName: sel.productName,
              quantity,
              lineLabel: sel.lineLabel || null,
              extraPrice: sel.extraPrice,
              isCustom: sel.isCustom,
              breadType: sel.breadType,
            })),
          });
        }
      } else if (input.quantity && input.quantity !== item.quantity) {
        // Si solo cambió la cantidad, actualizar las cantidades del desglose
        await tx.orderItemCombo.updateMany({
          where: { orderItemId: item.id },
          data: { quantity },
        });
      }

      // Recalcular total de la orden
      const allItems = await tx.orderItem.findMany({ where: { orderId }, select: { subtotal: true } });
      const total = allItems.reduce((s, i) => s + Number(i.subtotal), 0);
      await tx.order.update({ where: { id: orderId }, data: { total } });
    }, TX_OPTIONS);

    // Sincronizar cocina (envíos PENDING) fuera de la transacción principal
    await orderRepository.syncKitchenItem(orderId, item.id, {
      quantity,
      ...(resolvedSelections ? { comboSelections: resolvedSelections } : {}),
      ...(!isCombo && input.breadType !== undefined ? { breadType: newBreadType } : {}),
    });

    return orderRepository.findById(orderId);
  },

  /**
   * Elimina un item de la orden y lo quita de los envíos PENDING de cocina.
   * Ejecutado en una única transacción atómica y rápida.
   */
  removeItem: async (orderId: string, itemId: string) => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, tableId: true },
    });
    if (!order) throw new AppError('Pedido no encontrado', 404);
    if (order.status !== 'OPEN') throw new AppError('El pedido ya está cerrado');

    // Resolver si el itemId es de OrderItem o de KitchenSendItem
    let targetOrderItemId = itemId;
    const directItem = await prisma.orderItem.findFirst({ where: { id: itemId, orderId }, select: { id: true } });
    if (!directItem) {
      const sendItem = await prisma.kitchenSendItem.findFirst({
        where: { id: itemId, send: { orderId } },
        select: { id: true, orderItemId: true },
      });
      if (sendItem?.orderItemId) {
        targetOrderItemId = sendItem.orderItemId;
      } else if (sendItem) {
        await orderRepository.removeKitchenSendItemById(sendItem.id);
        return orderRepository.findById(orderId);
      } else {
        throw new AppError('Producto no encontrado', 404);
      }
    }

    let orderDeleted = false;
    await prisma.$transaction(async (tx) => {
      // 1. Quitar item de envíos de cocina pendientes vinculados
      const kiItems = await tx.kitchenSendItem.findMany({
        where: { orderItemId: targetOrderItemId, send: { orderId, status: 'PENDING' } },
        select: { id: true, sendId: true },
      });
      if (kiItems.length > 0) {
        const kiIds = kiItems.map(i => i.id);
        const sendIds = [...new Set(kiItems.map(i => i.sendId))];
        await tx.kitchenSendCombo.deleteMany({ where: { kitchenSendItemId: { in: kiIds } } });
        await tx.kitchenSendItem.deleteMany({ where: { id: { in: kiIds } } });
        await tx.kitchenSend.deleteMany({ where: { id: { in: sendIds }, items: { none: {} } } });
      }

      // 2. Eliminar el OrderItem
      await tx.orderItem.deleteMany({ where: { id: targetOrderItemId, orderId } });

      // 3. Revisar items restantes
      const remainingItems = await tx.orderItem.findMany({
        where: { orderId },
        select: { subtotal: true },
      });

      if (remainingItems.length === 0) {
        const receipt = await tx.electronicReceipt.findUnique({ where: { orderId } });
        if (!receipt) {
          await tx.kitchenSend.deleteMany({ where: { orderId } });
          await tx.order.delete({ where: { id: orderId } });
          orderDeleted = true;
          if (order.tableId) {
            await tx.table.update({ where: { id: order.tableId }, data: { status: 'FREE' } });
          }
        }
      } else {
        const total = remainingItems.reduce((s, i) => s + Number(i.subtotal), 0);
        await tx.order.update({ where: { id: orderId }, data: { total } });
      }
    }, TX_OPTIONS);

    if (orderDeleted) return null;
    return orderRepository.findById(orderId);
  },

  /**
   * Cierra el pedido de una mesa: registra pagos, descuenta inventario,
   * emite nota de venta y libera la mesa.
   */
  close: async (orderId: string, input: CloseOrderInput, userId: string) => {
    const order = await orderRepository.findById(orderId);
    if (!order) throw new AppError('Pedido no encontrado', 404);
    if (order.status !== 'OPEN') throw new AppError('El pedido ya está cerrado');

    // Bloquear el cobro si hay productos pendientes en cocina
    const kitchenPending = (order.kitchenSends || []).some((s) => s.status === 'PENDING');
    if (kitchenPending) {
      throw new AppError('No se puede cobrar: hay productos en preparación en cocina. Espera a que estén listos.');
    }

    const paymentTotal = input.payments.reduce((s, p) => s + Number(p.amount), 0);
    if (Math.abs(paymentTotal - Number(order.total)) > 0.01) {
      throw new AppError('El total de los pagos no coincide con el total del pedido');
    }

    // 1. Registrar pagos y cerrar la orden (transacción corta)
    const year = new Date().getFullYear();
    const seq = await branchRepository.getNextSequential(order.branchId, year);

    await prisma.$transaction(async (tx) => {
      // Registrar pagos en lote
      const paymentPromise = tx.payment.createMany({
        data: input.payments.map((p) => ({
          orderId,
          method: p.method,
          amount: p.amount,
          referenceNumber: p.referenceNumber,
          cashReceived: p.cashReceived,
          cashChange: p.cashChange,
        })),
      });

      // Preparar actualización de orden con datos de factura si aplica
      const updateData: any = { status: 'CLOSED' };
      if (input.invoice) {
        updateData.invoiceName = input.invoice.invoiceName;
        updateData.invoiceDocId = input.invoice.invoiceDocId;
        updateData.invoiceEmail = input.invoice.invoiceEmail || null;
        updateData.invoicePhone = input.invoice.invoicePhone || null;
        updateData.invoiceAddress = input.invoice.invoiceAddress || 'Latacunga';
      }
      const orderPromise = tx.order.update({ where: { id: orderId }, data: updateData });

      // Preparar emisión de nota de venta
      const receiptPromise = tx.electronicReceipt.create({
        data: {
          orderId, branchId: order.branchId, sequential: seq,
          type: 'NOTA_VENTA',
          authorization: `CASAMILKS-${year}-${String(seq).padStart(9, '0')}`,
          status: 'EMITTED',
        },
      });

      // Ejecutar escrituras principales en paralelo para reducir saltos de red
      await Promise.all([paymentPromise, orderPromise, receiptPromise]);

      if (order.tableId) {
        // Verificar si quedan otras órdenes abiertas en la misma mesa antes de liberarla
        const remainingOpen = await tx.order.count({
          where: {
            tableId: order.tableId,
            status: 'OPEN',
            id: { not: orderId },
          },
        });
        await tx.table.update({
          where: { id: order.tableId },
          data: { status: remainingOpen === 0 ? 'FREE' : 'OCCUPIED' },
        });
      }
    }, TX_OPTIONS);

    // 2. Descontar inventario en segundo plano de forma agrupada (no bloquea el cobro del POS)
    deductInventory(orderId, order.branchId).catch((err) => {
      console.error(`[deductInventory] Error al descontar inventario para orden ${orderId}:`, err);
    });

    return prisma.order.findUnique({
      where: { id: orderId },
      include: { items: { include: { product: true, comboItems: true } }, payments: true, table: true },
    });
  },

  updateInvoice: async (orderId: string, input: { invoiceName: string; invoiceDocId: string; invoiceEmail?: string; invoicePhone?: string; invoiceAddress?: string }) => {
    const order = await orderRepository.findById(orderId);
    if (!order) throw new AppError('Pedido no encontrado', 404);

    return prisma.order.update({
      where: { id: orderId },
      data: {
        invoiceName: input.invoiceName,
        invoiceDocId: input.invoiceDocId,
        invoiceEmail: input.invoiceEmail || null,
        invoicePhone: input.invoicePhone || null,
        invoiceAddress: input.invoiceAddress || 'Latacunga',
      },
    });
  },
};

/**
 * Descuenta del inventario los insumos de las recetas de los productos vendidos.
 * Agrupa los consumos por insumo para realizar un único conjunto de consultas
 * en lote y se ejecuta de forma asíncrona para no demorar la respuesta de cobro en POS.
 */
async function deductInventory(orderId: string, branchId: string) {
  try {
    const items = await prisma.orderItem.findMany({
      where: { orderId },
      include: { product: { include: { recipes: true } } },
    });

    const ingredientDeductions = new Map<string, number>();
    for (const item of items) {
      if (!item.product?.recipes) continue;
      for (const recipe of item.product.recipes) {
        const qty = Number(recipe.quantity) * item.quantity;
        const current = ingredientDeductions.get(recipe.ingredientId) || 0;
        ingredientDeductions.set(recipe.ingredientId, current + qty);
      }
    }

    if (ingredientDeductions.size === 0) return;

    const ingredientIds = Array.from(ingredientDeductions.keys());
    const stockItems = await prisma.inventoryItem.findMany({
      where: { branchId, ingredientId: { in: ingredientIds } },
    });
    const stockMap = new Map(stockItems.map(s => [s.ingredientId, s]));

    const stockUpdates: Promise<any>[] = [];
    const movementsData: Array<{
      ingredientId: string;
      branchId: string;
      type: 'OUT';
      quantity: number;
      reference: string;
      orderId: string;
    }> = [];

    for (const [ingredientId, qty] of ingredientDeductions.entries()) {
      const stock = stockMap.get(ingredientId);
      if (stock) {
        const newQty = Math.max(0, Number(stock.quantity) - qty);
        stockUpdates.push(
          prisma.inventoryItem.update({
            where: { id: stock.id },
            data: { quantity: newQty },
          })
        );
      }
      movementsData.push({
        ingredientId,
        branchId,
        type: 'OUT',
        quantity: qty,
        reference: `Pedido #${orderId.slice(0, 8)}`,
        orderId,
      });
    }

    await Promise.all([
      Promise.all(stockUpdates),
      movementsData.length > 0
        ? prisma.inventoryMovement.createMany({ data: movementsData })
        : Promise.resolve(),
    ]);
  } catch (error) {
    console.error(`[deductInventory] Error al descontar inventario para orden ${orderId}:`, error);
  }
}

/**
 * Crea registros OrderItemCombo para cada item que tenga comboSelections.
 * Si se pasan los orderItems recién creados (createManyAndReturn preserva el
 * orden de entrada), mapea por índice — así cada instancia de un mismo combo
 * recibe SUS propias selecciones.
 */
async function createOrderItemCombos(orderId: string, items: Array<{ productId: string; quantity: number; comboSelections?: ResolvedComboSelection[] }>, createdItems?: Array<{ id: string; productId: string }>) {
  const itemsWithCombos = items.filter(i => i.comboSelections && i.comboSelections.length > 0);
  if (itemsWithCombos.length === 0) return;

  // Fallback: si no se pasaron los items creados, buscar los de la orden
  const orderItems = createdItems ?? await prisma.orderItem.findMany({
    where: { orderId },
    orderBy: { id: 'asc' },
  });

  const used = new Set<string>();
  const combosToCreate: Array<{
    orderItemId: string;
    productId: string;
    productName: string;
    quantity: number;
    lineLabel: string | null;
    extraPrice: number;
    isCustom: boolean;
    breadType: string | null;
  }> = [];

  for (let idx = 0; idx < items.length; idx++) {
    const inputItem = items[idx];
    if (!inputItem.comboSelections || inputItem.comboSelections.length === 0) continue;
    // Con createdItems el índice es directo; en fallback, primer no usado
    const orderItem = createdItems
      ? orderItems[idx]
      : orderItems.find(oi => oi.productId === inputItem.productId && !used.has(oi.id));
    if (!orderItem || used.has(orderItem.id)) continue;
    used.add(orderItem.id);

    for (const sel of inputItem.comboSelections) {
      combosToCreate.push({
        orderItemId: orderItem.id,
        productId: sel.productId,
        productName: sel.productName,
        // Si el desayuno/combo va xN, cada selección también va xN
        quantity: inputItem.quantity,
        lineLabel: sel.lineLabel || null,
        extraPrice: sel.extraPrice,
        isCustom: sel.isCustom,
        breadType: sel.breadType,
      });
    }
  }

  if (combosToCreate.length > 0) {
    await prisma.orderItemCombo.createMany({
      data: combosToCreate,
    });
  }
}

/**
 * Envía a cocina los productos que requieren preparación.
 * Si la orden ya tiene un envío PENDING (aún no marcado como listo), los items
 * nuevos se agregan a ESE envío para no confundir a la cocina con tarjetas
 * duplicadas. Solo si el envío anterior fue marcado como listo se crea uno nuevo.
 */
async function sendToKitchen(orderId: string, items: Array<{ productId: string; quantity: number; breadType?: BreadType | null; comboSelections?: ResolvedComboSelection[] }>, createdItems?: Array<{ id: string; productId: string }>) {
  // Consultar en paralelo los productos y la existencia de envíos pendientes
  const [products, pending] = await Promise.all([
    prisma.product.findMany({
      where: { id: { in: items.map(i => i.productId) } },
      select: { id: true, requiresPreparation: true },
    }),
    orderRepository.findPendingKitchenSend(orderId),
  ]);

  const prepMap = new Map(products.map(p => [p.id, p.requiresPreparation]));
  // Cada item lleva sus propias selecciones de combo, así la cocina las
  // renderiza anidadas debajo de su combo padre.
  const kitchenItems: Array<{ productId: string; quantity: number; orderItemId?: string; breadType?: string | null; comboSelections?: Array<{ productId: string; productName: string; quantity?: number; lineLabel?: string | null; extraPrice?: number; isCustom?: boolean; breadType?: BreadType | null }> }> = [];
  items.forEach((i, idx) => {
    if (prepMap.get(i.productId) === false) return;
    kitchenItems.push({
      productId: i.productId,
      quantity: i.quantity,
      breadType: i.breadType ?? null,
      // Vincular con el OrderItem para poder sincronizar ediciones
      ...(createdItems?.[idx]?.id ? { orderItemId: createdItems[idx].id } : {}),
      ...(i.comboSelections && i.comboSelections.length > 0
        ? { comboSelections: i.comboSelections.map(sel => ({ ...sel, quantity: i.quantity })) }
        : {}),
    });
  });

  if (kitchenItems.length === 0) return;

  // Merge: si hay un envío pendiente, agregar ahí; si no, crear uno nuevo
  if (pending) {
    await orderRepository.appendToKitchenSend(pending.id, kitchenItems);
  } else {
    await orderRepository.createKitchenSend(orderId, kitchenItems);
  }
}
