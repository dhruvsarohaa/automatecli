import * as config from "./config.js";

export function subjectLine(subject) {
  const prefix = process.env.MAIL_PREFIX ?? "[app]";
  return prefix + " " + subject;
}

export function trimRecipients(list) {
  const max = Number(config.get("MAX_RECIPIENTS", 3));
  return list.filter(address => address).slice(0, max);
}
