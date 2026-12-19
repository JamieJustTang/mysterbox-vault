use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::State;
use uuid::Uuid;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use ed25519_dalek::pkcs8::DecodePublicKey;
use base64::Engine;
use aes_gcm::{aead::{Aead, Payload}, Aes256Gcm, KeyInit, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use rand::RngCore;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PendingPairing {
    pub request_id: String,
    pub agent_id: String,
    pub display_name: String,
    pub public_key: String,
    pub requested_permissions: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct AgentPolicy {
    permissions: Vec<String>,
    public_key: String,
}

#[derive(Clone, Debug)]
struct Lease {
    agent_id: String,
    permission: String,
    expires_at: u64,
    remaining: u32,
}

#[derive(Default)]
pub struct BrokerState {
    pub vault: Option<Value>,
    pub vault_path: Option<String>,
    pub vault_format: Option<String>,
    master_password: Option<String>,
    pub pending: HashMap<String, PendingPairing>,
    agents: HashMap<String, AgentPolicy>,
    leases: HashMap<String, Lease>,
}

#[derive(Serialize)]
struct Vlt2KdfParams {
    #[serde(rename = "memoryKiB")]
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
}

#[derive(Serialize)]
struct Vlt2Header {
    magic: &'static str,
    version: u8,
    kdf: &'static str,
    #[serde(rename = "kdfParams")]
    kdf_params: Vlt2KdfParams,
    salt: String,
    nonce: String,
}

#[derive(Serialize)]
struct Vlt2Envelope {
    magic: &'static str,
    version: u8,
    kdf: &'static str,
    #[serde(rename = "kdfParams")]
    kdf_params: Vlt2KdfParams,
    salt: String,
    nonce: String,
    aad: String,
    ciphertext: String,
}

#[derive(Debug, Deserialize)]
struct Request {
    #[serde(alias = "requestId")]
    request_id: Option<String>,
    #[serde(alias = "agentId")]
    agent_id: Option<String>,
    method: String,
    params: Option<Value>,
    signature: Option<String>,
    #[serde(alias = "publicKey")]
    public_key: Option<String>,
    payload: Option<String>,
}

fn socket_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Library/Application Support/MysterBox/agent.sock")
}

fn policy_path() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("Library/Application Support/MysterBox/agent-policies.json")
}

fn load_policies() -> HashMap<String, AgentPolicy> {
    let path = policy_path();
    let Ok(bytes) = fs::read(path) else { return HashMap::new(); };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

fn persist_policies(state: &BrokerState) -> Result<(), String> {
    let path = policy_path();
    let parent = path.parent().ok_or_else(|| "Invalid policy path".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = parent.join(format!(".agent-policies-{}.tmp", Uuid::new_v4()));
    let bytes = serde_json::to_vec_pretty(&state.agents).map_err(|error| error.to_string())?;
    fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600)).map_err(|error| error.to_string())?;
    fs::rename(temporary, path).map_err(|error| error.to_string())
}

fn now_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn error(code: &str, message: &str) -> Value {
    json!({"ok": false, "code": code, "message": message})
}

fn ok(value: Value) -> Value {
    json!({"ok": true, "data": value})
}

fn has_permission(state: &BrokerState, agent_id: &str, permission: &str) -> bool {
    state.agents.get(agent_id)
        .map(|policy| policy.permissions.iter().any(|item| item == permission))
        .unwrap_or(false)
}

fn authenticated_agent(state: &BrokerState, request: &Request) -> bool {
    let Some(agent_id) = request.agent_id.as_deref() else { return false; };
    let Some(policy) = state.agents.get(agent_id) else { return false; };
    policy.public_key == request.public_key.clone().unwrap_or_default() && verify_request(request)
}

fn verify_request(request: &Request) -> bool {
    let (Some(public_key), Some(payload), Some(signature)) = (&request.public_key, &request.payload, &request.signature) else { return false; };
    let Ok(public_key_der) = base64::engine::general_purpose::STANDARD.decode(public_key) else { return false; };
    let Ok(key) = VerifyingKey::from_public_key_der(&public_key_der) else { return false; };
    let Ok(signature_bytes) = base64::engine::general_purpose::STANDARD.decode(signature) else { return false; };
    let Ok(signature) = Signature::from_slice(&signature_bytes) else { return false; };
    key.verify(payload.as_bytes(), &signature).is_ok()
}

