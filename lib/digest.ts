import type { LinearIssue } from "./linear";

/**
 * Digest semanal determinístico — TypeScript puro, sem LLM.
 * Formata as issues abertas do Linear em mrkdwn do Slack:
 * panorama, atrasadas, itens por pessoa e issues sem dono.
 */

const line = (i: LinearIssue) => {
  const due = i.dueDate ? ` _(até ${i.dueDate})_` : "";
  return `• <${i.url}|${i.identifier}> ${i.title}${due} — ${i.state.name}`;
};

export function buildWeeklyDigest(teamName: string, issues: LinearIssue[]): string {
  const today = new Date().toISOString().slice(0, 10);
  const overdue = issues.filter((i) => i.dueDate && i.dueDate < today);
  const unassigned = issues.filter((i) => !i.assignee);

  const byPerson = new Map<string, LinearIssue[]>();
  for (const i of issues) {
    if (!i.assignee) continue;
    const list = byPerson.get(i.assignee.name) ?? [];
    list.push(i);
    byPerson.set(i.assignee.name, list);
  }

  const parts: string[] = [];
  parts.push(
    `*📋 Digest semanal — ${teamName}*\n` +
      `${issues.length} issues abertas` +
      (overdue.length ? ` · *${overdue.length} atrasadas*` : "") +
      (unassigned.length ? ` · ${unassigned.length} sem dono` : "")
  );

  if (overdue.length) {
    parts.push(
      `*⚠️ Atrasadas*\n` +
        overdue
          .map((i) => `${line(i)}${i.assignee ? ` — ${i.assignee.name}` : ""}`)
          .join("\n")
    );
  }

  if (byPerson.size) {
    const sections: string[] = ["*👤 Por pessoa*"];
    const sorted = [...byPerson.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [name, list] of sorted) {
      const top = list.slice(0, 5);
      const extra = list.length > 5 ? `\n  _+${list.length - 5} outras_` : "";
      sections.push(`*${name}* (${list.length})\n${top.map(line).join("\n")}${extra}`);
    }
    parts.push(sections.join("\n\n"));
  }

  if (unassigned.length) {
    parts.push(`*🔴 Sem dono — precisam de um responsável*\n${unassigned.map(line).join("\n")}`);
  }

  parts.push(`_Bora zerar os atrasados? Responde na thread se algum prazo precisa ser renegociado._`);
  return parts.join("\n\n");
}

/** Agrupa itens abertos por e-mail do assignee, para as DMs individuais. */
export function groupByAssigneeEmail(issues: LinearIssue[]): Map<string, string[]> {
  const byEmail = new Map<string, string[]>();
  for (const i of issues) {
    if (!i.assignee?.email) continue;
    const lines = byEmail.get(i.assignee.email) ?? [];
    const due = i.dueDate ? ` _(até ${i.dueDate})_` : "";
    lines.push(`• <${i.url}|${i.identifier}> ${i.title}${due}`);
    byEmail.set(i.assignee.email, lines);
  }
  return byEmail;
}
