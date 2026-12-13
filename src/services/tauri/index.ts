import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  CloudDocument,
  CloudSaveResult,
  CloudSettingsSync,
  CloudStatus,
  Config,
  DocumentInfo,
  Encoding,
  Entry,
  OpenBatch,
  RecoveredBackup,
  Settings,
  UpdateInfo,
} from "../../types";

function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri())
    return Promise.reject({
      code: "desktop",
      message:
        "Open RustPad desktop app to use native files. Run pnpm tauri dev.",
    });
  return invoke<T>(command, args);
}
export const native = {
  newDocument: () => call<DocumentInfo>("new_document"),
  open: () => call<OpenBatch>("choose_documents"),
  pending: () => call<OpenBatch>("take_pending"),
  read: (id: string) => call<DocumentInfo>("read_document", { id }),
  inspect: (id: string) => call<boolean>("inspect_document", { id }),
  save: (
    id: string,
    content: string,
    ending: string,
    bom: boolean,
    expected: string,
    encoding?: Encoding,
  ) =>
    call<DocumentInfo>("save_document", {
      id,
      content,
      ending,
      bom,
      encoding,
      expected,
    }),
  saveAs: (
    id: string,
    content: string,
    ending: string,
    bom: boolean,
    encoding?: Encoding,
  ) =>
    call<DocumentInfo | null>("save_as_document", {
      id,
      content,
      ending,
      bom,
      encoding,
    }),
  close: (id: string) => call<void>("close_document", { id }),
  config: () => call<Config>("load_config"),
  persist: (
    settings: Settings,
    tabs: { id: string; cursor: number; scroll: number }[],
    active: string | null,
  ) => call<void>("persist_config", { settings, tabs, active }),
  recent: (index: number) => call<OpenBatch>("open_recent", { index }),
  restore: () => call<OpenBatch>("restore_session"),
  saveBackup: (
    id: string,
    name: string,
    content: string,
    lineEnding: string,
    bom: boolean,
    encoding: Encoding,
    cursor: number,
    scroll: number,
  ) =>
    call<void>("save_backup", {
      id,
      name,
      content,
      lineEnding,
      bom,
      encoding,
      cursor,
      scroll,
    }),
  removeBackup: (id: string) => call<void>("remove_backup", { id }),
  clearBackups: () => call<void>("clear_backups"),
  restoreBackups: () => call<RecoveredBackup[]>("restore_backups"),
  exit: () => call<void>("exit_app"),
  chooseFolder: () => call<Entry | null>("choose_folder"),
  checkUpdate: () => call<UpdateInfo>("check_update"),
  openReleasePage: (url: string) => call<void>("open_release_page", { url }),
  installUpdate: (installerUrl: string, checksumsUrl: string) =>
    call<void>("install_update", { installerUrl, checksumsUrl }),
  cloudStatus: () => call<CloudStatus>("cloud_status"),
  cloudSignUp: (email: string, password: string, name: string) =>
    call<CloudStatus>("cloud_sign_up", { email, password, name }),
  cloudSignIn: (email: string, password: string) =>
    call<CloudStatus>("cloud_sign_in", { email, password }),
  cloudSignOut: () => call<void>("cloud_sign_out"),
  cloudListDocuments: () => call<CloudDocument[]>("cloud_list_documents"),
  cloudSaveDocument: (doc: {
    id: string;
    title: string;
    content: string;
    language: string;
    encoding: Encoding;
    lineEnding: string;
    bom: boolean;
    expectedRevision: number | null;
  }) => call<CloudSaveResult>("cloud_save_document", { doc }),
  cloudDeleteDocument: (id: string) =>
    call<void>("cloud_delete_document", { id }),
  cloudSyncSettings: (settings: Settings, push: boolean) =>
    call<CloudSettingsSync>("cloud_sync_settings", { settings, push }),
  listFolder: (id: string) =>
    call<{ entries: Entry[]; truncated: boolean }>("list_folder", { id }),
  openEntry: (id: string) => call<OpenBatch>("open_entry", { id }),
};
export type Native = typeof native;
export async function onNativeEvent(event: string, handler: () => void) {
  return isTauri() ? listen(event, handler) : () => {};
}
