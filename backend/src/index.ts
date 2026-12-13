import { Hono } from "hono";
import { cors } from "hono/cors";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";

const MAX_CONTENT_BYTES = 10 * 1024 * 1024;
const MAX_SETTINGS_BYTES = 16 * 1024;
const MAX_TITLE_LEN = 256;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 5,
});
attachDatabasePool(pool);

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
function getJwks() {
  if (!cachedJwks) {
    const jwksUrl = process.env.NEON_AUTH_JWKS_URL;
    if (!jwksUrl) {
      throw new Error("NEON_AUTH_JWKS_URL is not configured");
    }
    cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
  }
  return cachedJwks;
}

function getIssuer(): string {
  const baseUrl = process.env.NEON_AUTH_BASE_URL;
  if (!baseUrl) {
    throw new Error("NEON_AUTH_BASE_URL is not configured");
  }
  return new URL(baseUrl).origin;
}

type AuthVars = {
  userId: string;
  userEmail: string | null;
};

const app = new Hono<{ Variables: AuthVars }>();

app.use(
  "*",
  cors({
    origin: "*",
    allowMethods: ["GET", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Authorization", "Content-Type"],
  }),
);

app.get("/health", (c) => c.json({ ok: true }));

app.use("/me", authMiddleware);
app.use("/settings", authMiddleware);
app.use("/documents", authMiddleware);
app.use("/documents/*", authMiddleware);

async function authMiddleware(
  c: Parameters<Parameters<typeof app.use>[1]>[0],
  next: () => Promise<void>,
) {
  const auth = c.req.header("authorization");
  if (!auth?.toLowerCase().startsWith("bearer ")) {
    return c.json({ code: "unauthorized", message: "Missing bearer token." }, 401);
  }
  const token = auth.slice(7).trim();
  if (!token) {
    return c.json({ code: "unauthorized", message: "Empty bearer token." }, 401);
  }
  try {
    const { payload } = await jwtVerify(token, getJwks(), {
      issuer: getIssuer(),
    });
    if (!payload.sub || typeof payload.sub !== "string") {
      return c.json({ code: "unauthorized", message: "Token missing subject." }, 401);
    }
    c.set("userId", payload.sub);
    c.set(
      "userEmail",
      typeof payload.email === "string" ? payload.email : null,
    );
  } catch {
    return c.json({ code: "unauthorized", message: "Invalid or expired session token." }, 401);
  }
  await next();
}

app.get("/me", (c) =>
  c.json({
    userId: c.get("userId"),
    email: c.get("userEmail"),
  }),
);

app.get("/settings", async (c) => {
  const userId = c.get("userId");
  const res = await pool.query<{
    settings_json: unknown;
    revision: number;
    updated_at: string;
  }>(
    "SELECT settings_json, revision, updated_at FROM user_settings WHERE user_id = $1",
    [userId],
  );
  if (res.rows.length === 0) {
    return c.json({ settings: null, revision: 0, updatedAt: null });
  }
  const row = res.rows[0];
  return c.json({
    settings: row.settings_json,
    revision: row.revision,
    updatedAt: row.updated_at,
  });
});

app.put("/settings", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{
    settings?: unknown;
    expectedRevision?: number | null;
  }>();
  if (!body || typeof body.settings !== "object" || body.settings === null) {
    return c.json({ code: "validation", message: "settings must be a JSON object." }, 400);
  }
  const serialized = JSON.stringify(body.settings);
  if (serialized.length > MAX_SETTINGS_BYTES) {
    return c.json({ code: "too_large", message: "Settings payload exceeds 16 KiB." }, 413);
  }

  const existing = await pool.query<{
    settings_json: unknown;
    revision: number;
    updated_at: string;
  }>(
    "SELECT settings_json, revision, updated_at FROM user_settings WHERE user_id = $1",
    [userId],
  );

  if (existing.rows.length === 0) {
    const inserted = await pool.query<{ revision: number; updated_at: string }>(
      `INSERT INTO user_settings (user_id, settings_json, revision, updated_at)
       VALUES ($1, $2::jsonb, 1, NOW())
       RETURNING revision, updated_at`,
      [userId, serialized],
    );
    return c.json({
      settings: body.settings,
      revision: inserted.rows[0].revision,
      updatedAt: inserted.rows[0].updated_at,
    });
  }

  const current = existing.rows[0];
  if (
    typeof body.expectedRevision === "number" &&
    body.expectedRevision !== current.revision
  ) {
    return c.json(
      {
        code: "conflict",
        message: "Settings were updated on another device.",
        settings: current.settings_json,
        revision: current.revision,
        updatedAt: current.updated_at,
      },
      409,
    );
  }

  const updated = await pool.query<{ revision: number; updated_at: string }>(
    `UPDATE user_settings
     SET settings_json = $2::jsonb, revision = revision + 1, updated_at = NOW()
     WHERE user_id = $1
     RETURNING revision, updated_at`,
    [userId, serialized],
  );
  return c.json({
    settings: body.settings,
    revision: updated.rows[0].revision,
    updatedAt: updated.rows[0].updated_at,
  });
});

