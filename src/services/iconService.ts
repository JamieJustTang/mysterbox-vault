import { IconAsset } from '../types';

const MAX_ICON_BYTES = 256 * 1024;
const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon']);

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function normalizeMime(type: string): IconAsset['mimeType'] | null {
  if (type === 'image/vnd.microsoft.icon') return 'image/x-icon';
  return ALLOWED_TYPES.has(type) ? type as IconAsset['mimeType'] : null;
}

export function iconDataUrl(icon?: IconAsset): string | null {
  return icon ? `data:${icon.mimeType};base64,${icon.dataBase64}` : null;
}

export async function downloadLocalIcon(rawUrl: string): Promise<IconAsset> {
  const parsed = new URL(rawUrl);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Only HTTP(S) icon sources are supported.');
  const iconUrl = new URL('/favicon.ico', parsed.origin);
  const response = await fetch(iconUrl.href, { credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (!response.ok) throw new Error(`Icon download failed with HTTP ${response.status}.`);
  const mimeType = normalizeMime((response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase());
  if (!mimeType) throw new Error('The icon uses an unsupported image type.');
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength === 0 || buffer.byteLength > MAX_ICON_BYTES) throw new Error('The icon is empty or exceeds 256 KB.');
  const bytes = new Uint8Array(buffer);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hashBytes = new Uint8Array(digest);
  const sha256 = Array.from(hashBytes).map(byte => byte.toString(16).padStart(2, '0')).join('');
  return { mimeType, dataBase64: toBase64(bytes), sha256, sourceHost: parsed.hostname };
}
