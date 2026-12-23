import { prisma } from '../config/database';
import { AppError } from '../middlewares/errorHandler';

/** Opciones de transacción para Prisma: eleva timeout a 20s y maxWait a 5s para evitar abortos por latencia de red */
const TX_OPTIONS = { maxWait: 5000, timeout: 20000 } as const;

type KitchenSendInputItem = {
  productId: string;
  quantity: number;
  orderItemId?: string | null;
  breadType?: string | null;
  comboSelections?: Array<{
    productId: string;
    productName: string;
    quantity?: number;
    lineLabel?: string | null;
    extraPrice?: number;
    isCustom?: boolean;
    breadType?: string | null;
  }>;
};


/** Crea los items de un envío y liga sus selecciones de combo al item padre de forma paralela y en lote. */
async function createSendItems(tx: any, sendId: string, items: KitchenSendInputItem[]) {
  // Crear todos los KitchenSendItem en una sola llamada SQL
  const createdItems = await tx.kitchenSendItem.createManyAndReturn({
    data: items.map(item => ({
      sendId,
      productId: item.productId,
      quantity: item.quantity,
      orderItemId: item.orderItemId || null,
      breadType: item.breadType || null,
    })),
  });

  // Recolectar todas las selecciones de combo de todos los items para un único batch insert
  const allCombos: Array<{
    kitchenSendId: string;
    kitchenSendItemId: string;
    productId: string;
    productName: string;
    quantity: number;
    lineLabel: string | null;
    extraPrice: number;
    isCustom: boolean;
    breadType: string | null;
  }> = [];

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item.comboSelections || item.comboSelections.length === 0) continue;
    for (const sel of item.comboSelections) {
      allCombos.push({
        kitchenSendId: sendId,
        kitchenSendItemId: createdItems[idx].id,
        productId: sel.productId,
        productName: sel.productName,
        quantity: sel.quantity || item.quantity,
        lineLabel: sel.lineLabel || null,
        extraPrice: Number(sel.extraPrice || 0),
        isCustom: Boolean(sel.isCustom),
        breadType: sel.breadType || null,
      });
    }
  }

  if (allCombos.length > 0) {
    await tx.kitchenSendCombo.createMany({
      data: allCombos,
    });
  }
}


