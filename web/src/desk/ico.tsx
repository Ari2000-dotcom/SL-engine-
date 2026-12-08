// Every icon on the desk comes from Lucide, through this one module, so the whole app shares one
// drawing style: 24-grid line icons, a 1.75 px stroke kept constant at every size (absoluteStrokeWidth),
// round caps and joins. Names follow what the screens already import.
import type { ComponentType, SVGProps } from 'react';
import {
  Activity as LActivity,
  ArrowLeftRight,
  Bell,
  BellDot,
  CalendarDays,
  ChartCandlestick as LCandles,
  Check,
  ChevronDown as LChevronDown,
  ChevronLeft as LChevronLeft,
  ChevronRight as LChevronRight,
  CircleCheck,
  CircleDashed,
  CircleX,
  Clock,
  FilterX,
  Layers,
  LayoutGrid,
  List,
  ListChecks,
  ListFilter,
  LogOut,
  Maximize2,
  Moon,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search as LSearch,
  SlidersHorizontal,
  Sun,
  Tag as LTag,
  TriangleAlert,
  Users,
  Volume2,
  VolumeX,
  Wifi,
  X,
  type LucideIcon,
} from 'lucide-react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number;
}
export type DeskIcon = ComponentType<IconProps>;

const STROKE = 1.75;

function make(I: LucideIcon): DeskIcon {
  const Icon = ({ size = 16, ...rest }: IconProps) => <I size={size} strokeWidth={STROKE} absoluteStrokeWidth {...rest} />;
  Icon.displayName = I.displayName;
  return Icon;
}

// Navigation and frame
export const UserMultiple = make(Users);
export const ListChecked = make(ListChecks);
export const Grid = make(LayoutGrid);
export const SettingsAdjust = make(SlidersHorizontal);
export const Logout = make(LogOut);
export const SidePanelClose = make(PanelLeftClose);
export const SidePanelOpen = make(PanelLeftOpen);
export const Notification = make(Bell);
export const NotificationNew = make(BellDot);
export const VolumeUp = make(Volume2);
export const VolumeMute = make(VolumeX);
export const Light = make(Sun);
export const Asleep = make(Moon);

// States
export const CheckmarkOutline = make(CircleCheck);
export const CheckmarkFilled = make(CircleCheck);
export const ErrorOutline = make(CircleX);
export const ErrorFilled = make(CircleX);
export const WarningAlt = make(TriangleAlert);
export const WarningAltFilled = make(TriangleAlert);
export const StatePending = make(Clock);
export const CircleDash = make(CircleDashed);
export const Checkmark = make(Check);

// Books and filters
export const Activity = make(LActivity);
export const ArrowsHorizontal = make(ArrowLeftRight);
export const Box = make(Package);
export const Calendar = make(CalendarDays);
export const Catalog = make(Layers);
export const ChartCandlestick = make(LCandles);
export const ChevronDown = make(LChevronDown);
export const ChevronLeft = make(LChevronLeft);
export const ChevronRight = make(LChevronRight);
export const FilterRemove = make(FilterX);
export const Filter = make(ListFilter);
export const Close = make(X);
export const ListBulleted = make(List);
export const Search = make(LSearch);
export const Tag = make(LTag);
export const Time = make(Clock);
export const Maximize = make(Maximize2);

// Accounts
export const Add = make(Plus);
export const ConnectionSignal = make(Wifi);