fn validate_lease(state: &mut BrokerState, token: &str, permission: &str) -> Result<String, Value> {
    let Some(lease) = state.leases.get_mut(token) else {
        return Err(error("LEASE_REVOKED", "The lease is missing or revoked."));
    };
    if lease.expires_at <= now_seconds() {
        state.leases.remove(token);
        return Err(error("LEASE_EXPIRED", "The lease has expired."));
    }
    if lease.permission != permission || lease.remaining == 0 {
        return Err(error("PERMISSION_DENIED", "The lease does not grant this operation."));
    }
    lease.remaining -= 1;
    Ok(lease.agent_id.clone())
}

fn encrypt_vlt2(vault: &Value, password: &str) -> Result<Vec<u8>, String> {
    let memory_kib = 64 * 1024;
    let iterations = 3;
    let parallelism = 1;
    let mut salt = [0u8; 16];
    let mut nonce_bytes = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut salt);
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let params = Params::new(memory_kib, iterations, parallelism, Some(32)).map_err(|error| error.to_string())?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key_bytes = [0u8; 32];
    argon.hash_password_into(password.as_bytes(), &salt, &mut key_bytes).map_err(|error| error.to_string())?;
    let salt_b64 = base64::engine::general_purpose::STANDARD.encode(salt);
    let nonce_b64 = base64::engine::general_purpose::STANDARD.encode(nonce_bytes);
    let kdf_params = Vlt2KdfParams { memory_kib, iterations, parallelism };
    let header = Vlt2Header { magic: "MBOX2", version: 2, kdf: "argon2id", kdf_params, salt: salt_b64.clone(), nonce: nonce_b64.clone() };
    let aad = base64::engine::general_purpose::STANDARD.encode(serde_json::to_vec(&header).map_err(|error| error.to_string())?);
    let cipher = Aes256Gcm::new_from_slice(&key_bytes).map_err(|error| error.to_string())?;
    let ciphertext = cipher.encrypt(Nonce::from_slice(&nonce_bytes), Payload { msg: &serde_json::to_vec(vault).map_err(|error| error.to_string())?, aad: aad.as_bytes() }).map_err(|error| error.to_string())?;
    let envelope = Vlt2Envelope { magic: "MBOX2", version: 2, kdf: "argon2id", kdf_params: Vlt2KdfParams { memory_kib, iterations, parallelism }, salt: salt_b64, nonce: nonce_b64, aad, ciphertext: base64::engine::general_purpose::STANDARD.encode(ciphertext) };
    serde_json::to_vec(&envelope).map_err(|error| error.to_string())
}

fn decrypt_vlt2(envelope: &Value, password: &str) -> Result<Value, String> {
    let magic = envelope.get("magic").and_then(Value::as_str).unwrap_or_default();
    let version = envelope.get("version").and_then(Value::as_u64).unwrap_or_default();
    let kdf = envelope.get("kdf").and_then(Value::as_str).unwrap_or_default();
    if magic != "MBOX2" || version != 2 || kdf != "argon2id" {
        return Err("Unsupported vlt2 format".to_string());
    }
    let params = envelope.get("kdfParams").ok_or_else(|| "Missing vlt2 KDF parameters".to_string())?;
    let memory_kib = params.get("memoryKiB").and_then(Value::as_u64).ok_or_else(|| "Invalid vlt2 memory parameter".to_string())? as u32;
    let iterations = params.get("iterations").and_then(Value::as_u64).ok_or_else(|| "Invalid vlt2 iteration parameter".to_string())? as u32;
    let parallelism = params.get("parallelism").and_then(Value::as_u64).ok_or_else(|| "Invalid vlt2 parallelism parameter".to_string())? as u32;
    let salt = base64::engine::general_purpose::STANDARD.decode(envelope.get("salt").and_then(Value::as_str).unwrap_or_default()).map_err(|error| error.to_string())?;
    let nonce = base64::engine::general_purpose::STANDARD.decode(envelope.get("nonce").and_then(Value::as_str).unwrap_or_default()).map_err(|error| error.to_string())?;
    let aad = envelope.get("aad").and_then(Value::as_str).ok_or_else(|| "Missing vlt2 AAD".to_string())?;
    let ciphertext = base64::engine::general_purpose::STANDARD.decode(envelope.get("ciphertext").and_then(Value::as_str).unwrap_or_default()).map_err(|error| error.to_string())?;
    if nonce.len() != 12 || salt.len() != 16 {
        return Err("Invalid vlt2 nonce or salt length".to_string());
    }
    let params = Params::new(memory_kib, iterations, parallelism, Some(32)).map_err(|error| error.to_string())?;
    let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key_bytes = [0u8; 32];
    argon.hash_password_into(password.as_bytes(), &salt, &mut key_bytes).map_err(|error| error.to_string())?;
    let cipher = Aes256Gcm::new_from_slice(&key_bytes).map_err(|error| error.to_string())?;
    let plaintext = cipher.decrypt(
        Nonce::from_slice(&nonce),
        Payload { msg: &ciphertext, aad: aad.as_bytes() },
    ).map_err(|_| "Decryption failed. Wrong password or corrupted vlt2 file.".to_string())?;
    serde_json::from_slice(&plaintext).map_err(|error| error.to_string())
}

