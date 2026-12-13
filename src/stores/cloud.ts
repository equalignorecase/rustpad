import { create } from "zustand";
import { isTauri } from "@tauri-apps/api/core";
import { native } from "../services/tauri";
import { documents } from "../services/documents/controller";
import { sessions } from "../services/editor/session";
import { report, useFeedback } from "./feedback";
import { useWorkspace, validateSettings } from "./workspace";
import type { CloudDocument, CloudStatus } from "../types";

export type SyncState = "idle" | "syncing" | "synced" | "offline";

interface CloudStore {
  status: CloudStatus;
  documents: CloudDocument[];
  syncState: SyncState;
  busy: boolean;
  init: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<boolean>;
  signUp: (email: string, password: string, name: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  syncNow: (pushSettings?: boolean) => Promise<void>;
  saveActiveToCloud: () => Promise<boolean>;
  openCloudDocument: (doc: CloudDocument) => Promise<void>;
  renameCloudDocument: (doc: CloudDocument, title: string) => Promise<boolean>;
  deleteCloudDocument: (id: string) => Promise<void>;
}

const EMPTY_STATUS: CloudStatus = {
  signedIn: false,
  userId: null,
  email: null,
  name: null,
};

export const useCloud = create<CloudStore>((set, get) => ({
  status: EMPTY_STATUS,
  documents: [],
  syncState: "idle",
  busy: false,

  async init() {
    if (!isTauri()) return;
    try {
      const status = await native.cloudStatus();
      set({ status });
      if (status.signedIn) {
        await get().syncNow(false);
      }
    } catch {
      set({ syncState: "offline" });
    }
  },

  async signIn(email, password) {
    set({ busy: true });
    try {
      const status = await native.cloudSignIn(email, password);
      set({ status, syncState: "syncing" });
      await get().syncNow(false);
      useFeedback.getState().notify(`Signed in as ${status.email}`);
      return true;
    } catch (error) {
      report(error);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async signUp(email, password, name) {
    set({ busy: true });
    try {
      const status = await native.cloudSignUp(email, password, name);
      set({ status, syncState: "syncing" });
      await get().syncNow(true);
      useFeedback.getState().notify(`Account created (${status.email})`);
      return true;
    } catch (error) {
      report(error);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async signOut() {
    set({ busy: true });
    try {
      await native.cloudSignOut();
      set({ status: EMPTY_STATUS, documents: [], syncState: "idle" });
      useFeedback.getState().notify("Signed out of Cloud Sync");
    } catch (error) {
      report(error);
    } finally {
      set({ busy: false });
    }
  },

  async syncNow(pushSettings = false) {
    if (!get().status.signedIn) return;
    set({ syncState: "syncing", busy: true });
    try {
      const localSettings = useWorkspace.getState().settings;
      const [settingsRes, docs] = await Promise.all([
        native.cloudSyncSettings(localSettings, pushSettings),
        native.cloudListDocuments(),
      ]);
      if (settingsRes.pulled && settingsRes.settings) {
        const merged = validateSettings({
          ...localSettings,
          ...(settingsRes.settings as Record<string, unknown>),
        });
        useWorkspace.setState({ settings: merged });
      }
      set({ documents: docs, syncState: "synced" });
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? String(error.code)
          : "";
      set({ syncState: code === "network" ? "offline" : "idle" });
      if (code === "unauthorized") {
        await native.cloudSignOut().catch(() => {});
        set({ status: EMPTY_STATUS, documents: [] });
      }
      report(error);
    } finally {
      set({ busy: false });
    }
  },

  async saveActiveToCloud() {
    if (!get().status.signedIn) return false;
    const ws = useWorkspace.getState();
    const activeId = ws.active;
    if (!activeId) return false;
    const meta = ws.documents[activeId];
    if (!meta) return false;

    set({ busy: true, syncState: "syncing" });
    try {
      const snapshot = sessions.snapshot(activeId);
      const cloudId =
        meta.cloudId ??
        `note-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const lineEnding =
        snapshot.ending === "Preserve" ? meta.lineEnding : snapshot.ending;

      const res = await native.cloudSaveDocument({
        id: cloudId,
        title: meta.name,
        content: snapshot.content,
        language: meta.language,
        encoding: snapshot.encoding,
        lineEnding,
        bom: snapshot.bom,
        expectedRevision: meta.cloudRevision ?? null,
      });

      if (res.conflict) {
        const conflictDoc = await native.newDocument();
        documents.add({
          ...conflictDoc,
          name: `${res.document.title} (Cloud v${res.document.revision})`,
          content: res.document.content,
          lineEnding: res.document.lineEnding,
          bom: res.document.bom,
          encoding: res.document.encoding,
        });
        useWorkspace.getState().patch(conflictDoc.id, {
          language: res.document.language,
          cloudId: res.document.id,
          cloudRevision: res.document.revision,
        });
        useFeedback
          .getState()
          .notify("Cloud conflict: opened server version in a new tab");
        set({ syncState: "synced" });
        return false;
      }

      useWorkspace.getState().patch(activeId, {
        cloudId: res.document.id,
        cloudRevision: res.document.revision,
      });
      const docs = await native.cloudListDocuments();
      set({ documents: docs, syncState: "synced" });
      useFeedback
        .getState()
        .notify(`Saved "${res.document.title}" to Cloud (v${res.document.revision})`);
      return true;
    } catch (error) {
      set({ syncState: "offline" });
      report(error);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async openCloudDocument(doc) {
    const ws = useWorkspace.getState();
    const existingId = ws.order.find(
      (id) => ws.documents[id]?.cloudId === doc.id,
    );
    if (existingId) {
      ws.activate(existingId);
      return;
    }
    const created = await native.newDocument();
    documents.add({
      ...created,
      name: doc.title,
      content: doc.content,
      lineEnding: doc.lineEnding,
      bom: doc.bom,
      encoding: doc.encoding,
    });
    useWorkspace.getState().patch(created.id, {
      language: doc.language,
      cloudId: doc.id,
      cloudRevision: doc.revision,
      dirty: false,
    });
  },

  async renameCloudDocument(doc, title) {
    const trimmed = title.trim();
    if (!trimmed || trimmed === doc.title) return false;
    set({ busy: true, syncState: "syncing" });
    try {
      const res = await native.cloudSaveDocument({
        id: doc.id,
        title: trimmed,
        content: doc.content,
        language: doc.language,
        encoding: doc.encoding,
        lineEnding: doc.lineEnding,
        bom: doc.bom,
        expectedRevision: doc.revision,
      });
      set((state) => ({
        documents: state.documents.map((item) =>
          item.id === doc.id ? res.document : item,
        ),
        syncState: "synced",
      }));
      const ws = useWorkspace.getState();
      const openTabId = ws.order.find(
        (id) => ws.documents[id]?.cloudId === doc.id,
      );
      if (openTabId) {
        try {
          sessions.get(openTabId).info.name = res.document.title;
        } catch {
          // ignore if session was closed
        }
        ws.patch(openTabId, {
          name: res.document.title,
          cloudRevision: res.document.revision,
        });
      }
      useFeedback.getState().notify(`Renamed to "${res.document.title}"`);
      return true;
    } catch (error) {
      set({ syncState: "offline" });
      report(error);
      return false;
    } finally {
      set({ busy: false });
    }
  },

  async deleteCloudDocument(id) {
    set({ busy: true });
    try {
      await native.cloudDeleteDocument(id);
      set((state) => ({
        documents: state.documents.filter((d) => d.id !== id),
      }));
      useFeedback.getState().notify("Deleted cloud note");
    } catch (error) {
      report(error);
    } finally {
      set({ busy: false });
    }
  },
}));
