const PATHS = {
  menu: "M4 6h16M4 12h16M4 18h16",
  plus: "M12 5v14M5 12h14",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z",
  pen: "M4 20h4L19 9l-4-4L4 16v4Z",
  undo: "M9 7 4 12l5 5M4 12h10a5 5 0 0 1 0 10",
  redo: "m15 7 5 5-5 5m5-5H10a5 5 0 0 0 0 10",
  find: "M10.5 17a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13Zm4.8-1.7L21 21",
  task: "m5 13 4 4L19 7",
  table: "M4 5h16v14H4zM4 10h16M10 10v9",
  copy: "M9 9h11v11H9zM15 9V4H4v11h5",
  save: "M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4",
  db: "M5 6c0-4 14-4 14 0v12c0 4-14 4-14 0zM5 6c0 4 14 4 14 0M5 12c0 4 14 4 14 0",
  run: "m7 5 11 7-11 7z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" className="sp-svg">
      <path d={PATHS[name]} fill="none" stroke="currentColor" strokeWidth={name === "more" ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function languageIcon(language: string): IconName {
  if (language === "sql") return "db";
  if (["powershell", "shell", "bat"].includes(language)) return "run";
  if (["csv", "tsv"].includes(language)) return "table";
  return "doc";
}
