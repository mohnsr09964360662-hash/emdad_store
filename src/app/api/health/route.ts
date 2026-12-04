// src/app/api/health/route.ts
import { getCloudDiagnostics, jsonNoStore } from '@/lib/cloud-store';

export const dynamic = 'force-dynamic';

export async function GET() {
  const diagnostics = await getCloudDiagnostics();
  return jsonNoStore({
    ok: true,
    timestamp: new Date().toISOString(),
    diagnostics,
  });
}
