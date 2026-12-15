/*
 * Small line icons of the trading UI (drawn here, 18 px grid unless noted).
 */
import { IconSvg } from "../../components/Icon";

export const CloseIcon = (p: { size?: number }) => (
  <IconSvg name="ui-x-18-10" style={p.size ? `width:${p.size}px;height:${p.size}px` : undefined} />
);

export const ChevronIcon = (p: { open: boolean }) => (
  <IconSvg name="ui-caret-down-18-r" style={`transition:transform .15s${p.open ? ";transform:rotate(180deg)" : ""}`} />
);

export const CheckIcon = () => (
  <IconSvg name="ui-check-26" />
);

export const AlertIcon = () => (
  <IconSvg name="ui-exclamation-mark-26" />
);

export const PencilIcon = () => (
  <IconSvg name="ui-pencil-18" />
);
