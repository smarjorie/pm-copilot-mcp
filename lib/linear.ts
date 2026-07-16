import { env } from "./env";

/**
 * Integração com Linear via API GraphQL.
 * Auth: API key pessoal ou de workspace em LINEAR_API_KEY.
 * Docs: https://developers.linear.app/docs/graphql/working-with-the-graphql-api
 */

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: env("LINEAR_API_KEY"),
    },
    body: JSON.stringify({ query, variables }),
  });
  const data = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (!res.ok || data.errors?.length) {
    throw new Error(`Linear GraphQL falhou: ${res.status} ${JSON.stringify(data.errors ?? {})}`);
  }
  return data.data as T;
}

export interface LinearTeam { id: string; key: string; name: string }
export interface LinearUser { id: string; name: string; email: string }
export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  url: string;
  state: { name: string };
  assignee?: { name: string; email: string } | null;
  dueDate?: string | null;
}

export async function listTeams(): Promise<LinearTeam[]> {
  const data = await gql<{ teams: { nodes: LinearTeam[] } }>(
    `query { teams(first: 50) { nodes { id key name } } }`
  );
  return data.teams.nodes;
}

export async function findTeam(keyOrName: string): Promise<LinearTeam> {
  const teams = await listTeams();
  const t = teams.find(
    (x) => x.key.toLowerCase() === keyOrName.toLowerCase() || x.name.toLowerCase() === keyOrName.toLowerCase()
  );
  if (!t) throw new Error(`Time Linear não encontrado: "${keyOrName}". Disponíveis: ${teams.map((x) => x.key).join(", ")}`);
  return t;
}

export async function findUserByEmail(email: string): Promise<LinearUser | null> {
  const data = await gql<{ users: { nodes: LinearUser[] } }>(
    `query($email: String!) { users(filter: { email: { eq: $email } }, first: 1) { nodes { id name email } } }`,
    { email }
  );
  return data.users.nodes[0] ?? null;
}

/** Verifica se já existe issue não-concluída com o mesmo título no time (dedupe). */
async function issueExists(teamId: string, title: string): Promise<LinearIssue | null> {
  const data = await gql<{ issues: { nodes: LinearIssue[] } }>(
    `query($teamId: ID!, $title: String!) {
      issues(first: 1, filter: {
        team: { id: { eq: $teamId } },
        title: { eqIgnoreCase: $title },
        state: { type: { nin: ["completed", "canceled"] } }
      }) { nodes { id identifier title url state { name } } }
    }`,
    { teamId, title }
  );
  return data.issues.nodes[0] ?? null;
}

export interface CreateIssueInput {
  title: string;
  description?: string;
  assigneeEmail?: string;
  dueDate?: string; // YYYY-MM-DD
  priority?: number; // 0 none, 1 urgent, 2 high, 3 medium, 4 low
}

export interface CreateIssueResult {
  title: string;
  status: "created" | "skipped_duplicate" | "error";
  identifier?: string;
  url?: string;
  detail?: string;
}

export async function createIssues(teamKeyOrName: string, inputs: CreateIssueInput[]): Promise<CreateIssueResult[]> {
  const team = await findTeam(teamKeyOrName);
  const results: CreateIssueResult[] = [];

  for (const input of inputs) {
    try {
      const dup = await issueExists(team.id, input.title);
      if (dup) {
        results.push({ title: input.title, status: "skipped_duplicate", identifier: dup.identifier, url: dup.url });
        continue;
      }
      let assigneeId: string | undefined;
      if (input.assigneeEmail) {
        const user = await findUserByEmail(input.assigneeEmail);
        if (user) assigneeId = user.id;
      }
      const data = await gql<{ issueCreate: { success: boolean; issue: { identifier: string; url: string } } }>(
        `mutation($input: IssueCreateInput!) {
          issueCreate(input: $input) { success issue { identifier url } }
        }`,
        {
          input: {
            teamId: team.id,
            title: input.title,
            description: input.description,
            assigneeId,
            dueDate: input.dueDate,
            priority: input.priority,
          },
        }
      );
      results.push({
        title: input.title,
        status: "created",
        identifier: data.issueCreate.issue.identifier,
        url: data.issueCreate.issue.url,
      });
    } catch (e) {
      results.push({ title: input.title, status: "error", detail: e instanceof Error ? e.message : String(e) });
    }
  }
  return results;
}

/** Lista issues abertas do time (para o digest semanal), incluindo atrasadas. */
export async function listOpenIssues(teamKeyOrName: string, limit = 50): Promise<LinearIssue[]> {
  const team = await findTeam(teamKeyOrName);
  const data = await gql<{ issues: { nodes: LinearIssue[] } }>(
    `query($teamId: ID!, $first: Int!) {
      issues(first: $first, filter: {
        team: { id: { eq: $teamId } },
        state: { type: { nin: ["completed", "canceled"] } }
      }, orderBy: updatedAt) {
        nodes { id identifier title url dueDate state { name } assignee { name email } }
      }
    }`,
    { teamId: team.id, first: limit }
  );
  return data.issues.nodes;
}
