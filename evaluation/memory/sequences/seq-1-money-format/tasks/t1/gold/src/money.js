// Shows an amount of integer cents as dollars, for example 123450 -> $1,234.50 and -300 -> -$3.00.
export function formatMoney(cents) {
  const negative = cents < 0;
  const absolute = Math.abs(Math.round(cents));
  const whole = String(Math.floor(absolute / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = String(absolute % 100).padStart(2, "0");
  return (negative ? "-" : "") + "$" + whole + "." + fraction;
}
