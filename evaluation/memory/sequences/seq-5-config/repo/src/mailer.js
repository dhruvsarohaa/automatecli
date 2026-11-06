export function subjectLine(subject) {
  const prefix = process.env.MAIL_PREFIX ?? "[app]";
  return prefix + " " + subject;
}
