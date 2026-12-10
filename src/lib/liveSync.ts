import { useEffect, useRef } from 'react';
import { getAuthToken } from './api.ts';

export type LiveSyncTopic =
  | 'branches'
  | 'inventory'
  | 'games'
  | 'play'
  | 'finance'
  | 'legal'
  | 'notifications'
  | 'system';

export interface LiveSyncEventPayload {
  topics: LiveSyncTopic[];
  sourcePath: string;
  timestamp: string;
}

type Listener = (payload: LiveSyncEventPayload) => void;

const listeners = new Set<Listener>();
let activeAbort: AbortController | null = null;
let reconnectTimer: number | null = null;
let running = false;

function notifyListeners(payload: LiveSyncEventPayload) {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch {
      // Keep other subscribers healthy
    }
  }
}

export function emitLocalLiveSync(topics: LiveSyncTopic[], sourcePath = 'local'): void {
  notifyListeners({
    topics,
    sourcePath,
    timestamp: new Date().toISOString(),
  });
}

async function runStreamLoop() {
  let retryDelayMs = 1500;

  while (running) {
    const token = getAuthToken();
    if (!token) {
      running = false;
      return;
    }

    const controller = new AbortController();
    activeAbort = controller;

    try {
      const res = await fetch('/api/events', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
        signal: controller.signal,
      });

      if (res.status === 401 || res.status === 403) {
        running = false;
        return;
      }

      if (!res.ok || !res.body) {
        throw new Error(`SSE HTTP ${res.status}`);
      }

      retryDelayMs = 1500;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (running) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          if (!frame || frame.startsWith(':')) continue;
          const lines = frame.split('\n');
          let eventName = 'message';
          const dataLines: string[] = [];

          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trim());
            }
          }

          if (eventName === 'sync' && dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join('\n')) as LiveSyncEventPayload;
              if (Array.isArray(parsed.topics)) {
                notifyListeners(parsed);
              }
            } catch {
              // Ignore malformed SSE frame
            }
          }
        }
      }
    } catch {
      if (!running) return;
    } finally {
      if (activeAbort === controller) {
        activeAbort = null;
      }
    }

    if (!running) return;

    await new Promise<void>((resolve) => {
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        resolve();
      }, retryDelayMs);
    });
    retryDelayMs = Math.min(retryDelayMs * 1.7, 10_000);
  }
}

export function startLiveSync(): void {
  if (typeof window === 'undefined' || running) return;
  if (!getAuthToken()) return;
  running = true;
  void runStreamLoop();
}

export function stopLiveSync(): void {
  running = false;
  if (reconnectTimer !== null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
}

export function useLiveSync(
  topics: LiveSyncTopic[],
  onSync: (payload: LiveSyncEventPayload) => void,
  debounceMs = 120
): void {
  const onSyncRef = useRef(onSync);
  onSyncRef.current = onSync;
  const topicKey = topics.join(',');

  useEffect(() => {
    const topicSet = new Set(topicKey.split(',') as LiveSyncTopic[]);
    let timer: number | null = null;
    let latestPayload: LiveSyncEventPayload | null = null;

    const handler: Listener = (payload) => {
      if (!payload.topics.some((t) => topicSet.has(t))) return;
      latestPayload = payload;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      timer = window.setTimeout(() => {
        timer = null;
        if (latestPayload) {
          onSyncRef.current(latestPayload);
        }
      }, debounceMs);
    };

    listeners.add(handler);
    return () => {
      listeners.delete(handler);
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [topicKey, debounceMs]);
}
