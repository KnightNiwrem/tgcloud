export function formatReminder(text: string, scheduleName?: string): string {
  return scheduleName ? `[${scheduleName}] ${text}` : text;
}
