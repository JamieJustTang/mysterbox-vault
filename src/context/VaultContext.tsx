import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { VaultData, VaultCard, Tag, Theme, Language, SortMode } from '../types';
import { encryptVault, decryptVault, decryptVaultFromFile } from '../services/crypto';
import { saveFile, saveToPath } from '../services/fileSystem';
import { v4 as uuidv4 } from 'uuid';
import { clearVaultState, publishVaultState } from '../services/agentBridge';
import { normalizeVaultData } from '../services/vaultSchema';
import { clearEphemeralClipboard } from '../services/clipboard';

interface VaultContextType {
  vault: VaultData | null;
  isLocked: boolean;
  theme: Theme;
  language: Language;
  sortMode: SortMode;
  fileHandle: FileSystemFileHandle | null;
  filePath: string | null;
  isSaving: boolean;
  setTheme: (theme: Theme) => void;
  setLanguage: (lang: Language) => void;
  setSortMode: (mode: SortMode) => void;
  unlockVault: (password: string, fileContent: string, handle?: FileSystemFileHandle, file?: File, filePath?: string) => Promise<boolean>;
  createVault: (password: string, name: string) => Promise<void>;
  lockVault: () => void;
  saveVault: () => Promise<boolean>;
  saveVaultAs: () => Promise<boolean>;
  addCard: (card: Partial<VaultCard>) => void;
  updateCard: (card: VaultCard) => void;
  deleteCard: (id: string) => void;
  addTag: (tag: Tag) => void;
  updateTag: (tag: Tag) => void;
  deleteTag: (id: string) => void;
  fileFormat: 'v1' | 'v2' | null;
}

const VaultContext = createContext<VaultContextType | undefined>(undefined);

