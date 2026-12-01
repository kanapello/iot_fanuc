import { useEffect, useRef, useState } from "react";
import { getToken, type Live, loginUrl } from "../api/client";

/** Live machine states over WebSocket with automatic reconnect. */
export function useLive(): { machines: Record<number, Live>; connected: boolean; updatedAt: number } {
  const [machines, setMachines] = useState<Record<number, Live>>({});
  const [connected, setConnected] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(0); // the last message: how old the live data is
  const closed = useRef(false);

  useEffect(() => {
    closed.current = false;
    let socket: WebSocket | null = null;
    let timer: number | undefined;

    const connect = () => {
      const scheme = window.location.protocol === "https:" ? "wss" : "ws";
      socket = new WebSocket(
        `${scheme}://${window.location.host}/ws/live?token=${encodeURIComponent(getToken() ?? "")}`,
      );
      socket.onopen = () => setConnected(true);
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        setUpdatedAt(Date.now());
        if (message.type === "snapshot") {
          setMachines(Object.fromEntries((message.machines as Live[]).map((m) => [m.machine_id, m])));
        } else if (message.type === "update") {
          const machine = message.machine as Live;
          setMachines((previous) => ({ ...previous, [machine.machine_id]: machine }));
        }
      };
      socket.onclose = (event) => {
        setConnected(false);
        if (event.code === 4401) {
          window.location.assign(loginUrl());
          return;
        }
        if (!closed.current) timer = window.setTimeout(connect, 2000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      closed.current = true;
      window.clearTimeout(timer);
      socket?.close();
    };
  }, []);

  return { machines, connected, updatedAt };
}

/** Re-render every second (timers of state duration). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

/**
 * Live data lost for longer than ``afterMs``: a page load or a short reconnect is not news, a longer break is
 * said once at the top of the page (the overview, the TV).
 */
export function useLiveLost(connected: boolean, afterMs = 3000): boolean {
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (connected) {
      setLost(false);
      return;
    }
    const timer = window.setTimeout(() => setLost(true), afterMs);
    return () => window.clearTimeout(timer);
  }, [connected, afterMs]);
  return lost;
}
