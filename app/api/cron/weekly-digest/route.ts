import { NextResponse } from "next/server";
import { optionalEnv } from "@/lib/env";
import { listOpenIssues } from "@/lib/linear";
import { buildWeeklyDigest, groupByAssigneeEmail } from "@/lib/digest";
import { postMessage, dmByEmail } from "@/lib/slack";

export const maxDuration = 300;

/**
 * Cron semanal (segunda-feira, ver vercel.json). Sem LLM:
 * 1. Lê issues abertas do Linear (DIGEST_LINEAR_TEAM)
 * 2. Formata o digest deterministicamente (lib/digest.ts)
 * 3. Posta no canal (DIGEST_SLACK_CHANNEL)
 * 4. Se DIGEST_DM_ASSIGNEES=true, envia DM individual com os itens de cada pessoa
 *
 * A Vercel envia "Authorization: Bearer ${CRON_SECRET}" — configure CRON_SECRET
 * nas env vars para impedir que terceiros disparem o cron manualmente.
 */
export async function GET(req: Request) {
  const cronSecret = optionalEnv("CRON_SECRET");
  if (cronSecret && req.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const team = optionalEnv("DIGEST_LINEAR_TEAM");
  const channel = optionalEnv("DIGEST_SLACK_CHANNEL");
  if (!team || !channel) {
    return NextResponse.json(
      { skipped: true, reason: "Configure DIGEST_LINEAR_TEAM e DIGEST_SLACK_CHANNEL para ativar o digest." },
      { status: 200 }
    );
  }

  try {
    const issues = await listOpenIssues(team, 100);
    const digest = buildWeeklyDigest(team, issues);
    const posted = await postMessage(channel, digest);

    let dms = 0;
    if (optionalEnv("DIGEST_DM_ASSIGNEES") === "true") {
      for (const [email, lines] of groupByAssigneeEmail(issues)) {
        try {
          await dmByEmail(email, `*Seus itens abertos esta semana:*\n${lines.join("\n")}`);
          dms++;
        } catch {
          // pessoa pode não existir no Slack; segue o jogo
        }
      }
    }

    return NextResponse.json({ ok: true, issues: issues.length, slackTs: posted.ts, dmsSent: dms });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
