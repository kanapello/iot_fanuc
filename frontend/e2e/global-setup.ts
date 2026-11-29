import { apiGet, apiToken, BASE_URL, USERS } from "./helpers";

/** Waits until the stack is up and the worker has caught up with the short history: every machine has a
 * live state and the overview of site 1 has a utilization for today. */
export default async function globalSetup(): Promise<void> {
  const deadline = Date.now() + 5 * 60_000;
  let last = "";
  while (Date.now() < deadline) {
    try {
      const token = await apiToken(USERS.admin);
      const machines = await apiGet<{ live: { state: string } | null }[]>("/machines", token);
      const overview = await apiGet<{ cards: { utilization: { value: number | null } } }>(
        "/overview?period=today&site_id=1",
        token,
      );
      if (machines.length && machines.every((m) => m.live?.state) && overview.cards.utilization.value !== null) return;
      last = `${machines.filter((m) => m.live?.state).length}/${machines.length} machines live`;
    } catch (error) {
      last = String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`the stack at ${BASE_URL} is not ready: ${last}`);
}
