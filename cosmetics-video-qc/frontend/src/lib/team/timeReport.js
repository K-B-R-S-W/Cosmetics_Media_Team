/**
 * Team > Time report: rows from user_activity_days, joined to the people they belong to.
 */
import { DEPARTMENTS, isOwnerUser } from "../access.js";
import { pagedRows } from "../pagedRows.js";
import { TeamError, listAllUsers } from "./users.js";

export const MAX_RANGE_DAYS = 366;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(value) {
  if (!DAY_RE.test(String(value || ""))) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms / 86_400_000;
}

export function parseRange(from, to) {
  const start = dayNumber(from);
  const end = dayNumber(to);
  if (start === null || end === null) throw new TeamError("Choose a valid from and to date.");
  if (start > end) throw new TeamError("The from date must be on or before the to date.");
  if (end - start >= MAX_RANGE_DAYS) throw new TeamError("Choose a range of one year or less.");
  return { from, to };
}

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Colombo",
  hour: "numeric",
  minute: "2-digit",
});

export function colomboTime(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? clock.format(ms).replace(/\u202f/g, " ") : "";
}

export function buildRows(activity, users, ownerEmails) {
  const people = new Map(users.map((user) => [user.id, user]));
  const labels = new Map(DEPARTMENTS.map((d) => [d.id, d.label]));
  return activity
    .filter((row) => !isOwnerUser(people.get(row.user_id), ownerEmails))
    .map((row) => {
      const user = people.get(row.user_id);
      return {
        day: row.day,
        email: user?.email || "Deleted account",
        department: labels.get(user?.app_metadata?.department) || "",
        minutes: Number(row.minutes) || 0,
        firstSeen: colomboTime(row.first_seen),
        lastSeen: colomboTime(row.last_seen),
      };
    })
    .sort((a, b) => b.day.localeCompare(a.day) || a.email.localeCompare(b.email));
}

export async function loadTimeReport(supabase, { from, to }, ownerEmails) {
  const [activity, users] = await Promise.all([
    pagedRows(() => supabase
      .from("user_activity_days")
      .select("user_id,day,minutes,first_seen,last_seen")
      .gte("day", from)
      .lte("day", to)
      .order("day", { ascending: false })
      .order("user_id", { ascending: true })),
    listAllUsers(supabase),
  ]);
  return buildRows(activity || [], users, ownerEmails);
}

function csvCell(value) {
  let text = String(value ?? "");
  // A spreadsheet would run a cell that starts like a formula.
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows) {
  const lines = [["Date", "Email", "Department", "Minutes", "Hours", "First seen", "Last seen"]];
  for (const row of rows) {
    lines.push([row.day, row.email, row.department, row.minutes, (row.minutes / 60).toFixed(2), row.firstSeen, row.lastSeen]);
  }
  // The BOM makes Excel read the file as UTF-8.
  return `\ufeff${lines.map((line) => line.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
