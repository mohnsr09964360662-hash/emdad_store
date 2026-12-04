// src/lib/products-store.ts
import fs from 'fs';
import path from 'path';
import { PRODUCTS } from '@/data/products';
import { CATEGORIES } from '@/data/categories';
import prisma from '@/lib/prisma';
import { readCloudJson, writeCloudJson, isServerlessRuntime } from '@/lib/cloud-store';
import { getCategoriesFromStore } from '@/lib/categories-store';

const PRODUCTS_KEY = 'catalog_products_v2';
const LEGACY_TMP_FILE = path.join('/tmp', 'emdad_products_db.json');

export interface StoredProduct {
  id: string;
  sku: string;
  nameAr: string;
  nameEn?: string | null;
  description: string;
  price: number;
  originalPrice?: number | null;
  image: string;
  categoryId: string;
  categoryName?: string;
  unit: string;
  stock: number;
  badge?: string | null;
  technicalSpecs?: string[] | string | null;
  isFeatured?: boolean;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
  category?: {
    id: string;
    slug: string;
    nameAr: string;
    nameEn?: string | null;
  };
}

interface ProductsState {
  items: StoredProduct[];
  deletedIds: string[];
}

function getInitialProducts(): StoredProduct[] {
  const catMap = new Map(CATEGORIES.map((c) => [c.id, c]));

  return PRODUCTS.map((p, idx) => {
    const cat = catMap.get(p.categoryId) || {
      id: p.categoryId,
      slug: p.categoryId,
      name: p.categoryName || 'مستلزمات عامة',
    };

    // Deterministic historical timestamps in Jan 2026 so newly added admin items always sort newest (#1)
    const ts = new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString();

    return {
      id: p.id || `prod-${idx + 1}`,
      sku: p.sku || `EMD-${idx + 1}`,
      nameAr: p.name,
      nameEn: p.nameEn || null,
      description: p.description || '',
      price: p.price,
      originalPrice: p.originalPrice || null,
      image: p.image || '/images/products/composite-syringe.svg',
      categoryId: p.categoryId,
      categoryName: p.categoryName || cat.name,
      unit: p.unit || 'قطعة',
      stock: p.stock ?? 25,
      badge: p.badge || null,
      technicalSpecs: p.technicalSpecs || null,
      isFeatured: !!p.featured || !!p.isFeatured,
      isActive: true,
      createdAt: ts,
      updatedAt: ts,
      category: {
        id: cat.id,
        slug: cat.slug || cat.id,
        nameAr: cat.name,
        nameEn: cat.nameEn || null,
      },
    };
  });
}

