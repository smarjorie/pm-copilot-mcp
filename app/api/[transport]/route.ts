import { createMcpHandler } from "mcp-handler";
import { z } from "zod";
import { checkAuth } from "@/lib/env";
import { listMeetTranscripts, getDocText } from "@/lib/google";
import { createIssues, listOpenIssues, listTeams } from "@/lib/linear";
import { postMessage, dmByEmail } from "@/lib/slack";
import { buildWeeklyDigest } from "@/lib/digest";

/**
 * PM Copilot MCP — servidor MCP público (Streamable HTTP em /api/mcp).
 * Sem dependência da Anthropic API: a análise de reuniões é feita pelo
 * LLM cliente (o Claude conectado), guiado pelo prompt "analisar_reuniao";
 * o digest semanal é gerado deterministicamente em lib/digest.ts.
 */

const text = (data: unknown) => ({
  content: [{ type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data, null, 2) }],
});

const ANALYSIS_METHOD = `Analise a transcrição da reunião e produza:

1. *Síntese executiva* — 3-5 frases, direto ao ponto.
2. *Decisões tomadas* — lista objetiva.
3. *Questões em aberto* — o que ficou sem resposta.
4. *Action items* — tabela com: título (verbo no infinitivo), descrição executável, dono (nome e e-mail se identificável), prazo (YYYY-MM-DD se mencionado), prioridade (1=urgente, 2=alta, 3=média, 4=baixa).
5. *Parecer de produtividade* — score 0-100 avaliando: (a) a reunião tinha propósito claro? (b) decisões foram tomadas? (c) os action items têm dono? (d) a participação foi equilibrada ou monólogo? (e) poderia ter sido assíncrona (um doc/thread)? Comece de 100 e desconte por critério falho; sem decisões nem action items com dono, o teto é 40. Feche com 1-2 recomendações concretas para a próxima.

Seja honesto no parecer — sem elogios vazios. Ao final, ofereça criar as tasks no Linear (create_linear_tasks) e avisar os donos no Slack (slack_dm_by_email).`;

const handler = createMcpHandler(
  (server) => {
    // ── Prompt: metodologia de análise (roda no LLM cliente, sem custo de API) ──
    server.prompt(
      "analisar_reuniao",
      "Analisa uma reunião do Google Meet: síntese, decisões, action items e parecer de produtividade com score 0-100.",
      { nomeDaReuniao: z.string().describe("Trecho do nome da reunião, ex: 'Weekly de Produto'") },
      async ({ nomeDaReuniao }) => ({
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: `Use list_meet_transcripts (nameContains: "${nomeDaReuniao}") para localizar a transcrição mais recente, leia-a com get_meet_transcript e então:\n\n${ANALYSIS_METHOD}`,
            },
          },
        ],
      })
    );

    // ── Reuniões (Google Meet) ────────────────────────────────────────────
    server.tool(
      "list_meet_transcripts",
      "Lista as transcrições recentes de reuniões do Google Meet salvas no Google Drive. Use para descobrir o fileId de uma reunião antes de lê-la.",
      {
        maxResults: z.number().int().min(1).max(25).optional().describe("Quantidade de transcrições (default 10)"),
        nameContains: z.string().optional().describe("Filtro por trecho do nome da reunião, ex: 'Weekly de Produto'"),
      },
      async ({ maxResults, nameContains }) => text(await listMeetTranscripts({ maxResults, nameContains }))
    );

    server.tool(
      "get_meet_transcript",
      "Retorna o texto completo de uma transcrição do Google Meet a partir do fileId do Google Drive. Após ler, analise seguindo a metodologia do tool get_analysis_method (síntese, decisões, action items, score de produtividade).",
      { fileId: z.string().describe("ID do arquivo no Drive (vindo de list_meet_transcripts)") },
      async ({ fileId }) => text(await getDocText(fileId))
    );

    server.tool(
      "get_analysis_method",
      "Retorna a metodologia padrão do time para analisar reuniões (síntese, decisões, action items e parecer de produtividade 0-100). Chame após ler uma transcrição, e siga as instruções retornadas.",
      {},
      async () => text(ANALYSIS_METHOD)
    );

    // ── Linear ────────────────────────────────────────────────────────────
    server.tool(
      "linear_list_teams",
      "Lista os times do workspace Linear (id, key, nome). Use para descobrir a key do time antes de criar tasks.",
      {},
      async () => text(await listTeams())
    );

    server.tool(
      "create_linear_tasks",
      "Cria issues no Linear em lote, com dedupe automático (não recria issue aberta com mesmo título). Ideal para registrar os action items de uma reunião.",
      {
        team: z.string().describe("Key ou nome do time no Linear, ex: 'PROD'"),
        tasks: z
          .array(
            z.object({
              title: z.string().max(255),
              description: z.string().optional(),
              assigneeEmail: z.string().email().optional(),
              dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
              priority: z.number().int().min(0).max(4).optional(),
            })
          )
          .min(1)
          .max(30),
      },
      async ({ team, tasks }) => text(await createIssues(team, tasks))
    );

    server.tool(
      "linear_open_issues",
      "Lista as issues abertas de um time do Linear (com dono, estado e prazo). Base do digest semanal.",
      {
        team: z.string().describe("Key ou nome do time"),
        limit: z.number().int().min(1).max(100).optional(),
      },
      async ({ team, limit }) => text(await listOpenIssues(team, limit ?? 50))
    );

    // ── Slack ─────────────────────────────────────────────────────────────
    server.tool(
      "slack_post_message",
      "Posta uma mensagem em um canal do Slack (o bot precisa estar no canal). Use formatação mrkdwn do Slack.",
      {
        channel: z.string().describe("ID (C0123...) ou nome do canal, ex: '#produto'"),
        message: z.string().max(12000),
      },
      async ({ channel, message }) => text(await postMessage(channel, message))
    );

    server.tool(
      "slack_dm_by_email",
      "Envia uma DM no Slack para uma pessoa a partir do e-mail corporativo dela. Use para distribuir os action items individuais pós-reunião.",
      {
        email: z.string().email(),
        message: z.string().max(12000),
      },
      async ({ email, message }) => text(await dmByEmail(email, message))
    );

    // ── Orquestração ──────────────────────────────────────────────────────
    server.tool(
      "run_weekly_digest",
      "Gera o digest semanal (issues abertas/atrasadas do Linear, agrupadas por pessoa, geração determinística sem LLM) e posta no canal do Slack. O cron da Vercel roda isso toda segunda automaticamente; este tool permite disparar sob demanda.",
      {
        team: z.string().describe("Key ou nome do time no Linear"),
        channel: z.string().describe("Canal do Slack onde postar, ex: '#produto'"),
        dryRun: z.boolean().optional().describe("true = só retorna o texto, não posta no Slack"),
      },
      async ({ team, channel, dryRun }) => {
        const issues = await listOpenIssues(team, 100);
        const digest = buildWeeklyDigest(team, issues);
        if (dryRun) return text({ preview: digest });
        const posted = await postMessage(channel, digest);
        return text({ posted: true, ts: posted.ts, digest });
      }
    );
  },
  {
    serverInfo: { name: "pm-copilot-mcp", version: "0.2.0" },
  },
  {
    basePath: "/api",
    verboseLogs: true,
    maxDuration: 300,
  }
);

// Guard de autenticação opcional (MCP_AUTH_TOKEN) em volta do handler
async function guarded(req: Request) {
  const denied = checkAuth(req);
  if (denied) return denied;
  return handler(req);
}

export { guarded as GET, guarded as POST, guarded as DELETE };
