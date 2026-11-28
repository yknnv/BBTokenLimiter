import { readFile } from "node:fs/promises";
import type { Quota } from "./domain";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
export async function readQuota(credentialsPath: string): Promise<Quota> {
  const checkedAt = Date.now();
  try {
    let raw: string;
    try {
      raw = await readFile(credentialsPath, "utf8");
    } catch {
      if (
        process.platform !== "darwin" ||
        credentialsPath !== join(homedir(), ".claude/.credentials.json")
      )
        throw new Error("No credential file");
      const result = await promisify(execFile)(
        "/usr/bin/security",
        ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
        { timeout: 3000, maxBuffer: 65536 },
      );
      raw = result.stdout;
    }
    const credentials = JSON.parse(raw);
    const token = credentials.claudeAiOauth?.accessToken;
    if (!token)
      return {
        checkedAt,
        windows: [],
        status: "Нет OAuth-входа Claude; API-ключ не даёт процент подписки",
      };
    const response = await fetch("https://api.anthropic.com/api/oauth/usage", {
      headers: {
        Authorization: `Bearer ${token}`,
        "anthropic-beta": "oauth-2025-04-20",
        "User-Agent": "BB-Usage-Guard/0.1",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok)
      return {
        checkedAt,
        windows: [],
        status: `Claude не отдал лимиты (HTTP ${response.status})`,
      };
    const data = (await response.json()) as Record<string, any>;
    const names: Record<string, string> = {
      five_hour: "5 часов",
      seven_day: "Неделя",
    };
    const windows = Object.entries(data)
      .filter(
        ([k, v]) =>
          k !== "extra_usage" &&
          v &&
          typeof v.utilization === "number" &&
          Number.isFinite(v.utilization) &&
          v.utilization >= 0 &&
          v.utilization <= 100,
      )
      .map(([k, v]) => ({
        name: names[k] || k,
        percent: v.utilization as number,
        resetsAt:
          typeof v.resets_at === "string" &&
          Number.isFinite(Date.parse(v.resets_at))
            ? v.resets_at
            : null,
      }));
    return {
      checkedAt,
      windows,
      status: windows.length ? "ok" : "Claude не вернул процент подписки",
    };
  } catch {
    return {
      checkedAt,
      windows: [],
      status: "Лимиты недоступны; значение неизвестно",
    };
  }
}
