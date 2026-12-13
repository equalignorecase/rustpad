import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Cloud,
  CloudUpload,
  LogOut,
  Pencil,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { Modal } from "../ui/dialog";
import { useCloud } from "../../stores/cloud";
import { useWorkspace } from "../../stores/workspace";

export function CloudDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {
    status,
    documents: cloudDocs,
    syncState,
    busy,
    signIn,
    signUp,
    signOut,
    syncNow,
    saveActiveToCloud,
    openCloudDocument,
    renameCloudDocument,
    deleteCloudDocument,
  } = useCloud();
  const active = useWorkspace((s) => s.active);
  const langUI = useWorkspace((s) => s.settings.languageUI ?? "en");
  const isTh = langUI === "th";

  const [authTab, setAuthTab] = useState<"signin" | "signup">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");

  useEffect(() => {
    if (open && status.signedIn) {
      void syncNow(false);
    }
  }, [open, status.signedIn, syncNow]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const ok =
      authTab === "signin"
        ? await signIn(email, password)
        : await signUp(email, password, name);
    if (ok) {
      setPassword("");
    }
  };

  return (
    <Modal
      title={isTh ? "ซิงค์ Cloud (Neon Postgres)" : "Cloud Sync (Neon Postgres)"}
      description={
        isTh
          ? "เข้าสู่ระบบเพื่อซิงค์โน้ตและการตั้งค่าข้ามเครื่อง (macOS / Windows)"
          : "Sign in to sync your cloud notes and editor settings across devices."
      }
      open={open}
      onClose={onClose}
      className="settings-dialog"
    >
      {!status.signedIn ? (
        <form onSubmit={handleSubmit} className="flex flex-col gap-3">
          <div className="flex gap-2">
            <button
              type="button"
              className={`button small ${authTab === "signin" ? "primary" : ""}`}
              onClick={() => setAuthTab("signin")}
            >
              {isTh ? "เข้าสู่ระบบ" : "Sign In"}
            </button>
            <button
              type="button"
              className={`button small ${authTab === "signup" ? "primary" : ""}`}
              onClick={() => setAuthTab("signup")}
            >
              {isTh ? "สมัครสมาชิก" : "Create Account"}
            </button>
          </div>

          {authTab === "signup" && (
            <label className="flex flex-col gap-1 text-xs">
              <span>{isTh ? "ชื่อที่แสดง" : "Display name"}</span>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nattapong"
              />
            </label>
          )}

          <label className="flex flex-col gap-1 text-xs">
            <span>{isTh ? "อีเมล" : "Email"}</span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs">
            <span>{isTh ? "รหัสผ่าน (อย่างน้อย 8 ตัวอักษร)" : "Password (min 8 chars)"}</span>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </label>

          <div className="dialog-actions">
            <button type="button" className="button" onClick={onClose}>
              {isTh ? "ปิด" : "Cancel"}
            </button>
            <button type="submit" className="button primary" disabled={busy}>
              {busy
                ? isTh
                  ? "กำลังเชื่อมต่อ…"
                  : "Connecting…"
                : authTab === "signin"
                  ? isTh
                    ? "เข้าสู่ระบบ"
                    : "Sign In"
                  : isTh
                    ? "สมัครสมาชิก"
                    : "Create Account"}
            </button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--panel)] px-3 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <Cloud size={15} className="shrink-0 text-[var(--accent)]" />
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold">
                  {status.email}
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  {syncState === "syncing"
                    ? isTh
                      ? "กำลังซิงค์…"
                      : "Syncing…"
                    : syncState === "offline"
                      ? isTh
                        ? "ออฟไลน์ (ใช้งานบนเครื่องได้ปกติ)"
                        : "Offline (local editing unaffected)"
                      : isTh
                        ? "เชื่อมต่อ Neon Postgres แล้ว"
                        : "Connected to Neon Postgres"}
                </div>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                className="button small"
                disabled={busy}
                onClick={() => void syncNow(true)}
                title={isTh ? "ซิงค์การตั้งค่าและรายการโน้ต" : "Sync settings & notes"}
              >
                <RefreshCw size={12} className={busy ? "animate-spin" : ""} />
              </button>
              <button
                type="button"
                className="button small"
                disabled={busy}
                onClick={() => void signOut()}
                title={isTh ? "ออกจากระบบ" : "Sign Out"}
              >
                <LogOut size={12} />
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-[var(--muted)]">
              {isTh
                ? `โน้ตบน Cloud (${cloudDocs.length})`
                : `Cloud Notes (${cloudDocs.length})`}
            </span>
            <button
              type="button"
              className="button small primary flex items-center gap-1.5"
              disabled={!active || busy}
              onClick={() => void saveActiveToCloud()}
            >
              <CloudUpload size={13} />
              <span>
                {isTh ? "บันทึกแท็บนี้ลง Cloud" : "Save Current Tab to Cloud"}
              </span>
            </button>
          </div>

          <div className="flex max-h-60 flex-col gap-1.5 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--editor)] p-2">
            {cloudDocs.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--muted)]">
                {isTh
                  ? "ยังไม่มีโน้ตบน Cloud กดปุ่มด้านบนเพื่อบันทึกแท็บปัจจุบัน"
                  : "No cloud notes yet. Save the current tab to sync across devices."}
              </div>
            ) : (
              cloudDocs.map((doc) => {
                const isEditing = editingId === doc.id;
                const commitRename = async () => {
                  const ok = await renameCloudDocument(doc, editingTitle);
                  if (ok || editingTitle.trim() === doc.title) {
                    setEditingId(null);
                  }
                };
                return (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--panel)] px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <input
                          type="text"
                          autoFocus
                          value={editingTitle}
                          onChange={(e) => setEditingTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void commitRename();
                            } else if (e.key === "Escape") {
                              setEditingId(null);
                            }
                          }}
                          className="w-full rounded border border-[var(--accent)] bg-[var(--editor)] px-2 py-0.5 text-xs"
                        />
                      ) : (
                        <div className="truncate text-xs font-medium">
                          {doc.title}
                        </div>
                      )}
                      <div className="text-[11px] text-[var(--muted)]">
                        {doc.language} · v{doc.revision} ·{" "}
                        {new Date(doc.updatedAt).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {isEditing ? (
                        <>
                          <button
                            type="button"
                            className="button small primary"
                            disabled={busy || !editingTitle.trim()}
                            onClick={() => void commitRename()}
                            title={isTh ? "บันทึกชื่อใหม่" : "Save name"}
                          >
                            <Check size={12} />
                          </button>
                          <button
                            type="button"
                            className="button small"
                            onClick={() => setEditingId(null)}
                            title={isTh ? "ยกเลิก" : "Cancel"}
                          >
                            <X size={12} />
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className="button small primary"
                            onClick={async () => {
                              await openCloudDocument(doc);
                              onClose();
                            }}
                          >
                            {isTh ? "เปิด" : "Open"}
                          </button>
                          <button
                            type="button"
                            className="button small"
                            disabled={busy}
                            onClick={() => {
                              setEditingId(doc.id);
                              setEditingTitle(doc.title);
                            }}
                            title={isTh ? "เปลี่ยนชื่อ" : "Rename"}
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            className="button small"
                            disabled={busy}
                            onClick={() => void deleteCloudDocument(doc.id)}
                            title={isTh ? "ลบจาก Cloud" : "Delete from Cloud"}
                          >
                            <Trash2 size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="dialog-actions">
            <button type="button" className="button primary" onClick={onClose}>
              {isTh ? "เสร็จสิ้น" : "Done"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}
