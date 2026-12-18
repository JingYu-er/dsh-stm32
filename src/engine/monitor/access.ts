/**
 * Monitor 多会话只读查看与探针互斥：
 * 同一个 Monitor 实例只允许一个控制会话（开启/暂停/继续/停止/写变量/记录）；
 * 其它会话可以读取状态与采样，但标记为只读，控制动作会被拒绝。
 */

export interface MonitorAccessState {
  role: "controller" | "viewer";
  readOnly: boolean;
  controllerSession: string;
  viewerCount: number;
}

interface ViewerEntry {
  lastSeen: number;
  projectDir: string;
}

export class MonitorAccess {
  private controller = "";
  private controllerProjectDir = "";
  private viewers = new Map<string, ViewerEntry>();
  private readonly viewerTtlMs: number;

  constructor(viewerTtlMs = 30_000) {
    this.viewerTtlMs = viewerTtlMs;
  }

  private key(session: string): string {
    const trimmed = typeof session === "string" ? session.trim() : "";
    return trimmed === "" ? "local" : trimmed;
  }

  private prune(now: number): void {
    for (const [key, entry] of this.viewers) {
      if (now - entry.lastSeen > this.viewerTtlMs) this.viewers.delete(key);
    }
  }

  /** 心跳：任何会话读取状态时登记为查看者；控制会话保持 controller。 */
  touch(session: string, projectDir = "", now = Date.now()): MonitorAccessState {
    this.prune(now);
    const id = this.key(session);
    const role: "controller" | "viewer" = this.controller === "" || this.controller === id ? "controller" : "viewer";
    if (role === "viewer") this.viewers.set(id, { lastSeen: now, projectDir });
    return this.state(id, now);
  }

  /** 开始采集：会话成为控制者；已有控制者时只有同一会话可以重新开始。 */
  claim(session: string, projectDir = "", now = Date.now()): { ok: boolean; message: string; state: MonitorAccessState } {
    this.prune(now);
    const id = this.key(session);
    if (this.controller !== "" && this.controller !== id) {
      return {
        ok: false,
        message: "探针正由另一个会话控制（只读查看），请先在控制会话停止 Monitor",
        state: this.state(id, now),
      };
    }
    this.controller = id;
    this.controllerProjectDir = projectDir;
    this.viewers.delete(id);
    return { ok: true, message: "", state: this.state(id, now) };
  }

  /** 控制动作（暂停/继续/停止/写变量/记录/清空）。 */
  canControl(session: string): boolean {
    const id = this.key(session);
    return this.controller === "" || this.controller === id;
  }

  /** 控制会话停止后释放控制权，并对仍在线的查看者重新判定。 */
  release(session: string): void {
    const id = this.key(session);
    if (this.controller === id) {
      this.controller = "";
      this.controllerProjectDir = "";
    }
  }

  state(session: string, now = Date.now()): MonitorAccessState {
    this.prune(now);
    const id = this.key(session);
    const role: "controller" | "viewer" = this.controller === "" || this.controller === id ? "controller" : "viewer";
    return {
      role,
      readOnly: role === "viewer",
      controllerSession: this.controller,
      viewerCount: this.viewers.size,
    };
  }

  controllerProject(): string {
    return this.controllerProjectDir;
  }
}

export const monitorAccess = new MonitorAccess();
