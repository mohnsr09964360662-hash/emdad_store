// src/app/api/categories/[id]/route.ts
import { NextRequest } from 'next/server';
import { getAdminSession } from '@/lib/auth';
import { jsonNoStore } from '@/lib/cloud-store';
import {
  getCategoryByIdFromStore,
  updateCategoryInStore,
  deleteCategoryFromStore,
} from '@/lib/categories-store';
import { getProductsWithMetaFromStore } from '@/lib/products-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const { id } = params;
    const category = await getCategoryByIdFromStore(id);

    if (!category) {
      return jsonNoStore(
        { success: false, message: 'التصنيف غير موجود' },
        { status: 404 }
      );
    }

    const { products } = await getProductsWithMetaFromStore({ active: 'all' });
    const count = products.filter(
      (p) => p.categoryId === category.id || p.category?.slug === category.slug
    ).length;

    return jsonNoStore({
      success: true,
      category: {
        ...category,
        productCount: count,
        _count: { products: count },
      },
    });
  } catch (error) {
    console.error('[API /api/categories/[id] GET error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل استرجاع بيانات التصنيف' },
      { status: 500 }
    );
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { id } = params;
    const body = await request.json();

    const updated = await updateCategoryInStore(id, body);
    if (!updated) {
      return jsonNoStore(
        { success: false, message: 'التصنيف المراد تعديله غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, category: updated });
  } catch (error) {
    console.error('[API /api/categories/[id] PUT error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل تعديل التصنيف' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const session = await getAdminSession(request);
    if (!session) {
      return jsonNoStore({ success: false, message: 'غير مصرح به' }, { status: 401 });
    }

    const { id } = params;
    const { products } = await getProductsWithMetaFromStore({ active: 'all' });
    const productsCount = products.filter(
      (p) => p.categoryId === id || p.category?.id === id || p.category?.slug === id
    ).length;

    if (productsCount > 0) {
      return jsonNoStore(
        {
          success: false,
          message: `لا يمكن حذف التصنيف لاحتوائه على ${productsCount} منتجات مرتبطة به`,
        },
        { status: 400 }
      );
    }

    const ok = await deleteCategoryFromStore(id);
    if (!ok) {
      return jsonNoStore(
        { success: false, message: 'التصنيف المراد حذفه غير موجود' },
        { status: 404 }
      );
    }

    return jsonNoStore({ success: true, message: 'تم حذف التصنيف بنجاح' });
  } catch (error) {
    console.error('[API /api/categories/[id] DELETE error]', error);
    return jsonNoStore(
      { success: false, message: 'فشل حذف التصنيف' },
      { status: 500 }
    );
  }
}
