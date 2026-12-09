const SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
};

export function currencySymbol(code?: string): string {
  return SYMBOLS[(code || "USD").toUpperCase()] || `${code || ""} `;
}

export function formatMoney(amount: number, currency?: string): string {
  const sym = currencySymbol(currency);
  return `${sym}${Math.round(amount || 0).toLocaleString()}`;
}

export function formatUnitPrice(amount: number, currency?: string): string {
  const sym = currencySymbol(currency);
  return `${sym}${Number(amount || 0).toFixed(2)}`;
}

export function formatInrCompact(amountInr: number): string {
  if (!amountInr || amountInr <= 0) return "₹0";
  if (amountInr >= 10_000_000) {
    return `₹${(amountInr / 10_000_000).toFixed(2)} Cr`;
  }
  if (amountInr >= 100_000) {
    return `₹${(amountInr / 100_000).toFixed(1)} L`;
  }
  return `₹${Math.round(amountInr).toLocaleString("en-IN")}`;
}

export function formatCurrencyBuckets(buckets?: Record<string, number>): string {
  if (!buckets) return "$0";
  const entries = Object.entries(buckets).filter(([, v]) => v > 0);
  if (entries.length === 0) return "$0";
  return entries.map(([curr, val]) => formatMoney(val, curr)).join(" · ");
}
