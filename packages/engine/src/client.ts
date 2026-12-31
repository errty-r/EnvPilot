import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import type {
  AnalysisResult,
  AnalyzeOptions,
  DoctorResult,
  EnvDiffResult,
  EnvSyncResult,
  FixApplyResult,
  GenerateApplyResult,
  IgnoreResult,
  InitializeResult,
  RuleInfo,
} from "./protocol";
import { resolveEngineBinary } from "./resolve";

export class EngineError extends Error {
  code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "EngineError";
    this.code = code;
  }
}

type NotificationHandler = (params: unknown) => void;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface RpcResponse {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
  method?: string;
  params?: unknown;
}

/**
 * A long-lived connection to `envpilot-engine serve` (NDJSON JSON-RPC 2.0).
 * Used by both the CLI and the TUI: the engine owns all parsing and analysis.
 */
export class EngineClient {
  private proc: ChildProcessWithoutNullStreams;
  private lines: Interface;
  private pending = new Map<number, PendingRequest>();
  private listeners = new Map<string, Set<NotificationHandler>>();
  private nextId = 1;
  private closed = false;
  private stderrChunks: string[] = [];

  constructor() {
    const binary = resolveEngineBinary();
    this.proc = spawn(binary, ["serve"], { stdio: ["pipe", "pipe", "pipe"] });
    this.lines = createInterface({ input: this.proc.stdout });
    this.lines.on("line", (line) => this.handleLine(line));
    this.proc.stderr.on("data", (chunk: Buffer) => {
      this.stderrChunks.push(chunk.toString());
      if (this.stderrChunks.length > 50) this.stderrChunks.shift();
    });
    this.proc.on("error", (err) => {
      this.failAll(new EngineError(`failed to start envpilot-engine: ${err.message}`));
    });
    this.proc.on("exit", (code) => {
      const detail = this.stderrText();
      this.failAll(
        new EngineError(
          `envpilot-engine exited unexpectedly (code ${code ?? "unknown"})${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
  }

  initialize(): Promise<InitializeResult> {
    return this.request<InitializeResult>("initialize", {});
  }

  analyze(root: string, options?: AnalyzeOptions): Promise<AnalysisResult> {
    return this.request<AnalysisResult>("analyze", {
      root,
      ...(options?.configPath ? { config: options.configPath } : {}),
      ...(options?.project ? { project: options.project } : {}),
    });
  }

  applyFixes(
    root: string,
    ids: string[],
    backup = true,
    options?: AnalyzeOptions,
  ): Promise<FixApplyResult> {
    return this.request<FixApplyResult>("fix.apply", {
      root,
      ids,
      backup,
      ...(options?.configPath ? { config: options.configPath } : {}),
      ...(options?.project ? { project: options.project } : {}),
    });
  }

  /** Rule catalog with descriptions, used by rule help and `envpilot explain`. */
  async rules(): Promise<RuleInfo[]> {
    const response = await this.request<{ rules: RuleInfo[] }>("rules.list", {});
    return response.rules;
  }

  /** Adds `rule` or `rule:VARIABLE` to the project ignore list and re-analyses. */
  ignoreRule(
    root: string,
    rule: string,
    variable?: string,
    project?: string,
  ): Promise<IgnoreResult> {
    return this.request<IgnoreResult>("rule.ignore", {
      root,
      rule,
      ...(variable ? { variable } : {}),
      ...(project ? { project } : {}),
    });
  }

  diffEnv(left: string, right: string): Promise<EnvDiffResult> {
    return this.request<EnvDiffResult>("env.diff", { left, right });
  }

  syncEnv(source: string, target: string, write = false): Promise<EnvSyncResult> {
    return this.request<EnvSyncResult>("env.sync", { source, target, write });
  }

  /** Diagnostics for the project and engine environment. */
  doctor(root: string): Promise<DoctorResult> {
    return this.request<DoctorResult>("doctor", { root });
  }

  /** Previews or writes missing `.env.example` keys (empty values only). */
  generateExample(root: string, write = false): Promise<GenerateApplyResult> {
    return this.request<GenerateApplyResult>("env.generate", { root, write });
  }

  startWatch(root: string): Promise<{ watching: boolean; root: string }> {
    return this.request("watch.start", { root });
  }

  stopWatch(): Promise<{ watching: boolean }> {
    return this.request("watch.stop", {});
  }

  /** Subscribes to engine notifications such as `analysis.updated`. */
  on(method: string, handler: NotificationHandler): () => void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  request<T>(method: string, params: unknown = {}): Promise<T> {
    if (this.closed) {
      return Promise.reject(new EngineError("engine connection is closed"));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      const message = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      this.proc.stdin.write(`${message}\n`, (err) => {
        if (err) {
          this.pending.delete(id);
          reject(new EngineError(`cannot write to engine: ${err.message}`));
        }
      });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.proc.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: this.nextId++, method: "shutdown", params: {} })}\n`,
      );
    } catch {
      // ignore: process may already be gone
    }
    this.lines.close();
    this.proc.stdin.end();
    this.proc.kill();
    this.failAll(new EngineError("engine connection closed"));
  }

  stderrText(): string {
    return this.stderrChunks.join("").trim();
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message: RpcResponse;
    try {
      message = JSON.parse(trimmed) as RpcResponse;
    } catch {
      return;
    }
    if (message.id !== undefined && message.id !== null) {
      const pending = this.pending.get(Number(message.id));
      if (!pending) return;
      this.pending.delete(Number(message.id));
      if (message.error) {
        pending.reject(new EngineError(message.error.message, message.error.code));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method) {
      const handlers = this.listeners.get(message.method);
      if (handlers) {
        for (const handler of handlers) {
          try {
            handler(message.params);
          } catch {
            // a faulty listener must not kill the RPC loop
          }
        }
      }
    }
  }

  private failAll(error: Error): void {
    for (const pending of this.pending.values()) {
      pending.reject(error);
    }
    this.pending.clear();
  }
}

/** One-shot analysis helper for the CLI: starts the engine, analyzes, closes it. */
export async function analyzeOnce(root: string, options?: AnalyzeOptions): Promise<AnalysisResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.analyze(root, options);
  } finally {
    client.close();
  }
}

/** One-shot fix application for the CLI. */
export async function applyFixesOnce(
  root: string,
  ids: string[],
  backup = true,
  options?: AnalyzeOptions,
): Promise<FixApplyResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.applyFixes(root, ids, backup, options);
  } finally {
    client.close();
  }
}

