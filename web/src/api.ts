// Client of the core's HTTP API.
// The window has no agent logic: it sends commands here and folds the events
// that come back through the SSE stream.

import type { CanonicalEvent } from '../../src/core/events.ts';
import type { ModelTable } from '../../src/router/models.ts';
import type { BotConfig } from '../../src/harness/harness.ts';
import type { BotInput } from '../../src/registry/registry.ts';
import type { ThreadConfig, ThreadInput } from '../../src/registry/threads.ts';
import type { DataSummary } from '../../src/core/data.ts';
import type { Spending as SpendingSums } from '../../src/team/spending.ts';
import type { TransferFile, TransferImport, TransferPreview } from '../../src/team/transfer.ts';
import type { ProfileData } from '../../src/registry/profile.ts';
import type { TeamInstall } from '../../src/team/example-team.ts';
import type { Schedule, ScheduleInput } from '../../src/schedule/schedules.ts';
import type { When } from '../../src/schedule/when.ts';

export type { ProfileData, TransferImport, TransferPreview };
/** What each bot used. `days` and `since` are null for the whole history. */
export type SpendingInfo = SpendingSums & { days: number | null; since: string | null };
/** What is on disk. `modelsFile` is null when the core has no model table. */
export type DataInfo = DataSummary & { modelsFile: string | null };
export type EngineInfo = { id: string; installed: boolean; loggedIn: boolean; models: string[]; version?: string };
/** A built-in server shows name and description. One the person added also shows its command; never the value of a variable. */
export type McpServerInfo =
  | { name: string; description: { pt: string; en: string }; builtIn: true }
  | { name: string; description: { pt: string; en: string }; builtIn: false; command: string; args: string[]; envNames: string[] };
/** `alwaysAsks`: the connector itself makes this tool wait for approval; no bot can switch that off. */
export type ConnectorTool = { name: string; description: string; alwaysAsks?: boolean };
export type { ModelTable, TeamInstall, ThreadConfig, ThreadInput };
export type Decision = 'approve' | 'deny';
export type ScheduleInfo = Schedule;
export type { ScheduleInput, When };
/** What a scheduled run's frame on the event stream says: names and an outcome, no conversation text. */
export type ScheduleRunNotice = { scheduleId: string; name: string; botId: string; outcome: string };

export type ApiConfig = { apiBase: string; token: string };
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