export const orderRepository = {
  findById: (id: string) =>
    prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          orderBy: { createdAt: 'asc' },
          include: {
            product: { include: { category: true } },
            comboItems: { orderBy: { createdAt: 'asc' } },
          },
        },
        payments: true,
        kitchenSends: {
          select: { id: true, status: true },
          orderBy: { createdAt: 'desc' },
        },
        user: { select: { id: true, name: true } },
        table: true,
        electronicReceipt: { select: { id: true, type: true, status: true, sequential: true, claveAcceso: true } },
      },
    }),

  findByTable: (tableId: string) =>
    prisma.order.findFirst({
      where: { tableId, status: { not: 'CLOSED' } },
      include: {
        items: {
          orderBy: { createdAt: 'asc' },
          include: {
            product: { include: { category: true } },
            comboItems: { orderBy: { createdAt: 'asc' } },
          },
        },
        payments: true,
        kitchenSends: {
          select: { id: true, status: true },
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    }),

  listByBranch: (branchId: string, dateFrom?: Date, dateTo?: Date, takeoutOpen?: boolean) =>
    prisma.order.findMany({
      where: {
        branchId,
        ...(dateFrom || dateTo
          ? { createdAt: { ...(dateFrom ? { gte: dateFrom } : {}), ...(dateTo ? { lte: dateTo } : {}) } }
          : {}),
        // Solo pedidos para llevar sin cerrar (lo que consulta el POS cada pocos segundos)
        ...(takeoutOpen ? { tableId: null, status: { not: 'CLOSED' as const } } : {}),
      },
      include: {
        items: { orderBy: { createdAt: 'asc' }, include: { product: { include: { category: true } }, comboItems: { orderBy: { createdAt: 'asc' } } } },
        payments: true,
        table: true,
        user: { select: { id: true, name: true } },
        electronicReceipt: { select: { id: true, type: true, status: true, sequential: true, claveAcceso: true } },
      },
      orderBy: { createdAt: 'desc' },
    }),

  getKitchenSends: (branchId: string) =>
    prisma.kitchenSend.findMany({
      where: {
        order: { branchId },
        status: 'PENDING',
      },
      include: {
        items: {
          orderBy: { createdAt: 'asc' },
          include: {
            product: { include: { category: true } },
            comboItems: { orderBy: { createdAt: 'asc' }, include: { product: { select: { id: true, name: true } } } },
          },
        },
        order: { select: { id: true, tableId: true, table: { select: { name: true } }, notes: true, createdAt: true } },
      },
      orderBy: { createdAt: 'asc' },
    }),

  create: (data: {
    branchId: string; tableId: string; userId: string; customerName?: string | null;
    notes?: string | null; items: Array<{ productId: string; quantity: number; unitPrice: number; subtotal: number; breadType?: string | null }>;
  }) =>
    prisma.$transaction(async (tx) => {
      // 1. Verificación atómica de la mesa: debe existir y no tener otra orden OPEN
      const table = await tx.table.findUnique({
        where: { id: data.tableId },
      });
      if (!table) throw new AppError('Mesa no encontrada', 404);
      if (table.status !== 'FREE') {
        throw new AppError('La mesa no está disponible (ya se encuentra ocupada)', 409);
      }

      // Validar si ya existe una orden abierta para esta mesa (previene duplicaciones concurrentes)
      const existingOpenOrder = await tx.order.findFirst({
        where: { tableId: data.tableId, status: 'OPEN' },
      });
      if (existingOpenOrder) {
        throw new AppError('La mesa ya tiene una orden abierta en curso', 409);
      }

      // 2. Marcar la mesa inmediatamente como OCCUPIED dentro de la misma transacción atómica
      await tx.table.update({
        where: { id: data.tableId },
        data: { status: 'OCCUPIED' },
      });

      const total = data.items.reduce((s, i) => s + Number(i.subtotal), 0);
      const order = await tx.order.create({
        data: {
          branchId: data.branchId,
          tableId: data.tableId,
          userId: data.userId,
          customerName: data.customerName,
          notes: data.notes,
          status: 'OPEN',
          total,
        },
      });
      // Crear items uno a uno (createManyAndReturn preserva el orden de entrada,
      // necesario para mapear combos y envíos a cocina correctamente)
      const items = await tx.orderItem.createManyAndReturn({
        data: data.items.map(i => ({
          orderId: order.id,
          productId: i.productId,
          quantity: i.quantity,
          unitPrice: i.unitPrice,
          subtotal: i.subtotal,
          breadType: i.breadType || null,
          sentToKitchen: false,
        })),
      });
      return { order, items };
    }, TX_OPTIONS),

  addItems: (orderId: string, items: Array<{ productId: string; quantity: number; unitPrice: number; subtotal: number; breadType?: string | null }>) =>
    prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId }, select: { total: true } });
      if (!order) throw new Error('Pedido no encontrado');
      const addTotal = items.reduce((s, i) => s + Number(i.subtotal), 0);
      const newTotal = Number(order.total) + addTotal;
      await tx.order.update({ where: { id: orderId }, data: { total: newTotal } });
      const created = await tx.orderItem.createManyAndReturn({
        data: items.map(i => ({
          orderId, productId: i.productId, quantity: i.quantity, unitPrice: i.unitPrice, subtotal: i.subtotal,
          breadType: i.breadType || null, sentToKitchen: false,
        })),
      });
      return created;
    }, TX_OPTIONS),

  createKitchenSend: (orderId: string, items: KitchenSendInputItem[]) =>
    prisma.$transaction(async (tx) => {
      const send = await tx.kitchenSend.create({
        data: { orderId },
      });
      await createSendItems(tx, send.id, items);
      return send;
    }, TX_OPTIONS),

  /** Último envío PENDING de la orden (para agregar items nuevos al mismo envío). */
  findPendingKitchenSend: (orderId: string) =>
    prisma.kitchenSend.findFirst({
      where: { orderId, status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }),

  /** Agrega items a un envío de cocina YA EXISTENTE (no crea uno nuevo). */
  appendToKitchenSend: (sendId: string, items: KitchenSendInputItem[]) =>
    prisma.$transaction(async (tx) => {
      await createSendItems(tx, sendId, items);
      return { id: sendId };
    }, TX_OPTIONS),

  /**
   * Quita un item de los envíos PENDING de la orden (cuando se elimina de la
   * orden). Si el envío queda vacío, se elimina.
   */
  removeKitchenItem: (orderId: string, orderItemId: string) =>
    prisma.$transaction(async (tx) => {
      const items = await tx.kitchenSendItem.findMany({
        where: { orderItemId, send: { orderId, status: 'PENDING' } },
        select: { id: true, sendId: true },
      });
      if (items.length === 0) return;
      await tx.kitchenSendCombo.deleteMany({ where: { kitchenSendItemId: { in: items.map(i => i.id) } } });
      await tx.kitchenSendItem.deleteMany({ where: { id: { in: items.map(i => i.id) } } });
      // Envíos pendientes que quedaron vacíos ya no se muestran en cocina
      const sendIds = [...new Set(items.map(i => i.sendId))];
      await tx.kitchenSend.deleteMany({ where: { id: { in: sendIds }, items: { none: {} } } });
    }, TX_OPTIONS),

  /**
   * Elimina un item de cocina por su id (envíos viejos sin vínculo a la orden).
   * Si el envío queda vacío, se elimina. Útil cuando el item de la orden ya no
   * existe (eliminado antes) y solo queda la tarjeta vieja en cocina.
   */
  removeKitchenSendItemById: (sendItemId: string) =>
    prisma.$transaction(async (tx) => {
      const si = await tx.kitchenSendItem.findUnique({ where: { id: sendItemId }, select: { id: true, sendId: true } });
      if (!si) return;
      await tx.kitchenSendCombo.deleteMany({ where: { kitchenSendItemId: si.id } });
      await tx.kitchenSendItem.delete({ where: { id: si.id } });
      await tx.kitchenSend.deleteMany({ where: { id: si.sendId, items: { none: {} } } });
    }, TX_OPTIONS),

  /**
   * Sincroniza cantidad, pan/focaccia y/o selecciones de combo de un item en los envíos
   * PENDING de la orden (cuando se edita desde POS o cocina).
   */
  syncKitchenItem: (orderId: string, orderItemId: string, data: {
    quantity: number;
    breadType?: string | null;
    comboSelections?: Array<{
      productId: string;
      productName: string;
      lineLabel?: string | null;
      extraPrice?: number;
      isCustom?: boolean;
      breadType?: string | null;
    }>;
  }) =>
    prisma.$transaction(async (tx) => {
      const items = await tx.kitchenSendItem.findMany({
        where: { orderItemId, send: { orderId, status: 'PENDING' } },
        select: { id: true, sendId: true },
      });
      if (items.length === 0) return;
      const itemUpdate: Record<string, unknown> = { quantity: data.quantity };
      if (data.breadType !== undefined) itemUpdate.breadType = data.breadType;
      await tx.kitchenSendItem.updateMany({
        where: { id: { in: items.map(i => i.id) } },
        data: itemUpdate,
      });
      if (data.comboSelections) {
        await tx.kitchenSendCombo.deleteMany({ where: { kitchenSendItemId: { in: items.map(i => i.id) } } });
        const allCombos = items.flatMap(ki =>
          (data.comboSelections || []).map(sel => ({
            kitchenSendId: ki.sendId,
            kitchenSendItemId: ki.id,
            productId: sel.productId,
            productName: sel.productName,
            quantity: data.quantity,
            lineLabel: sel.lineLabel || null,
            extraPrice: Number(sel.extraPrice || 0),
            isCustom: Boolean(sel.isCustom),
            breadType: sel.breadType || null,
          }))
        );
        if (allCombos.length > 0) {
          await tx.kitchenSendCombo.createMany({ data: allCombos });
        }
      }
    }, TX_OPTIONS),

  markKitchenNoteRead: (sendId: string) =>
    prisma.kitchenSend.update({
      where: { id: sendId },
      data: { noteReadAt: new Date() },
    }),

  markKitchenSendReady: (sendId: string) =>
    prisma.kitchenSend.update({
      where: { id: sendId },
      data: { status: 'READY' },
    }),

  markItemsSent: (orderId: string, itemIds: string[]) =>
    prisma.orderItem.updateMany({
      where: { id: { in: itemIds }, orderId },
      data: { sentToKitchen: true },
    }),

  close: (orderId: string, total: number) =>
    prisma.order.update({
      where: { id: orderId },
      data: { status: 'CLOSED', total },
    }),

  /**
   * Cuenta pedidos CERRADOS del día. `date` ya es medianoche de Ecuador
   * (startOfEcuadorDay, p.ej. 2026-08-16T00:00:00.000-05:00 = 05:00 UTC).
   * ⚠️ NO usar setHours(): el servidor corre en UTC y setHours(0,0,0,0)
   * correría la ventana 5h (19:00 del día anterior → 18:59 del día del cierre).
   */
  countByBranchAndDate: (branchId: string, date: Date) => {
    const start = new Date(date);
    const end = new Date(date);
    end.setDate(end.getDate() + 1); // día siguiente, misma hora Ecuador
    return prisma.order.count({
      where: { branchId, createdAt: { gte: start, lt: end }, status: 'CLOSED' },
    });
  },

  /** Suma de totales de pedidos CERRADOS del día (ver nota de countByBranchAndDate). */
  sumByBranchAndDate: (branchId: string, date: Date) => {
    const start = new Date(date);
    const end = new Date(date);
    end.setDate(end.getDate() + 1);
    return prisma.order.aggregate({
      where: { branchId, createdAt: { gte: start, lt: end }, status: 'CLOSED' },
      _sum: { total: true },
    });
  },
};