/** One-shot rule catalog helper for CLI commands. */
export async function rulesOnce(): Promise<RuleInfo[]> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.rules();
  } finally {
    client.close();
  }
}

/** One-shot dotenv diff helper. */
export async function diffEnvOnce(left: string, right: string): Promise<EnvDiffResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.diffEnv(left, right);
  } finally {
    client.close();
  }
}

/** One-shot dotenv sync helper. */
export async function syncEnvOnce(
  source: string,
  target: string,
  write = false,
): Promise<EnvSyncResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.syncEnv(source, target, write);
  } finally {
    client.close();
  }
}

/** One-shot project doctor helper. */
export async function doctorOnce(root: string): Promise<DoctorResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.doctor(root);
  } finally {
    client.close();
  }
}

/** One-shot `.env.example` generation helper. */
export async function generateExampleOnce(
  root: string,
  write = false,
): Promise<GenerateApplyResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.generateExample(root, write);
  } finally {
    client.close();
  }
}

/** One-shot ignore-list update helper. */
export async function ignoreRuleOnce(
  root: string,
  rule: string,
  variable?: string,
  project?: string,
): Promise<IgnoreResult> {
  const client = new EngineClient();
  try {
    await client.initialize();
    return await client.ignoreRule(root, rule, variable, project);
  } finally {
    client.close();
  }
}
