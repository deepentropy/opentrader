import type { ScreenHost } from "../screens/ScreenTabView";
import type { ThemesState } from "./themes-state";

export type ThemesScreenProps = ScreenHost & { tabId: string; state: ThemesState; onChange: (next: ThemesState) => void };

export default function ThemesScreen(_props: ThemesScreenProps) {
  return <div class="themes" />;
}