app.get("/documents", async (c) => {
  const userId = c.get("userId");
  const res = await pool.query<{
    id: string;
    title: string;
    content: string;
    language: string;
    encoding: string;
    line_ending: string;
    bom: boolean;
    revision: number;
    updated_at: string;
  }>(
    `SELECT id, title, content, language, encoding, line_ending, bom, revision, updated_at
     FROM cloud_documents
     WHERE user_id = $1 AND deleted_at IS NULL
     ORDER BY updated_at DESC
     LIMIT 100`,
    [userId],
  );
  return c.json({
    documents: res.rows.map((r) => ({
      id: r.id,
      title: r.title,
      content: r.content,
      language: r.language,
      encoding: r.encoding,
      lineEnding: r.line_ending,
      bom: r.bom,
      revision: r.revision,
      updatedAt: r.updated_at,
    })),
  });
});

app.put("/documents/:id", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id").trim();
  if (!id || id.length > 128 || !/^[A-Za-z0-9_-]+$/.test(id)) {
    return c.json({ code: "validation", message: "Invalid document id." }, 400);
  }
  const body = await c.req.json<{
    title?: string;
    content?: string;
    language?: string;
    encoding?: string;
    lineEnding?: string;
    bom?: boolean;
    expectedRevision?: number | null;
  }>();
  const title = (body.title ?? "Untitled").trim().slice(0, MAX_TITLE_LEN) || "Untitled";
  const content = typeof body.content === "string" ? body.content : "";
  if (Buffer.byteLength(content, "utf8") > MAX_CONTENT_BYTES) {
    return c.json({ code: "too_large", message: "Document exceeds 10 MiB limit." }, 413);
  }
  const language = (body.language ?? "Auto").slice(0, 64);
  const encoding = (body.encoding ?? "UTF-8").slice(0, 32);
  const lineEnding = (body.lineEnding ?? "LF").slice(0, 16);
  const bom = Boolean(body.bom);

  const existing = await pool.query<{
    user_id: string;
    title: string;
    content: string;
    language: string;
    encoding: string;
    line_ending: string;
    bom: boolean;
    revision: number;
    updated_at: string;
    deleted_at: string | null;
  }>("SELECT * FROM cloud_documents WHERE id = $1", [id]);

  if (existing.rows.length > 0) {
    const row = existing.rows[0];
    if (row.user_id !== userId) {
      return c.json({ code: "forbidden", message: "Access denied." }, 403);
    }
    if (
      row.deleted_at === null &&
      typeof body.expectedRevision === "number" &&
      body.expectedRevision !== row.revision
    ) {
      return c.json(
        {
          code: "conflict",
          message: "This cloud note was modified on another device.",
          document: {
            id,
            title: row.title,
            content: row.content,
            language: row.language,
            encoding: row.encoding,
            lineEnding: row.line_ending,
            bom: row.bom,
            revision: row.revision,
            updatedAt: row.updated_at,
          },
        },
        409,
      );
    }

    const updated = await pool.query<{ revision: number; updated_at: string }>(
      `UPDATE cloud_documents
       SET title = $3, content = $4, language = $5, encoding = $6, line_ending = $7,
           bom = $8, revision = revision + 1, updated_at = NOW(), deleted_at = NULL
       WHERE id = $1 AND user_id = $2
       RETURNING revision, updated_at`,
      [id, userId, title, content, language, encoding, lineEnding, bom],
    );
    return c.json({
      document: {
        id,
        title,
        content,
        language,
        encoding,
        lineEnding,
        bom,
        revision: updated.rows[0].revision,
        updatedAt: updated.rows[0].updated_at,
      },
    });
  }

  const inserted = await pool.query<{ revision: number; updated_at: string }>(
    `INSERT INTO cloud_documents
       (id, user_id, title, content, language, encoding, line_ending, bom, revision, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, NOW())
     RETURNING revision, updated_at`,
    [id, userId, title, content, language, encoding, lineEnding, bom],
  );
  return c.json(
    {
      document: {
        id,
        title,
        content,
        language,
        encoding,
        lineEnding,
        bom,
        revision: inserted.rows[0].revision,
        updatedAt: inserted.rows[0].updated_at,
      },
    },
    201,
  );
});

app.delete("/documents/:id", async (c) => {
  const userId = c.get("userId");
  const id = c.req.param("id").trim();
  const res = await pool.query(
    `UPDATE cloud_documents
     SET deleted_at = NOW(), updated_at = NOW()
     WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL`,
    [id, userId],
  );
  if (res.rowCount === 0) {
    return c.json({ code: "not_found", message: "Cloud document not found." }, 404);
  }
  return c.json({ deleted: true });
});

export default app;