fn write_atomic(path: &str, bytes: &[u8]) -> Result<(), String> {
    let destination = PathBuf::from(path);
    let parent = destination.parent().ok_or_else(|| "Invalid destination path".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary = parent.join(format!(".mysterbox-{}.tmp", Uuid::new_v4()));
    let mut file = fs::File::create(&temporary).map_err(|error| error.to_string())?;
    file.write_all(bytes).map_err(|error| error.to_string())?;
    file.sync_all().map_err(|error| error.to_string())?;
    if destination.exists() {
        for index in (1..=3).rev() {
            let current = PathBuf::from(format!("{}.bak.{}", path, index));
            let previous = if index == 1 { destination.clone() } else { PathBuf::from(format!("{}.bak.{}", path, index - 1)) };
            if previous.exists() { let _ = fs::rename(previous, current); }
        }
    }
    fs::rename(&temporary, &destination).map_err(|error| error.to_string())
}

fn handle_request(state: &Arc<Mutex<BrokerState>>, request: Request) -> Value {
    let mut state = state.lock().expect("broker state poisoned");
    match request.method.as_str() {
        "status" => ok(json!({
            "unlocked": state.vault.is_some(),
            "socket": socket_path(),
            "pendingPairings": state.pending.len()
        })),
        "pair" => {
            let Some(ref agent_id) = request.agent_id else { return error("INVALID_REQUEST", "agent_id is required."); };
            if !verify_request(&request) {
                return error("INVALID_REQUEST", "Signed agent identity is required.");
            }
            let params = request.params.unwrap_or_else(|| json!({}));
            let display_name = params.get("displayName").and_then(Value::as_str).unwrap_or("MysterBox Agent").to_string();
            let requested_permissions = params.get("permissions").and_then(Value::as_array)
                .map(|items| items.iter().filter_map(Value::as_str).map(ToString::to_string).collect())
                .unwrap_or_else(|| vec!["read_full_card".to_string()]);
            let request_id = request.request_id.unwrap_or_else(|| Uuid::new_v4().to_string());
            state.pending.insert(request_id.clone(), PendingPairing {
                request_id: request_id.clone(),
                agent_id: agent_id.clone(),
                display_name,
                public_key: request.public_key.unwrap_or_default(),
                requested_permissions,
            });
            error("PAIRING_REQUIRED", &format!("Approve pairing request {request_id} in MysterBox."))
        }
        "issue_lease" => {
            let Some(ref agent_id) = request.agent_id else { return error("INVALID_REQUEST", "agent_id is required."); };
            if !authenticated_agent(&state, &request) { return error("PERMISSION_DENIED", "The agent signature is not approved."); }
            let params = request.params.unwrap_or_else(|| json!({}));
            let permission = params.get("permission").and_then(Value::as_str).unwrap_or("list_metadata").to_string();
            if !has_permission(&state, &agent_id, &permission) { return error("PERMISSION_DENIED", "The agent is not approved for this permission."); }
            let ttl = params.get("ttl").and_then(Value::as_u64).unwrap_or(300).clamp(1, 300);
            let max_uses = params.get("maxUses").and_then(Value::as_u64).unwrap_or(20).clamp(1, 20) as u32;
            let token = Uuid::new_v4().to_string();
            state.leases.insert(token.clone(), Lease { agent_id: agent_id.clone(), permission, expires_at: now_seconds() + ttl, remaining: max_uses });
            ok(json!({"lease": token, "expiresIn": ttl, "remaining": max_uses}))
        }
        "revoke" => {
            if !authenticated_agent(&state, &request) { return error("PERMISSION_DENIED", "The agent signature is not approved."); }
            let params = request.params.as_ref();
            let token = params.and_then(|params| params.get("lease")).and_then(Value::as_str);
            if let Some(token) = token { state.leases.remove(token); }
            if let Some(agent_id) = params.and_then(|params| params.get("agentId")).and_then(Value::as_str) {
                state.agents.remove(agent_id);
                state.leases.retain(|_, lease| lease.agent_id != agent_id);
                if let Err(message) = persist_policies(&state) { return error("PERSISTENCE_FAILED", &message); }
            }
            ok(json!({"revoked": true}))
        }
        "list_metadata" | "search_metadata" | "get_card" => {
            if state.vault.is_none() { return error("VAULT_LOCKED", "Unlock MysterBox before using the agent API."); }
            if !authenticated_agent(&state, &request) { return error("PERMISSION_DENIED", "The agent signature is not approved."); }
            let params = request.params.unwrap_or_else(|| json!({}));
            let token = params.get("lease").and_then(Value::as_str).unwrap_or_default();
            let permission = if request.method == "get_card" { "read_full_card" } else { "list_metadata" };
            if let Err(reason) = validate_lease(&mut state, token, permission) { return reason; }
            let cards = state.vault.as_ref().and_then(|vault| vault.get("cards")).and_then(Value::as_array).cloned().unwrap_or_default();
            if request.method == "get_card" {
                let id = params.get("id").and_then(Value::as_str).unwrap_or_default();
                return cards.into_iter().find(|card| card.get("id").and_then(Value::as_str) == Some(id))
                    .map(ok).unwrap_or_else(|| error("NOT_FOUND", "Card was not found."));
            }
            let query = params.get("query").and_then(Value::as_str).unwrap_or_default().to_lowercase();
            let result: Vec<Value> = cards.into_iter().filter_map(|card| {
                let title = card.get("title").and_then(Value::as_str).unwrap_or_default();
                let username = card.get("username").and_then(Value::as_str).unwrap_or_default();
                let url = card.get("url").and_then(Value::as_str).unwrap_or_default();
                if request.method == "search_metadata" && !format!("{title} {username} {url}").to_lowercase().contains(&query) { return None; }
                Some(json!({"id": card.get("id"), "title": title, "username": username, "url": url, "tags": card.get("tags")}))
            }).collect();
            ok(Value::Array(result))
        }
        "convert" => {
            if state.vault.is_none() { return error("VAULT_LOCKED", "Unlock MysterBox before converting a vault."); }
            if !authenticated_agent(&state, &request) { return error("PERMISSION_DENIED", "The agent signature is not approved."); }
            let params = request.params.unwrap_or_else(|| json!({}));
            let token = params.get("lease").and_then(Value::as_str).unwrap_or_default();
            if let Err(reason) = validate_lease(&mut state, token, "export") { return reason; }
            let input = params.get("input").and_then(Value::as_str).unwrap_or_default();
            let output = params.get("output").and_then(Value::as_str).unwrap_or_default();
            if state.vault_format.as_deref() != Some("v1") || state.vault_path.as_deref() != Some(input) {
                return error("INVALID_REQUEST", "The input must be the currently opened legacy .vlt file.");
            }
            if !output.to_lowercase().ends_with(".vlt2") || output == input {
                return error("INVALID_REQUEST", "Conversion output must be a different .vlt2 path.");
            }
            let Some(password) = state.master_password.as_deref() else { return error("VAULT_LOCKED", "The vault key is unavailable."); };
            let Some(vault) = state.vault.as_ref() else { return error("VAULT_LOCKED", "The vault is unavailable."); };
            let bytes = match encrypt_vlt2(vault, password) { Ok(bytes) => bytes, Err(message) => return error("CONVERSION_FAILED", &message) };
            if let Err(message) = write_atomic(output, &bytes) { return error("CONVERSION_FAILED", &message); }
            ok(json!({"input": input, "output": output, "format": "vlt2", "legacyPreserved": true}))
        }
        _ => error("INVALID_REQUEST", "Unsupported broker method."),
    }
}

fn start_socket_server(state: Arc<Mutex<BrokerState>>) {
    #[cfg(unix)]
    {
        let path = socket_path();
        if let Some(parent) = path.parent() { let _ = fs::create_dir_all(parent); }
        let _ = fs::remove_file(&path);
        if let Ok(listener) = std::os::unix::net::UnixListener::bind(&path) {
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    let state = state.clone();
                    thread::spawn(move || {
                        let mut reader = BufReader::new(stream.try_clone().expect("socket clone failed"));
                        let mut line = String::new();
                        if reader.read_line(&mut line).is_ok() {
                            let response = serde_json::from_str::<Request>(&line)
                                .map(|request| handle_request(&state, request))
                                .unwrap_or_else(|_| error("INVALID_REQUEST", "Malformed JSON request."));
                            let mut stream = stream;
                            let _ = writeln!(stream, "{}", response);
                        }
                    });
                }
            });
        }
    }
}

