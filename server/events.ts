import type { Response } from 'express';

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

interface SseClient {
  id: number;
  res: Response;
  userId: number;
  heartbeatTimer: ReturnType<typeof setInterval>;
}

const clients = new Map<number, SseClient>();
let nextClientId = 1;

export function registerSseClient(res: Response, userId: number): () => void {
  const id = nextClientId++;

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const writeSafe = (chunk: string) => {
    try {
      if (!res.writableEnded) {
        res.write(chunk);
      }
    } catch {
      cleanup();
    }
  };

  writeSafe(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

  const heartbeatTimer = setInterval(() => {
    writeSafe(`: ping ${Date.now()}\n\n`);
  }, 25_000);
  heartbeatTimer.unref?.();

  const cleanup = () => {
    const existing = clients.get(id);
    if (!existing) return;
    clearInterval(existing.heartbeatTimer);
    clients.delete(id);
  };

  clients.set(id, { id, res, userId, heartbeatTimer });
  res.on('close', cleanup);
  res.on('error', cleanup);

  return cleanup;
}

export function broadcastAppEvent(topics: LiveSyncTopic[], sourcePath: string): void {
  if (clients.size === 0 || topics.length === 0) return;

  const uniqueTopics = Array.from(new Set(topics));
  const payload: LiveSyncEventPayload = {
    topics: uniqueTopics,
    sourcePath,
    timestamp: new Date().toISOString(),
  };
  const frame = `event: sync\ndata: ${JSON.stringify(payload)}\n\n`;

  for (const [id, client] of clients.entries()) {
    try {
      if (client.res.writableEnded) {
        clearInterval(client.heartbeatTimer);
        clients.delete(id);
        continue;
      }
      client.res.write(frame);
    } catch {
      clearInterval(client.heartbeatTimer);
      clients.delete(id);
    }
  }
}

export function resolveTopicsForMutationPath(apiPath: string): LiveSyncTopic[] {
  if (apiPath.startsWith('/api/auth/')) {
    return [];
  }
  if (apiPath.startsWith('/api/products')) {
    return ['inventory', 'games', 'finance', 'notifications'];
  }
  if (apiPath.startsWith('/api/inventory') || apiPath.startsWith('/api/transfers')) {
    return ['inventory', 'games', 'finance', 'notifications'];
  }
  if (apiPath.startsWith('/api/games')) {
    return ['games', 'play', 'finance'];
  }
  if (apiPath.startsWith('/api/play')) {
    return ['play', 'inventory', 'games', 'finance', 'notifications', 'branches'];
  }
  if (apiPath.startsWith('/api/redemptions')) {
    return ['play', 'inventory', 'games', 'finance', 'notifications'];
  }
  if (apiPath.startsWith('/api/payments')) {
    return ['play', 'finance', 'notifications'];
  }
  if (apiPath.startsWith('/api/finance')) {
    return ['finance', 'notifications', 'play'];
  }
  if (apiPath.startsWith('/api/legal')) {
    return ['legal', 'play', 'notifications', 'branches'];
  }
  if (
    apiPath.startsWith('/api/branches') ||
    apiPath.startsWith('/api/devices') ||
    apiPath.startsWith('/api/users')
  ) {
    return ['branches', 'play', 'notifications'];
  }
  if (apiPath.startsWith('/api/notifications')) {
    return ['notifications'];
  }
  if (apiPath.startsWith('/api/system')) {
    return [
      'system',
      'play',
      'legal',
      'branches',
      'inventory',
      'games',
      'finance',
      'notifications',
    ];
  }
  return ['system'];
}