function readLegacyTmpProducts(): StoredProduct[] {
  try {
    if (fs.existsSync(LEGACY_TMP_FILE)) {
      const content = fs.readFileSync(LEGACY_TMP_FILE, 'utf8');
      const parsed = JSON.parse(content);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // ignore
  }
  return [];
}

async function loadProductsState(): Promise<{
  state: ProductsState;
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { data, backend } = await readCloudJson<ProductsState>(PRODUCTS_KEY);
  if (data && Array.isArray(data.items)) {
    return {
      state: {
        items: data.items,
        deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
      },
      backend,
    };
  }

  // First-time initialization: seed from static catalog + merge any existing Prisma/tmp items
  const map = new Map<string, StoredProduct>();
  for (const ip of getInitialProducts()) {
    map.set(ip.id, ip);
  }

  if (!isServerlessRuntime()) {
    try {
      const dbProducts = await prisma.product.findMany({
        include: { category: true },
      });
      for (const p of dbProducts) {
        const existing = map.get(p.id);
        map.set(p.id, {
          id: p.id,
          sku: p.sku,
          nameAr: p.nameAr,
          nameEn: p.nameEn || null,
          description: p.description || '',
          price: p.price,
          originalPrice: p.originalPrice || null,
          image: p.image,
          categoryId: p.categoryId,
          categoryName: p.category?.nameAr || existing?.categoryName,
          unit: p.unit,
          stock: p.stock,
          badge: p.badge || null,
          technicalSpecs: p.technicalSpecs,
          isFeatured: Boolean(p.isFeatured),
          isActive: p.isActive !== false,
          // Keep deterministic ordering for seed prod-01..prod-28, keep real dates for custom items
          createdAt:
            existing?.createdAt ||
            (p.createdAt ? new Date(p.createdAt).toISOString() : new Date().toISOString()),
          updatedAt: p.updatedAt ? new Date(p.updatedAt).toISOString() : new Date().toISOString(),
          category: p.category
            ? {
                id: p.category.id,
                slug: p.category.slug,
                nameAr: p.category.nameAr,
                nameEn: p.category.nameEn,
              }
            : existing?.category,
        });
      }
    } catch {
      // Prisma unavailable
    }
  }

  for (const lp of readLegacyTmpProducts()) {
    if (lp?.id && !map.has(lp.id)) {
      map.set(lp.id, lp);
    }
  }

  const seeded: ProductsState = {
    items: Array.from(map.values()).sort((a, b) => {
      const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return tB - tA;
    }),
    deletedIds: [],
  };

  try {
    await writeCloudJson(PRODUCTS_KEY, seeded, { onlyIfNew: true });
  } catch (err) {
    console.warn('[ProductsStore] Seed persist notice:', err);
  }

  return { state: seeded, backend };
}

function normalizeArabicText(text: string): string {
  return text
    .replace(/[\u064B-\u065F]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .toLowerCase();
}

export async function getProductsFromStore(filter?: {
  category?: string | null;
  search?: string | null;
  active?: string | null;
  sort?: string | null;
}): Promise<StoredProduct[]> {
  const { products } = await getProductsWithMetaFromStore(filter);
  return products;
}

export async function getProductsWithMetaFromStore(filter?: {
  category?: string | null;
  search?: string | null;
  active?: string | null;
  sort?: string | null;
}): Promise<{ products: StoredProduct[]; backend: 'netlify-blobs' | 'local-fs' }> {
  const { state, backend } = await loadProductsState();
  const deletedSet = new Set(state.deletedIds);

  let result = state.items.filter((p) => !deletedSet.has(p.id));

  if (filter?.active !== 'all') {
    result = result.filter((p) => p.isActive !== false);
  }

  if (filter?.category && filter.category !== 'all') {
    result = result.filter(
      (p) =>
        p.categoryId === filter.category ||
        p.category?.slug === filter.category ||
        p.category?.id === filter.category
    );
  }

  if (filter?.search && filter.search.trim()) {
    const q = normalizeArabicText(filter.search.trim());
    result = result.filter(
      (p) =>
        normalizeArabicText(p.nameAr || '').includes(q) ||
        (p.nameEn ? p.nameEn.toLowerCase().includes(q) : false) ||
        (p.sku ? p.sku.toLowerCase().includes(q) : false) ||
        normalizeArabicText(p.description || '').includes(q)
    );
  }

  if (filter?.sort === 'price-asc') {
    result.sort((a, b) => a.price - b.price);
  } else if (filter?.sort === 'price-desc') {
    result.sort((a, b) => b.price - a.price);
  } else {
    result.sort((a, b) => {
      const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return dateB - dateA;
    });
  }

  return { products: result, backend };
}

export async function getProductByIdFromStore(id: string): Promise<StoredProduct | null> {
  const { products } = await getProductsWithMetaFromStore({ active: 'all' });
  return products.find((p) => p.id === id || p.sku === id) || null;
}

async function resolveCategoryObject(categoryId?: string | null) {
  try {
    const { categories } = await getCategoriesFromStore();
    const match = categories.find((c) => c.id === categoryId || c.slug === categoryId);
    if (match) {
      return {
        id: match.id,
        slug: match.slug || match.id,
        nameAr: match.nameAr || match.name || 'مستلزمات عامة',
        nameEn: match.nameEn || null,
      };
    }
  } catch {
    // ignore
  }
  const fallback = CATEGORIES.find((c) => c.id === categoryId || c.slug === categoryId);
  if (fallback) {
    return {
      id: fallback.id,
      slug: fallback.slug,
      nameAr: fallback.name,
      nameEn: fallback.nameEn || null,
    };
  }
  return {
    id: categoryId || 'restorative',
    slug: categoryId || 'restorative',
    nameAr: 'مستلزمات عامة',
    nameEn: null,
  };
}

export async function addProductToStore(productData: any): Promise<StoredProduct> {
  const [{ state }, cat] = await Promise.all([
    loadProductsState(),
    resolveCategoryObject(productData.categoryId),
  ]);
  const id = productData.id || `prod-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const sku = productData.sku?.trim() || `EMD-${Date.now().toString().slice(-6)}`;
  const now = new Date().toISOString();

  const newProduct: StoredProduct = {
    id,
    sku,
    nameAr: productData.nameAr?.trim() || productData.name?.trim() || 'منتج جديد',
    nameEn: productData.nameEn?.trim() || null,
    description: productData.description?.trim() || '',
    price: Math.max(0, Math.round(Number(productData.price) || 0)),
    originalPrice: productData.originalPrice ? Math.round(Number(productData.originalPrice)) : null,
    image: productData.image || '/images/products/composite-syringe.svg',
    categoryId: cat.id,
    categoryName: cat.nameAr,
    unit: productData.unit?.trim() || 'قطعة',
    stock: productData.stock !== undefined ? Math.max(0, Number(productData.stock)) : 10,
    badge: productData.badge?.trim() || null,
    technicalSpecs: productData.technicalSpecs || null,
    isFeatured: Boolean(productData.isFeatured),
    isActive: productData.isActive !== undefined ? Boolean(productData.isActive) : true,
    createdAt: now,
    updatedAt: now,
    category: cat,
  };

  const nextState: ProductsState = {
    items: [newProduct, ...state.items.filter((p) => p.id !== newProduct.id)],
    deletedIds: state.deletedIds.filter((d) => d !== newProduct.id),
  };

  await writeCloudJson(PRODUCTS_KEY, nextState);

  // Sync to Prisma SQLite in local non-serverless mode
  if (!isServerlessRuntime()) {
    try {
      await prisma.product.upsert({
        where: { id: newProduct.id },
        create: {
          id: newProduct.id,
          sku: newProduct.sku,
          nameAr: newProduct.nameAr,
          nameEn: newProduct.nameEn,
          description: newProduct.description,
          price: newProduct.price,
          originalPrice: newProduct.originalPrice,
          image: newProduct.image,
          categoryId: newProduct.categoryId,
          unit: newProduct.unit,
          stock: newProduct.stock,
          badge: newProduct.badge,
          technicalSpecs: Array.isArray(newProduct.technicalSpecs)
            ? JSON.stringify(newProduct.technicalSpecs)
            : (newProduct.technicalSpecs as any) || null,
          isFeatured: Boolean(newProduct.isFeatured),
          isActive: newProduct.isActive !== false,
        },
        update: {
          nameAr: newProduct.nameAr,
          nameEn: newProduct.nameEn,
          description: newProduct.description,
          price: newProduct.price,
          originalPrice: newProduct.originalPrice,
          image: newProduct.image,
          categoryId: newProduct.categoryId,
          unit: newProduct.unit,
          stock: newProduct.stock,
          badge: newProduct.badge,
          technicalSpecs: Array.isArray(newProduct.technicalSpecs)
            ? JSON.stringify(newProduct.technicalSpecs)
            : (newProduct.technicalSpecs as any) || null,
          isFeatured: Boolean(newProduct.isFeatured),
          isActive: newProduct.isActive !== false,
        },
      });
    } catch (err) {
      console.warn('[ProductsStore] Prisma background sync notice:', err);
    }
  }

  return newProduct;
}

export async function updateProductInStore(
  id: string,
  updateData: any
): Promise<StoredProduct | null> {
  const [{ state }, resolvedCat] = await Promise.all([
    loadProductsState(),
    updateData.categoryId ? resolveCategoryObject(updateData.categoryId) : Promise.resolve(null),
  ]);
  const deletedSet = new Set(state.deletedIds);
  const index = state.items.findIndex((p) => !deletedSet.has(p.id) && (p.id === id || p.sku === id));

  if (index === -1) {
    return null;
  }

  const existing = state.items[index];
  const cat = resolvedCat || existing.category;

  const updated: StoredProduct = {
    ...existing,
    nameAr: updateData.nameAr !== undefined ? updateData.nameAr.trim() : existing.nameAr,
    nameEn: updateData.nameEn !== undefined ? updateData.nameEn?.trim() || null : existing.nameEn,
    sku: updateData.sku !== undefined ? updateData.sku.trim() : existing.sku,
    description: updateData.description !== undefined ? updateData.description.trim() : existing.description,
    price: updateData.price !== undefined ? Math.round(Number(updateData.price)) : existing.price,
    originalPrice:
      updateData.originalPrice !== undefined
        ? updateData.originalPrice
          ? Math.round(Number(updateData.originalPrice))
          : null
        : existing.originalPrice,
    image: updateData.image !== undefined ? updateData.image : existing.image,
    categoryId: cat?.id || existing.categoryId,
    categoryName: cat?.nameAr || existing.categoryName,
    unit: updateData.unit !== undefined ? updateData.unit.trim() : existing.unit,
    stock: updateData.stock !== undefined ? Math.max(0, Number(updateData.stock)) : existing.stock,
    badge: updateData.badge !== undefined ? updateData.badge?.trim() || null : existing.badge,
    technicalSpecs:
      updateData.technicalSpecs !== undefined
        ? updateData.technicalSpecs
        : existing.technicalSpecs,
    isFeatured:
      updateData.isFeatured !== undefined ? Boolean(updateData.isFeatured) : existing.isFeatured,
    isActive:
      updateData.isActive !== undefined ? Boolean(updateData.isActive) : existing.isActive,
    updatedAt: new Date().toISOString(),
    category: cat,
  };

  const nextItems = [...state.items];
  nextItems[index] = updated;
  await writeCloudJson(PRODUCTS_KEY, {
    items: nextItems,
    deletedIds: state.deletedIds,
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.product.update({
        where: { id: existing.id },
        data: {
          nameAr: updated.nameAr,
          nameEn: updated.nameEn,
          sku: updated.sku,
          description: updated.description,
          price: updated.price,
          originalPrice: updated.originalPrice,
          image: updated.image,
          categoryId: updated.categoryId,
          unit: updated.unit,
          stock: updated.stock,
          badge: updated.badge,
          technicalSpecs: Array.isArray(updated.technicalSpecs)
            ? JSON.stringify(updated.technicalSpecs)
            : (updated.technicalSpecs as any) || null,
          isFeatured: Boolean(updated.isFeatured),
          isActive: updated.isActive !== false,
        },
      });
    } catch (err) {
      console.warn('[ProductsStore] Prisma background update notice:', err);
    }
  }

  return updated;
}

export async function deleteProductFromStore(id: string): Promise<boolean> {
  const { state } = await loadProductsState();
  const target = state.items.find((p) => p.id === id || p.sku === id);
  if (!target) return false;

  const nextItems = state.items.filter((p) => p.id !== target.id);
  const deletedSet = new Set(state.deletedIds);
  deletedSet.add(target.id);

  await writeCloudJson(PRODUCTS_KEY, {
    items: nextItems,
    deletedIds: Array.from(deletedSet),
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.product.update({
        where: { id: target.id },
        data: { isActive: false },
      });
    } catch {
      // ignore
    }
  }

  return true;
}
