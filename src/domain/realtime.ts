import type { Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';

interface ClientMeta {
  ws: WebSocket;
  eventRoomId: number | null;
  subscribedDashboard: boolean;
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Set<ClientMeta>();

  attach(server: HttpServer) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server, path: '/ws' });

    this.wss.on('connection', (ws) => {
      const meta: ClientMeta = {
        ws,
        eventRoomId: null,
        subscribedDashboard: false,
      };
      this.clients.add(meta);

      ws.on('message', (raw) => {
        try {
          const parsed = JSON.parse(String(raw)) as {
            type?: string;
            eventId?: unknown;
          };
          if (parsed.type === 'subscribe:event') {
            const nextId = Number(parsed.eventId);
            if (Number.isInteger(nextId) && nextId > 0) {
              const prevId = meta.eventRoomId;
              meta.eventRoomId = nextId;
              if (prevId && prevId !== nextId) {
                this.broadcastPresence(prevId);
              }
              this.broadcastPresence(nextId);
            }
          } else if (parsed.type === 'subscribe:dashboard') {
            meta.subscribedDashboard = true;
          } else if (parsed.type === 'ping') {
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            }
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      ws.on('close', () => {
        const prevEventId = meta.eventRoomId;
        this.clients.delete(meta);
        if (prevEventId) {
          this.broadcastPresence(prevEventId);
        }
      });

      ws.on('error', () => {
        const prevEventId = meta.eventRoomId;
        this.clients.delete(meta);
        if (prevEventId) {
          this.broadcastPresence(prevEventId);
        }
      });
    });
  }

  getEventViewerCount(eventId: number): number {
    let total = 0;
    for (const client of this.clients) {
      if (client.eventRoomId === eventId && client.ws.readyState === WebSocket.OPEN) {
        total++;
      }
    }
    return total;
  }

  broadcastPresence(eventId: number) {
    const viewers = this.getEventViewerCount(eventId);
    this.broadcastToEvent(eventId, {
      type: 'presence:update',
      eventId,
      viewers,
    });
  }

  broadcastToEvent(eventId: number, payload: Record<string, unknown>) {
    const serialized = JSON.stringify({ ...payload, ts: Date.now() });
    for (const client of this.clients) {
      if (
        client.eventRoomId === eventId &&
        client.ws.readyState === WebSocket.OPEN
      ) {
        client.ws.send(serialized);
      }
    }
  }

  broadcastToDashboard(payload: Record<string, unknown>) {
    const serialized = JSON.stringify({ ...payload, ts: Date.now() });
    for (const client of this.clients) {
      if (client.subscribedDashboard && client.ws.readyState === WebSocket.OPEN) {
        client.ws.send(serialized);
      }
    }
  }
}

export const realtimeHub = new RealtimeHub();
