// src/lib/categories-store.ts
import { CATEGORIES } from '@/data/categories';
import prisma from '@/lib/prisma';
import { readCloudJson, writeCloudJson, isServerlessRuntime } from '@/lib/cloud-store';

const CATEGORIES_KEY = 'catalog_categories_v1';

export interface StoredCategory {
  id: string;
  slug: string;
  nameAr: string;
  name?: string;
  nameEn?: string | null;
  description?: string | null;
  icon: string;
  order: number;
  productCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

interface CategoriesState {
  items: StoredCategory[];
  deletedIds: string[];
}

function getInitialCategories(): StoredCategory[] {
  return CATEGORIES.map((c, idx) => ({
    id: c.id,
    slug: c.slug || c.id,
    nameAr: c.name,
    name: c.name,
    nameEn: c.nameEn || null,
    description: c.description || null,
    icon: c.iconName || 'Sparkles',
    order: idx + 1,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
  }));
}

async function loadCategoriesState(): Promise<{
  state: CategoriesState;
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { data, backend } = await readCloudJson<CategoriesState>(CATEGORIES_KEY);
  if (data && Array.isArray(data.items)) {
    return {
      state: {
        items: data.items,
        deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
      },
      backend,
    };
  }

  // First-time seed: check Prisma local DB first if non-empty, fallback to static CATEGORIES
  const initialMap = new Map<string, StoredCategory>();
  for (const cat of getInitialCategories()) {
    initialMap.set(cat.id, cat);
  }

  if (!isServerlessRuntime()) {
    try {
      const dbCats = await prisma.category.findMany({ orderBy: { order: 'asc' } });
      for (const c of dbCats) {
        initialMap.set(c.id, {
          id: c.id,
          slug: c.slug,
          nameAr: c.nameAr,
          name: c.nameAr,
          nameEn: c.nameEn || null,
          description: c.description || null,
          icon: c.icon || 'Sparkles',
          order: c.order ?? 0,
          createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : new Date(Date.UTC(2026, 0, 1)).toISOString(),
          updatedAt: c.updatedAt ? new Date(c.updatedAt).toISOString() : new Date(Date.UTC(2026, 0, 1)).toISOString(),
        });
      }
    } catch {
      // SQLite unavailable or cold; initialCategories is ready
    }
  }

  const seeded: CategoriesState = {
    items: Array.from(initialMap.values()).sort((a, b) => a.order - b.order),
    deletedIds: [],
  };

  try {
    await writeCloudJson(CATEGORIES_KEY, seeded, { onlyIfNew: true });
  } catch (err) {
    console.warn('[CategoriesStore] Seed persist notice:', err);
  }

  return { state: seeded, backend };
}

export async function getCategoriesFromStore(): Promise<{
  categories: StoredCategory[];
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { state, backend } = await loadCategoriesState();
  const deletedSet = new Set(state.deletedIds);
  const categories = state.items
    .filter((c) => !deletedSet.has(c.id))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  return { categories, backend };
}

export async function getCategoryByIdFromStore(idOrSlug: string): Promise<StoredCategory | null> {
  const { categories } = await getCategoriesFromStore();
  return categories.find((c) => c.id === idOrSlug || c.slug === idOrSlug) || null;
}

export async function addCategoryToStore(data: any): Promise<StoredCategory> {
  const { state } = await loadCategoriesState();
  const deletedSet = new Set(state.deletedIds);
  const activeItems = state.items.filter((c) => !deletedSet.has(c.id));

  const cleanSlug =
    data.slug && String(data.slug).trim()
      ? String(data.slug).trim().toLowerCase()
      : `cat-${Date.now().toString().slice(-6)}`;

  if (activeItems.some((c) => c.slug.toLowerCase() === cleanSlug || c.id === cleanSlug)) {
    const dupErr = new Error('DUPLICATE_SLUG');
    throw dupErr;
  }

  const now = new Date().toISOString();
  const newCategory: StoredCategory = {
    id: cleanSlug,
    slug: cleanSlug,
    nameAr: String(data.nameAr).trim(),
    name: String(data.nameAr).trim(),
    nameEn: data.nameEn ? String(data.nameEn).trim() || null : null,
    description: data.description ? String(data.description).trim() || null : null,
    icon: data.icon ? String(data.icon).trim() || 'Sparkles' : 'Sparkles',
    order: data.order !== undefined ? Number(data.order) : activeItems.length + 1,
    createdAt: now,
    updatedAt: now,
  };

  const nextState: CategoriesState = {
    items: [...activeItems, newCategory].sort((a, b) => a.order - b.order),
    deletedIds: state.deletedIds.filter((d) => d !== newCategory.id),
  };

  await writeCloudJson(CATEGORIES_KEY, nextState);

  if (!isServerlessRuntime()) {
    try {
      await prisma.category.upsert({
        where: { slug: newCategory.slug },
        create: {
          id: newCategory.id,
          slug: newCategory.slug,
          nameAr: newCategory.nameAr,
          nameEn: newCategory.nameEn,
          description: newCategory.description,
          icon: newCategory.icon,
          order: newCategory.order,
        },
        update: {
          nameAr: newCategory.nameAr,
          nameEn: newCategory.nameEn,
          description: newCategory.description,
          icon: newCategory.icon,
          order: newCategory.order,
        },
      });
    } catch (err) {
      console.warn('[CategoriesStore] Prisma background sync notice:', err);
    }
  }

  return newCategory;
}

export async function updateCategoryInStore(
  id: string,
  body: any
): Promise<StoredCategory | null> {
  const { state } = await loadCategoriesState();
  const index = state.items.findIndex((c) => c.id === id || c.slug === id);
  if (index === -1) return null;

  const existing = state.items[index];
  const updated: StoredCategory = {
    ...existing,
    nameAr: body.nameAr !== undefined ? String(body.nameAr).trim() : existing.nameAr,
    name: body.nameAr !== undefined ? String(body.nameAr).trim() : existing.nameAr,
    nameEn: body.nameEn !== undefined ? (body.nameEn ? String(body.nameEn).trim() : null) : existing.nameEn,
    description:
      body.description !== undefined
        ? body.description
          ? String(body.description).trim()
          : null
        : existing.description,
    icon: body.icon !== undefined ? String(body.icon || 'Sparkles').trim() : existing.icon,
    order: body.order !== undefined ? Number(body.order) : existing.order,
    updatedAt: new Date().toISOString(),
  };

  const nextItems = [...state.items];
  nextItems[index] = updated;
  nextItems.sort((a, b) => a.order - b.order);

  await writeCloudJson(CATEGORIES_KEY, {
    items: nextItems,
    deletedIds: state.deletedIds,
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.category.update({
        where: { id: existing.id },
        data: {
          nameAr: updated.nameAr,
          nameEn: updated.nameEn,
          description: updated.description,
          icon: updated.icon,
          order: updated.order,
        },
      });
    } catch (err) {
      console.warn('[CategoriesStore] Prisma background update notice:', err);
    }
  }

  return updated;
}

export async function deleteCategoryFromStore(id: string): Promise<boolean> {
  const { state } = await loadCategoriesState();
  const existing = state.items.find((c) => c.id === id || c.slug === id);
  if (!existing) return false;

  const nextItems = state.items.filter((c) => c.id !== existing.id);
  const deletedSet = new Set(state.deletedIds);
  deletedSet.add(existing.id);

  await writeCloudJson(CATEGORIES_KEY, {
    items: nextItems,
    deletedIds: Array.from(deletedSet),
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.category.delete({ where: { id: existing.id } });
    } catch {
      // ignore
    }
  }

  return true;
}
