import { webcrypto } from 'node:crypto';
import { encryptVault, encryptVaultLegacy, decryptVaultFromFile } from '../src/services/crypto';

if (!globalThis.crypto) Object.assign(globalThis, { crypto: webcrypto });

const sample = {
  meta: { name: 'Smoke', version: 2, createdAt: 1, updatedAt: 1 },
  cards: [{ id: 'card-1', title: 'Example', username: 'user', password: 'secret', tags: [], customFields: [], attachments: [], createdAt: 1, updatedAt: 1, usageCount: 0, favorite: false }],
  tags: [],
};

const blob = await encryptVault(sample, 'correct horse battery staple');
const file = new File([blob], 'smoke.vlt2');
const roundTrip = await decryptVaultFromFile(file, 'correct horse battery staple');
if (JSON.stringify(roundTrip) !== JSON.stringify(sample)) throw new Error('vlt2 round trip failed');
console.log('vlt2 smoke test passed');

const legacyBlob = await encryptVaultLegacy(sample, 'legacy-password');
const legacyRoundTrip = await decryptVaultFromFile(new File([legacyBlob], 'legacy.vlt'), 'legacy-password');
if (JSON.stringify(legacyRoundTrip) !== JSON.stringify(sample)) throw new Error('legacy round trip failed');
console.log('legacy vlt smoke test passed');
