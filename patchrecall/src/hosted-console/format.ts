/** Display formatting that cannot throw. A malformed value from the service must show as unreadable, not blank the page. */
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A readable local date, or undefined when the value is not a valid timestamp. */
export function formatTime(value: unknown) {
  const date = new Date(typeof value === "string" || typeof value === "number" ? value : NaN);
  return Number.isNaN(date.getTime()) ? undefined : dateFormat.format(date);
}

/** USD from a decimal string of microunits. Anything that is not a non-negative integer string shows as unavailable. */
export function usdMicrounits(value: unknown) {
  if (typeof value !== "string" || !/^\d{1,30}$/.test(value)) return "Unavailable";
  const digits = value.padStart(7, "0");
  const whole = BigInt(digits.slice(0, -6)).toLocaleString("en-US");
  const fraction = digits.slice(-6).replace(/0+$/, "").padEnd(2, "0");
  return `USD ${whole}.${fraction}`;
}
