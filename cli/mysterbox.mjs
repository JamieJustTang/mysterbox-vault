#!/usr/bin/env node
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SOCKET_PATH = path.join(os.homedir(), 'Library', 'Application Support', 'MysterBox', 'agent.sock');
const IDENTITY_PATH = path.join(os.homedir(), 'Library', 'Application Support', 'MysterBox', 'agent-identity.json');
const KEYCHAIN_SERVICE = 'com.jamietang.mysterbox.agent';

const args = process.argv.slice(2);
const jsonOutput = args.includes('--json');
const positional = args.filter(arg => !arg.startsWith('--'));

function option(name, fallback = undefined) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] ?? fallback : fallback;
}

function writeResult(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function fail(code, message, details = undefined) {
  const result = { ok: false, code, message, ...(details ? { details } : {}) };
  if (jsonOutput) writeResult(result);
  else process.stderr.write(`${code}: ${message}\n`);
  process.exitCode = code === 'VAULT_LOCKED' ? 2 : 1;
}

function identity() {
  const directory = path.dirname(IDENTITY_PATH);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform === 'darwin') {
    try { return JSON.parse(execFileSync('security', ['find-generic-password', '-a', os.userInfo().username, '-s', KEYCHAIN_SERVICE, '-w'], { encoding: 'utf8' })); } catch { /* create below */ }
  }
  if (fs.existsSync(IDENTITY_PATH)) {
    const stored = JSON.parse(fs.readFileSync(IDENTITY_PATH, 'utf8'));
    if (String(stored.publicKey).includes('BEGIN')) {
      stored.publicKey = crypto.createPublicKey(stored.publicKey).export({ type: 'spki', format: 'der' }).toString('base64');
      fs.writeFileSync(IDENTITY_PATH, JSON.stringify(stored), { mode: 0o600 });
    }
    return stored;
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const value = {
    agentId: crypto.randomUUID(),
    displayName: option('name', 'MysterBox Agent'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
  const serialized = JSON.stringify(value);
  if (process.platform === 'darwin') {
    try {
      execFileSync('security', ['add-generic-password', '-U', '-a', os.userInfo().username, '-s', KEYCHAIN_SERVICE, '-w', serialized]);
      return value;
    } catch { /* use the 0600 fallback below */ }
  }
  fs.writeFileSync(IDENTITY_PATH, serialized, { mode: 0o600 });
  return value;
}

function signedRequest(request) {
  const current = identity();
  const payload = JSON.stringify({ ...request, agentId: current.agentId });
  const signature = crypto.sign(null, Buffer.from(payload), current.privateKey).toString('base64');
  return { ...request, agentId: current.agentId, payload, signature, publicKey: current.publicKey };
}

function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(SOCKET_PATH);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Broker request timed out.'));
    }, 5000);
    socket.on('connect', () => {
      const request = signedRequest({ requestId: crypto.randomUUID(), method, params });
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on('data', chunk => {
      buffer += chunk.toString('utf8');
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      const line = buffer.slice(0, newline);
      socket.end();
      try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
    });
    socket.on('error', error => {
      clearTimeout(timer);
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED') reject(Object.assign(new Error('MysterBox is not running or the vault is locked.'), { code: 'VAULT_LOCKED' }));
      else reject(error);
    });
  });
}

async function main() {
  const group = positional[0];
  const command = positional[1];
  let result;
  if (group === 'agent' && command === 'status') result = await call('status');
  else if (group === 'agent' && command === 'pair') result = await call('pair', { displayName: option('name', 'MysterBox Agent'), publicKey: identity().publicKey, permissions: [option('permission', 'read_full_card')] });
  else if (group === 'agent' && command === 'lease') result = await call('issue_lease', { permission: option('permission', 'list_metadata'), ttl: Number(option('ttl', '300')), maxUses: Number(option('max-uses', '20')) });
  else if (group === 'agent' && command === 'revoke') result = await call('revoke', { lease: option('lease', process.env.MYSTERBOX_LEASE), agentId: option('agent-id') });
  else if (group === 'vault' && command === 'list') result = await call('list_metadata', { lease: option('lease', process.env.MYSTERBOX_LEASE) });
  else if (group === 'vault' && command === 'search') result = await call('search_metadata', { lease: option('lease', process.env.MYSTERBOX_LEASE), query: option('query', '') });
  else if (group === 'vault' && command === 'get-card') result = await call('get_card', { lease: option('lease', process.env.MYSTERBOX_LEASE), id: option('id') });
  else if (group === 'vault' && command === 'update-card') result = await call('update_card', { lease: option('lease', process.env.MYSTERBOX_LEASE), id: option('id'), input: option('input') });
  else if (group === 'vault' && command === 'convert') result = await call('convert', { lease: option('lease', process.env.MYSTERBOX_LEASE), input: positional[2], output: option('output') });
  else fail('INVALID_REQUEST', 'Usage: mysterbox agent status|pair|lease|revoke or mysterbox vault list|search|get-card|update-card|convert');
  if (result) {
    if (!result.ok) fail(result.code || 'BROKER_ERROR', result.message || 'Broker request failed.', result.details);
    else writeResult(result);
  }
}

main().catch(error => fail(error.code || 'BROKER_ERROR', error.message));
