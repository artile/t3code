import {
  Alert02Icon,
  AlertCircleIcon,
  ArchiveRestoreIcon as HugeArchiveRestoreIcon,
  ArrowDown01Icon,
  ArrowDown02Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp02Icon,
  Attachment01Icon,
  BellIcon as HugeBellIcon,
  BellOffIcon as HugeBellOffIcon,
  BellRingIcon as HugeBellRingIcon,
  Briefcase01Icon,
  Calendar03Icon,
  Call02Icon,
  CallEnd01Icon,
  Cancel01Icon,
  CheckmarkCircle02Icon,
  CircleArrowRight01Icon,
  CircleIcon as HugeCircleIcon,
  ClipboardPasteIcon as HugeClipboardPasteIcon,
  Clock01Icon,
  ComputerIcon,
  Copy01Icon,
  File01Icon,
  File02Icon,
  FileZipIcon,
  Film01Icon,
  Fire02Icon,
  HelpCircleIcon,
  ImageAdd01Icon,
  Infinity01Icon,
  JusticeScale01Icon,
  LaptopIcon as HugeLaptopIcon,
  Layers01Icon,
  LeftToRightListBulletIcon,
  LinkSquare02Icon,
  Loading03Icon,
  Mic01Icon,
  MicOff01Icon,
  MinusSignIcon,
  MusicNote01Icon,
  Package01Icon,
  PlusSignIcon,
  PreferenceHorizontalIcon,
  RecordIcon,
  RotateLeft01Icon,
  RotateRight01Icon,
  ScanImageIcon as HugeScanImageIcon,
  SentIcon,
  ServerStack01Icon,
  ShieldEnergyIcon,
  StopIcon,
  SunriseIcon as HugeSunriseIcon,
  Tick02Icon,
  TimeScheduleIcon,
  UserIcon as HugeUserIcon,
  Wrench01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ComponentType } from "react";

export interface DeskIconProps {
  readonly className?: string | undefined;
  readonly strokeWidth?: number | undefined;
  readonly "aria-hidden"?: boolean | "true" | "false" | undefined;
}

export type DeskIconComponent = ComponentType<DeskIconProps>;

function createDeskIcon(icon: IconSvgElement, displayName: string): DeskIconComponent {
  function DeskIcon({
    className,
    strokeWidth = 1.75,
    "aria-hidden": ariaHidden = true,
  }: DeskIconProps) {
    return (
      <HugeiconsIcon
        icon={icon}
        strokeWidth={strokeWidth}
        aria-hidden={ariaHidden}
        className={className}
      />
    );
  }
  DeskIcon.displayName = displayName;
  return DeskIcon;
}