/** `code` is the stable error code the core answers with, or `network` / `internal`. */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  /** For `invalid_bot`: which field the core refused. */
  readonly field: string | null;

  constructor(code: string, status: number, field: string | null = null) {
    super(code);
    this.field = field;
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export type Api = {
  listBots(): Promise<BotConfig[]>;
  createBot(input: BotInput): Promise<BotConfig>;
  updateBot(id: string, input: BotInput): Promise<BotConfig>;
  deleteBot(id: string): Promise<void>;
  /** `fresh`: ask each engine again now, instead of the answer kept for a while. */
  listEngines(fresh?: boolean): Promise<EngineInfo[]>;
  listMcpServers(): Promise<McpServerInfo[]>;
  /** The same list, and whether this core takes additions (only from the desktop shell). */
  listMcpCatalog(): Promise<{ servers: McpServerInfo[]; canAdd: boolean }>;
  /** Removes a server the person added. Adding is not here: only the shell can, after asking the person. */
  deleteMcpServer(name: string): Promise<void>;
  /** Tools of the core itself that a bot can be given (delegate, read_thread). */
  listInternalTools(): Promise<string[]>;
  /** Starts the connector if needed. Fails with `connector_unavailable` when it does not answer. */
  listConnectorTools(server: string): Promise<ConnectorTool[]>;
  /** Creates the bots of the example team that are not there yet. */
  installExampleTeam(): Promise<TeamInstall>;
  /** The router's model table, for reading. */
  listModels(): Promise<ModelTable>;
  /** Where the model table is on disk. */
  modelsFile(): Promise<string>;
  /** The app's version, or null when the core could not read it. */
  getAbout(): Promise<{ version: string | null }>;
  /** Bots and the person's connectors as one file: no conversation, no variable value. */
  getExport(): Promise<TransferFile>;
  /** What importing this file's text would meet here. Changes nothing. */
  previewImport(text: string): Promise<TransferPreview>;
  /** Creates the bots of this file's text that are not here. Never adds a connector. */
  importBots(text: string): Promise<TransferImport>;
  /** What each bot used in the last `days` (1, 7 or 30), or in the whole history when null. */
  getSpending(days: number | null): Promise<SpendingInfo>;
  /** What is on disk and where. */
  getData(): Promise<DataInfo>;
  /** Deletes the conversations no bot or group owns. Cannot be undone. */
  removeOrphans(): Promise<{ removed: string[]; bytes: number }>;
  /** About the person, rules for every bot, limits. */
  getProfile(): Promise<ProfileData>;
  /** Changes the fields given and keeps the rest. */
  saveProfile(change: Partial<ProfileData>): Promise<ProfileData>;
  /** The schedules, and how many runs started today against the cap. */
  listSchedules(): Promise<{ schedules: ScheduleInfo[]; today: { started: number; cap: number } }>;
  createSchedule(input: ScheduleInput): Promise<ScheduleInfo>;
  /** Changes the fields given and keeps the rest. */
  updateSchedule(id: string, change: Partial<ScheduleInput>): Promise<ScheduleInfo>;
  deleteSchedule(id: string): Promise<void>;
  /** Starts a schedule's request now, whether it is on or off. */
  runSchedule(id: string): Promise<{ turnId: string }>;
  /** Answers a tool call that is waiting for a person. */
  decideApproval(threadId: string, toolId: string, decision: Decision): Promise<void>;
  history(threadId: string): Promise<CanonicalEvent[]>;
  /** The conversations with several bots. */
  listThreads(): Promise<ThreadConfig[]>;
  createThread(input: ThreadInput): Promise<ThreadConfig>;
  updateThread(id: string, input: ThreadInput): Promise<ThreadConfig>;
  deleteThread(id: string): Promise<void>;
  /** `botId` null: a conversation with several bots, where the core works out who the message is for. */
  send(threadId: string, botId: string | null, text: string): Promise<{ turnId: string; botId?: string }>;
  cancel(turnId: string): Promise<boolean>;
  /** Opens the event stream and keeps it open, reconnecting as needed. Returns the stop function. */
  /** `onNotice` gets the name of a frame that is not an event of a conversation, such as `threads.changed`, and its data when it has some. */
  subscribe(onEvent: (e: CanonicalEvent) => void, onStatus: (s: ConnectionStatus) => void, onNotice?: (name: string, data?: unknown) => void): () => void;
};

/** Splits what arrived so far into complete SSE events, returning the unfinished tail. */
export function parseSseChunk(buffer: string): { events: unknown[]; rest: string } {
  const frames = buffer.split('\n\n');
  const rest = frames.pop() ?? '';
  const events: unknown[] = [];
  for (const frame of frames) {
    // A named frame carries no event: it tells the window something changed.
    if (frame.startsWith('event: ')) {
      const [head, ...lines] = frame.split('\n');
      const notice = head!.slice('event: '.length).trim();
      const raw = lines.find((line) => line.startsWith('data: '))?.slice('data: '.length) ?? '{}';
      let data: unknown = null;
      try {
        data = JSON.parse(raw);
      } catch {
        // A frame with data the window cannot read is still a notice.
      }
      const empty = data === null || (typeof data === 'object' && !Array.isArray(data) && Object.keys(data as object).length === 0);
      events.push(empty ? { notice } : { notice, data });
      continue;
    }
    if (!frame.startsWith('data: ')) continue;
    try {
      events.push(JSON.parse(frame.slice('data: '.length)));
    } catch {
      // Not JSON: nothing the window can use.
    }
  }
  return { events, rest };
}

function looksLikeEvent(value: unknown): value is CanonicalEvent {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

function noticeOf(value: unknown): { name: string; data?: unknown } | null {
  const notice = typeof value === 'object' && value !== null ? (value as { notice?: unknown; data?: unknown }) : null;
  return typeof notice?.notice === 'string' ? { name: notice.notice, ...('data' in notice ? { data: notice.data } : {}) } : null;
}

export function createApi(cfg: ApiConfig, fetchImpl: typeof fetch = fetch): Api {
  const authHeader = { Authorization: `Bearer ${cfg.token}` };

  async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let response: Response;
    try {
      response = await fetchImpl(cfg.apiBase + path, {
        ...init,
        headers: { ...authHeader, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      });
    } catch {
      throw new ApiError('network', 0);
    }
    const body = (await response.json().catch(() => null)) as { error?: unknown; field?: unknown } | null;
    if (!response.ok) {
      throw new ApiError(
        typeof body?.error === 'string' ? body.error : 'internal',
        response.status,
        typeof body?.field === 'string' ? body.field : null,
      );
    }
    // 204: done, with nothing to say.
    if (response.status === 204) return undefined as T;
    if (body === null) throw new ApiError('internal', response.status);
    return body as T;
  }

  return {
    async listBots() {
      return (await request<{ bots: BotConfig[] }>('/bots')).bots;
    },

    async createBot(input) {
      return (await request<{ bot: BotConfig }>('/bots', { method: 'POST', body: JSON.stringify(input) })).bot;
    },

    async updateBot(id, input) {
      const path = `/bots/${encodeURIComponent(id)}`;
      return (await request<{ bot: BotConfig }>(path, { method: 'PUT', body: JSON.stringify(input) })).bot;
    },

    async deleteBot(id) {
      await request<{ deleted: boolean }>(`/bots/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async listEngines(fresh = false) {
      return (await request<{ engines: EngineInfo[] }>(fresh ? '/engines?fresh=1' : '/engines')).engines;
    },

    async listMcpServers() {
      return (await request<{ servers: McpServerInfo[] }>('/mcp-servers')).servers;
    },

    async listMcpCatalog() {
      const body = await request<{ servers: McpServerInfo[]; canAdd?: boolean }>('/mcp-servers');
      return { servers: body.servers, canAdd: body.canAdd === true };
    },

    async deleteMcpServer(name) {
      await request<unknown>(`/mcp-servers/${encodeURIComponent(name)}`, { method: 'DELETE' });
    },

    async listInternalTools() {
      return (await request<{ tools: string[] }>('/internal-tools')).tools;
    },

    async listConnectorTools(server) {
      return (await request<{ tools: ConnectorTool[] }>(`/mcp-servers/${encodeURIComponent(server)}/tools`)).tools;
    },

    async installExampleTeam() {
      return request<TeamInstall>('/example-team', { method: 'POST', body: '{}' });
    },

    async listModels() {
      return request<ModelTable>('/models');
    },

    async modelsFile() {
      return (await request<{ file: string }>('/models/file')).file;
    },

    async getAbout() {
      return request<{ version: string | null }>('/about');
    },

    async getExport() {
      return request<TransferFile>('/export');
    },

    async previewImport(text) {
      return request<TransferPreview>('/import/preview', { method: 'POST', body: text });
    },

    async importBots(text) {
      return request<TransferImport>('/import/bots', { method: 'POST', body: text });
    },

    async getSpending(days) {
      return request<SpendingInfo>(days === null ? '/spending' : `/spending?days=${days}`);
    },

    async getData() {
      return request<DataInfo>('/data');
    },

    async removeOrphans() {
      return request<{ removed: string[]; bytes: number }>('/data/orphans', { method: 'DELETE' });
    },

    async getProfile() {
      return (await request<{ profile: ProfileData }>('/profile')).profile;
    },

    async saveProfile(change) {
      return (await request<{ profile: ProfileData }>('/profile', { method: 'PUT', body: JSON.stringify(change) })).profile;
    },

    async decideApproval(threadId, toolId, decision) {
      const path = `/threads/${encodeURIComponent(threadId)}/approvals/${encodeURIComponent(toolId)}`;
      await request<void>(path, { method: 'POST', body: JSON.stringify({ decision }) });
    },

    async listThreads() {
      return (await request<{ threads: ThreadConfig[] }>('/threads')).threads;
    },

    async createThread(input) {
      return (await request<{ thread: ThreadConfig }>('/threads', { method: 'POST', body: JSON.stringify(input) })).thread;
    },

    async updateThread(id, input) {
      const path = `/threads/${encodeURIComponent(id)}`;
      return (await request<{ thread: ThreadConfig }>(path, { method: 'PUT', body: JSON.stringify(input) })).thread;
    },

    async deleteThread(id) {
      await request<{ deleted: boolean }>(`/threads/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async history(threadId) {
      const path = `/threads/${encodeURIComponent(threadId)}/events`;
      return (await request<{ events: CanonicalEvent[] }>(path)).events;
    },

    send(threadId, botId, text) {
      return request<{ turnId: string; botId?: string }>(`/threads/${encodeURIComponent(threadId)}/messages`, {
        method: 'POST',
        body: JSON.stringify(botId === null ? { text } : { botId, text }),
      });
    },

    async cancel(turnId) {
      const path = `/turns/${encodeURIComponent(turnId)}/cancel`;
      return (await request<{ cancelled: boolean }>(path, { method: 'POST', body: '{}' })).cancelled;
    },

    async listSchedules() {
      return request<{ schedules: ScheduleInfo[]; today: { started: number; cap: number } }>('/schedules');
    },

    async createSchedule(input) {
      return (await request<{ schedule: ScheduleInfo }>('/schedules', { method: 'POST', body: JSON.stringify(input) })).schedule;
    },

    async updateSchedule(id, change) {
      return (await request<{ schedule: ScheduleInfo }>(`/schedules/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(change) })).schedule;
    },

    async deleteSchedule(id) {
      await request(`/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },

    async runSchedule(id) {
      return request<{ turnId: string }>(`/schedules/${encodeURIComponent(id)}/run`, { method: 'POST' });
    },

    subscribe(onEvent, onStatus, onNotice) {
      // fetch + stream reader instead of EventSource: EventSource cannot send
      // the Authorization header.
      const controller = new AbortController();
      let stopped = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let failures = 0;

      async function connect(): Promise<void> {
        try {
          const response = await fetchImpl(`${cfg.apiBase}/events`, {
            headers: authHeader,
            signal: controller.signal,
          });
          if (!response.ok || !response.body) throw new Error(`stream refused: ${response.status}`);

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let announced = false;
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            // The first bytes are the core confirming the subscription is live.
            if (!announced) {
              announced = true;
              failures = 0;
              onStatus('connected');
            }
            const parsed = parseSseChunk(buffer + decoder.decode(value, { stream: true }));
            buffer = parsed.rest;
            for (const event of parsed.events) {
              const notice = noticeOf(event);
              if (notice !== null) {
                if ('data' in notice) onNotice?.(notice.name, notice.data);
                else onNotice?.(notice.name);
              }
              else if (looksLikeEvent(event)) onEvent(event);
            }
          }
        } catch {
          // Falls through to the retry below.
        }
        if (stopped) return;

        onStatus('reconnecting');
        const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]!;
        failures += 1;
        retryTimer = setTimeout(() => void connect(), delay);
      }

      void connect();

      return () => {
        stopped = true;
        if (retryTimer !== null) clearTimeout(retryTimer);
        controller.abort();
      };
    },
  };
}
