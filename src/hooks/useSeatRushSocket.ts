import { useEffect, useRef, useState } from 'react';

export interface RealtimeMessage {
  type: string;
  eventId?: number;
  seatIds?: number[];
  holdExpiresAt?: string;
  holderUid?: string;
  viewers?: number;
  pricingStrategy?: string;
  eventType?: string;
  reason?: string;
  ts?: number;
}

export function useSeatRushSocket(options: {
  eventId?: number | null;
  subscribeDashboard?: boolean;
  onMessage: (msg: RealtimeMessage) => void;
}) {
  const [connected, setConnected] = useState(false);
  const onMessageRef = useRef(options.onMessage);
  onMessageRef.current = options.onMessage;

  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (!active) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${protocol}//${window.location.host}/ws`;
      ws = new WebSocket(url);

      ws.onopen = () => {
        if (!active) return;
        setConnected(true);
        if (options.eventId) {
          ws?.send(
            JSON.stringify({
              type: 'subscribe:event',
              eventId: options.eventId,
            }),
          );
        }
        if (options.subscribeDashboard) {
          ws?.send(JSON.stringify({ type: 'subscribe:dashboard' }));
        }
      };

      ws.onmessage = (event) => {
        if (!active) return;
        try {
          const parsed = JSON.parse(String(event.data)) as RealtimeMessage;
          onMessageRef.current(parsed);
        } catch {
          // Ignore invalid JSON frames
        }
      };

      ws.onclose = () => {
        if (!active) return;
        setConnected(false);
        reconnectTimer = setTimeout(connect, 2500);
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    connect();

    return () => {
      active = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.close();
      }
    };
  }, [options.eventId, options.subscribeDashboard]);

  return { connected };
}
