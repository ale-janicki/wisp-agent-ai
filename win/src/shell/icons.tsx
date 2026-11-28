import type { ReactNode } from "react";

export type IconProps = { size?: number };

function icon(name: string, paths: ReactNode, filled = false) {
  const Icon = ({ size = 16 }: IconProps) => (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
    >
      {paths}
    </svg>
  );
  Icon.displayName = name;
  return Icon;
}

export const HomeIcon = icon("HomeIcon", <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />);
export const ChatIcon = icon("ChatIcon", <path d="M4 5h11v8H8l-4 3zM15 9h5v8l-3-2h-5v-2" />);
export const BrainIcon = icon(
  "BrainIcon",
  <path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 3 5 3 3 0 0 0 5 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-3 5 3 3 0 0 1-5 1" />,
);
export const TasksIcon = icon("TasksIcon", <path d="M4 6l2 2 3-3M4 14l2 2 3-3M12 7h8M12 15h8" />);
export const CalendarIcon = icon("CalendarIcon", <path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4" />);
export const WaveformIcon = icon("WaveformIcon", <path d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4" />);
export const MusicIcon = icon("MusicIcon", <path d="M9 18V6l10-2v12M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3zM19 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3z" />);
export const ClipboardIcon = icon("ClipboardIcon", <path d="M8 5h8v3H8zM6 6H5v15h14V6h-1M9 13h6M9 17h6" />);
export const TerminalIcon = icon("TerminalIcon", <path d="M4 5h16v14H4zM7 10l3 2-3 2M12 15h5" />);
export const LaptopIcon = icon("LaptopIcon", <path d="M5 5h14v10H5zM2 19h20" />);
export const GearIcon = icon(
  "GearIcon",
  <path d="M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />,
);
export const WindowIcon = icon("WindowIcon", <path d="M3 5h18v14H3zM3 9h18" />);

export const PaperclipIcon = icon(
  "PaperclipIcon",
  <path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 1 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5" />,
);
export const ArrowUpIcon = icon("ArrowUpIcon", <path d="M12 19V5M5 12l7-7 7 7" />);
export const ArrowDownIcon = icon("ArrowDownIcon", <path d="M12 5v14M5 12l7 7 7-7" />);
export const ArrowLeftIcon = icon("ArrowLeftIcon", <path d="M19 12H5M12 5l-7 7 7 7" />);
export const ArrowRightIcon = icon("ArrowRightIcon", <path d="M5 12h14M12 5l7 7-7 7" />);
export const ChevronRightIcon = icon("ChevronRightIcon", <path d="M9 6l6 6-6 6" />);
export const ChevronLeftIcon = icon("ChevronLeftIcon", <path d="M15 6l-6 6 6 6" />);
export const ChevronDownIcon = icon("ChevronDownIcon", <path d="M6 9l6 6 6-6" />);
export const ChevronUpIcon = icon("ChevronUpIcon", <path d="M6 15l6-6 6 6" />);
export const CloseIcon = icon("CloseIcon", <path d="M18 6L6 18M6 6l12 12" />);
export const CheckIcon = icon("CheckIcon", <path d="M5 12.5l4.5 4.5L19 7" />);
export const PlusIcon = icon("PlusIcon", <path d="M12 5v14M5 12h14" />);
export const MinusIcon = icon("MinusIcon", <path d="M5 12h14" />);
export const CircleIcon = icon("CircleIcon", <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z" />);
export const SpinnerIcon = icon("SpinnerIcon", <path d="M12 3a9 9 0 1 0 9 9" />);
export const TrashIcon = icon(
  "TrashIcon",
  <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />,
);
export const LinkIcon = icon(
  "LinkIcon",
  <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />,
);
export const TextIcon = icon("TextIcon", <path d="M4 6h16M4 12h10M4 18h14" />);
export const PinIcon = icon("PinIcon", <path d="M12 17v5M9 3h6l-1 7 3 3v2H7v-2l3-3z" />);
export const PinFilledIcon = icon("PinFilledIcon", <path d="M12 17v5M9 3h6l-1 7 3 3v2H7v-2l3-3z" />, true);
export const SearchIcon = icon("SearchIcon", <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3" />);
export const PlayIcon = icon("PlayIcon", <path d="M7 4l13 8-13 8z" />, true);
export const PauseIcon = icon("PauseIcon", <path d="M7 4h3v16H7zM14 4h3v16h-3z" />, true);
export const SkipBackIcon = icon("SkipBackIcon", <path d="M19 5v14L8 12zM5 5v14" />, true);
export const SkipForwardIcon = icon("SkipForwardIcon", <path d="M5 5v14l11-7zM19 5v14" />, true);
export const UsageIcon = icon("UsageIcon", <path d="M6 20V10M12 20V4M18 20v-7" />);
export const SendIcon = icon("SendIcon", <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />);
export const SparkleIcon = icon("SparkleIcon", <path d="M12 3l2.1 6.4L21 12l-6.9 2.6L12 21l-2.1-6.4L3 12l6.9-2.6z" />);
export const AlertIcon = icon(
  "AlertIcon",
  <path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01" />,
);
export const MenuIcon = icon("MenuIcon", <path d="M4 6h16M4 12h16M4 18h16" />);
export const SidebarIcon = icon("SidebarIcon", <path d="M3 5h18v14H3zM9 5v14" />);
export const MoreIcon = icon("MoreIcon", <path d="M5 12h.01M12 12h.01M19 12h.01" />);
export const RefreshIcon = icon("RefreshIcon", <path d="M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5" />);
export const LockIcon = icon("LockIcon", <path d="M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4" />);
export const VideoIcon = icon("VideoIcon", <path d="M3 6h12v12H3zM15 10l6-3v10l-6-3" />);
export const StarIcon = icon("StarIcon", <path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.2 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z" />);
export const StarFilledIcon = icon("StarFilledIcon", <path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.2 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z" />, true);
export const BranchIcon = icon(
  "BranchIcon",
  <path d="M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9" />,
);
export const CommandIcon = icon(
  "CommandIcon",
  <path d="M9 9h6v6H9zM9 9V6a3 3 0 1 0-3 3zM15 9V6a3 3 0 1 1 3 3zM9 15v3a3 3 0 1 1-3-3zM15 15v3a3 3 0 1 0 3-3z" />,
);
export const FolderIcon = icon("FolderIcon", <path d="M3 6a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" />);
export const FolderOpenIcon = icon(
  "FolderOpenIcon",
  <path d="M3 18V6a1 1 0 0 1 1-1h5l2 2h7a1 1 0 0 1 1 1v2M3 18l3-8h16l-3 8z" />,
);
export const NoteIcon = icon("NoteIcon", <path d="M6 3h8l5 5v13H6zM14 3v5h5M9 13h6M9 17h6" />);
export const FileIcon = icon("FileIcon", <path d="M6 3h8l5 5v13H6zM14 3v5h5" />);
export const DrawingIcon = icon("DrawingIcon", <path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3" />);
export const ImageIcon = icon("ImageIcon", <path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9.5a.5.5 0 1 0 0 .01" />);
export const CpuIcon = icon(
  "CpuIcon",
  <path d="M7 7h10v10H7zM10 10h4v4h-4zM9 3v4M15 3v4M9 17v4M15 17v4M3 9h4M3 15h4M17 9h4M17 15h4" />,
);
export const MemoryIcon = icon(
  "MemoryIcon",
  <path d="M3 8h18v8H3zM7 16v3M11 16v3M15 16v3M19 16v3M7 11v2M12 11v2M17 11v2" />,
);
export const NetworkIcon = icon(
  "NetworkIcon",
  <path d="M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4" />,
);
export const DriveIcon = icon("DriveIcon", <path d="M3 14h18v6H3zM3 14l3-9h12l3 9M7 17h.01M11 17h.01" />);
export const ThermometerIcon = icon("ThermometerIcon", <path d="M14 14.8V5a2 2 0 0 0-4 0v9.8a4 4 0 1 0 4 0zM12 9v7" />);
export const BatteryIcon = icon("BatteryIcon", <path d="M3 8h15v8H3zM21 11v2M6 11v2M9 11v2" />);
export const FlameIcon = icon(
  "FlameIcon",
  <path d="M12 3c1 4 5 5.5 5 11a5 5 0 0 1-10 0c0-2 1-3.5 2-4.5.2 1.5 1 2.5 2 2.5 0-3-1-5.5 1-9z" />,
);
export const StackIcon = icon("StackIcon", <path d="M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17.500l9 5 9-5" />);
export const PaletteIcon = icon(
  "PaletteIcon",
  <path d="M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2.2-.5-1.3.2-2.3 1.5-2.300H17a4 4 0 0 0 4-4c0-5-4-9.5-9-9.500zM7.5 11h.01M10 7.500h.01M14.5 7.500h.01" />,
);
export const BoltIcon = icon("BoltIcon", <path d="M13 2L4 14h7l-1 8 9-12h-7z" />);
export const InfoIcon = icon("InfoIcon", <path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.500v.01" />);
export const BellIcon = icon("BellIcon", <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />);
