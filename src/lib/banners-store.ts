// src/lib/banners-store.ts
import { PROMO_BANNERS } from '@/data/banners';
import prisma from '@/lib/prisma';
import { readCloudJson, writeCloudJson, isServerlessRuntime } from '@/lib/cloud-store';

const BANNERS_KEY = 'catalog_banners_v1';

export interface StoredBanner {
  id: string;
  title: string;
  subtitle: string;
  badge?: string | null;
  image: string;
  ctaText?: string | null;
  ctaLink?: string | null;
  aspectRatio: string;
  order: number;
  isActive: boolean;
  bgGradient?: string;
  primaryPrice?: number;
  linkCategory?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface BannersState {
  items: StoredBanner[];
  deletedIds: string[];
}

function getInitialBanners(): StoredBanner[] {
  const defaultCtas = ['تسوق التجهيزات', 'استكشف المواد', 'اطلب الآن'];
  return PROMO_BANNERS.map((b, idx) => ({
    id: b.id || `banner-${idx + 1}`,
    title: b.title,
    subtitle: b.subtitle || '',
    badge: b.badge || null,
    image: b.image || `/images/banners/hero-banner-${idx + 1}.svg`,
    ctaText: defaultCtas[idx] || 'تسوق الآن',
    ctaLink: '/#catalog-section',
    aspectRatio: '1:0.4',
    order: idx + 1,
    isActive: true,
    bgGradient: b.bgGradient,
    primaryPrice: b.primaryPrice,
    linkCategory: b.linkCategory,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
    updatedAt: new Date(Date.UTC(2026, 0, 1, 0, idx)).toISOString(),
  }));
}

async function loadBannersState(): Promise<{
  state: BannersState;
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { data, backend } = await readCloudJson<BannersState>(BANNERS_KEY);
  if (data && Array.isArray(data.items)) {
    return {
      state: {
        items: data.items,
        deletedIds: Array.isArray(data.deletedIds) ? data.deletedIds : [],
      },
      backend,
    };
  }

  const initialMap = new Map<string, StoredBanner>();
  for (const b of getInitialBanners()) {
    initialMap.set(b.id, b);
  }

  if (!isServerlessRuntime()) {
    try {
      const dbBanners = await prisma.banner.findMany({ orderBy: { order: 'asc' } });
      for (const b of dbBanners) {
        const prev = initialMap.get(b.id);
        initialMap.set(b.id, {
          id: b.id,
          title: b.title,
          subtitle: b.subtitle || '',
          badge: b.badge || null,
          image: b.image,
          ctaText: b.ctaText || null,
          ctaLink: b.ctaLink || null,
          aspectRatio: b.aspectRatio || '1:0.4',
          order: b.order ?? 0,
          isActive: b.isActive !== false,
          bgGradient: prev?.bgGradient,
          primaryPrice: prev?.primaryPrice,
          linkCategory: prev?.linkCategory,
          createdAt: b.createdAt ? new Date(b.createdAt).toISOString() : new Date(Date.UTC(2026, 0, 1)).toISOString(),
          updatedAt: b.updatedAt ? new Date(b.updatedAt).toISOString() : new Date(Date.UTC(2026, 0, 1)).toISOString(),
        });
      }
    } catch {
      // ignore Prisma fallback error
    }
  }

  const seeded: BannersState = {
    items: Array.from(initialMap.values()).sort((a, b) => a.order - b.order),
    deletedIds: [],
  };

  try {
    await writeCloudJson(BANNERS_KEY, seeded, { onlyIfNew: true });
  } catch (err) {
    console.warn('[BannersStore] Seed persist notice:', err);
  }

  return { state: seeded, backend };
}

export async function getBannersFromStore(showAll = false): Promise<{
  banners: StoredBanner[];
  backend: 'netlify-blobs' | 'local-fs';
}> {
  const { state, backend } = await loadBannersState();
  const deletedSet = new Set(state.deletedIds);
  const banners = state.items
    .filter((b) => !deletedSet.has(b.id) && (showAll || b.isActive !== false))
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  return { banners, backend };
}

export async function getBannerByIdFromStore(id: string): Promise<StoredBanner | null> {
  const { banners } = await getBannersFromStore(true);
  return banners.find((b) => b.id === id) || null;
}

export async function addBannerToStore(data: any): Promise<StoredBanner> {
  const { state } = await loadBannersState();
  const now = new Date().toISOString();

  const newBanner: StoredBanner = {
    id: data.id || `banner-${Date.now()}`,
    title: String(data.title).trim(),
    subtitle: data.subtitle ? String(data.subtitle).trim() : '',
    badge: data.badge ? String(data.badge).trim() || null : null,
    image: String(data.image).trim(),
    ctaText: data.ctaText ? String(data.ctaText).trim() || null : null,
    ctaLink: data.ctaLink ? String(data.ctaLink).trim() || null : null,
    aspectRatio: data.aspectRatio ? String(data.aspectRatio).trim() : '1:0.4',
    order: data.order !== undefined ? Number(data.order) : state.items.length + 1,
    isActive: data.isActive !== undefined ? Boolean(data.isActive) : true,
    createdAt: now,
    updatedAt: now,
  };

  const nextItems = [...state.items, newBanner].sort((a, b) => a.order - b.order);
  await writeCloudJson(BANNERS_KEY, {
    items: nextItems,
    deletedIds: state.deletedIds.filter((d) => d !== newBanner.id),
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.banner.upsert({
        where: { id: newBanner.id },
        create: {
          id: newBanner.id,
          title: newBanner.title,
          subtitle: newBanner.subtitle,
          badge: newBanner.badge,
          image: newBanner.image,
          ctaText: newBanner.ctaText,
          ctaLink: newBanner.ctaLink,
          aspectRatio: newBanner.aspectRatio,
          order: newBanner.order,
          isActive: newBanner.isActive,
        },
        update: {
          title: newBanner.title,
          subtitle: newBanner.subtitle,
          badge: newBanner.badge,
          image: newBanner.image,
          ctaText: newBanner.ctaText,
          ctaLink: newBanner.ctaLink,
          aspectRatio: newBanner.aspectRatio,
          order: newBanner.order,
          isActive: newBanner.isActive,
        },
      });
    } catch (err) {
      console.warn('[BannersStore] Prisma background sync notice:', err);
    }
  }

  return newBanner;
}

export async function updateBannerInStore(id: string, body: any): Promise<StoredBanner | null> {
  const { state } = await loadBannersState();
  const index = state.items.findIndex((b) => b.id === id);
  if (index === -1) return null;

  const existing = state.items[index];
  const updated: StoredBanner = {
    ...existing,
    title: body.title !== undefined ? String(body.title).trim() : existing.title,
    subtitle: body.subtitle !== undefined ? String(body.subtitle).trim() : existing.subtitle,
    badge: body.badge !== undefined ? (body.badge ? String(body.badge).trim() : null) : existing.badge,
    image: body.image !== undefined ? String(body.image).trim() : existing.image,
    ctaText: body.ctaText !== undefined ? (body.ctaText ? String(body.ctaText).trim() : null) : existing.ctaText,
    ctaLink: body.ctaLink !== undefined ? (body.ctaLink ? String(body.ctaLink).trim() : null) : existing.ctaLink,
    aspectRatio: body.aspectRatio !== undefined ? String(body.aspectRatio).trim() : existing.aspectRatio,
    order: body.order !== undefined ? Number(body.order) : existing.order,
    isActive: body.isActive !== undefined ? Boolean(body.isActive) : existing.isActive,
    updatedAt: new Date().toISOString(),
  };

  const nextItems = [...state.items];
  nextItems[index] = updated;
  nextItems.sort((a, b) => a.order - b.order);

  await writeCloudJson(BANNERS_KEY, {
    items: nextItems,
    deletedIds: state.deletedIds,
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.banner.update({
        where: { id: existing.id },
        data: {
          title: updated.title,
          subtitle: updated.subtitle,
          badge: updated.badge,
          image: updated.image,
          ctaText: updated.ctaText,
          ctaLink: updated.ctaLink,
          aspectRatio: updated.aspectRatio,
          order: updated.order,
          isActive: updated.isActive,
        },
      });
    } catch (err) {
      console.warn('[BannersStore] Prisma background update notice:', err);
    }
  }

  return updated;
}

export async function deleteBannerFromStore(id: string): Promise<boolean> {
  const { state } = await loadBannersState();
  const existing = state.items.find((b) => b.id === id);
  if (!existing) return false;

  const nextItems = state.items.filter((b) => b.id !== existing.id);
  const deletedSet = new Set(state.deletedIds);
  deletedSet.add(existing.id);

  await writeCloudJson(BANNERS_KEY, {
    items: nextItems,
    deletedIds: Array.from(deletedSet),
  });

  if (!isServerlessRuntime()) {
    try {
      await prisma.banner.delete({ where: { id: existing.id } });
    } catch {
      // ignore
    }
  }

  return true;
}
