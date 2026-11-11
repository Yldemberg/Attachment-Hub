const SSL_QUERY_PARAMS = ["sslmode", "uselibpqcompat"];

export type DiagnosticoPoolConfig = {
  connectionString: string;
  ssl?: { rejectUnauthorized: false };
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
};

/**
 * Supabase's shared transaction pooler (port 6543) rejects the extended query
 * protocol Drizzle sends through node-postgres. The same host on port 5432 is
 * session mode, which supports those queries and is reachable over IPv4.
 * pg 8 / pg-connection-string 2.12 also treats sslmode=require as full certificate
 * verification and overwrites an explicit ssl option, which fails against Supabase.
 */
export function diagnosticoPoolConfig(connectionString: string): DiagnosticoPoolConfig {
  const { connectionString: withoutSsl, sslMode } = stripQueryParams(connectionString, SSL_QUERY_PARAMS);
  const normalized = rewriteSharedPoolerToSession(withoutSsl);
  const host = connectionHost(normalized);
  const local = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const supabase = host.includes("supabase");
  const sslRequested = sslMode != null && sslMode.toLowerCase() !== "disable";

  return {
    connectionString: normalized,
    max: 3,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    ssl: !local && (supabase || sslRequested) ? { rejectUnauthorized: false } : undefined,
  };
}

function stripQueryParams(
  connectionString: string,
  names: string[],
): { connectionString: string; sslMode?: string } {
  const queryIndex = connectionString.indexOf("?");
  if (queryIndex === -1) return { connectionString };

  const base = connectionString.slice(0, queryIndex);
  const params = new URLSearchParams(connectionString.slice(queryIndex + 1));
  const sslMode = params.get("sslmode") ?? undefined;
  for (const name of names) params.delete(name);
  const rest = params.toString();
  return { connectionString: rest ? `${base}?${rest}` : base, sslMode };
}

function rewriteSharedPoolerToSession(connectionString: string): string {
  const at = connectionString.lastIndexOf("@");
  if (at === -1) return connectionString;
  const prefix = connectionString.slice(0, at + 1);
  const rest = connectionString.slice(at + 1);
  return prefix + rest.replace(
    /^([^/:?]*pooler\.supabase\.[^/:?]*):6543(?=\/|\?|$)/i,
    "$1:5432",
  );
}

function connectionHost(connectionString: string): string {
  const at = connectionString.lastIndexOf("@");
  const rest = at === -1
    ? connectionString.replace(/^postgres(?:ql)?:\/\//i, "")
    : connectionString.slice(at + 1);
  const hostPort = rest.split("/")[0] ?? "";
  if (hostPort.startsWith("[")) {
    const end = hostPort.indexOf("]");
    return end === -1 ? hostPort : hostPort.slice(1, end);
  }
  return hostPort.split(":")[0] ?? "";
}
