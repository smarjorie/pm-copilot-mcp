import { env } from "./env";

/**
 * Integração com Slack via bot token (xoxb-...).
 * Escopos necessários no app Slack: chat:write, users:read, users:read.email, im:write.
 */

async function slackApi<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      authorization: `Bearer ${env("SLACK_BOT_TOKEN")}`,
    },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as { ok: boolean; error?: string } & T;
  if (!data.ok) throw new Error(`Slack ${method} falhou: ${data.error}`);
  return data;
}

/** Posta mensagem em um canal (o bot precisa estar no canal: /invite @seu-bot). */
export async function postMessage(channel: string, text: string): Promise<{ ts: string }> {
  return slackApi<{ ts: string }>("chat.postMessage", { channel, text, unfurl_links: false });
}

/** Envia DM para uma pessoa a partir do e-mail corporativo dela. */
export async function dmByEmail(email: string, text: string): Promise<{ ts: string }> {
  const user = await slackApi<{ user: { id: string } }>("users.lookupByEmail", { email });
  const conv = await slackApi<{ channel: { id: string } }>("conversations.open", { users: user.user.id });
  return postMessage(conv.channel.id, text);
}
