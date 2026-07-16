import { env } from "./env";

/**
 * Integração com Google Drive para localizar e ler transcrições do Google Meet.
 *
 * O Meet salva transcrições como Google Docs na pasta "Meet Recordings" do Drive
 * do organizador, com nomes tipo "Weekly de Produto - 2026/07/14 - Transcript".
 *
 * Auth: OAuth 2.0 com refresh token (ver README, seção "Google").
 * Escopo necessário: https://www.googleapis.com/auth/drive.readonly
 */

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < cachedToken.expiresAt - 60_000) {
    return cachedToken.token;
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      refresh_token: env("GOOGLE_REFRESH_TOKEN"),
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) throw new Error(`Falha ao renovar token Google: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cachedToken = { token: data.access_token, expiresAt: Date.now() + data.expires_in * 1000 };
  return cachedToken.token;
}

export interface DriveFile {
  id: string;
  name: string;
  createdTime: string;
  webViewLink?: string;
}

/** Lista transcrições recentes do Meet (Google Docs cujo nome contém "Transcript"). */
export async function listMeetTranscripts(opts: { maxResults?: number; nameContains?: string } = {}): Promise<DriveFile[]> {
  const token = await getAccessToken();
  const parts = [
    `mimeType = 'application/vnd.google-apps.document'`,
    `name contains 'Transcript'`,
    `trashed = false`,
  ];
  if (opts.nameContains) {
    parts.push(`name contains '${opts.nameContains.replace(/'/g, "\\'")}'`);
  }
  const params = new URLSearchParams({
    q: parts.join(" and "),
    orderBy: "createdTime desc",
    pageSize: String(opts.maxResults ?? 10),
    fields: "files(id,name,createdTime,webViewLink)",
    corpora: "user",
    includeItemsFromAllDrives: "true",
    supportsAllDrives: "true",
  });
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Drive list falhou: ${res.status} ${await res.text()}`);
  const data = (await res.json()) as { files: DriveFile[] };
  return data.files ?? [];
}

/** Exporta o conteúdo de um Google Doc (transcrição) como texto puro. */
export async function getDocText(fileId: string): Promise<string> {
  const token = await getAccessToken();
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text/plain`,
    { headers: { authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Drive export falhou: ${res.status} ${await res.text()}`);
  return await res.text();
}
