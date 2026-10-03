/**
 * Structured JSON logger with a pluggable redaction hook.
 *
 * §70 (Secret redaction) requires that keys/tokens never reach logs. The logger
 * accepts a `redact` function (supplied by @super-mcp/security) so redaction is
 * applied centrally rather than at every call site.
 */
export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type Redactor = (value: unknown) => unknown;

export interface LoggerOptions {
  readonly level?: LogLevel;
  readonly base?: Record<string, unknown>;
  readonly redact?: Redactor;
  readonly sink?: (line: string) => void;
}

export class Logger {
  private readonly level: LogLevel;
  private readonly base: Record<string, unknown>;
  private readonly redact: Redactor;
  private readonly sink: (line: string) => void;

  constructor(options: LoggerOptions = {}) {
    this.level = options.level ?? "info";
    this.base = options.base ?? {};
    this.redact = options.redact ?? ((v) => v);
    this.sink = options.sink ?? ((line) => process.stdout.write(line + "\n"));
  }

  child(fields: Record<string, unknown>): Logger {
    return new Logger({
      level: this.level,
      base: { ...this.base, ...fields },
      redact: this.redact,
      sink: this.sink,
    });
  }

  private write(level: LogLevel, msg: string, fields?: Record<string, unknown>): void {
    if (LEVEL_ORDER[level] < LEVEL_ORDER[this.level]) return;
    const record = {
      ts: new Date().toISOString(),
      level,
      msg,
      ...this.base,
      ...(fields ?? {}),
    };
    this.sink(JSON.stringify(this.redact(record)));
  }

  debug(msg: string, fields?: Record<string, unknown>): void {
    this.write("debug", msg, fields);
  }
  info(msg: string, fields?: Record<string, unknown>): void {
    this.write("info", msg, fields);
  }
  warn(msg: string, fields?: Record<string, unknown>): void {
    this.write("warn", msg, fields);
  }
  error(msg: string, fields?: Record<string, unknown>): void {
    this.write("error", msg, fields);
  }
}
