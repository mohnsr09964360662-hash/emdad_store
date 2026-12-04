// src/lib/orders-store.ts
import fs from 'fs';
import path from 'path';
import prisma from '@/lib/prisma';
import { readCloudJson, writeCloudJson, isServerlessRuntime } from '@/lib/cloud-store';

const ORDERS_KEY = 'store_orders_v1';
const LEGACY_BACKUP_FILE = path.join('/tmp', 'emdad_orders_backup.json');

export interface StoredOrderItem {
  id: string;
  productId?: string | null;
  productName: string;
  productSku: string;
  unitPrice: number;
  quantity: number;
  totalPrice: number;
}

export interface StoredOrder {
  id: string;
  referenceCode: string;
  customerName: string;
  customerPhone: string;
  governorate: string;
  clinicAddress: string;
  notes?: string | null;
  subtotal: number;
  status: 'NEW' | 'PROCESSING' | 'COMPLETED' | 'CANCELLED';
  createdAt: string;
  updatedAt?: string;
  items: StoredOrderItem[];
}

function readLegacyTmpOrders(): StoredOrder[] {
  try {
    if (fs.existsSync(LEGACY_BACKUP_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LEGACY_BACKUP_FILE, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // ignore
  }
  return [];
}

async function loadOrdersState(): Promise<{
  orders: StoredOrder[];
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { data, backend } = await readCloudJson<StoredOrder[]>(ORDERS_KEY);
  const orderMap = new Map<string, StoredOrder>();

  // Load legacy /tmp backup first if any
  for (const bo of readLegacyTmpOrders()) {
    if (bo?.referenceCode) orderMap.set(bo.referenceCode, bo);
  }

  // Try SQLite DB orders (local dev only)
  if (!isServerlessRuntime()) {
    try {
      const dbOrders = await prisma.order.findMany({
        orderBy: { createdAt: 'desc' },
        include: { items: true },
      });
      for (const o of dbOrders) {
        orderMap.set(o.referenceCode, {
          id: o.id,
          referenceCode: o.referenceCode,
          customerName: o.customerName,
          customerPhone: o.customerPhone,
          governorate: o.governorate,
          clinicAddress: o.clinicAddress,
          notes: o.notes,
          subtotal: o.subtotal,
          status: o.status as StoredOrder['status'],
          createdAt: new Date(o.createdAt).toISOString(),
          updatedAt: new Date(o.updatedAt).toISOString(),
          items: (o.items || []).map((it) => ({
            id: it.id,
            productId: it.productId,
            productName: it.productName,
            productSku: it.productSku,
            unitPrice: it.unitPrice,
            quantity: it.quantity,
            totalPrice: it.totalPrice,
          })),
        });
      }
    } catch {
      // ignore Prisma availability
    }
  }

  // Authoritative cloud records override stale DB/tmp state
  if (Array.isArray(data)) {
    for (const co of data) {
      if (co?.referenceCode) {
        orderMap.set(co.referenceCode, co);
      }
    }
  } else if (orderMap.size > 0) {
    // First-time migration to cloud store
    const migrated = Array.from(orderMap.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
    try {
      await writeCloudJson(ORDERS_KEY, migrated, { onlyIfNew: true });
    } catch {
      // ignore
    }
  }

  const orders = Array.from(orderMap.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  return { orders, backend };
}

export async function getOrdersFromStore(filter?: {
  status?: string | null;
  search?: string | null;
}): Promise<{ orders: StoredOrder[]; backend: 'netlify-blobs' | 'local-fs' }> {
  const { orders, backend } = await loadOrdersState();
  let filtered = orders;

  if (filter?.status && filter.status !== 'ALL') {
    filtered = filtered.filter((o) => o.status === filter.status);
  }
  if (filter?.search && filter.search.trim()) {
    const q = filter.search.trim().toLowerCase();
    filtered = filtered.filter(
      (o) =>
        o.referenceCode?.toLowerCase().includes(q) ||
        o.customerName?.toLowerCase().includes(q) ||
        o.customerPhone?.toLowerCase().includes(q) ||
        o.governorate?.toLowerCase().includes(q)
    );
  }

  return { orders: filtered, backend };
}

export async function getOrderByIdFromStore(idOrRef: string): Promise<StoredOrder | null> {
  const { orders } = await loadOrdersState();
  return orders.find((o) => o.id === idOrRef || o.referenceCode === idOrRef) || null;
}

export async function addOrderToStore(orderInput: {
  referenceCode: string;
  customerName: string;
  customerPhone: string;
  governorate: string;
  clinicAddress: string;
  notes: string | null;
  subtotal: number;
  items: StoredOrderItem[];
}): Promise<StoredOrder> {
  const { orders } = await loadOrdersState();
  let ref = orderInput.referenceCode;
  if (orders.some((o) => o.referenceCode === ref)) {
    ref = `${ref}-${Math.floor(100 + Math.random() * 900)}`;
  }

  const now = new Date().toISOString();
  let finalOrder: StoredOrder = {
    id: `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    referenceCode: ref,
    customerName: orderInput.customerName,
    customerPhone: orderInput.customerPhone,
    governorate: orderInput.governorate,
    clinicAddress: orderInput.clinicAddress,
    notes: orderInput.notes,
    subtotal: orderInput.subtotal,
    status: 'NEW',
    createdAt: now,
    updatedAt: now,
    items: orderInput.items,
  };

  // SQLite write in local dev mode
  if (!isServerlessRuntime()) {
    try {
      const dbCreated = await (prisma as any).$transaction(async (tx: any) => {
        return tx.order.create({
          data: {
            referenceCode: finalOrder.referenceCode,
            customerName: finalOrder.customerName,
            customerPhone: finalOrder.customerPhone,
            governorate: finalOrder.governorate,
            clinicAddress: finalOrder.clinicAddress,
            notes: finalOrder.notes,
            subtotal: finalOrder.subtotal,
            status: 'NEW',
            items: {
              create: finalOrder.items.map((item) => ({
                productId: item.productId,
                productName: item.productName,
                productSku: item.productSku,
                unitPrice: item.unitPrice,
                quantity: item.quantity,
                totalPrice: item.totalPrice,
              })),
            },
          },
          include: { items: true },
        });
      });
      if (dbCreated?.id) {
        finalOrder = {
          ...finalOrder,
          id: dbCreated.id,
          createdAt: new Date(dbCreated.createdAt).toISOString(),
          items: dbCreated.items || finalOrder.items,
        };
      }
    } catch (err) {
      console.warn('[OrdersStore] Prisma sync skipped:', err);
    }
  }

  const nextOrders = [finalOrder, ...orders.filter((o) => o.referenceCode !== finalOrder.referenceCode)];
  await writeCloudJson(ORDERS_KEY, nextOrders);

  return finalOrder;
}

export async function updateOrderStatusInStore(
  idOrRef: string,
  status: StoredOrder['status']
): Promise<StoredOrder | null> {
  const { orders } = await loadOrdersState();
  const idx = orders.findIndex((o) => o.id === idOrRef || o.referenceCode === idOrRef);
  if (idx === -1) return null;

  const updated: StoredOrder = {
    ...orders[idx],
    status,
    updatedAt: new Date().toISOString(),
  };

  const nextOrders = [...orders];
  nextOrders[idx] = updated;
  await writeCloudJson(ORDERS_KEY, nextOrders);

  if (!isServerlessRuntime()) {
    try {
      await prisma.order.update({
        where: { id: updated.id },
        data: { status },
      });
    } catch {
      // ignore Prisma if running serverless without DB sync
    }
  }

  return updated;
}
