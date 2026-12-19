import { VaultData, VaultCard, Tag, CustomField } from '../types';

const MAX_TEXT = 128 * 1024;
const MAX_CARDS = 10000;
const MAX_TAGS = 1000;
const MAX_ATTACHMENTS = 20;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

function text(value: unknown, field: string, max = MAX_TEXT): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > max) throw new Error(`Invalid vault field: ${field}`);
  return value;
}

function customField(value: unknown): CustomField {
  if (!value || typeof value !== 'object') throw new Error('Invalid custom field.');
  const item = value as Record<string, unknown>;
  const type = item.type;
  if (!['text', 'hidden', 'url', 'date'].includes(String(type))) throw new Error('Invalid custom field type.');
  return {
    id: text(item.id, 'customField.id', 256) || crypto.randomUUID(),
    label: text(item.label, 'customField.label', 1024) || '',
    value: text(item.value, 'customField.value') || '',
    type: type as CustomField['type'],
  };
}

function card(value: unknown): VaultCard {
  if (!value || typeof value !== 'object') throw new Error('Invalid vault card.');
  const item = value as Record<string, unknown>;
  const attachments = Array.isArray(item.attachments) ? item.attachments : [];
  if (attachments.length > MAX_ATTACHMENTS || attachments.some(item => typeof item !== 'string' || item.length > MAX_ATTACHMENT_BYTES * 2)) {
    throw new Error('Vault attachments exceed the safety limits.');
  }
  const fields = Array.isArray(item.customFields) ? item.customFields.map(customField) : [];
  const tags = Array.isArray(item.tags) ? item.tags.filter(tag => typeof tag === 'string') as string[] : [];
  return {
    id: text(item.id, 'card.id', 256) || crypto.randomUUID(),
    title: text(item.title, 'card.title', 4096) || '',
    username: text(item.username, 'card.username'),
    password: text(item.password, 'card.password'),
    url: text(item.url, 'card.url', 8192),
    notes: text(item.notes, 'card.notes'),
    totp: text(item.totp, 'card.totp', 4096),
    tags,
    customFields: fields,
    attachments: attachments as string[],
    createdAt: Number.isFinite(item.createdAt) ? Number(item.createdAt) : Date.now(),
    updatedAt: Number.isFinite(item.updatedAt) ? Number(item.updatedAt) : Date.now(),
    lastUsed: Number.isFinite(item.lastUsed) ? Number(item.lastUsed) : undefined,
    usageCount: Number.isFinite(item.usageCount) ? Math.max(0, Number(item.usageCount)) : 0,
    favorite: Boolean(item.favorite),
    archived: Boolean(item.archived),
    icon: item.icon as VaultCard['icon'],
  };
}

export function normalizeVaultData(value: unknown): VaultData {
  if (!value || typeof value !== 'object') throw new Error('Vault payload must be an object.');
  const item = value as Record<string, unknown>;
  if (!Array.isArray(item.cards) || item.cards.length > MAX_CARDS) throw new Error('Invalid vault cards.');
  if (!Array.isArray(item.tags) || item.tags.length > MAX_TAGS) throw new Error('Invalid vault tags.');
  const tags: Tag[] = item.tags.map((raw, index) => {
    if (typeof raw === 'string') return { id: crypto.randomUUID(), name: raw.slice(0, 1024), color: ['#ef4444', '#3b82f6', '#22c55e', '#eab308', '#a855f7', '#ec4899'][index % 6] };
    if (!raw || typeof raw !== 'object') throw new Error('Invalid tag.');
    const tag = raw as Record<string, unknown>;
    return { id: text(tag.id, 'tag.id', 256) || crypto.randomUUID(), name: text(tag.name, 'tag.name', 1024) || '', color: text(tag.color, 'tag.color', 32) || '#6366f1' };
  });
  const meta = item.meta && typeof item.meta === 'object' ? item.meta as Record<string, unknown> : {};
  return {
    meta: {
      name: text(meta.name, 'meta.name', 1024) || 'My Vault',
      version: Number.isFinite(meta.version) ? Number(meta.version) : 2,
      createdAt: Number.isFinite(meta.createdAt) ? Number(meta.createdAt) : Date.now(),
      updatedAt: Number.isFinite(meta.updatedAt) ? Number(meta.updatedAt) : Date.now(),
    },
    cards: item.cards.map(card),
    tags,
  };
}
