import type { ScreenHost } from "../screens/ScreenTabView";
import type { DeskState } from "./desk-state";

export type DeskScreenProps = ScreenHost & { tabId: string; state: DeskState; onChange: (next: DeskState) => void };

export default function DeskScreen(_props: DeskScreenProps) {
  return <div class="desk" />;
}