export const ArchiveRestoreIcon = createDeskIcon(HugeArchiveRestoreIcon, "ArchiveRestoreIcon");
export const ArrowDownIcon = createDeskIcon(ArrowDown02Icon, "ArrowDownIcon");
export const ArrowRightCircleIcon = createDeskIcon(CircleArrowRight01Icon, "ArrowRightCircleIcon");
export const ArrowUpIcon = createDeskIcon(ArrowUp02Icon, "ArrowUpIcon");
export const BellIcon = createDeskIcon(HugeBellIcon, "BellIcon");
export const BellOffIcon = createDeskIcon(HugeBellOffIcon, "BellOffIcon");
export const BellRingIcon = createDeskIcon(HugeBellRingIcon, "BellRingIcon");
export const BoxIcon = createDeskIcon(Package01Icon, "BoxIcon");
export const BriefcaseIcon = createDeskIcon(Briefcase01Icon, "BriefcaseIcon");
export const CalendarClockIcon = createDeskIcon(TimeScheduleIcon, "CalendarClockIcon");
export const CalendarIcon = createDeskIcon(Calendar03Icon, "CalendarIcon");
export const CheckCircle2Icon = createDeskIcon(CheckmarkCircle02Icon, "CheckCircle2Icon");
export const CheckIcon = createDeskIcon(Tick02Icon, "CheckIcon");
export const ChevronDownIcon = createDeskIcon(ArrowDown01Icon, "ChevronDownIcon");
export const ChevronLeftIcon = createDeskIcon(ArrowLeft01Icon, "ChevronLeftIcon");
export const ChevronRightIcon = createDeskIcon(ArrowRight01Icon, "ChevronRightIcon");
export const CircleAlertIcon = createDeskIcon(AlertCircleIcon, "CircleAlertIcon");
export const CircleCheckIcon = createDeskIcon(CheckmarkCircle02Icon, "CircleCheckIcon");
export const CircleDotIcon = createDeskIcon(RecordIcon, "CircleDotIcon");
export const CircleHelpIcon = createDeskIcon(HelpCircleIcon, "CircleHelpIcon");
export const CircleIcon = createDeskIcon(HugeCircleIcon, "CircleIcon");
export const ClipboardPasteIcon = createDeskIcon(HugeClipboardPasteIcon, "ClipboardPasteIcon");
export const ClockIcon = createDeskIcon(Clock01Icon, "ClockIcon");
export const CopyIcon = createDeskIcon(Copy01Icon, "CopyIcon");
export const ExternalLinkIcon = createDeskIcon(LinkSquare02Icon, "ExternalLinkIcon");
export const FileArchiveIcon = createDeskIcon(FileZipIcon, "FileArchiveIcon");
export const FileIcon = createDeskIcon(File01Icon, "FileIcon");
export const FileTextIcon = createDeskIcon(File02Icon, "FileTextIcon");
export const FilmIcon = createDeskIcon(Film01Icon, "FilmIcon");
export const ImagePlusIcon = createDeskIcon(ImageAdd01Icon, "ImagePlusIcon");
export const InfinityIcon = createDeskIcon(Infinity01Icon, "InfinityIcon");
export const LaptopIcon = createDeskIcon(HugeLaptopIcon, "LaptopIcon");
export const LayersIcon = createDeskIcon(Layers01Icon, "LayersIcon");
export const ListIcon = createDeskIcon(LeftToRightListBulletIcon, "ListIcon");
export const LoaderCircleIcon = createDeskIcon(Loading03Icon, "LoaderCircleIcon");
export const MicIcon = createDeskIcon(Mic01Icon, "MicIcon");
export const MicOffIcon = createDeskIcon(MicOff01Icon, "MicOffIcon");
export const MinusIcon = createDeskIcon(MinusSignIcon, "MinusIcon");
export const MonitorIcon = createDeskIcon(ComputerIcon, "MonitorIcon");
export const MusicIcon = createDeskIcon(MusicNote01Icon, "MusicIcon");
export const OctagonAlertIcon = createDeskIcon(Alert02Icon, "OctagonAlertIcon");
export const PaperclipIcon = createDeskIcon(Attachment01Icon, "PaperclipIcon");
export const PhoneIcon = createDeskIcon(Call02Icon, "PhoneIcon");
export const PhoneOffIcon = createDeskIcon(CallEnd01Icon, "PhoneOffIcon");
export const PlusIcon = createDeskIcon(PlusSignIcon, "PlusIcon");
export const RotateCcwIcon = createDeskIcon(RotateLeft01Icon, "RotateCcwIcon");
export const RotateCwIcon = createDeskIcon(RotateRight01Icon, "RotateCwIcon");
export const ScaleIcon = createDeskIcon(JusticeScale01Icon, "ScaleIcon");
export const ScreenshotIcon = createDeskIcon(HugeScanImageIcon, "ScreenshotIcon");
export const SendIcon = createDeskIcon(SentIcon, "SendIcon");
export const ServerIcon = createDeskIcon(ServerStack01Icon, "ServerIcon");
export const ShieldAlertIcon = createDeskIcon(ShieldEnergyIcon, "ShieldAlertIcon");
export const SirenIcon = createDeskIcon(Fire02Icon, "SirenIcon");
export const SlidersHorizontalIcon = createDeskIcon(
  PreferenceHorizontalIcon,
  "SlidersHorizontalIcon",
);
export const SquareIcon = createDeskIcon(StopIcon, "SquareIcon");
export const SunriseIcon = createDeskIcon(HugeSunriseIcon, "SunriseIcon");
export const TriangleAlertIcon = createDeskIcon(Alert02Icon, "TriangleAlertIcon");
export const UserIcon = createDeskIcon(HugeUserIcon, "UserIcon");
export const WrenchIcon = createDeskIcon(Wrench01Icon, "WrenchIcon");
export const XIcon = createDeskIcon(Cancel01Icon, "XIcon");