mod agent_commands {
use super::*;

#[tauri::command]
pub fn agent_set_vault_state(
    state: State<'_, Arc<Mutex<BrokerState>>>,
    vault_json: String,
    master_password: String,
    vault_path: Option<String>,
    vault_format: Option<String>,
) -> Result<(), String> {
    let vault = serde_json::from_str::<Value>(&vault_json).map_err(|error| error.to_string())?;
    let mut state = state.lock().map_err(|_| "broker state poisoned".to_string())?;
    state.vault = Some(vault);
    state.master_password = Some(master_password);
    state.vault_path = vault_path;
    state.vault_format = vault_format;
    Ok(())
}

#[tauri::command]
pub fn agent_clear_vault_state(state: State<'_, Arc<Mutex<BrokerState>>>) -> Result<(), String> {
    let mut state = state.lock().map_err(|_| "broker state poisoned".to_string())?;
    state.vault = None;
    state.vault_path = None;
    state.vault_format = None;
    state.master_password = None;
    state.leases.clear();
    Ok(())
}

#[tauri::command]
pub fn agent_pending_pairings(state: State<'_, Arc<Mutex<BrokerState>>>) -> Result<Vec<PendingPairing>, String> {
    Ok(state.lock().map_err(|_| "broker state poisoned".to_string())?.pending.values().cloned().collect())
}

#[tauri::command]
pub fn agent_approve_pairing(state: State<'_, Arc<Mutex<BrokerState>>>, request_id: String, permissions: Vec<String>) -> Result<(), String> {
    let mut state = state.lock().map_err(|_| "broker state poisoned".to_string())?;
    let pending = state.pending.remove(&request_id).ok_or_else(|| "pairing request not found".to_string())?;
    state.agents.insert(pending.agent_id, AgentPolicy { permissions, public_key: pending.public_key });
    persist_policies(&state)?;
    Ok(())
}

#[tauri::command]
pub fn agent_reject_pairing(state: State<'_, Arc<Mutex<BrokerState>>>, request_id: String) -> Result<(), String> {
    state.lock().map_err(|_| "broker state poisoned".to_string())?.pending.remove(&request_id);
    Ok(())
}

#[tauri::command]
pub fn save_file_atomic(path: String, bytes: Vec<u8>) -> Result<(), String> {
    write_atomic(&path, &bytes)
}

#[tauri::command]
pub fn decrypt_vlt2(envelope_json: String, password: String) -> Result<String, String> {
    let envelope = serde_json::from_str::<Value>(&envelope_json).map_err(|error| error.to_string())?;
    let vault = super::decrypt_vlt2(&envelope, &password)?;
    serde_json::to_string(&vault).map_err(|error| error.to_string())
}
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let broker = Arc::new(Mutex::new(BrokerState { agents: load_policies(), ..BrokerState::default() }));
    start_socket_server(broker.clone());
    tauri::Builder::default()
        .manage(broker)
        .invoke_handler(tauri::generate_handler![
            agent_commands::agent_set_vault_state,
            agent_commands::agent_clear_vault_state,
            agent_commands::agent_pending_pairings,
            agent_commands::agent_approve_pairing,
            agent_commands::agent_reject_pairing,
            agent_commands::save_file_atomic,
            agent_commands::decrypt_vlt2
        ])
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
