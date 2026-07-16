export function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente ausente: ${name}. Configure-a na Vercel (Settings → Environment Variables).`);
  return v;
}

export function optionalEnv(name: string): string | undefined {
  return process.env[name] || undefined;
}

/**
 * Auth simples por Bearer token para o endpoint MCP.
 * - Se MCP_AUTH_TOKEN não estiver definido, o servidor fica ABERTO (ok para testes,
 *   perigoso em produção: qualquer pessoa com a URL pode postar no seu Slack / criar tasks no Linear).
 * - Se definido, exige header: Authorization: Bearer <token>
 */
export function checkAuth(req: Request): Response | null {
  const expected = optionalEnv("MCP_AUTH_TOKEN");
  if (!expected) return null; // modo aberto
  const header = req.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token !== expected) {
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: { "content-type": "application/json" },
    });
  }
  return null;
}
