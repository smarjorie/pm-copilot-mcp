export default function Home() {
  return (
    <main style={{ fontFamily: "system-ui", maxWidth: 640, margin: "80px auto", lineHeight: 1.6 }}>
      <h1>PM Copilot MCP</h1>
      <p>Servidor MCP multiagente para times de produto.</p>
      <ul>
        <li>Endpoint MCP (Streamable HTTP): <code>/api/mcp</code></li>
        <li>Cron do digest semanal: <code>/api/cron/weekly-digest</code></li>
      </ul>
      <p>Conecte no Claude.ai em <em>Settings → Connectors → Add custom connector</em>.</p>
    </main>
  );
}
