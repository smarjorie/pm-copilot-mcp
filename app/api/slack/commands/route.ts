import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import crypto from "node:crypto";
import { env, optionalEnv } from "@/lib/env";
import { listOpenIssues, listTeams, createIssues } from "@/lib/linear";
import { buildWeeklyDigest } from "@/lib/digest";

export const maxDuration = 300;

/**
 * Slash command do Slack: /copilot
 *
 * Uso no Slack:
 *   /copilot digest PROD      → gera e posta o digest do time no canal atual
 *   /copilot tarefas PROD     → lista as issues abertas do time (só pra você, efêmero)
 *   /copilot times            → lista os times do Linear
 *   /copilot ajuda            → mostra os comandos
 *
 * Configuração no app do Slack (api.slack.com/apps → seu app):
 *   Slash Commands → Create New Command:
 *     Command: /copilot
 *     Request URL: https://<seu-projeto>.vercel.app/api/slack/commands
 *   Basic Information → copie o Signing Secret para SLACK_SIGNING_SECRET.
 *
 * O Slack exige resposta em até 3s; trabalhos mais longos são respondidos de
 * forma assíncrona via response_url (waitUntil mantém a função viva na Vercel).
 */

function verifySlackSignature(body: string, timestamp: string | null, signature: string | null): boolean {
  const secret = env("SLACK_SIGNING_SECRET");
  if (!timestamp || !signature) return false;
  // rejeita requisições com mais de 5 minutos (replay attack)
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const base = `v0:${timestamp}:${body}`;
  const expected = `v0=${crypto.createHmac("sha256", secret).update(base).digest("hex")}`;
  try {
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
  } catch {
    return false;
  }
}

async function respond(responseUrl: string, text: string, inChannel = false) {
  await fetch(responseUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response_type: inChannel ? "in_channel" : "ephemeral", text }),
  });
}

const HELP = [
  "*Comandos do PM Copilot:*",
  "• `/copilot digest <time>` — posta o digest de issues abertas do time neste canal",
  "• `/copilot tarefas <time>` — lista as issues abertas (visível só pra você)",
  "• `/copilot task \"título\" [email] [YYYY-MM-DD] [time]` — cria issue no Linear",
  "  _ex: `/copilot task \"Revisar PRD do checkout\" ana@empresa.com 2026-07-24 PROD`_",
  "• `/copilot times` — lista os times do Linear",
].join("\n");

/**
 * Parser do `/copilot task`:
 *  - texto entre aspas → título (obrigatório)
 *  - token com @ → e-mail do assignee
 *  - token YYYY-MM-DD → prazo
 *  - token restante → time (senão usa DIGEST_LINEAR_TEAM)
 */
function parseTaskArgs(arg: string): { title?: string; email?: string; dueDate?: string; team?: string } {
  const titleMatch = arg.match(/"([^"]+)"|“([^”]+)”/);
  const title = (titleMatch?.[1] ?? titleMatch?.[2])?.trim();
  const rest = arg.replace(titleMatch?.[0] ?? "", "").trim();
  const tokens = rest.split(/\s+/).filter(Boolean);
  let email: string | undefined;
  let dueDate: string | undefined;
  let team: string | undefined;
  for (const t of tokens) {
    // Slack pode formatar e-mails como <mailto:ana@x.com|ana@x.com>
    const mailto = t.match(/^<mailto:([^|>]+)(?:\|[^>]*)?>$/i);
    const raw = mailto?.[1] ?? t;
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) email = raw;
    else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) dueDate = raw;
    else team = raw;
  }
  return { title, email, dueDate, team };
}

