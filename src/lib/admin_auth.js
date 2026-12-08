export function extractBasicToken(header) {
  const match = String(header || "").trim().match(/^Basic\\s+(.+)$/i);
  return match ? match[1].trim() : null;
}
