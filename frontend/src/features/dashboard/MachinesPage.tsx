import { useShellNode } from "../../shared/Shell";
import { Board } from "./DashboardPage";

/** "Machines" inside the application frame: the same tiles, site and area from the top of the screen. */
export function MachinesPage() {
  const { siteId, areaId } = useShellNode();
  return <Board siteId={siteId} areaId={areaId} />;
}
