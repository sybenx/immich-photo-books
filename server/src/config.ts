import path from 'node:path';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.HOST ?? '0.0.0.0',
  immichUrl: trimSlash(process.env.IMMICH_URL ?? ''),
  // Optional. When set, sign-in is skipped and everyone sees this key's library.
  immichApiKey: process.env.IMMICH_API_KEY ?? '',
  dataDir: path.resolve(process.env.DATA_DIR ?? './data'),
  webDir: path.resolve(process.env.WEB_DIR ?? './web/dist'),
  // Set to "true" when served over https so the sign-in cookie is marked Secure.
  secureCookie: process.env.SECURE_COOKIE === 'true',
};

export function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, '').replace(/\/api$/, '');
}
