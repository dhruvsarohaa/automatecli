import { now } from "./clock.js";
import { isExpired } from "./sessions.js";

export function reportTitle(name) {
  return name + " report for " + new Date().toISOString().slice(0, 10);
}

export function dailyReport(sessions) {
  const expired = sessions.filter(isExpired).length;
  return { date: new Date(now()).toISOString().slice(0, 10), active: sessions.length - expired, expired };
}
