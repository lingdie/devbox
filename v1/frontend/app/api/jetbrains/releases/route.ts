import { NextRequest } from 'next/server';

import { jsonRes } from '@/services/backend/response';

export const dynamic = 'force-dynamic';

const JETBRAINS_RELEASES_URL = 'https://data.services.jetbrains.com/products/releases';
const PRODUCT_CODE_PATTERN = /^[A-Z][A-Z0-9]{1,16}$/;

export async function GET(req: NextRequest) {
  try {
    const searchParams = req.nextUrl.searchParams;
    const code = (searchParams.get('code') || '').trim().toUpperCase();

    if (!PRODUCT_CODE_PATTERN.test(code)) {
      return jsonRes({
        code: 400,
        message: 'Invalid JetBrains product code'
      });
    }

    const releasesUrl = new URL(JETBRAINS_RELEASES_URL);
    releasesUrl.searchParams.set('code', code);
    releasesUrl.searchParams.set('type', searchParams.get('type') || 'release');
    releasesUrl.searchParams.set('latest', searchParams.get('latest') || 'true');
    releasesUrl.searchParams.set('build', searchParams.get('build') || '');

    const response = await fetch(releasesUrl, {
      headers: {
        Accept: 'application/json'
      },
      cache: 'no-store'
    });

    if (!response.ok) {
      return jsonRes({
        code: response.status,
        message: `Failed to fetch JetBrains releases: ${response.statusText}`
      });
    }

    return jsonRes({
      data: await response.json()
    });
  } catch (err: any) {
    return jsonRes({
      code: 500,
      message: err?.message || 'Failed to fetch JetBrains releases',
      error: err
    });
  }
}