export async function POST(req: Request) {
  const rawBody = await req.text();
  const ok = verifySlackSignature(
    rawBody,
    req.headers.get("x-slack-request-timestamp"),
    req.headers.get("x-slack-signature")
  );
  if (!ok) return NextResponse.json({ error: "invalid signature" }, { status: 401 });

  const params = new URLSearchParams(rawBody);
  const text = (params.get("text") ?? "").trim();
  const responseUrl = params.get("response_url") ?? "";
  const [cmd, ...rest] = text.split(/\s+/);
  const arg = rest.join(" ").trim();
  const defaultTeam = optionalEnv("DIGEST_LINEAR_TEAM");

  switch ((cmd || "ajuda").toLowerCase()) {
    case "digest": {
      const team = arg || defaultTeam;
      if (!team) return NextResponse.json({ response_type: "ephemeral", text: "Informe o time: `/copilot digest PROD`" });
      waitUntil(
        (async () => {
          try {
            const issues = await listOpenIssues(team, 100);
            await respond(responseUrl, buildWeeklyDigest(team, issues), true);
          } catch (e) {
            await respond(responseUrl, `⚠️ Erro ao gerar o digest: ${e instanceof Error ? e.message : e}`);
          }
        })()
      );
      return NextResponse.json({ response_type: "ephemeral", text: `⏳ Gerando digest do time *${team}*...` });
    }

    case "tarefas": {
      const team = arg || defaultTeam;
      if (!team) return NextResponse.json({ response_type: "ephemeral", text: "Informe o time: `/copilot tarefas PROD`" });
      waitUntil(
        (async () => {
          try {
            const issues = await listOpenIssues(team, 50);
            const lines = issues.map((i) => {
              const who = i.assignee ? ` — ${i.assignee.name}` : " — _sem dono_";
              const due = i.dueDate ? ` _(até ${i.dueDate})_` : "";
              return `• <${i.url}|${i.identifier}> ${i.title}${due}${who}`;
            });
            await respond(responseUrl, `*Issues abertas — ${team} (${issues.length}):*\n${lines.join("\n")}`);
          } catch (e) {
            await respond(responseUrl, `⚠️ Erro ao listar tarefas: ${e instanceof Error ? e.message : e}`);
          }
        })()
      );
      return NextResponse.json({ response_type: "ephemeral", text: `⏳ Buscando issues do time *${team}*...` });
    }

    case "task": {
      const parsed = parseTaskArgs(arg);
      if (!parsed.title) {
        return NextResponse.json({
          response_type: "ephemeral",
          text: 'O título precisa vir entre aspas: `/copilot task "Revisar PRD do checkout" ana@empresa.com 2026-07-24 PROD`',
        });
      }
      const team = parsed.team || defaultTeam;
      if (!team) {
        return NextResponse.json({
          response_type: "ephemeral",
          text: "Informe o time no final do comando ou configure DIGEST_LINEAR_TEAM.",
        });
      }
      const userName = params.get("user_name") ?? "alguém";
      waitUntil(
        (async () => {
          try {
            const [result] = await createIssues(team, [
              {
                title: parsed.title!,
                description: `Criada via /copilot no Slack por @${userName}.`,
                assigneeEmail: parsed.email,
                dueDate: parsed.dueDate,
              },
            ]);
            if (result.status === "created") {
              const extras = [
                parsed.email ? `dono: ${parsed.email}` : null,
                parsed.dueDate ? `prazo: ${parsed.dueDate}` : null,
              ]
                .filter(Boolean)
                .join(" · ");
              await respond(
                responseUrl,
                `✅ Criada <${result.url}|${result.identifier}> — ${result.title}${extras ? ` (${extras})` : ""}`,
                true
              );
            } else if (result.status === "skipped_duplicate") {
              await respond(responseUrl, `♻️ Já existe uma issue aberta com esse título: <${result.url}|${result.identifier}>`);
            } else {
              await respond(responseUrl, `⚠️ Erro ao criar a task: ${result.detail}`);
            }
          } catch (e) {
            await respond(responseUrl, `⚠️ Erro ao criar a task: ${e instanceof Error ? e.message : e}`);
          }
        })()
      );
      return NextResponse.json({ response_type: "ephemeral", text: `⏳ Criando task no time *${team}*...` });
    }

    case "times": {
      waitUntil(
        (async () => {
          try {
            const teams = await listTeams();
            await respond(responseUrl, `*Times do Linear:*\n${teams.map((t) => `• *${t.key}* — ${t.name}`).join("\n")}`);
          } catch (e) {
            await respond(responseUrl, `⚠️ Erro ao listar times: ${e instanceof Error ? e.message : e}`);
          }
        })()
      );
      return NextResponse.json({ response_type: "ephemeral", text: "⏳ Buscando times..." });
    }

    default:
      return NextResponse.json({ response_type: "ephemeral", text: HELP });
  }
}