export const VaultProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [vault, setVault] = useState<VaultData | null>(null);
  const [currentPassword, setCurrentPassword] = useState<string | null>(null);
  const [theme, setTheme] = useState<Theme>('dark');
  const [language, setLanguage] = useState<Language>('en');
  const [sortMode, setSortMode] = useState<SortMode>('recent');
  const [fileHandle, setFileHandle] = useState<FileSystemFileHandle | null>(null);
  const [filePath, setFilePath] = useState<string | null>(null); // Tauri: absolute path
  const [fileFormat, setFileFormat] = useState<'v1' | 'v2' | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vaultVersionRef = useRef(0);

  // Keep the local desktop broker synchronized with the unlocked vault. The broker
  // is unavailable in a browser build and the bridge safely rejects there.
  useEffect(() => {
    if (vault && currentPassword) {
      publishVaultState(vault, currentPassword, filePath, fileFormat).catch(() => undefined);
    } else {
      clearVaultState().catch(() => undefined);
    }
  }, [vault, currentPassword, filePath, fileFormat]);

  // Load preferences
  useEffect(() => {
    const savedTheme = localStorage.getItem('mysterbox_theme') as Theme;
    const savedLang = localStorage.getItem('mysterbox_lang') as Language;
    const savedSort = localStorage.getItem('mysterbox_sort') as SortMode;
    if (savedTheme) setTheme(savedTheme);
    if (savedLang) setLanguage(savedLang);
    if (savedSort) setSortMode(savedSort);
  }, []);

  // Apply theme
  useEffect(() => {
    document.documentElement.classList.remove('light', 'dark');
    document.documentElement.classList.add(theme);
    localStorage.setItem('mysterbox_theme', theme);
  }, [theme]);

  // Save language
  useEffect(() => {
    localStorage.setItem('mysterbox_lang', language);
  }, [language]);

  // Save sort mode
  useEffect(() => {
    localStorage.setItem('mysterbox_sort', sortMode);
  }, [sortMode]);

  const unlockVault = async (
    password: string,
    fileContent: string,
    handle?: FileSystemFileHandle,
    file?: File,
    path?: string
  ) => {
    try {
      // Prefer binary-safe decryption via File object (fixes v1 binary format corruption)
      const decryptedRaw = file
        ? await decryptVaultFromFile(file, password)
        : await decryptVault(fileContent, password);
      const decryptedVault = normalizeVaultData(decryptedRaw);

      // Migration: handle old v2 format where tags were string[]
      if (decryptedVault.tags && decryptedVault.tags.length > 0 && typeof decryptedVault.tags[0] === 'string') {
        decryptedVault.tags = (decryptedVault.tags as unknown as string[]).map((name: string, i: number) => ({
          id: uuidv4(),
          name,
          color: ['#ef4444', '#3b82f6', '#22c55e', '#eab308', '#a855f7', '#ec4899'][i % 6],
        }));
      }

      // Migration: ensure cards have attachments array
      if (decryptedVault.cards) {
        decryptedVault.cards = decryptedVault.cards.map((card: any) => ({
          ...card,
          attachments: card.attachments || [],
          usageCount: card.usageCount || 0,
          favorite: card.favorite ?? false,
          customFields: card.customFields || card.fields || [],
        }));
      }

      setVault(decryptedVault);
      setCurrentPassword(password);
      if (handle) setFileHandle(handle);
      if (path) {
        setFilePath(path);
        setFileFormat(path.toLowerCase().endsWith('.vlt2') ? 'v2' : 'v1');
      } else if (file?.name) {
        setFileFormat(file.name.toLowerCase().endsWith('.vlt2') ? 'v2' : 'v1');
      } else {
        setFileFormat('v1');
      }
      return true;
    } catch (e) {
      console.error(e);
      return false;
    }
  };

  const createVault = async (password: string, name: string) => {
    const newVault: VaultData = {
      meta: {
        version: 2,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        name: name,
      },
      cards: [],
      tags: [],
    };
    setVault(newVault);
    setCurrentPassword(password);
    setFileFormat('v2');
  };

  const lockVault = () => {
    setVault(null);
    setCurrentPassword(null);
    setFileHandle(null);
    setFilePath(null);
    setFileFormat(null);
    void clearEphemeralClipboard();
  };

  // Lock after 15 minutes without user activity while the vault is open.
  useEffect(() => {
    if (!vault) return;
    let lastActivity = Date.now();
    const markActivity = () => { lastActivity = Date.now(); };
    const events = ['mousemove', 'keydown', 'mousedown', 'touchstart'] as const;
    events.forEach(event => window.addEventListener(event, markActivity, { passive: true }));
    const timer = window.setInterval(() => {
      if (Date.now() - lastActivity >= 15 * 60 * 1000) lockVault();
    }, 10_000);
    return () => {
      events.forEach(event => window.removeEventListener(event, markActivity));
      window.clearInterval(timer);
    };
  }, [vault]);

  // Save to current file (auto-save: overwrite in place)
  const saveVault = useCallback(async () => {
    if (!vault || !currentPassword) return false;
    setIsSaving(true);
    try {
      const updatedVault = { ...vault, meta: { ...vault.meta, updatedAt: Date.now() } };
      const encrypted = await encryptVault(updatedVault, currentPassword);

      const legacyPath = fileFormat === 'v1';
      const vlt2Path = filePath && legacyPath
        ? filePath.replace(/\.vlt$/i, '.vlt2')
        : filePath;

      // Legacy vaults are migrated to a sibling .vlt2 file. The original remains untouched.
      if (vlt2Path) {
        const saved = await saveToPath(encrypted, vlt2Path);
        if (saved && legacyPath) {
          setFilePath(vlt2Path);
          setFileFormat('v2');
          setFileHandle(null);
        }
        return saved;
      }

      // Browser: FileSystemFileHandle overwrite
      if (fileHandle && !legacyPath) {
        try {
          const writable = await fileHandle.createWritable();
          await writable.write(encrypted);
          await writable.close();
          return true;
        } catch (e) {
          console.warn('File handle write failed, falling back to save dialog', e);
        }
      }

      // No file known yet — ask user to pick a location
      const suggestedName = `${vault.meta.name.replace(/\s+/g, '_')}.vlt2`;
      const result = await saveFile(encrypted, suggestedName);
      if (result.success && result.filePath) {
        setFilePath(result.filePath); // Remember for future auto-saves (Tauri)
        setFileFormat('v2');
      }
      if (result.success) setFileFormat('v2');
      return result.success;
    } finally {
      setIsSaving(false);
    }
  }, [vault, currentPassword, fileHandle, filePath]);

  // Keep a ref to the latest saveVault so the auto-save timer never calls a stale closure
  const saveVaultRef = useRef(saveVault);
  useEffect(() => {
    saveVaultRef.current = saveVault;
  }, [saveVault]);

  // Save As / Export — always prompt for new location
  const saveVaultAs = useCallback(async () => {
    if (!vault || !currentPassword) return false;
    setIsSaving(true);
    try {
      const updatedVault = { ...vault, meta: { ...vault.meta, updatedAt: Date.now() } };
      const encrypted = await encryptVault(updatedVault, currentPassword);
      const suggestedName = `${vault.meta.name.replace(/\s+/g, '_')}.vlt2`;
      const result = await saveFile(encrypted, suggestedName);
      if (result.success && result.filePath) {
        // Update saved path so future auto-saves go to the new location
        setFilePath(result.filePath);
        setFileHandle(null);
        setFileFormat('v2');
      }
      return result.success;
    } finally {
      setIsSaving(false);
    }
  }, [vault, currentPassword]);

  // Auto-save: debounce 1.5s after vault data changes
  useEffect(() => {
    if (!vault || !currentPassword) return;
    // Skip initial load (version 0 → 1 is the first unlock, not a user edit)
    vaultVersionRef.current += 1;
    if (vaultVersionRef.current <= 1) return;

    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      saveVaultRef.current();
    }, 1500);

    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, [vault, currentPassword]);

  // --- Card Operations ---

  const addCard = (cardData: Partial<VaultCard>) => {
    if (!vault) return;
    const newCard: VaultCard = {
      id: uuidv4(),
      title: cardData.title || '',
      username: cardData.username,
      password: cardData.password,
      url: cardData.url,
      notes: cardData.notes,
      totp: cardData.totp,
      tags: cardData.tags || [],
      customFields: cardData.customFields || [],
      attachments: cardData.attachments || [],
      icon: cardData.icon,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      usageCount: 0,
      favorite: cardData.favorite ?? false,
      archived: cardData.archived ?? false,
    };
    setVault({ ...vault, cards: [...vault.cards, newCard] });
  };

  const updateCard = (cardData: VaultCard) => {
    if (!vault) return;
    const updatedCards = vault.cards.map((c) =>
      c.id === cardData.id ? { ...cardData, updatedAt: Date.now() } : c
    );
    setVault({ ...vault, cards: updatedCards });
  };

  const deleteCard = (id: string) => {
    if (!vault) return;
    setVault({ ...vault, cards: vault.cards.filter((c) => c.id !== id) });
  };

  // --- Tag Operations ---

  const addTag = (tag: Tag) => {
    if (!vault) return;
    setVault({ ...vault, tags: [...vault.tags, tag] });
  };

  const updateTag = (updatedTag: Tag) => {
    if (!vault) return;
    const updatedTags = vault.tags.map((t) =>
      t.id === updatedTag.id ? updatedTag : t
    );
    setVault({ ...vault, tags: updatedTags });
  };

  const deleteTag = (id: string) => {
    if (!vault) return;
    const updatedTags = vault.tags.filter((t) => t.id !== id);
    const updatedCards = vault.cards.map((card) => ({
      ...card,
      tags: card.tags.filter((tagId) => tagId !== id),
    }));
    setVault({ ...vault, tags: updatedTags, cards: updatedCards });
  };

  return (
    <VaultContext.Provider
      value={{
        vault,
        isLocked: !vault,
        theme,
        language,
        sortMode,
        fileHandle,
        filePath,
        fileFormat,
        isSaving,
        setTheme,
        setLanguage,
        setSortMode,
        unlockVault,
        createVault,
        lockVault,
        saveVault,
        saveVaultAs,
        addCard,
        updateCard,
        deleteCard,
        addTag,
        updateTag,
        deleteTag,
      }}
    >
      {children}
    </VaultContext.Provider>
  );
};

export const useVault = () => {
  const context = useContext(VaultContext);
  if (context === undefined) {
    throw new Error('useVault must be used within a VaultProvider');
  }
  return context;
};
