import { execFile } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
let binary,
  running = false;
function execute(executable, args, input, timeout) {
  return new Promise((resolve, reject) => {
    const child = execFile(executable, args, { timeout, maxBuffer: 8192 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}
async function prepare() {
  const dir = await mkdtemp(join(tmpdir(), "basket-explanation-"));
  const dest = join(dir, "explain");
  await execute(
    "/usr/bin/xcrun",
    [
      "swiftc",
      "-parse-as-library",
      "-module-cache-path",
      join(dir, "modules"),
      fileURLToPath(new URL("./local-explanation.swift", import.meta.url)),
      "-o",
      dest,
    ],
    null,
    90000,
  );
  return dest;
}
export async function explainFacts(facts) {
  const fallback = { engine: "Calculated explanation", ids: facts.slice(0, 4).map((f) => f.id) };
  if (process.platform !== "darwin" || running) return fallback;
  running = true;
  try {
    binary ??= prepare().catch((error) => {
      binary = undefined;
      throw error;
    });
    const answer = await execute(
      await binary,
      [],
      facts.map((f) => f.id + " " + f.text.replace(/\s+/g, " ")).join("\n"),
      25000,
    );
    const result = JSON.parse(answer);
    const engines = [
      "On-device Apple Intelligence",
      "On-device semantic summary · Apple word embeddings",
    ];
    const ids = [...new Set(result.ids)].filter((id) => facts.some((f) => f.id === id)).slice(0, 4);
    return ids.length && engines.includes(result.engine) ? { engine: result.engine, ids } : fallback;
  } catch {
    return fallback;
  } finally {
    running = false;
  }
}
