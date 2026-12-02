import crypto from "crypto";
import { Router, type Request, type Response } from "express";
import { listRecentErrorLogs } from "../lib/integration-error-log";

const router = Router();

function readKey(req: Request): string {
  const authorization = req.headers.authorization;
  const bearer = typeof authorization === "string" ? authorization.match(/^Bearer\s+(.+)$/i)?.[1] : undefined;
  const header = req.headers["x-n8n-secret"];
  return bearer ?? (typeof header === "string" ? header : "");
}

function authorized(req: Request): boolean {
  const secret = process.env.N8N_WEBHOOK_SECRET?.trim();
  const provided = readKey(req);
  if (!secret || !provided || provided.length !== secret.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(secret));
}

/** Leitura do log no banco deste servidor. O app publicado responde com os erros reais. */
router.get("/error-log", async (req: Request, res: Response) => {
  if (!process.env.N8N_WEBHOOK_SECRET?.trim()) {
    res.status(503).json({ error: "Log de erros sem chave de leitura." });
    return;
  }
  if (!authorized(req)) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const logs = await listRecentErrorLogs(20);
  res.json(logs);
});

export default router;
